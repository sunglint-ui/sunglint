use std::{collections::HashMap, rc::Rc};

use naga::{
    AddressSpace, ImageClass, ImageDimension, ScalarKind, ShaderStage, StorageAccess, TypeInner,
};
use wgpu_hal::{self as hal, CommandEncoder as _};
use wgpu_types as wgt;

use crate::{
    frame::Frame,
    node_api::Result,
    platform::{self as gpu, STORAGE_TEXTURE_FORMATS},
    resources::{
        Buffer, COLOR, Image, ImageSpec, Owned, SAMPLE, begin_pass, bind, bind_layout, binding,
        compute_pipeline_cached, pipe_layout,
    },
    shader_cache::{
        CachedShader, PipelineCacheStore, cache_key, invalidate_cached_shader, load_cached_shader,
        module_from_cached_compute, save_cached_shader,
    },
    storage::{StorageBuffers, allocate_id},
};

const WRITE: wgt::TextureUses = wgt::TextureUses::STORAGE_WRITE_ONLY;
const VIEW: wgt::TextureViewDimension = wgt::TextureViewDimension::D2;

pub(crate) struct StorageTexture {
    sampled: Owned<gpu::View>,
    storage: Owned<gpu::View>,
    clear: Owned<gpu::View>,
    pub image: Image,
}

impl StorageTexture {
    pub fn initialize(&self, frame: &mut Frame) -> Result<()> {
        if self.image.state.get() == wgt::TextureUses::UNINITIALIZED {
            self.image.transition(&mut frame.encoder, COLOR);
            begin_pass(
                &mut frame.encoder,
                self.clear.raw(),
                self.image.spec.size,
                1,
                Some(wgt::Color::TRANSPARENT),
                None,
            )?;
            unsafe { frame.encoder.end_render_pass() };
        }
        Ok(())
    }
}

struct Pipeline {
    compute: Owned<gpu::ComputePipeline>,
    layout: Owned<gpu::PipeLayout>,
    bindings: Owned<gpu::BindLayout>,
    entries: Vec<wgt::BindGroupLayoutEntry>,
}

pub(crate) struct Compute {
    pipelines: HashMap<u32, Rc<Pipeline>>,
    textures: HashMap<u32, Rc<StorageTexture>>,
    next_pipeline: u32,
    next_texture: u32,
    storage_formats: [bool; STORAGE_TEXTURE_FORMATS.len()],
}

impl Compute {
    pub fn new(storage_formats: [bool; STORAGE_TEXTURE_FORMATS.len()]) -> Self {
        Self {
            pipelines: HashMap::new(),
            textures: HashMap::new(),
            next_pipeline: 1,
            next_texture: 1,
            storage_formats,
        }
    }

    pub fn create_texture(
        &mut self,
        device: &Rc<gpu::Device>,
        limits: &wgt::Limits,
        size: [u32; 2],
        format: u32,
    ) -> Result<u32> {
        let code = format as usize;
        if !self.storage_formats.get(code).copied().unwrap_or(false)
            || size
                .iter()
                .any(|&dim| dim == 0 || dim > limits.max_texture_dimension_2d)
        {
            return Err("Invalid or unsupported storage texture.".into());
        }
        let image = Image::new(
            device,
            ImageSpec {
                size,
                format: STORAGE_TEXTURE_FORMATS[code],
                layers: 1,
                mips: 1,
                samples: 1,
                usage: WRITE | SAMPLE | COLOR | wgt::TextureUses::COPY_SRC,
            },
        )?;
        let texture = StorageTexture {
            sampled: image.view(VIEW, SAMPLE, Default::default())?,
            storage: image.view(VIEW, WRITE, Default::default())?,
            clear: image.view(VIEW, COLOR, Default::default())?,
            image,
        };
        let id = allocate_id(&mut self.next_texture)?;
        self.textures.insert(id, Rc::new(texture));
        Ok(id)
    }

    pub fn texture(&self, id: u32) -> Result<Rc<StorageTexture>> {
        self.textures
            .get(&id)
            .cloned()
            .ok_or_else(|| "Unknown storage texture.".into())
    }

    pub fn release_texture(&mut self, id: u32) {
        self.textures.remove(&id);
    }

    pub fn create_pipeline(
        &mut self,
        device: &Rc<gpu::Device>,
        limits: &wgt::Limits,
        source: &str,
        entry_point: &str,
        pipeline_cache: &mut PipelineCacheStore,
    ) -> Result<u32> {
        let key = compute_cache_key(device, entry_point, source);
        if let Some(cached) = load_cached_shader(&key)
            && let Ok(pipeline) =
                build_compute_from_cached(device, limits, &cached, Some(pipeline_cache.raw()))
        {
            pipeline_cache.flush();
            let id = allocate_id(&mut self.next_pipeline)?;
            self.pipelines.insert(id, Rc::new(pipeline));
            return Ok(id);
        }
        invalidate_cached_shader(&key);

        let module =
            naga::front::wgsl::parse_str(source).map_err(|err| err.emit_to_string(source))?;
        let info = naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::empty(),
        )
        .validate(&module)
        .map_err(|err| err.emit_to_string(source))?;
        let index = module
            .entry_points
            .iter()
            .position(|entry| entry.stage == ShaderStage::Compute && entry.name == entry_point)
            .ok_or("Compute entry point does not exist.")?;
        let entry = &module.entry_points[index];
        let size = entry.workgroup_size;
        if entry.workgroup_size_overrides.is_some() {
            return Err(
                "Compute workgroup size exceeds device limits or uses specialization.".into(),
            );
        }
        let mut layouter = naga::proc::Layouter::default();
        layouter.update(module.to_ctx())?;
        let mut entries = Vec::new();
        let mut counts = [0; 4];
        let mut workgroup_bytes = 0;
        for (handle, global) in module.global_variables.iter() {
            if info.get_entry_point(index)[handle].is_empty() {
                continue;
            }
            let layout = layouter[global.ty];
            if global.space == AddressSpace::WorkGroup {
                workgroup_bytes += u64::from(layout.alignment.round_up(layout.size));
            }
            let Some(slot) = global.binding else { continue };
            if slot.group != 0 || slot.binding >= limits.max_bindings_per_bind_group {
                return Err(
                    "Compute resources must be in group 0 within the device binding limit.".into(),
                );
            }
            let inner = &module.types[global.ty].inner;
            let ty = match global.space {
                AddressSpace::Uniform | AddressSpace::Storage { .. } => {
                    let ty = match global.space {
                        AddressSpace::Storage { access } => wgt::BufferBindingType::Storage {
                            read_only: !access.contains(StorageAccess::STORE),
                        },
                        _ => wgt::BufferBindingType::Uniform,
                    };
                    counts[if ty == wgt::BufferBindingType::Uniform {
                        0
                    } else {
                        1
                    }] += 1;
                    wgt::BindingType::Buffer {
                        ty,
                        has_dynamic_offset: false,
                        min_binding_size: wgt::BufferSize::new(u64::from(layout.size)),
                    }
                }
                AddressSpace::Handle => {
                    let TypeInner::Image {
                        dim: ImageDimension::D2,
                        arrayed: false,
                        class,
                    } = *inner
                    else {
                        return Err(
                            "Compute texture bindings must be non-array 2D textures.".into()
                        );
                    };
                    match class {
                        ImageClass::Storage { format, access }
                            if access == StorageAccess::STORE =>
                        {
                            let format = match format {
                                naga::StorageFormat::Rgba8Unorm => wgt::TextureFormat::Rgba8Unorm,
                                naga::StorageFormat::Rgba16Float => wgt::TextureFormat::Rgba16Float,
                                naga::StorageFormat::R32Float => wgt::TextureFormat::R32Float,
                                naga::StorageFormat::R32Uint => wgt::TextureFormat::R32Uint,
                                _ => {
                                    return Err("Unsupported compute storage texture format.".into());
                                }
                            };
                            counts[2] += 1;
                            wgt::BindingType::StorageTexture {
                                access: wgt::StorageTextureAccess::WriteOnly,
                                format,
                                view_dimension: VIEW,
                            }
                        }
                        ImageClass::Sampled { kind, multi: false } => {
                            let sample_type = match kind {
                                ScalarKind::Float => {
                                    wgt::TextureSampleType::Float { filterable: false }
                                }
                                ScalarKind::Uint => wgt::TextureSampleType::Uint,
                                _ => return Err("Unsupported compute texture sample type.".into()),
                            };
                            counts[3] += 1;
                            wgt::BindingType::Texture {
                                sample_type,
                                view_dimension: VIEW,
                                multisampled: false,
                            }
                        }
                        _ => {
                            return Err(
                                "Compute textures support textureLoad and write-only storage."
                                    .into(),
                            );
                        }
                    }
                }
                _ => return Err("Unsupported compute binding.".into()),
            };
            entries.push(wgt::BindGroupLayoutEntry {
                binding: slot.binding,
                visibility: wgt::ShaderStages::COMPUTE,
                ty,
                count: None,
            });
        }
        entries.sort_by_key(|entry| entry.binding);
        validate_compute_limits(limits, size, counts, workgroup_bytes, &entries)?;

        let compiled = compile_compute_cached(
            device,
            &module,
            &info,
            entry_point,
            size,
            workgroup_bytes,
            counts,
            &entries,
        )?;
        save_cached_shader(&key, &compiled);
        let pipeline =
            build_compute_from_cached(device, limits, &compiled, Some(pipeline_cache.raw()))?;
        pipeline_cache.flush();
        let id = allocate_id(&mut self.next_pipeline)?;
        self.pipelines.insert(id, Rc::new(pipeline));
        Ok(id)
    }

    pub fn release_pipeline(&mut self, id: u32) {
        self.pipelines.remove(&id);
    }

    pub fn bind_dispatch(
        &self,
        device: &Rc<gpu::Device>,
        limits: &wgt::Limits,
        storage: &StorageBuffers,
        id: u32,
        slots: &[u32],
    ) -> Result<Dispatch> {
        let pipeline = self.pipelines.get(&id).ok_or("Unknown compute pipeline.")?;
        if !slots.len().is_multiple_of(3) {
            return Err("Invalid compute binding list.".into());
        }
        let mut provided = HashMap::with_capacity(slots.len() / 3);
        for args in slots.chunks_exact(3) {
            if provided.insert(args[0], (args[1], args[2])).is_some() {
                return Err("Duplicate compute binding.".into());
            }
        }
        if provided.len() != pipeline.entries.len() {
            return Err("Compute binding count does not match the shader.".into());
        }
        let mut buffers = Vec::new();
        let mut textures = Vec::new();
        let mut entries = Vec::new();
        let mut buffer_uses: HashMap<u32, (Rc<Buffer>, wgt::BufferUses)> = HashMap::new();
        let mut texture_uses: HashMap<u32, (Rc<StorageTexture>, wgt::TextureUses)> = HashMap::new();
        for entry in &pipeline.entries {
            let &(kind, id) = provided
                .get(&entry.binding)
                .ok_or("Missing compute binding.")?;
            match entry.ty {
                wgt::BindingType::Buffer {
                    ty,
                    min_binding_size,
                    ..
                } if kind == 0 => {
                    let buffer = storage.get(id).ok_or("Unknown compute storage buffer.")?;
                    let (usage, max_size) = match ty {
                        wgt::BufferBindingType::Uniform => (
                            wgt::BufferUses::UNIFORM,
                            limits.max_uniform_buffer_binding_size,
                        ),
                        wgt::BufferBindingType::Storage { read_only } => (
                            if read_only {
                                wgt::BufferUses::STORAGE_READ_ONLY
                            } else {
                                wgt::BufferUses::STORAGE_READ_WRITE
                            },
                            limits.max_storage_buffer_binding_size,
                        ),
                    };
                    if buffer.size() < min_binding_size.map_or(0, wgt::BufferSize::get)
                        || buffer.size() > max_size
                    {
                        return Err("Compute buffer binding has an invalid size.".into());
                    }
                    let (_, previous) = buffer_uses
                        .entry(id)
                        .or_insert_with(|| (buffer.clone(), wgt::BufferUses::empty()));
                    if !previous.is_empty()
                        && (*previous | usage).intersects(wgt::BufferUses::STORAGE_READ_WRITE)
                    {
                        return Err(
                            "A writable compute buffer cannot alias another binding.".into()
                        );
                    }
                    *previous |= usage;
                    entries.push(binding(entry.binding, buffers.len() as u32));
                    buffers.push(buffer.binding(0, buffer.size()));
                }
                wgt::BindingType::StorageTexture { .. } | wgt::BindingType::Texture { .. }
                    if kind == 1 =>
                {
                    let texture = self
                        .textures
                        .get(&id)
                        .ok_or("Unknown compute storage texture.")?;
                    let format = texture.image.spec.format;
                    let (view, usage) = match entry.ty {
                        wgt::BindingType::StorageTexture {
                            format: expected, ..
                        } if format == expected => (texture.storage.raw(), WRITE),
                        wgt::BindingType::Texture { sample_type, .. }
                            if (sample_type == wgt::TextureSampleType::Uint)
                                == (format == wgt::TextureFormat::R32Uint) =>
                        {
                            (texture.sampled.raw(), SAMPLE)
                        }
                        _ => return Err("Compute texture format does not match the shader.".into()),
                    };
                    let (_, previous) = texture_uses
                        .entry(id)
                        .or_insert_with(|| (texture.clone(), wgt::TextureUses::empty()));
                    if !previous.is_empty() && (*previous | usage).intersects(WRITE) {
                        return Err(
                            "A writable compute texture cannot alias another binding.".into()
                        );
                    }
                    *previous |= usage;
                    entries.push(binding(entry.binding, textures.len() as u32));
                    textures.push(hal::TextureBinding { view, usage });
                }
                _ => return Err("Compute binding resource type does not match the shader.".into()),
            }
        }
        let binding = bind(
            device,
            pipeline.bindings.raw(),
            &buffers,
            &textures,
            &[],
            &entries,
        )?;
        Ok(Dispatch {
            binding,
            pipeline: pipeline.clone(),
            buffers: buffer_uses.into_values().collect(),
            textures: texture_uses.into_values().collect(),
        })
    }
}

pub(crate) struct Dispatch {
    binding: Owned<gpu::BindGroup>,
    pipeline: Rc<Pipeline>,
    buffers: Vec<(Rc<Buffer>, wgt::BufferUses)>,
    textures: Vec<(Rc<StorageTexture>, wgt::TextureUses)>,
}

impl Dispatch {
    pub fn encode(self, frame: &mut Frame, groups: [u32; 3]) -> Result<()> {
        for (buffer, usage) in &self.buffers {
            buffer.transition(&mut frame.encoder, *usage);
        }
        for (texture, usage) in &self.textures {
            texture.initialize(frame)?;
            texture.image.transition(&mut frame.encoder, *usage);
        }
        unsafe {
            frame
                .encoder
                .begin_compute_pass(&hal::ComputePassDescriptor {
                    label: None,
                    timestamp_writes: None,
                });
            frame
                .encoder
                .set_compute_pipeline(self.pipeline.compute.raw());
            frame
                .encoder
                .set_bind_group(self.pipeline.layout.raw(), 0, self.binding.raw(), &[]);
            frame.encoder.dispatch_workgroups(groups);
            frame.encoder.end_compute_pass();
        }
        frame.temporary(self);
        Ok(())
    }
}

fn validate_compute_limits(
    limits: &wgt::Limits,
    size: [u32; 3],
    counts: [u32; 4],
    workgroup_bytes: u64,
    entries: &[wgt::BindGroupLayoutEntry],
) -> Result<()> {
    let dimensions = [
        limits.max_compute_workgroup_size_x,
        limits.max_compute_workgroup_size_y,
        limits.max_compute_workgroup_size_z,
    ];
    if size
        .into_iter()
        .zip(dimensions)
        .any(|(dim, limit)| dim == 0 || dim > limit)
        || size.into_iter().map(u64::from).product::<u64>()
            > u64::from(limits.max_compute_invocations_per_workgroup)
    {
        return Err("Compute workgroup size exceeds device limits or uses specialization.".into());
    }
    if entries
        .iter()
        .any(|entry| entry.binding >= limits.max_bindings_per_bind_group)
    {
        return Err("Compute resources must be in group 0 within the device binding limit.".into());
    }
    let limits_per_stage = [
        limits.max_uniform_buffers_per_shader_stage,
        limits.max_storage_buffers_per_shader_stage,
        limits.max_storage_textures_per_shader_stage,
        limits.max_sampled_textures_per_shader_stage,
    ];
    if counts
        .into_iter()
        .zip(limits_per_stage)
        .any(|(count, limit)| count > limit)
        || workgroup_bytes > u64::from(limits.max_compute_workgroup_storage_size)
    {
        return Err("Compute shader exceeds device resource limits.".into());
    }
    Ok(())
}

fn compute_cache_key(device: &gpu::Device, entry_point: &str, source: &str) -> String {
    let _ = device;
    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    let backend_tag = b"metal-v1" as &[u8];
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    let backend_tag = if supports_dxil_compute(device) {
        b"dx12-sm60-v1" as &[u8]
    } else {
        b"dx12-sm51-v1" as &[u8]
    };
    #[cfg(any(feature = "vulkan", target_os = "linux"))]
    let backend_tag = b"vulkan-v2" as &[u8];
    cache_key(
        "compute-v1",
        &[backend_tag, entry_point.as_bytes(), source.as_bytes()],
    )
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
fn supports_dxil_compute(device: &gpu::Device) -> bool {
    use windows::Win32::Graphics::Direct3D12::{
        D3D_SHADER_MODEL_6_0, D3D12_FEATURE_DATA_SHADER_MODEL, D3D12_FEATURE_SHADER_MODEL,
    };
    let mut model = D3D12_FEATURE_DATA_SHADER_MODEL {
        HighestShaderModel: D3D_SHADER_MODEL_6_0,
    };
    unsafe {
        device.raw_device().CheckFeatureSupport(
            D3D12_FEATURE_SHADER_MODEL,
            (&raw mut model).cast(),
            size_of::<D3D12_FEATURE_DATA_SHADER_MODEL>() as u32,
        )
    }
    .is_ok()
        && model.HighestShaderModel.0 >= D3D_SHADER_MODEL_6_0.0
}

fn encode_compute_metadata(
    workgroup_bytes: u64,
    counts: [u32; 4],
    entries: &[wgt::BindGroupLayoutEntry],
) -> Vec<u8> {
    let mut out = Vec::with_capacity(28 + entries.len() * 14);
    out.extend_from_slice(&workgroup_bytes.to_le_bytes());
    for c in counts {
        out.extend_from_slice(&c.to_le_bytes());
    }
    out.extend_from_slice(&(entries.len() as u32).to_le_bytes());
    for entry in entries {
        out.extend_from_slice(&entry.binding.to_le_bytes());
        let (kind, sub, min_size) = match entry.ty {
            wgt::BindingType::Buffer {
                ty: wgt::BufferBindingType::Uniform,
                min_binding_size,
                ..
            } => (0u8, 0u8, min_binding_size.map_or(0, |s| s.get())),
            wgt::BindingType::Buffer {
                ty: wgt::BufferBindingType::Storage { read_only },
                min_binding_size,
                ..
            } => (
                if read_only { 1u8 } else { 2u8 },
                0u8,
                min_binding_size.map_or(0, |s| s.get()),
            ),
            wgt::BindingType::StorageTexture { format, .. } => {
                let code = match format {
                    wgt::TextureFormat::Rgba8Unorm => 0,
                    wgt::TextureFormat::Rgba16Float => 1,
                    wgt::TextureFormat::R32Float => 2,
                    wgt::TextureFormat::R32Uint => 3,
                    _ => 255,
                };
                (3u8, code, 0u64)
            }
            wgt::BindingType::Texture { sample_type, .. } => {
                let code = match sample_type {
                    wgt::TextureSampleType::Float { .. } => 0,
                    wgt::TextureSampleType::Uint => 1,
                    _ => 255,
                };
                (4u8, code, 0u64)
            }
            _ => (255u8, 0u8, 0u64),
        };
        out.push(kind);
        out.push(sub);
        out.extend_from_slice(&min_size.to_le_bytes());
    }
    out
}

fn decode_compute_metadata(
    meta: &[u8],
) -> Result<(u64, [u32; 4], Vec<wgt::BindGroupLayoutEntry>)> {
    if meta.len() < 28 {
        return Err("Corrupted compute cache metadata.".into());
    }
    let workgroup_bytes = u64::from_le_bytes(meta[0..8].try_into().unwrap());
    let counts = [
        u32::from_le_bytes(meta[8..12].try_into().unwrap()),
        u32::from_le_bytes(meta[12..16].try_into().unwrap()),
        u32::from_le_bytes(meta[16..20].try_into().unwrap()),
        u32::from_le_bytes(meta[20..24].try_into().unwrap()),
    ];
    let count = u32::from_le_bytes(meta[24..28].try_into().unwrap()) as usize;
    if meta.len() != 28 + count * 14 {
        return Err("Corrupted compute cache entries.".into());
    }
    let mut entries = Vec::with_capacity(count);
    for i in 0..count {
        let base = 28 + i * 14;
        let binding = u32::from_le_bytes(meta[base..base + 4].try_into().unwrap());
        let kind = meta[base + 4];
        let sub = meta[base + 5];
        let min_size = u64::from_le_bytes(meta[base + 6..base + 14].try_into().unwrap());
        let ty = match (kind, sub) {
            (0, _) => wgt::BindingType::Buffer {
                ty: wgt::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: wgt::BufferSize::new(min_size),
            },
            (1, _) | (2, _) => wgt::BindingType::Buffer {
                ty: wgt::BufferBindingType::Storage {
                    read_only: kind == 1,
                },
                has_dynamic_offset: false,
                min_binding_size: wgt::BufferSize::new(min_size),
            },
            (3, code) => {
                let format = match code {
                    0 => wgt::TextureFormat::Rgba8Unorm,
                    1 => wgt::TextureFormat::Rgba16Float,
                    2 => wgt::TextureFormat::R32Float,
                    3 => wgt::TextureFormat::R32Uint,
                    _ => return Err("Corrupted compute storage texture cache.".into()),
                };
                wgt::BindingType::StorageTexture {
                    access: wgt::StorageTextureAccess::WriteOnly,
                    format,
                    view_dimension: VIEW,
                }
            }
            (4, code) => {
                let sample_type = match code {
                    0 => wgt::TextureSampleType::Float { filterable: false },
                    1 => wgt::TextureSampleType::Uint,
                    _ => return Err("Corrupted compute texture cache.".into()),
                };
                wgt::BindingType::Texture {
                    sample_type,
                    view_dimension: VIEW,
                    multisampled: false,
                }
            }
            _ => return Err("Corrupted compute binding cache.".into()),
        };
        entries.push(wgt::BindGroupLayoutEntry {
            binding,
            visibility: wgt::ShaderStages::COMPUTE,
            ty,
            count: None,
        });
    }
    Ok((workgroup_bytes, counts, entries))
}

#[allow(clippy::too_many_arguments)]
fn compile_compute_cached(
    device: &Rc<gpu::Device>,
    module: &naga::Module,
    info: &naga::valid::ModuleInfo,
    entry_point: &str,
    workgroup_size: [u32; 3],
    workgroup_bytes: u64,
    counts: [u32; 4],
    entries: &[wgt::BindGroupLayoutEntry],
) -> Result<CachedShader> {
    let metadata = encode_compute_metadata(workgroup_bytes, counts, entries);
    let _ = (device, workgroup_size);

    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    {
        let (bytes, format, eps) = crate::shader_cache::compile_stage_to_msl_or_metallib(
            module,
            info,
            &[(ShaderStage::Compute, entry_point)],
            entries,
        )?;
        let (ep_name, wg) = eps.into_iter().next().unwrap();
        return Ok(CachedShader {
            format,
            vertex_entry: String::new(),
            fragment_entry: String::new(),
            compute_entry: ep_name,
            workgroup_size: wg,
            metadata,
            primary: Vec::new(),
            secondary: Vec::new(),
            compute: bytes,
        });
    }

    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    {
        let prefer_dxil = supports_dxil_compute(device);
        let mut blobs = crate::shader_cache::compile_stage_to_dx_bytecode(
            module,
            info,
            &[(ShaderStage::Compute, entry_point)],
            entries,
            prefer_dxil,
        )?;
        let _ = workgroup_size;
        return Ok(CachedShader {
            format: crate::shader_cache::BinaryFormat::DxBytecode,
            vertex_entry: String::new(),
            fragment_entry: String::new(),
            compute_entry: entry_point.into(),
            workgroup_size,
            metadata,
            primary: Vec::new(),
            secondary: Vec::new(),
            compute: blobs.pop().unwrap(),
        });
    }

    #[cfg(any(feature = "vulkan", target_os = "linux"))]
    {
        let mut blobs = crate::shader_cache::compile_stage_to_spirv(
            module,
            info,
            &[(ShaderStage::Compute, entry_point)],
            entries,
        )?;
        return Ok(CachedShader {
            format: crate::shader_cache::BinaryFormat::SpirV,
            vertex_entry: String::new(),
            fragment_entry: String::new(),
            compute_entry: entry_point.into(),
            workgroup_size,
            metadata,
            primary: Vec::new(),
            secondary: Vec::new(),
            compute: blobs.pop().unwrap(),
        });
    }
}

fn build_compute_from_cached(
    device: &Rc<gpu::Device>,
    limits: &wgt::Limits,
    cached: &CachedShader,
    cache: Option<&gpu::PipelineCache>,
) -> Result<Pipeline> {
    let (workgroup_bytes, counts, entries) = decode_compute_metadata(&cached.metadata)?;
    validate_compute_limits(
        limits,
        cached.workgroup_size,
        counts,
        workgroup_bytes,
        &entries,
    )?;
    let bindings = bind_layout(device, &entries)?;
    let layout = pipe_layout(
        device,
        &[Some(bindings.raw())],
        hal::PipelineLayoutFlags::empty(),
    )?;
    let shader = module_from_cached_compute(device, Some("compute"), cached)?;
    let compute = compute_pipeline_cached(
        device,
        shader.raw(),
        layout.raw(),
        cached.compute_entry.as_str(),
        cache,
    )?;
    Ok(Pipeline {
        compute,
        layout,
        bindings,
        entries,
    })
}
