use std::{collections::HashMap, rc::Rc};

use wgpu_hal::{self as hal, CommandEncoder as _};
use wgpu_types as wgt;

use crate::{
    frame::Frame,
    node_api::Result,
    platform as gpu,
    resources::{
        Buffer, MappedBuffer, Owned, RenderSpec, SAMPLE, bind, bind_buffers, bind_layout, binding,
        pipe_layout_with_immediates, sampler,
    },
    shader_cache::{
        PackShaderStage, PipelineCacheStore, parse_shader_pack, resolve_file_or_url_path,
    },
    shader_layout::{Bindings, MESH_ATTRIBUTES, ShaderLayout},
    static_shaders::{StaticShader, StaticShaders},
};

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
include!(concat!(env!("SUNGLINT_HAL_SHADERS"), "/metal/shaders.rs"));
#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
include!(concat!(env!("SUNGLINT_HAL_SHADERS"), "/dx12/shaders.rs"));
#[cfg(any(feature = "vulkan", target_os = "linux"))]
include!(concat!(env!("SUNGLINT_HAL_SHADERS"), "/vulkan/shaders.rs"));

pub(crate) use crate::shader_layout::MESH_VERTEX_FLOATS as VERTEX_FLOATS;
pub(crate) const INDEX_COUNT: u32 = 6;

pub(crate) struct Program {
    pub render: Owned<gpu::RenderPipeline>,
    pub layout: Owned<gpu::PipeLayout>,
}

impl Program {
    fn new(
        device: &Rc<gpu::Device>,
        shaders: &StaticShaders<'_>,
        shader: StaticShader,
        groups: &[Option<&gpu::BindLayout>],
        spec: RenderSpec<'_>,
        cache: Option<&gpu::PipelineCache>,
    ) -> Result<Self> {
        // Batches index the order table using WGSL instance_index. D3D12 needs
        // the draw's first instance in shader constants for nonzero batch starts.
        let immediate_size = if cfg!(all(target_os = "macos", not(feature = "vulkan")))
            && shader.layout.has_tables()
        {
            size_of::<[u32; 5]>() as u32
        } else {
            0
        };
        let layout = pipe_layout_with_immediates(
            device,
            groups,
            hal::PipelineLayoutFlags::FIRST_VERTEX_INSTANCE,
            immediate_size,
        )?;
        let render = shaders.pipeline(shader, layout.raw(), spec, cache)?;
        Ok(Self { render, layout })
    }

    pub fn use_pipeline(&self, encoder: &mut gpu::Encoder) {
        unsafe { encoder.set_render_pipeline(self.render.raw()) };
    }

    pub fn bind(&self, encoder: &mut gpu::Encoder, index: u32, bind: &gpu::BindGroup) {
        unsafe { encoder.set_bind_group(self.layout.raw(), index, bind, &[]) };
    }

    pub fn bind_tables(
        &self,
        encoder: &mut gpu::Encoder,
        group: &gpu::BindGroup,
        tables: &[Rc<Buffer>; 5],
    ) {
        self.bind(encoder, 0, group);
        if cfg!(all(target_os = "macos", not(feature = "vulkan"))) {
            // Precompiled Metal shaders use these byte lengths for storage bounds checks.
            let lengths = tables
                .each_ref()
                .map(|table| u32::try_from(table.size()).unwrap_or(u32::MAX));
            unsafe { encoder.set_immediates(self.layout.raw(), 0, &lengths) };
        }
    }
}

pub(crate) struct Programs {
    pub format: wgt::TextureFormat,
    pub pipeline_cache: PipelineCacheStore,
    pub paint: HashMap<u32, Owned<gpu::RenderPipeline>>,
    pub backdrops: HashMap<u32, Owned<gpu::RenderPipeline>>,
    pub quad: Program,
    pub clear: Program,
    pub composite: Program,
    pub horizontal: Program,
    pub backdrop: Program,
    pub blit: Program,
    pub mip: Program,
    pub mesh: Program,
    pub table_layout: Owned<gpu::BindLayout>,
    pub uniform_layout: Owned<gpu::BindLayout>,
    pub array_layout: Owned<gpu::BindLayout>,
    pub image_layout: Owned<gpu::BindLayout>,
    pub backdrop_layout: Owned<gpu::BindLayout>,
    sampler: Owned<gpu::Sampler>,
    index: MappedBuffer,
}

impl Programs {
    pub fn new(
        device: &Rc<gpu::Device>,
        info: &wgt::AdapterInfo,
        format: wgt::TextureFormat,
        samples: u32,
    ) -> Result<Self> {
        let pipeline_cache = PipelineCacheStore::open(device, info)?;
        let table_layout = bind_layout(device, Bindings::Tables.entries())?;
        let uniform_layout = bind_layout(device, Bindings::Uniform.entries())?;
        let array_layout = bind_layout(device, Bindings::Array.entries())?;
        let image_layout = bind_layout(device, Bindings::Image.entries())?;
        let backdrop_layout = bind_layout(device, Bindings::Backdrop.entries())?;
        let shaders = StaticShaders::new(device);
        let cache = pipeline_cache.raw();
        let make = |shader: StaticShader, spec| {
            let groups: Vec<_> = shader
                .layout
                .groups()
                .iter()
                .map(|group| {
                    Some(match group {
                        Bindings::Uniform => uniform_layout.raw(),
                        Bindings::Tables => table_layout.raw(),
                        Bindings::Array => array_layout.raw(),
                        Bindings::Image => image_layout.raw(),
                        Bindings::Backdrop => backdrop_layout.raw(),
                    })
                })
                .collect();
            Program::new(device, &shaders, shader, &groups, spec, Some(cache))
        };
        let quad = make(QUAD, RenderSpec::quad(format, true))?;
        let mut paint = HashMap::new();
        for &(id, shader) in PAINTS {
            paint.insert(
                id,
                shaders.pipeline(
                    shader,
                    quad.layout.raw(),
                    RenderSpec::quad(format, true),
                    Some(cache),
                )?,
            );
        }
        let vertex_buffers = [Some(hal::VertexBufferLayout {
            array_stride: (VERTEX_FLOATS * size_of::<f32>()) as u64,
            step_mode: wgt::VertexStepMode::Vertex,
            attributes: &MESH_ATTRIBUTES,
        })];
        let index = MappedBuffer::new(
            device,
            12,
            wgt::BufferUses::INDEX | wgt::BufferUses::MAP_WRITE,
        )?;
        index.write(0, bytemuck::cast_slice(&[0u16, 1, 2, 2, 1, 3]));
        let backdrop = make(BACKDROP, RenderSpec::quad(format, false))?;
        let mut backdrops = HashMap::new();
        for &(id, shader) in BACKDROPS {
            backdrops.insert(
                id,
                shaders.pipeline(
                    shader,
                    backdrop.layout.raw(),
                    RenderSpec::quad(format, false),
                    Some(cache),
                )?,
            );
        }
        let programs = Self {
            format,
            quad,
            paint,
            backdrops,
            clear: make(CLEAR, RenderSpec::quad(format, false))?,
            composite: make(COMPOSITE, RenderSpec::quad(format, true))?,
            horizontal: make(HORIZONTAL, RenderSpec::quad(format, false))?,
            backdrop,
            blit: make(BLIT, RenderSpec::quad(format, false))?,
            mip: make(BLIT, RenderSpec::quad(gpu::RGBA, false))?,
            mesh: make(
                MESH,
                RenderSpec {
                    vertex_buffers: &vertex_buffers,
                    samples,
                    ..RenderSpec::quad(gpu::RGBA, true)
                },
            )?,
            table_layout,
            uniform_layout,
            array_layout,
            image_layout,
            backdrop_layout,
            sampler: sampler(device)?,
            index,
            pipeline_cache,
        };
        let mut programs = programs;
        programs.pipeline_cache.flush();
        Ok(programs)
    }

    pub fn register_paint_shader(
        &mut self,
        device: &Rc<gpu::Device>,
        id: u32,
        wgsl: &str,
    ) -> Result<()> {
        if id == 0 || id == u32::MAX {
            return Err("Invalid paint shader ID.".into());
        }
        if self.paint.contains_key(&id) {
            return Ok(());
        }
        let shaders = StaticShaders::new(device);
        let pipeline = shaders.pipeline_from_quad_wgsl(
            id,
            wgsl,
            self.quad.layout.raw(),
            RenderSpec::quad(self.format, true),
            Some(self.pipeline_cache.raw()),
        )?;
        self.paint.insert(id, pipeline);
        self.pipeline_cache.flush();
        Ok(())
    }

    pub fn register_backdrop_shader(
        &mut self,
        device: &Rc<gpu::Device>,
        id: u32,
        wgsl: &str,
    ) -> Result<()> {
        if id == 0 || id == u32::MAX {
            return Err("Invalid backdrop shader ID.".into());
        }
        if self.backdrops.contains_key(&id) {
            return Ok(());
        }
        let shaders = StaticShaders::new(device);
        let pipeline = shaders.pipeline_from_backdrop_wgsl(
            id,
            wgsl,
            self.backdrop.layout.raw(),
            RenderSpec::quad(self.format, false),
            Some(self.pipeline_cache.raw()),
        )?;
        self.backdrops.insert(id, pipeline);
        self.pipeline_cache.flush();
        Ok(())
    }

    pub fn load_shader_pack(&mut self, device: &Rc<gpu::Device>, input_path: &str) -> Result<()> {
        let path = resolve_file_or_url_path(input_path)?;
        let bytes = match std::fs::read(&path) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err.into()),
        };
        let entries = parse_shader_pack(&bytes)?;
        let shaders = StaticShaders::new(device);
        for entry in entries {
            if entry.id == 0 || entry.id == u32::MAX {
                continue;
            }
            match entry.stage {
                PackShaderStage::Paint => {
                    if self.paint.contains_key(&entry.id) {
                        continue;
                    }
                    let pipeline = shaders.pipeline_from_pack_entry(
                        &entry,
                        self.quad.layout.raw(),
                        RenderSpec::quad(self.format, true),
                        Some(self.pipeline_cache.raw()),
                    )?;
                    self.paint.insert(entry.id, pipeline);
                }
                PackShaderStage::Backdrop => {
                    if self.backdrops.contains_key(&entry.id) {
                        continue;
                    }
                    let pipeline = shaders.pipeline_from_pack_entry(
                        &entry,
                        self.backdrop.layout.raw(),
                        RenderSpec::quad(self.format, false),
                        Some(self.pipeline_cache.raw()),
                    )?;
                    self.backdrops.insert(entry.id, pipeline);
                }
            }
        }
        self.pipeline_cache.flush();
        Ok(())
    }

    pub fn set_index(&self, encoder: &mut gpu::Encoder) {
        unsafe {
            encoder.set_index_buffer(self.index.buffer.binding(0, 12), wgt::IndexFormat::Uint16)
        };
    }

    pub fn uniform(
        &self,
        device: &Rc<gpu::Device>,
        frame: &mut Frame,
        data: &[f32],
    ) -> Result<Rc<Owned<gpu::BindGroup>>> {
        let (buffer, offset) = frame.uniform(bytemuck::cast_slice(data))?;
        let binding = bind_buffers(
            device,
            self.uniform_layout.raw(),
            &[(0, &buffer.buffer, offset, size_of_val(data) as u64)],
        )?;
        Ok(frame.temporary(binding))
    }

    pub fn tables(
        &self,
        device: &Rc<gpu::Device>,
        frame: &mut Frame,
        data: &[f32],
        tables: &[Rc<Buffer>; 5],
    ) -> Result<Rc<Owned<gpu::BindGroup>>> {
        let (buffer, offset) = frame.uniform(bytemuck::cast_slice(data))?;
        let bindings = std::array::from_fn::<_, 6, _>(|index| {
            if index == 0 {
                (0, &buffer.buffer, offset, size_of_val(data) as u64)
            } else {
                let item = &tables[index - 1];
                (index as u32, item.as_ref(), 0, item.size())
            }
        });
        let bind = bind_buffers(device, self.table_layout.raw(), &bindings)?;
        Ok(frame.temporary(bind))
    }

    pub fn bind_images(
        &self,
        device: &Rc<gpu::Device>,
        layout: &gpu::BindLayout,
        views: &[&gpu::View],
    ) -> Result<Owned<gpu::BindGroup>> {
        let textures: Vec<_> = views
            .iter()
            .map(|&view| hal::TextureBinding {
                view,
                usage: SAMPLE,
            })
            .collect();
        let mut entries = vec![binding(0, 0)];
        for index in 0..views.len() as u32 {
            entries.push(binding(index + 1, index));
        }
        bind(
            device,
            layout,
            &[],
            &textures,
            &[self.sampler.raw()],
            &entries,
        )
    }
}
