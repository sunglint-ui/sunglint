use std::{borrow::Cow, cell::Cell, iter, num::NonZeroU64, ptr::NonNull, rc::Rc};

use wgpu_hal::{self as hal, CommandEncoder as _, Device as _};
use wgpu_types as wgt;

use crate::{node_api::Result, platform as gpu};

pub(crate) const SAMPLE: wgt::TextureUses = wgt::TextureUses::RESOURCE;
pub(crate) const COLOR: wgt::TextureUses = wgt::TextureUses::COLOR_TARGET;
pub(crate) const STORAGE: wgt::BufferUses = wgt::BufferUses::STORAGE_READ_ONLY;

pub(crate) struct Owned<T> {
    device: Rc<gpu::Device>,
    raw: Option<T>,
    destroy: unsafe fn(&gpu::RawDevice, T),
}

impl<T> Owned<T> {
    pub fn new(device: &Rc<gpu::Device>, raw: T, destroy: unsafe fn(&gpu::RawDevice, T)) -> Self {
        Self {
            device: device.clone(),
            raw: Some(raw),
            destroy,
        }
    }

    pub fn raw(&self) -> &T {
        self.raw.as_ref().unwrap()
    }
}

impl<T> Drop for Owned<T> {
    fn drop(&mut self) {
        unsafe { (self.destroy)(&self.device, self.raw.take().unwrap()) };
    }
}

pub(crate) struct Buffer {
    resource: Owned<gpu::Buffer>,
    size: u64,
    state: Cell<wgt::BufferUses>,
}

impl Buffer {
    pub fn new(device: &Rc<gpu::Device>, size: u64, usage: wgt::BufferUses) -> Result<Self> {
        let raw = unsafe {
            device.create_buffer(&hal::BufferDescriptor {
                label: None,
                size,
                usage,
                memory_flags: hal::MemoryFlags::PREFER_COHERENT,
            })?
        };
        let mut memory = device.memory.get();
        memory.buffer_bytes += size;
        memory.buffer_count += 1;
        device.memory.set(memory);
        Ok(Self {
            resource: Owned::new(device, raw, gpu::RawDevice::destroy_buffer),
            size,
            state: Cell::new(wgt::BufferUses::empty()),
        })
    }

    pub fn raw(&self) -> &gpu::Buffer {
        self.resource.raw()
    }
    pub fn size(&self) -> u64 {
        self.size
    }

    pub fn binding(&self, offset: u64, size: u64) -> hal::BufferBinding<'_, gpu::Buffer> {
        debug_assert!(size > 0 && offset + size <= self.size);
        hal::BufferBinding::new_unchecked(self.raw(), offset, NonZeroU64::new(size))
    }

    pub fn transition(&self, encoder: &mut gpu::Encoder, to: wgt::BufferUses) {
        let from = self.state.replace(to);
        if from == to
            && !to.intersects(wgt::BufferUses::STORAGE_READ_WRITE | wgt::BufferUses::COPY_DST)
        {
            return;
        }
        unsafe {
            encoder.transition_buffers(iter::once(hal::BufferBarrier {
                buffer: self.raw(),
                usage: hal::StateTransition { from, to },
            }));
        }
    }
}

impl Drop for Buffer {
    fn drop(&mut self) {
        let device = &self.resource.device;
        let mut memory = device.memory.get();
        memory.buffer_bytes -= self.size;
        memory.buffer_count -= 1;
        device.memory.set(memory);
    }
}

pub(crate) struct MappedBuffer {
    pub buffer: Buffer,
    ptr: NonNull<u8>,
    coherent: bool,
}

impl MappedBuffer {
    pub fn new(device: &Rc<gpu::Device>, size: u64, usage: wgt::BufferUses) -> Result<Self> {
        let buffer = Buffer::new(device, size, usage)?;
        let map = unsafe { device.map_buffer(buffer.raw(), 0..size)? };
        Ok(Self {
            buffer,
            ptr: map.ptr,
            coherent: map.is_coherent,
        })
    }

    pub fn write(&self, offset: u64, bytes: &[u8]) {
        let end = offset + bytes.len() as u64;
        assert!(end <= self.buffer.size());
        unsafe {
            std::ptr::copy_nonoverlapping(
                bytes.as_ptr(),
                self.ptr.as_ptr().add(offset as usize),
                bytes.len(),
            );
            if !self.coherent {
                self.buffer
                    .resource
                    .device
                    .flush_mapped_ranges(self.buffer.raw(), iter::once(offset..end));
            }
        }
    }

    pub fn write_rows(&self, offset: u64, pitch: u32, width: u32, height: u32, bytes: &[u8]) {
        let end = offset + u64::from(pitch) * u64::from(height);
        assert!(end <= self.buffer.size());
        for (row, pixels) in bytes.chunks_exact((width * 4) as usize).enumerate() {
            unsafe {
                std::ptr::copy_nonoverlapping(
                    pixels.as_ptr(),
                    self.ptr
                        .as_ptr()
                        .add(offset as usize + row * pitch as usize),
                    pixels.len(),
                );
            }
        }
        if !self.coherent {
            unsafe {
                self.buffer
                    .resource
                    .device
                    .flush_mapped_ranges(self.buffer.raw(), iter::once(offset..end))
            };
        }
    }

    pub fn read(&self) -> &[u8] {
        unsafe {
            if !self.coherent {
                self.buffer
                    .resource
                    .device
                    .invalidate_mapped_ranges(self.buffer.raw(), iter::once(0..self.buffer.size()));
            }
            std::slice::from_raw_parts(self.ptr.as_ptr(), self.buffer.size() as usize)
        }
    }
}

impl Drop for MappedBuffer {
    fn drop(&mut self) {
        unsafe { self.buffer.resource.device.unmap_buffer(self.buffer.raw()) };
    }
}

pub(crate) fn extent([width, height]: [u32; 2]) -> wgt::Extent3d {
    wgt::Extent3d {
        width,
        height,
        depth_or_array_layers: 1,
    }
}

pub(crate) fn image_range(
    mip: u32,
    mips: Option<u32>,
    layer: u32,
    layers: Option<u32>,
) -> wgt::ImageSubresourceRange {
    wgt::ImageSubresourceRange {
        aspect: wgt::TextureAspect::All,
        base_mip_level: mip,
        mip_level_count: mips,
        base_array_layer: layer,
        array_layer_count: layers,
    }
}

pub(crate) fn transition_texture(
    encoder: &mut gpu::Encoder,
    texture: &gpu::Texture,
    range: wgt::ImageSubresourceRange,
    from: wgt::TextureUses,
    to: wgt::TextureUses,
) {
    if from != to || to.intersects(wgt::TextureUses::STORAGE_WRITE_ONLY) {
        unsafe {
            encoder.transition_textures(iter::once(hal::TextureBarrier {
                texture,
                range,
                usage: hal::StateTransition { from, to },
            }))
        };
    }
}

#[derive(Clone, Copy)]
pub(crate) struct ImageSpec {
    pub size: [u32; 2],
    pub format: wgt::TextureFormat,
    pub layers: u32,
    pub mips: u32,
    pub samples: u32,
    pub usage: wgt::TextureUses,
}

pub(crate) struct Image {
    pub resource: Owned<gpu::Texture>,
    pub spec: ImageSpec,
    pub state: Cell<wgt::TextureUses>,
    bytes: u64,
}

impl Image {
    pub fn new(device: &Rc<gpu::Device>, spec: ImageSpec) -> Result<Self> {
        let block_bytes = spec
            .format
            .block_copy_size(None)
            .ok_or("Unsupported image format.")?;
        let level_texels = (0..spec.mips)
            .map(|mip| {
                u64::from((spec.size[0] >> mip).max(1)) * u64::from((spec.size[1] >> mip).max(1))
            })
            .sum::<u64>();
        let bytes = level_texels
            * u64::from(spec.layers)
            * u64::from(spec.samples)
            * u64::from(block_bytes);
        let raw = unsafe {
            device.create_texture(&hal::TextureDescriptor {
                label: None,
                size: wgt::Extent3d {
                    depth_or_array_layers: spec.layers,
                    ..extent(spec.size)
                },
                format: spec.format,
                dimension: wgt::TextureDimension::D2,
                mip_level_count: spec.mips,
                sample_count: spec.samples,
                usage: spec.usage,
                view_formats: vec![],
                memory_flags: hal::MemoryFlags::empty(),
            })?
        };
        let mut memory = device.memory.get();
        memory.texture_bytes += bytes;
        memory.texture_count += 1;
        device.memory.set(memory);
        Ok(Self {
            resource: Owned::new(device, raw, gpu::RawDevice::destroy_texture),
            spec,
            state: Cell::new(wgt::TextureUses::UNINITIALIZED),
            bytes,
        })
    }

    pub fn raw(&self) -> &gpu::Texture {
        self.resource.raw()
    }

    pub fn view(
        &self,
        dimension: wgt::TextureViewDimension,
        usage: wgt::TextureUses,
        range: wgt::ImageSubresourceRange,
    ) -> Result<Owned<gpu::View>> {
        view(
            &self.resource.device,
            self.raw(),
            self.spec.format,
            dimension,
            usage,
            range,
        )
    }

    pub fn transition(&self, encoder: &mut gpu::Encoder, to: wgt::TextureUses) -> wgt::TextureUses {
        let from = self.state.replace(to);
        transition_texture(encoder, self.raw(), Default::default(), from, to);
        from
    }
}

impl Drop for Image {
    fn drop(&mut self) {
        let device = &self.resource.device;
        let mut memory = device.memory.get();
        memory.texture_bytes -= self.bytes;
        memory.texture_count -= 1;
        device.memory.set(memory);
    }
}

pub(crate) fn view(
    device: &Rc<gpu::Device>,
    texture: &gpu::Texture,
    format: wgt::TextureFormat,
    dimension: wgt::TextureViewDimension,
    usage: wgt::TextureUses,
    range: wgt::ImageSubresourceRange,
) -> Result<Owned<gpu::View>> {
    let raw = unsafe {
        device.create_texture_view(
            texture,
            &hal::TextureViewDescriptor {
                label: None,
                format,
                dimension,
                usage,
                range,
            },
        )?
    };
    Ok(Owned::new(
        device,
        raw,
        gpu::RawDevice::destroy_texture_view,
    ))
}

pub(crate) fn copy_base(x: u32, y: u32, layer: u32, mip: u32) -> hal::TextureCopyBase {
    hal::TextureCopyBase {
        mip_level: mip,
        array_layer: layer,
        origin: wgt::Origin3d { x, y, z: 0 },
        aspect: hal::FormatAspects::COLOR,
    }
}

pub(crate) fn buffer_copy(
    size: [u32; 2],
    pitch: u32,
    offset: u64,
    base: hal::TextureCopyBase,
) -> hal::BufferTextureCopy {
    hal::BufferTextureCopy {
        buffer_layout: wgt::TexelCopyBufferLayout {
            offset,
            bytes_per_row: Some(pitch),
            rows_per_image: None,
        },
        texture_base: base,
        size: extent(size).into(),
    }
}

pub(crate) fn copy_image(
    encoder: &mut gpu::Encoder,
    source: &Image,
    target: &Image,
    src_base: hal::TextureCopyBase,
    dst_base: hal::TextureCopyBase,
    size: [u32; 2],
) {
    unsafe {
        encoder.copy_texture_to_texture(
            source.raw(),
            wgt::TextureUses::COPY_SRC,
            target.raw(),
            iter::once(hal::TextureCopy {
                src_base,
                dst_base,
                size: extent(size).into(),
            }),
        )
    };
}

pub(crate) fn buffer_entry(
    binding: u32,
    visibility: wgt::ShaderStages,
    ty: wgt::BufferBindingType,
) -> wgt::BindGroupLayoutEntry {
    wgt::BindGroupLayoutEntry {
        binding,
        visibility,
        count: None,
        ty: wgt::BindingType::Buffer {
            ty,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
    }
}

pub(crate) fn bind_layout(
    device: &Rc<gpu::Device>,
    entries: &[wgt::BindGroupLayoutEntry],
) -> Result<Owned<gpu::BindLayout>> {
    let raw = unsafe {
        device.create_bind_group_layout(&hal::BindGroupLayoutDescriptor {
            label: None,
            flags: hal::BindGroupLayoutFlags::empty(),
            entries,
        })?
    };
    Ok(Owned::new(
        device,
        raw,
        gpu::RawDevice::destroy_bind_group_layout,
    ))
}

pub(crate) fn pipe_layout(
    device: &Rc<gpu::Device>,
    groups: &[Option<&gpu::BindLayout>],
    flags: hal::PipelineLayoutFlags,
) -> Result<Owned<gpu::PipeLayout>> {
    pipe_layout_with_immediates(device, groups, flags, 0)
}

pub(crate) fn pipe_layout_with_immediates(
    device: &Rc<gpu::Device>,
    groups: &[Option<&gpu::BindLayout>],
    flags: hal::PipelineLayoutFlags,
    immediate_size: u32,
) -> Result<Owned<gpu::PipeLayout>> {
    let raw = unsafe {
        device.create_pipeline_layout(&hal::PipelineLayoutDescriptor {
            label: None,
            flags,
            bind_group_layouts: groups,
            immediate_size,
        })?
    };
    Ok(Owned::new(
        device,
        raw,
        gpu::RawDevice::destroy_pipeline_layout,
    ))
}

pub(crate) fn bind(
    device: &Rc<gpu::Device>,
    layout: &gpu::BindLayout,
    buffers: &[hal::BufferBinding<'_, gpu::Buffer>],
    textures: &[hal::TextureBinding<'_, gpu::View>],
    samplers: &[&gpu::Sampler],
    entries: &[hal::BindGroupEntry],
) -> Result<Owned<gpu::BindGroup>> {
    let raw = unsafe {
        device.create_bind_group(&hal::BindGroupDescriptor {
            label: None,
            layout,
            buffers,
            textures,
            samplers,
            entries,
            acceleration_structures: &[],
            external_textures: &[],
        })?
    };
    Ok(Owned::new(device, raw, gpu::RawDevice::destroy_bind_group))
}

pub(crate) fn binding(binding: u32, resource_index: u32) -> hal::BindGroupEntry {
    hal::BindGroupEntry {
        binding,
        resource_index,
        count: 1,
    }
}

pub(crate) fn bind_buffers(
    device: &Rc<gpu::Device>,
    layout: &gpu::BindLayout,
    groups: &[(u32, &Buffer, u64, u64)],
) -> Result<Owned<gpu::BindGroup>> {
    let mut buffers = Vec::with_capacity(groups.len());
    let mut entries = Vec::with_capacity(groups.len());
    for (i, &(slot, buffer, offset, size)) in groups.iter().enumerate() {
        buffers.push(buffer.binding(offset, size));
        entries.push(binding(slot, i as u32));
    }
    bind(device, layout, &buffers, &[], &[], &entries)
}

pub(crate) fn sampler(device: &Rc<gpu::Device>) -> Result<Owned<gpu::Sampler>> {
    let raw = unsafe {
        device.create_sampler(&hal::SamplerDescriptor {
            label: None,
            address_modes: [wgt::AddressMode::ClampToEdge; 3],
            mag_filter: wgt::FilterMode::Linear,
            min_filter: wgt::FilterMode::Linear,
            mipmap_filter: wgt::MipmapFilterMode::Linear,
            lod_clamp: 0.0..32.0,
            compare: None,
            anisotropy_clamp: 1,
            border_color: None,
        })?
    };
    Ok(Owned::new(device, raw, gpu::RawDevice::destroy_sampler))
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
#[allow(dead_code)]
pub(crate) fn wgsl(device: &Rc<gpu::Device>, source: &str) -> Result<Owned<gpu::Shader>> {
    let module = naga::front::wgsl::parse_str(source).map_err(|err| err.emit_to_string(source))?;
    let info = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::empty(),
    )
    .validate(&module)
    .map_err(|err| err.emit_to_string(source))?;
    shader(device, module, info)
}

#[allow(dead_code)]
pub(crate) fn shader(
    device: &Rc<gpu::Device>,
    module: naga::Module,
    info: naga::valid::ModuleInfo,
) -> Result<Owned<gpu::Shader>> {
    shader_input(
        device,
        None,
        hal::ShaderInput::Naga(hal::NagaShader {
            module: Cow::Owned(module),
            info,
            debug_source: None,
        }),
    )
}

pub(crate) fn shader_input(
    device: &Rc<gpu::Device>,
    label: Option<&str>,
    input: hal::ShaderInput<'_>,
) -> Result<Owned<gpu::Shader>> {
    let raw = unsafe {
        device.create_shader_module(
            &hal::ShaderModuleDescriptor {
                label,
                runtime_checks: wgt::ShaderRuntimeChecks::checked(),
            },
            input,
        )?
    };
    Ok(Owned::new(
        device,
        raw,
        gpu::RawDevice::destroy_shader_module,
    ))
}

pub(crate) fn stage<'a>(
    module: &'a gpu::Shader,
    entry_point: &'a str,
    constants: &'a naga::back::PipelineConstants,
) -> hal::ProgrammableStage<'a, gpu::Shader> {
    hal::ProgrammableStage {
        module,
        entry_point,
        constants,
        zero_initialize_workgroup_memory: true,
    }
}

pub(crate) struct RenderSpec<'a> {
    pub format: wgt::TextureFormat,
    pub topology: wgt::PrimitiveTopology,
    pub blend: bool,
    pub samples: u32,
    pub vertex_buffers: &'a [Option<hal::VertexBufferLayout<'a>>],
}

impl RenderSpec<'_> {
    pub fn quad(format: wgt::TextureFormat, blend: bool) -> Self {
        Self {
            format,
            blend,
            topology: wgt::PrimitiveTopology::TriangleList,
            samples: 1,
            vertex_buffers: &[],
        }
    }
}

#[allow(dead_code)]
pub(crate) fn render_pipeline(
    device: &Rc<gpu::Device>,
    module: &gpu::Shader,
    layout: &gpu::PipeLayout,
    spec: RenderSpec<'_>,
) -> Result<Owned<gpu::RenderPipeline>> {
    render_pipeline_stages_cached(device, layout, spec, [(module, "vs"), (module, "fs")], None)
}

#[allow(dead_code)]
pub(crate) fn render_pipeline_cached(
    device: &Rc<gpu::Device>,
    module: &gpu::Shader,
    layout: &gpu::PipeLayout,
    spec: RenderSpec<'_>,
    cache: Option<&gpu::PipelineCache>,
) -> Result<Owned<gpu::RenderPipeline>> {
    render_pipeline_stages_cached(device, layout, spec, [(module, "vs"), (module, "fs")], cache)
}

#[allow(dead_code)]
pub(crate) fn render_pipeline_stages(
    device: &Rc<gpu::Device>,
    layout: &gpu::PipeLayout,
    spec: RenderSpec<'_>,
    stages: [(&gpu::Shader, &str); 2],
) -> Result<Owned<gpu::RenderPipeline>> {
    render_pipeline_stages_cached(device, layout, spec, stages, None)
}

pub(crate) fn render_pipeline_stages_cached(
    device: &Rc<gpu::Device>,
    layout: &gpu::PipeLayout,
    spec: RenderSpec<'_>,
    [vertex, fragment]: [(&gpu::Shader, &str); 2],
    cache: Option<&gpu::PipelineCache>,
) -> Result<Owned<gpu::RenderPipeline>> {
    let constants = naga::back::PipelineConstants::default();
    let raw = unsafe {
        device.create_render_pipeline(&hal::RenderPipelineDescriptor {
            label: None,
            layout,
            vertex_processor: hal::VertexProcessor::Standard {
                vertex_stage: stage(vertex.0, vertex.1, &constants),
                vertex_buffers: spec.vertex_buffers,
            },
            fragment_stage: Some(stage(fragment.0, fragment.1, &constants)),
            primitive: wgt::PrimitiveState {
                topology: spec.topology,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgt::MultisampleState {
                count: spec.samples,
                ..Default::default()
            },
            multiview_mask: None,
            cache,
            color_targets: &[Some(wgt::ColorTargetState {
                format: spec.format,
                blend: spec
                    .blend
                    .then_some(wgt::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                write_mask: wgt::ColorWrites::ALL,
            })],
        })?
    };
    Ok(Owned::new(
        device,
        raw,
        gpu::RawDevice::destroy_render_pipeline,
    ))
}

#[allow(dead_code)]
pub(crate) fn compute_pipeline(
    device: &Rc<gpu::Device>,
    module: &gpu::Shader,
    layout: &gpu::PipeLayout,
    entry_point: &str,
) -> Result<Owned<gpu::ComputePipeline>> {
    compute_pipeline_cached(device, module, layout, entry_point, None)
}

pub(crate) fn compute_pipeline_cached(
    device: &Rc<gpu::Device>,
    module: &gpu::Shader,
    layout: &gpu::PipeLayout,
    entry_point: &str,
    cache: Option<&gpu::PipelineCache>,
) -> Result<Owned<gpu::ComputePipeline>> {
    let constants = naga::back::PipelineConstants::default();
    let raw = unsafe {
        device.create_compute_pipeline(&hal::ComputePipelineDescriptor {
            label: None,
            layout,
            stage: stage(module, entry_point, &constants),
            cache,
        })?
    };
    Ok(Owned::new(
        device,
        raw,
        gpu::RawDevice::destroy_compute_pipeline,
    ))
}

pub(crate) fn begin_pass(
    encoder: &mut gpu::Encoder,
    target: &gpu::View,
    size: [u32; 2],
    samples: u32,
    clear: Option<wgt::Color>,
    resolve: Option<&gpu::View>,
) -> Result<()> {
    let color = hal::ColorAttachment {
        target: hal::Attachment {
            view: target,
            usage: COLOR,
        },
        depth_slice: None,
        resolve_target: resolve.map(|view| hal::Attachment { view, usage: COLOR }),
        ops: if clear.is_some() {
            hal::AttachmentOps::LOAD_CLEAR
        } else {
            hal::AttachmentOps::LOAD
        } | if resolve.is_some() {
            hal::AttachmentOps::STORE_DISCARD
        } else {
            hal::AttachmentOps::STORE
        },
        clear_value: clear.unwrap_or(wgt::Color::TRANSPARENT),
    };
    unsafe {
        encoder.begin_render_pass(&hal::RenderPassDescriptor {
            label: None,
            extent: extent(size),
            sample_count: samples,
            color_attachments: &[Some(color)],
            depth_stencil_attachment: None,
            multiview_mask: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        })?
    };
    Ok(())
}

pub(crate) fn scissor(encoder: &mut gpu::Encoder, [x, y, w, h]: [u32; 4]) {
    unsafe { encoder.set_scissor_rect(&hal::Rect { x, y, w, h }) };
}
