use std::{collections::HashMap, rc::Rc, time::Instant};

use wgpu_hal::{self as hal, CommandEncoder as _};
use wgpu_types as wgt;

use crate::{
    custom_pass_shader::validate_custom_pass,
    draw_stream::{CUSTOM_PASS, CustomPassDraw, PassArea},
    frame::Frame,
    node_api::Result,
    packet::intersect,
    platform as gpu,
    resources::{
        Buffer, Owned, RenderSpec, bind_buffers, bind_layout, buffer_entry, compute_pipeline_cached,
        pipe_layout, render_pipeline_stages_cached, scissor,
    },
    shader_cache::{
        BinaryFormat, CachedShader, PipelineCacheStore, cache_key, invalidate_cached_shader,
        load_cached_shader, module_from_cached_compute, module_from_cached_graphics,
        save_cached_shader,
    },
    storage::{StorageBuffers, allocate_id},
};

struct Stage {
    layout: Owned<gpu::PipeLayout>,
    bindings: Owned<gpu::BindLayout>,
    entries: Vec<wgt::BindGroupLayoutEntry>,
    mask: u8,
}

impl Stage {
    fn new(device: &Rc<gpu::Device>, mask: u8, visibility: wgt::ShaderStages) -> Result<Self> {
        let entries: Vec<_> = (0..5)
            .filter(|&slot| mask & (1 << slot) != 0)
            .map(|slot| {
                let ty = if slot <= 1 {
                    wgt::BufferBindingType::Uniform
                } else {
                    wgt::BufferBindingType::Storage {
                        read_only: slot != 4,
                    }
                };
                buffer_entry(slot, visibility, ty)
            })
            .collect();
        let bindings = bind_layout(device, &entries)?;
        let layout = pipe_layout(
            device,
            &[Some(bindings.raw())],
            hal::PipelineLayoutFlags::empty(),
        )?;
        Ok(Self {
            layout,
            bindings,
            entries,
            mask,
        })
    }
}

struct Pipeline {
    render: Owned<gpu::RenderPipeline>,
    graphics: Stage,
    compute: Option<(Owned<gpu::ComputePipeline>, Stage)>,
    minimum_sizes: [u64; 5],
}

#[derive(Clone, Copy)]
struct Instance {
    vertex_count: u32,
    instance_count: u32,
    buffers: [u32; 4],
    workgroups: [u32; 3],
    params: [u32; 2],
    compute_on_update: bool,
    compute_pending: bool,
}

pub(crate) struct Custom {
    pipelines: HashMap<u32, Rc<Pipeline>>,
    instances: HashMap<u32, Instance>,
    next_instance: u32,
    started: Instant,
    max_workgroups: u32,
    max_uniform_binding: u64,
    max_storage_binding: u64,
}

impl Custom {
    pub fn new(graphics: &gpu::Graphics) -> Self {
        Self {
            pipelines: HashMap::new(),
            instances: HashMap::new(),
            next_instance: 1,
            started: Instant::now(),
            max_workgroups: graphics.workgroup_limit,
            max_uniform_binding: graphics.limits.max_uniform_buffer_binding_size,
            max_storage_binding: graphics.limits.max_storage_buffer_binding_size,
        }
    }

    pub fn register(
        &mut self,
        device: &Rc<gpu::Device>,
        format: wgt::TextureFormat,
        id: u32,
        source: &str,
        topology_code: u32,
        pipeline_cache: &mut PipelineCacheStore,
    ) -> Result<()> {
        let topology = match topology_code {
            0 => wgt::PrimitiveTopology::TriangleList,
            1 => wgt::PrimitiveTopology::TriangleStrip,
            2 => wgt::PrimitiveTopology::LineList,
            3 => wgt::PrimitiveTopology::LineStrip,
            4 => wgt::PrimitiveTopology::PointList,
            _ => return Err("Invalid custom pass topology.".into()),
        };

        let key = custom_cache_key(device, topology_code, source);
        if let Some(cached) = load_cached_shader(&key)
            && let Ok(pipeline) = build_custom_pipeline_from_cached(
                device,
                format,
                topology,
                &cached,
                Some(pipeline_cache.raw()),
            )
        {
            pipeline_cache.flush();
            self.pipelines.insert(id, Rc::new(pipeline));
            return Ok(());
        }
        invalidate_cached_shader(&key);

        let validated = validate_custom_pass(source)?;
        let graphics = Stage::new(
            device,
            validated.graphics_bindings,
            wgt::ShaderStages::VERTEX_FRAGMENT,
        )?;
        let mut layouter = naga::proc::Layouter::default();
        layouter.update(validated.module.to_ctx())?;
        let mut minimum_sizes = [0u64; 5];
        for (_, global) in validated.module.global_variables.iter() {
            if let Some(binding) = global.binding {
                minimum_sizes[binding.binding as usize] = u64::from(layouter[global.ty].size);
            }
        }
        if minimum_sizes[0] > 32 {
            return Err("Custom pass viewport exceeds 32 bytes.".into());
        }
        let compute_stage = if validated.has_compute {
            Some(Stage::new(
                device,
                validated.compute_bindings,
                wgt::ShaderStages::COMPUTE,
            )?)
        } else {
            None
        };
        let compiled = compile_custom_pass_cached(
            device,
            &validated.module,
            &validated.info,
            validated.graphics_bindings,
            validated.compute_bindings,
            &graphics.entries,
            compute_stage.as_ref().map(|stage| stage.entries.as_slice()),
            minimum_sizes,
        )?;
        save_cached_shader(&key, &compiled);
        let pipeline = build_custom_pipeline_from_cached(
            device,
            format,
            topology,
            &compiled,
            Some(pipeline_cache.raw()),
        )?;
        pipeline_cache.flush();
        self.pipelines.insert(id, Rc::new(pipeline));
        Ok(())
    }

    pub fn create_instance(&mut self, config: &[u32]) -> Result<u32> {
        let spec = self.config(config)?;
        let id = allocate_id(&mut self.next_instance)?;
        self.instances.insert(id, spec);
        Ok(id)
    }

    pub fn update_instance(&mut self, id: u32, config: &[u32]) -> Result<()> {
        let instance = self.config(config)?;
        let current = self
            .instances
            .get_mut(&id)
            .ok_or("Unknown custom pass instance.")?;
        *current = instance;
        Ok(())
    }

    pub fn release_instance(&mut self, id: u32) {
        self.instances.remove(&id);
    }

    fn config(&self, config: &[u32]) -> Result<Instance> {
        let &[
            vertex_count,
            instance_count,
            u,
            a,
            b,
            rw,
            wx,
            wy,
            wz,
            p0,
            p1,
            ref optional @ ..,
        ] = config
        else {
            return Err("Invalid custom pass configuration.".into());
        };
        let workgroups = [wx, wy, wz];
        if optional.len() > 1
            || workgroups
                .into_iter()
                .any(|count| count > self.max_workgroups)
        {
            return Err("Invalid custom pass configuration.".into());
        }
        Ok(Instance {
            vertex_count,
            instance_count: instance_count.max(1),
            buffers: [u, a, b, rw],
            workgroups,
            params: [p0, p1],
            compute_on_update: optional.first().is_some_and(|flags| flags & 1 != 0),
            compute_pending: true,
        })
    }

    pub fn active_compute_bounds(&self, draws: &[[u32; 8]]) -> Vec<[u32; 4]> {
        let mut bounds = Vec::new();
        if self.pipelines.is_empty() || self.instances.is_empty() {
            return bounds;
        }
        for (index, entry) in draws.iter().enumerate() {
            if entry[0] != CUSTOM_PASS || entry[1] != 0 {
                continue;
            }
            let draw = CustomPassDraw::markers(entry, &draws[index + 1]);
            let (Some(pipeline), Some(instance)) = (
                self.pipelines.get(&draw.pass_kind),
                self.instances.get(&draw.resource_id),
            ) else {
                continue;
            };
            if draw.has_compute
                && (!instance.compute_on_update || instance.compute_pending)
                && instance.workgroups.into_iter().all(|count| count != 0)
                && pipeline.compute.is_some()
            {
                // `draw.scissor` is already intersected with `draw.bounds` and validated against the surface;
                // `draw.bounds` may carry wrapped negative origins when scrolled past the left/top edge.
                bounds.push(draw.scissor);
            }
        }
        bounds
    }

    pub fn before_render(
        &mut self,
        device: &Rc<gpu::Device>,
        frame: &mut Frame,
        draws: &[[u32; 8]],
        scale: f32,
        storage: &StorageBuffers,
    ) -> Result<Vec<u32>> {
        let mut dispatched = Vec::new();
        if self.pipelines.is_empty() || self.instances.is_empty() {
            return Ok(dispatched);
        }
        let mut graphics_uses = HashMap::new();
        for (index, entry) in draws.iter().enumerate() {
            if entry[0] != CUSTOM_PASS || entry[1] != 0 {
                continue;
            }
            let draw = CustomPassDraw::markers(entry, &draws[index + 1]);
            let (Some(pipeline), Some(instance)) = (
                self.pipelines.get(&draw.pass_kind),
                self.instances.get(&draw.resource_id),
            ) else {
                continue;
            };

            if draw.has_compute
                && (!instance.compute_on_update || instance.compute_pending)
                && instance.workgroups.into_iter().all(|count| count != 0)
                && !dispatched.contains(&draw.resource_id)
                && let Some((compute, stage)) = &pipeline.compute
                && let Some(resources) = self.buffers(storage, stage, pipeline, instance)
            {
                for (slot, buffer) in &resources {
                    buffer.transition(&mut frame.encoder, usage(*slot));
                }
                let viewport = self.viewport(draw, [0.0, 0.0], scale, instance.params);
                let binding = create_binding(device, frame, stage, &resources, &viewport)?;
                unsafe {
                    frame
                        .encoder
                        .begin_compute_pass(&hal::ComputePassDescriptor {
                            label: None,
                            timestamp_writes: None,
                        });
                    frame.encoder.set_compute_pipeline(compute.raw());
                    frame
                        .encoder
                        .set_bind_group(stage.layout.raw(), 0, binding.raw(), &[]);
                    frame.encoder.dispatch_workgroups(instance.workgroups);
                    frame.encoder.end_compute_pass();
                }
                frame.retain(pipeline);
                dispatched.push(draw.resource_id);
            }
            if let Some(resources) = self.buffers(storage, &pipeline.graphics, pipeline, instance)
            {
                for (slot, buffer) in resources {
                    let key = Rc::as_ptr(buffer);
                    let usage = usage(slot);
                    let (state, _) = graphics_uses
                        .entry(key)
                        .or_insert((wgt::BufferUses::empty(), buffer));
                    *state |= usage;
                }
            }
        }
        for (state, buffer) in graphics_uses.into_values() {
            let write = wgt::BufferUses::STORAGE_READ_WRITE;
            if state.intersects(write) && state != write {
                return Err("A custom pass buffer cannot have conflicting graphics usages in the same frame.".into());
            }
            buffer.transition(&mut frame.encoder, state);
        }
        Ok(dispatched)
    }

    pub fn submitted(&mut self, dispatched: &[u32]) {
        for id in dispatched {
            if let Some(instance) = self.instances.get_mut(id) {
                instance.compute_pending = false;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw(
        &self,
        device: &Rc<gpu::Device>,
        frame: &mut Frame,
        area: PassArea,
        scale: f32,
        draw: CustomPassDraw,
        dirty: &[[u32; 4]],
        storage: &StorageBuffers,
    ) -> Result<bool> {
        let (Some(pipeline), Some(instance)) = (
            self.pipelines.get(&draw.pass_kind),
            self.instances.get(&draw.resource_id),
        ) else {
            return Ok(false);
        };
        if instance.vertex_count == 0 || draw.bounds.width == 0 || draw.bounds.height == 0 {
            return Ok(false);
        }
        let Some(rect) = area.scissor(draw.scissor) else {
            return Ok(false);
        };
        let mut clips = dirty.iter().filter_map(|&r| intersect(rect, r)).peekable();
        if clips.peek().is_none() {
            return Ok(false);
        }
        let Some(resources) = self.buffers(storage, &pipeline.graphics, pipeline, instance) else {
            return Ok(false);
        };
        let origin = [
            draw.bounds.x as f32 - area.x as f32,
            draw.bounds.y as f32 - area.y as f32,
        ];
        let viewport = self.viewport(draw, origin, scale, instance.params);
        let bind = create_binding(device, frame, &pipeline.graphics, &resources, &viewport)?;
        unsafe {
            frame.encoder.set_viewport(
                &hal::Rect {
                    x: origin[0],
                    y: origin[1],
                    w: draw.bounds.width as f32,
                    h: draw.bounds.height as f32,
                },
                0.0..1.0,
            );
            frame.encoder.set_render_pipeline(pipeline.render.raw());
            frame
                .encoder
                .set_bind_group(pipeline.graphics.layout.raw(), 0, bind.raw(), &[]);
            for clip in clips {
                scissor(&mut frame.encoder, clip);
                frame
                    .encoder
                    .draw(0, instance.vertex_count, 0, instance.instance_count);
            }
        }
        frame.retain(pipeline);
        Ok(true)
    }

    fn buffers<'a>(
        &self,
        storage: &'a StorageBuffers,
        stage: &Stage,
        pipeline: &Pipeline,
        instance: &Instance,
    ) -> Option<Vec<(u32, &'a Rc<Buffer>)>> {
        let mut selected = Vec::new();
        for slot in 1..5 {
            if stage.mask & (1 << slot) == 0 {
                continue;
            }
            let buffer = storage.get(instance.buffers[slot - 1])?;
            let max_size = if slot == 1 {
                self.max_uniform_binding
            } else {
                self.max_storage_binding
            };
            if buffer.size() < pipeline.minimum_sizes[slot]
                || buffer.size() > max_size
                || selected.iter().any(|&(other, previous)| {
                    Rc::ptr_eq(previous, buffer) && (slot == 4 || other == 4)
                })
            {
                return None;
            }
            selected.push((slot as u32, buffer));
        }
        Some(selected)
    }

    fn viewport(
        &self,
        draw: CustomPassDraw,
        origin: [f32; 2],
        scale: f32,
        params: [u32; 2],
    ) -> [f32; 8] {
        [
            origin[0],
            origin[1],
            draw.bounds.width as f32,
            draw.bounds.height as f32,
            scale,
            self.started.elapsed().as_secs_f32(),
            f32::from_bits(params[0]),
            f32::from_bits(params[1]),
        ]
    }
}

fn usage(slot: u32) -> wgt::BufferUses {
    match slot {
        1 => wgt::BufferUses::UNIFORM,
        4 => wgt::BufferUses::STORAGE_READ_WRITE,
        _ => wgt::BufferUses::STORAGE_READ_ONLY,
    }
}

fn create_binding(
    device: &Rc<gpu::Device>,
    frame: &mut Frame,
    stage: &Stage,
    resources: &[(u32, &Rc<Buffer>)],
    viewport: &[f32; 8],
) -> Result<Rc<Owned<gpu::BindGroup>>> {
    let (constant, offset) = frame.uniform(bytemuck::cast_slice(viewport))?;
    let mut buffers = Vec::with_capacity(resources.len() + 1);
    if stage.mask & 1 != 0 {
        buffers.push((0, &constant.buffer, offset, 32));
    }
    for &(index, buffer) in resources {
        frame.retain(buffer);
        buffers.push((index, buffer.as_ref(), 0, buffer.size()));
    }
    let bind = bind_buffers(device, stage.bindings.raw(), &buffers)?;
    Ok(frame.temporary(bind))
}

fn custom_cache_key(device: &Rc<gpu::Device>, topology: u32, source: &str) -> String {
    let _ = device;
    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    let backend_tag = b"metal-v1" as &[u8];
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    let backend_tag = if supports_dxil_device(device) {
        b"dx12-sm60-v1" as &[u8]
    } else {
        b"dx12-sm51-v1" as &[u8]
    };
    #[cfg(any(feature = "vulkan", target_os = "linux"))]
    let backend_tag = b"vulkan-v2" as &[u8];
    cache_key(
        "custom-v1",
        &[backend_tag, &topology.to_le_bytes(), source.as_bytes()],
    )
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
fn supports_dxil_device(device: &gpu::Device) -> bool {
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

fn encode_custom_metadata(
    graphics_bindings: u8,
    compute_bindings: u8,
    has_compute: bool,
    minimum_sizes: [u64; 5],
) -> Vec<u8> {
    let mut out = Vec::with_capacity(43);
    out.push(graphics_bindings);
    out.push(compute_bindings);
    out.push(u8::from(has_compute));
    for size in minimum_sizes {
        out.extend_from_slice(&size.to_le_bytes());
    }
    out
}

fn decode_custom_metadata(meta: &[u8]) -> Result<(u8, u8, bool, [u64; 5])> {
    if meta.len() != 43 {
        return Err("Corrupted custom pass cache metadata.".into());
    }
    let graphics_bindings = meta[0];
    let compute_bindings = meta[1];
    let has_compute = meta[2] != 0;
    let mut minimum_sizes = [0u64; 5];
    for (i, slot) in minimum_sizes.iter_mut().enumerate() {
        let start = 3 + i * 8;
        *slot = u64::from_le_bytes(meta[start..start + 8].try_into().unwrap());
    }
    Ok((graphics_bindings, compute_bindings, has_compute, minimum_sizes))
}

#[allow(clippy::too_many_arguments)]
fn compile_custom_pass_cached(
    device: &Rc<gpu::Device>,
    module: &naga::Module,
    info: &naga::valid::ModuleInfo,
    graphics_bindings: u8,
    compute_bindings: u8,
    graphics_entries: &[wgt::BindGroupLayoutEntry],
    compute_entries: Option<&[wgt::BindGroupLayoutEntry]>,
    minimum_sizes: [u64; 5],
) -> Result<CachedShader> {
    let has_compute = compute_entries.is_some();
    let metadata = encode_custom_metadata(
        graphics_bindings,
        compute_bindings,
        has_compute,
        minimum_sizes,
    );
    let _ = device;

    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    {
        let (gfx_bytes, gfx_fmt, gfx_eps) = crate::shader_cache::compile_stage_to_msl_or_metallib(
            module,
            info,
            &[(naga::ShaderStage::Vertex, "vs"), (naga::ShaderStage::Fragment, "fs")],
            graphics_entries,
        )?;
        let (compute_bytes, compute_entry, wg_size) = if let Some(c_entries) = compute_entries {
            let (bytes, fmt, eps) = crate::shader_cache::compile_stage_to_msl_or_metallib(
                module,
                info,
                &[(naga::ShaderStage::Compute, "cs")],
                c_entries,
            )?;
            if fmt != gfx_fmt {
                // Keep unified format within one CachedShader record.
                return Err("Mismatched Metal binary format between custom pass stages.".into());
            }
            let (ep_name, wg) = eps.into_iter().next().unwrap();
            (bytes, ep_name, wg)
        } else {
            (Vec::new(), String::new(), [0, 0, 0])
        };
        return Ok(CachedShader {
            format: gfx_fmt,
            vertex_entry: gfx_eps[0].0.clone(),
            fragment_entry: gfx_eps[1].0.clone(),
            compute_entry,
            workgroup_size: wg_size,
            metadata,
            primary: gfx_bytes,
            secondary: Vec::new(),
            compute: compute_bytes,
        });
    }

    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    {
        let prefer_dxil = supports_dxil_device(device);
        let mut gfx = crate::shader_cache::compile_stage_to_dx_bytecode(
            module,
            info,
            &[(naga::ShaderStage::Vertex, "vs"), (naga::ShaderStage::Fragment, "fs")],
            graphics_entries,
            prefer_dxil,
        )?;
        let fs = gfx.pop().unwrap();
        let vs = gfx.pop().unwrap();
        let compute = if let Some(c_entries) = compute_entries {
            let mut cs = crate::shader_cache::compile_stage_to_dx_bytecode(
                module,
                info,
                &[(naga::ShaderStage::Compute, "cs")],
                c_entries,
                prefer_dxil,
            )?;
            cs.pop().unwrap()
        } else {
            Vec::new()
        };
        return Ok(CachedShader {
            format: BinaryFormat::DxBytecode,
            vertex_entry: "vs".into(),
            fragment_entry: "fs".into(),
            compute_entry: if has_compute { "cs".into() } else { String::new() },
            workgroup_size: [0, 0, 0],
            metadata,
            primary: vs,
            secondary: fs,
            compute,
        });
    }

    #[cfg(any(feature = "vulkan", target_os = "linux"))]
    {
        let mut gfx = crate::shader_cache::compile_stage_to_spirv(
            module,
            info,
            &[(naga::ShaderStage::Vertex, "vs"), (naga::ShaderStage::Fragment, "fs")],
            graphics_entries,
        )?;
        let fs = gfx.pop().unwrap();
        let vs = gfx.pop().unwrap();
        let compute = if let Some(c_entries) = compute_entries {
            let mut cs = crate::shader_cache::compile_stage_to_spirv(
                module,
                info,
                &[(naga::ShaderStage::Compute, "cs")],
                c_entries,
            )?;
            cs.pop().unwrap()
        } else {
            Vec::new()
        };
        return Ok(CachedShader {
            format: BinaryFormat::SpirV,
            vertex_entry: "vs".into(),
            fragment_entry: "fs".into(),
            compute_entry: if has_compute { "cs".into() } else { String::new() },
            workgroup_size: [0, 0, 0],
            metadata,
            primary: vs,
            secondary: fs,
            compute,
        });
    }
}

fn build_custom_pipeline_from_cached(
    device: &Rc<gpu::Device>,
    format: wgt::TextureFormat,
    topology: wgt::PrimitiveTopology,
    cached: &CachedShader,
    cache: Option<&gpu::PipelineCache>,
) -> Result<Pipeline> {
    let (graphics_bindings, compute_bindings, has_compute, minimum_sizes) =
        decode_custom_metadata(&cached.metadata)?;
    if minimum_sizes[0] > 32 {
        return Err("Custom pass viewport exceeds 32 bytes.".into());
    }
    let graphics = Stage::new(device, graphics_bindings, wgt::ShaderStages::VERTEX_FRAGMENT)?;
    let (primary, secondary) = module_from_cached_graphics(device, Some("custom_pass"), cached)?;
    let vs_name = if cached.format == BinaryFormat::DxBytecode
        || cached.format == BinaryFormat::SpirV
    {
        "vs"
    } else {
        cached.vertex_entry.as_str()
    };
    let fs_name = if cached.format == BinaryFormat::DxBytecode
        || cached.format == BinaryFormat::SpirV
    {
        "fs"
    } else {
        cached.fragment_entry.as_str()
    };
    let second = secondary.as_ref().unwrap_or(&primary);
    let render = render_pipeline_stages_cached(
        device,
        graphics.layout.raw(),
        RenderSpec {
            topology,
            ..RenderSpec::quad(format, true)
        },
        [(primary.raw(), vs_name), (second.raw(), fs_name)],
        cache,
    )?;
    let compute = if has_compute {
        let stage = Stage::new(device, compute_bindings, wgt::ShaderStages::COMPUTE)?;
        let cs_module = module_from_cached_compute(device, Some("custom_pass_cs"), cached)?;
        let cs_name = if cached.format == BinaryFormat::DxBytecode
            || cached.format == BinaryFormat::SpirV
        {
            "cs"
        } else {
            cached.compute_entry.as_str()
        };
        Some((
            compute_pipeline_cached(device, cs_module.raw(), stage.layout.raw(), cs_name, cache)?,
            stage,
        ))
    } else {
        None
    };
    Ok(Pipeline {
        render,
        graphics,
        compute,
        minimum_sizes,
    })
}
