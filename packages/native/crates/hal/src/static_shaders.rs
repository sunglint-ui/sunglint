use std::rc::Rc;

use wgpu_hal as hal;

use crate::{
    node_api::Result,
    platform as gpu,
    resources::{Owned, RenderSpec, render_pipeline_stages_cached, shader_input},
    shader_cache::{
        BinaryFormat, CachedShader, PackEntry, PackEntryKind, PackShaderStage, cache_key,
        invalidate_cached_shader, load_cached_shader, module_from_cached_graphics,
        save_cached_shader,
    },
    shader_layout::ShaderLayout,
};

#[derive(Clone, Copy)]
pub(crate) struct StaticShader {
    pub name: &'static str,
    pub layout: ShaderLayout,
    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    pub library: Option<&'static [u8]>,
    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    pub msl: Option<&'static str>,
    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    pub wgsl: &'static str,
    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    pub vertex: &'static str,
    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    pub fragment: &'static str,
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    pub vertex: Option<&'static [u8]>,
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    pub fragment: Option<&'static [u8]>,
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    pub hlsl: Option<&'static str>,
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    pub vertex_entry: &'static str,
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    pub fragment_entry: &'static str,
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    pub fallback: &'static str,
    #[cfg(any(feature = "vulkan", target_os = "linux"))]
    pub vertex: &'static [u32],
    #[cfg(any(feature = "vulkan", target_os = "linux"))]
    pub fragment: &'static [u32],
}

pub(crate) struct StaticShaders<'a> {
    device: &'a Rc<gpu::Device>,
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    dxil: bool,
}

impl<'a> StaticShaders<'a> {
    pub fn new(device: &'a Rc<gpu::Device>) -> Self {
        Self {
            device,
            #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
            dxil: supports_dxil(device),
        }
    }

    pub fn pipeline(
        &self,
        shader: StaticShader,
        layout: &gpu::PipeLayout,
        spec: RenderSpec<'_>,
        cache: Option<&gpu::PipelineCache>,
    ) -> Result<Owned<gpu::RenderPipeline>> {
        #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
        let pipeline = if let Some(library) = shader.library {
            let module = shader_input(
                self.device,
                Some(shader.name),
                hal::ShaderInput::MetalLib {
                    file: library,
                    num_workgroups: [shader.vertex, shader.fragment]
                        .map(|entry| (entry.to_owned(), (0, 0, 0)))
                        .into_iter()
                        .collect(),
                },
            )?;
            render_pipeline_stages_cached(
                self.device,
                layout,
                spec,
                [
                    (module.raw(), shader.vertex),
                    (module.raw(), shader.fragment),
                ],
                cache,
            )
        } else {
            return self.cached_layout_pipeline(
                shader.name,
                shader.layout,
                layout,
                spec,
                cache,
                shader.msl.map(|msl| (msl, shader.vertex, shader.fragment)),
                shader.wgsl,
            );
        };

        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        let pipeline = if self.dxil
            && let (Some(vertex_bytes), Some(fragment_bytes)) = (shader.vertex, shader.fragment)
        {
            let vertex = shader_input(
                self.device,
                Some(shader.name),
                hal::ShaderInput::Dxil {
                    shader: vertex_bytes,
                },
            )?;
            let fragment = shader_input(
                self.device,
                Some(shader.name),
                hal::ShaderInput::Dxil {
                    shader: fragment_bytes,
                },
            )?;
            render_pipeline_stages_cached(
                self.device,
                layout,
                spec,
                [(vertex.raw(), "vs"), (fragment.raw(), "fs")],
                cache,
            )
        } else {
            return self.cached_layout_pipeline(
                shader.name,
                shader.layout,
                layout,
                spec,
                cache,
                shader
                    .hlsl
                    .map(|hlsl| (hlsl, shader.vertex_entry, shader.fragment_entry)),
                shader.fallback,
            );
        };

        #[cfg(any(feature = "vulkan", target_os = "linux"))]
        let pipeline = {
            let vertex = shader_input(
                self.device,
                Some(shader.name),
                hal::ShaderInput::SpirV(shader.vertex),
            )?;
            let fragment = shader_input(
                self.device,
                Some(shader.name),
                hal::ShaderInput::SpirV(shader.fragment),
            )?;
            render_pipeline_stages_cached(
                self.device,
                layout,
                spec,
                [(vertex.raw(), "vs"), (fragment.raw(), "fs")],
                cache,
            )
        };
        pipeline
            .map_err(|error| format!("Could not link fixed shader {}: {error}", shader.name).into())
    }

    pub fn pipeline_from_pack_entry(
        &self,
        entry: &PackEntry,
        layout: &gpu::PipeLayout,
        spec: RenderSpec<'_>,
        cache: Option<&gpu::PipelineCache>,
    ) -> Result<Owned<gpu::RenderPipeline>> {
        let label = format!("paint_{}", entry.id);
        match entry.kind {
            #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
            PackEntryKind::MetalLib => {
                let module = shader_input(
                    self.device,
                    Some(&label),
                    hal::ShaderInput::MetalLib {
                        file: &entry.primary,
                        num_workgroups: [&entry.vertex_entry, &entry.fragment_entry]
                            .into_iter()
                            .map(|name| (name.clone(), (0, 0, 0)))
                            .collect(),
                    },
                )?;
                render_pipeline_stages_cached(
                    self.device,
                    layout,
                    spec,
                    [
                        (module.raw(), entry.vertex_entry.as_str()),
                        (module.raw(), entry.fragment_entry.as_str()),
                    ],
                    cache,
                )
            }
            #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
            PackEntryKind::Msl => {
                let msl = std::str::from_utf8(&entry.primary)?;
                self.cached_layout_pipeline(
                    &label,
                    ShaderLayout::Quad,
                    layout,
                    spec,
                    cache,
                    Some((msl, &entry.vertex_entry, &entry.fragment_entry)),
                    &entry.wgsl,
                )
            }
            #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
            PackEntryKind::Dxil if self.dxil => {
                let vertex = shader_input(
                    self.device,
                    Some(&label),
                    hal::ShaderInput::Dxil {
                        shader: &entry.primary,
                    },
                )?;
                let fragment = shader_input(
                    self.device,
                    Some(&label),
                    hal::ShaderInput::Dxil {
                        shader: &entry.secondary,
                    },
                )?;
                render_pipeline_stages_cached(
                    self.device,
                    layout,
                    spec,
                    [(vertex.raw(), "vs"), (fragment.raw(), "fs")],
                    cache,
                )
            }
            #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
            PackEntryKind::Dxil | PackEntryKind::Hlsl => {
                let hlsl = if entry.kind == PackEntryKind::Hlsl {
                    Some((
                        std::str::from_utf8(&entry.primary)?,
                        entry.vertex_entry.as_str(),
                        entry.fragment_entry.as_str(),
                    ))
                } else {
                    None
                };
                self.cached_layout_pipeline(
                    &label,
                    match entry.stage {
                        PackShaderStage::Paint => ShaderLayout::Quad,
                        PackShaderStage::Backdrop => ShaderLayout::Backdrop,
                    },
                    layout,
                    spec,
                    cache,
                    hlsl,
                    &entry.wgsl,
                )
            }
            #[cfg(any(feature = "vulkan", target_os = "linux"))]
            PackEntryKind::SpirV => {
                let vs_words = crate::shader_cache::decode_spirv_words(&entry.primary)
                    .ok_or("Invalid SPIR-V vertex bytes in shader pack.")?;
                let fs_words = crate::shader_cache::decode_spirv_words(&entry.secondary)
                    .ok_or("Invalid SPIR-V fragment bytes in shader pack.")?;
                let vertex = shader_input(
                    self.device,
                    Some(&label),
                    hal::ShaderInput::SpirV(&vs_words),
                )?;
                let fragment = shader_input(
                    self.device,
                    Some(&label),
                    hal::ShaderInput::SpirV(&fs_words),
                )?;
                render_pipeline_stages_cached(
                    self.device,
                    layout,
                    spec,
                    [(vertex.raw(), "vs"), (fragment.raw(), "fs")],
                    cache,
                )
            }
            PackEntryKind::Wgsl => match entry.stage {
                PackShaderStage::Paint => {
                    self.pipeline_from_quad_wgsl(entry.id, &entry.wgsl, layout, spec, cache)
                }
                PackShaderStage::Backdrop => {
                    self.pipeline_from_backdrop_wgsl(entry.id, &entry.wgsl, layout, spec, cache)
                }
            },
            #[allow(unreachable_patterns)]
            _ => Err("Shader pack target does not match the active GPU backend.".into()),
        }
    }

    pub fn pipeline_from_quad_wgsl(
        &self,
        id: u32,
        wgsl: &str,
        layout: &gpu::PipeLayout,
        spec: RenderSpec<'_>,
        cache: Option<&gpu::PipelineCache>,
    ) -> Result<Owned<gpu::RenderPipeline>> {
        let label = format!("paint_{id}");
        self.cached_layout_pipeline(&label, ShaderLayout::Quad, layout, spec, cache, None, wgsl)
    }

    pub fn pipeline_from_backdrop_wgsl(
        &self,
        id: u32,
        wgsl: &str,
        layout: &gpu::PipeLayout,
        spec: RenderSpec<'_>,
        cache: Option<&gpu::PipelineCache>,
    ) -> Result<Owned<gpu::RenderPipeline>> {
        let label = format!("backdrop_{id}");
        self.cached_layout_pipeline(
            &label,
            ShaderLayout::Backdrop,
            layout,
            spec,
            cache,
            None,
            wgsl,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn cached_layout_pipeline(
        &self,
        label: &str,
        shader_layout: ShaderLayout,
        layout: &gpu::PipeLayout,
        spec: RenderSpec<'_>,
        cache: Option<&gpu::PipelineCache>,
        pretranslated: Option<(&str, &str, &str)>,
        wgsl: &str,
    ) -> Result<Owned<gpu::RenderPipeline>> {
        let key = layout_cache_key(self, label, shader_layout, pretranslated, wgsl);
        if let Some(cached) = load_cached_shader(&key)
            && let Ok(pipeline) = self.link_cached_layout(label, &cached, layout, spec_copy(&spec), cache)
        {
            return Ok(pipeline);
        }
        invalidate_cached_shader(&key);
        let compiled = self.compile_layout_to_cached(shader_layout, pretranslated, wgsl)?;
        save_cached_shader(&key, &compiled);
        self.link_cached_layout(label, &compiled, layout, spec, cache)
    }

    fn link_cached_layout(
        &self,
        label: &str,
        cached: &CachedShader,
        layout: &gpu::PipeLayout,
        spec: RenderSpec<'_>,
        cache: Option<&gpu::PipelineCache>,
    ) -> Result<Owned<gpu::RenderPipeline>> {
        let (primary, secondary) = module_from_cached_graphics(self.device, Some(label), cached)?;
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
        render_pipeline_stages_cached(
            self.device,
            layout,
            spec,
            [(primary.raw(), vs_name), (second.raw(), fs_name)],
            cache,
        )
    }

    fn compile_layout_to_cached(
        &self,
        shader_layout: ShaderLayout,
        pretranslated: Option<(&str, &str, &str)>,
        wgsl: &str,
    ) -> Result<CachedShader> {
        #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
        {
            let owned_msl;
            let (msl, vertex, fragment) = if let Some((src, v, f)) = pretranslated {
                (src, v.to_owned(), f.to_owned())
            } else {
                let (src, v, f) = translate_layout_wgsl_to_msl(wgsl, shader_layout)?;
                owned_msl = src;
                (owned_msl.as_str(), v, f)
            };
            if let Some(metallib) = crate::shader_cache::compile_msl_to_metallib(msl) {
                return Ok(CachedShader {
                    format: BinaryFormat::MetalLib,
                    vertex_entry: vertex,
                    fragment_entry: fragment,
                    compute_entry: String::new(),
                    workgroup_size: [0, 0, 0],
                    metadata: Vec::new(),
                    primary: metallib,
                    secondary: Vec::new(),
                    compute: Vec::new(),
                });
            }
            return Ok(CachedShader {
                format: BinaryFormat::MslSource,
                vertex_entry: vertex,
                fragment_entry: fragment,
                compute_entry: String::new(),
                workgroup_size: [0, 0, 0],
                metadata: Vec::new(),
                primary: msl.as_bytes().to_vec(),
                secondary: Vec::new(),
                compute: Vec::new(),
            });
        }
        #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
        {
            let _ = pretranslated;
            let use_dxil = self.dxil;
            let model = if use_dxil {
                naga::back::hlsl::ShaderModel::V6_0
            } else {
                naga::back::hlsl::ShaderModel::V5_1
            };
            let (hlsl_v6_or_v5, vertex_ep, fragment_ep) = if use_dxil
                && let Some((pre_hlsl, pre_vs, pre_fs)) = pretranslated
            {
                (pre_hlsl.to_owned(), pre_vs.to_owned(), pre_fs.to_owned())
            } else {
                translate_layout_wgsl_to_hlsl(wgsl, shader_layout, model)?
            };
            let (vs_bytes, fs_bytes) = if use_dxil
                && let (Ok(vs), Ok(fs)) = (
                    crate::shader_cache::compile_hlsl_to_bytecode(
                        &hlsl_v6_or_v5,
                        &vertex_ep,
                        "vs_6_0",
                        "vs_5_1",
                        true,
                    ),
                    crate::shader_cache::compile_hlsl_to_bytecode(
                        &hlsl_v6_or_v5,
                        &fragment_ep,
                        "ps_6_0",
                        "ps_5_1",
                        true,
                    ),
                ) {
                (vs, fs)
            } else {
                let (hlsl_51, vs51, fs51) = translate_layout_wgsl_to_hlsl(
                    wgsl,
                    shader_layout,
                    naga::back::hlsl::ShaderModel::V5_1,
                )?;
                let vs = crate::shader_cache::compile_hlsl_to_bytecode(
                    &hlsl_51, &vs51, "vs_6_0", "vs_5_1", false,
                )?;
                let fs = crate::shader_cache::compile_hlsl_to_bytecode(
                    &hlsl_51, &fs51, "ps_6_0", "ps_5_1", false,
                )?;
                (vs, fs)
            };
            return Ok(CachedShader {
                format: BinaryFormat::DxBytecode,
                vertex_entry: "vs".into(),
                fragment_entry: "fs".into(),
                compute_entry: String::new(),
                workgroup_size: [0, 0, 0],
                metadata: Vec::new(),
                primary: vs_bytes,
                secondary: fs_bytes,
                compute: Vec::new(),
            });
        }
        #[cfg(any(feature = "vulkan", target_os = "linux"))]
        {
            let _ = pretranslated;
            let (vs_words, fs_words) = translate_layout_wgsl_to_spirv(wgsl, shader_layout)?;
            return Ok(CachedShader {
                format: BinaryFormat::SpirV,
                vertex_entry: "vs".into(),
                fragment_entry: "fs".into(),
                compute_entry: String::new(),
                workgroup_size: [0, 0, 0],
                metadata: Vec::new(),
                primary: crate::shader_cache::encode_spirv_words(&vs_words),
                secondary: crate::shader_cache::encode_spirv_words(&fs_words),
                compute: Vec::new(),
            });
        }
    }
}

fn spec_copy<'a>(spec: &RenderSpec<'a>) -> RenderSpec<'a> {
    RenderSpec {
        format: spec.format,
        topology: spec.topology,
        blend: spec.blend,
        samples: spec.samples,
        vertex_buffers: spec.vertex_buffers,
    }
}

fn layout_cache_key(
    shaders: &StaticShaders<'_>,
    label: &str,
    shader_layout: ShaderLayout,
    pretranslated: Option<(&str, &str, &str)>,
    wgsl: &str,
) -> String {
    let layout_id = [shader_layout as u8];
    #[cfg(all(target_os = "macos", not(feature = "vulkan")))]
    let backend_tag = b"metal-v1" as &[u8];
    #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
    let backend_tag = if shaders.dxil {
        b"dx12-sm60-v1" as &[u8]
    } else {
        b"dx12-sm51-v1" as &[u8]
    };
    #[cfg(any(feature = "vulkan", target_os = "linux"))]
    let backend_tag = b"vulkan-v1" as &[u8];
    let _ = shaders;
    let source_bytes = if !wgsl.is_empty() {
        wgsl.as_bytes()
    } else if let Some((src, _, _)) = pretranslated {
        src.as_bytes()
    } else {
        b""
    };
    cache_key("layout", &[backend_tag, label.as_bytes(), &layout_id, source_bytes])
}

#[cfg(all(target_os = "macos", not(feature = "vulkan")))]
fn translate_layout_wgsl_to_msl(
    wgsl: &str,
    layout: ShaderLayout,
) -> Result<(String, String, String)> {
    use naga::back::msl::{self, BindSamplerTarget, BindTarget, EntryPointResources};
    use naga::proc::{BoundsCheckPolicies, BoundsCheckPolicy};
    use naga::valid::{Capabilities, ValidationFlags, Validator};
    use naga::{ResourceBinding, ShaderStage};
    use wgpu_types as wgt;

    let module = naga::front::wgsl::parse_str(wgsl).map_err(|e| e.emit_to_string(wgsl))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module)?;
    let (module, info) = naga::back::pipeline_constants::process_overrides(
        &module,
        &info,
        None,
        &Default::default(),
    )?;

    let mut buffers = u8::from(layout.has_tables());
    let mut textures = 0u8;
    let mut samplers = 0u8;
    let mut resources = EntryPointResources::default();
    for (group, bindings) in layout.groups().iter().enumerate() {
        for entry in bindings.entries() {
            let mut target = BindTarget::default();
            match entry.ty {
                wgt::BindingType::Buffer { .. } => {
                    target.buffer = Some(buffers);
                    buffers += 1;
                }
                wgt::BindingType::Texture { .. } => {
                    target.texture = Some(textures);
                    textures += 1;
                }
                wgt::BindingType::Sampler(_) => {
                    target.sampler = Some(BindSamplerTarget::Resource(samplers));
                    samplers += 1;
                }
                _ => return Err("Unsupported binding in fixed Metal pipeline.".into()),
            }
            resources.resources.insert(
                ResourceBinding {
                    group: group as u32,
                    binding: entry.binding,
                },
                target,
            );
        }
    }
    if layout.has_tables() {
        resources.sizes_buffer = Some(0);
    } else if matches!(layout, ShaderLayout::Mesh) {
        return Err("Built-in mesh shader requires pre-translated Metal source.".into());
    }
    let options = msl::Options {
        lang_version: (3, 1),
        fake_missing_bindings: false,
        per_entry_point_map: module
            .entry_points
            .iter()
            .map(|entry| (entry.name.clone(), resources.clone()))
            .collect(),
        bounds_check_policies: BoundsCheckPolicies {
            index: BoundsCheckPolicy::Restrict,
            buffer: BoundsCheckPolicy::Restrict,
            image_load: BoundsCheckPolicy::Restrict,
            binding_array: BoundsCheckPolicy::Unchecked,
        },
        ..Default::default()
    };
    let (source, translation) = msl::write_string(
        &module,
        &info,
        &options,
        &msl::PipelineOptions::default(),
    )?;
    let mut vs = None;
    let mut fs = None;
    for (entry, name) in module
        .entry_points
        .iter()
        .zip(translation.entry_point_names)
    {
        let resolved = name.map_err(|e| format!("Could not translate Metal entry: {e:?}"))?;
        match entry.stage {
            ShaderStage::Vertex => vs = Some(resolved),
            ShaderStage::Fragment => fs = Some(resolved),
            _ => {}
        }
    }
    Ok((
        source,
        vs.ok_or("Missing Metal vertex entry point.")?,
        fs.ok_or("Missing Metal fragment entry point.")?,
    ))
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
fn translate_layout_wgsl_to_hlsl(
    wgsl: &str,
    layout: ShaderLayout,
    shader_model: naga::back::hlsl::ShaderModel,
) -> Result<(String, String, String)> {
    use naga::back::hlsl;
    use naga::valid::{Capabilities, ValidationFlags, Validator};
    use naga::{ResourceBinding, ShaderStage};
    use wgpu_types as wgt;

    let module = naga::front::wgsl::parse_str(wgsl).map_err(|e| e.emit_to_string(wgsl))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module)?;
    let (module, info) = naga::back::pipeline_constants::process_overrides(
        &module,
        &info,
        None,
        &Default::default(),
    )?;

    let mut cbv = 0;
    let mut srv = 0;
    let mut options = hlsl::Options {
        shader_model,
        fake_missing_bindings: false,
        ..Default::default()
    };
    options.sampler_heap_target.comparison_samplers = hlsl::BindTarget {
        register: 2048,
        ..Default::default()
    };
    for (group, bindings) in layout.groups().iter().enumerate() {
        let group = group as u32;
        let mut sampler_count = 0;
        for entry in bindings.entries() {
            let next = match entry.ty {
                wgt::BindingType::Buffer {
                    ty: wgt::BufferBindingType::Uniform,
                    ..
                } => &mut cbv,
                wgt::BindingType::Buffer {
                    ty: wgt::BufferBindingType::Storage { read_only: true },
                    ..
                }
                | wgt::BindingType::Texture { .. } => &mut srv,
                wgt::BindingType::Sampler(_) => &mut sampler_count,
                _ => return Err("Unsupported binding in fixed D3D12 pipeline.".into()),
            };
            options.binding_map.insert(
                ResourceBinding {
                    group,
                    binding: entry.binding,
                },
                hlsl::BindTarget {
                    register: *next,
                    ..Default::default()
                },
            );
            *next += 1;
        }
        if sampler_count != 0 {
            options.sampler_buffer_binding_map.insert(
                hlsl::SamplerIndexBufferKey { group },
                hlsl::BindTarget {
                    register: srv,
                    ..Default::default()
                },
            );
            srv += 1;
        }
    }
    options.special_constants_binding = Some(hlsl::BindTarget {
        register: cbv,
        ..Default::default()
    });
    let mut source = String::new();
    let pipeline = hlsl::PipelineOptions::default();
    let reflection = hlsl::Writer::new(&mut source, &options, &pipeline).write(&module, &info, None)?;
    let mut vs = None;
    let mut fs = None;
    for (entry, name) in module
        .entry_points
        .iter()
        .zip(reflection.entry_point_names)
    {
        let resolved = name.map_err(|e| format!("Could not translate HLSL entry: {e:?}"))?;
        match entry.stage {
            ShaderStage::Vertex => vs = Some(resolved),
            ShaderStage::Fragment => fs = Some(resolved),
            _ => {}
        }
    }
    Ok((
        source,
        vs.ok_or("Missing HLSL vertex entry point.")?,
        fs.ok_or("Missing HLSL fragment entry point.")?,
    ))
}

#[cfg(any(feature = "vulkan", target_os = "linux"))]
fn translate_layout_wgsl_to_spirv(
    wgsl: &str,
    layout: ShaderLayout,
) -> Result<(Vec<u32>, Vec<u32>)> {
    use naga::back::spv;
    use naga::proc::{BoundsCheckPolicies, BoundsCheckPolicy};
    use naga::valid::{Capabilities, ValidationFlags, Validator};
    use naga::{ResourceBinding, ShaderStage};

    let module = naga::front::wgsl::parse_str(wgsl).map_err(|e| e.emit_to_string(wgsl))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module)?;
    let mut options = spv::Options {
        flags: spv::WriterFlags::FORCE_POINT_SIZE,
        fake_missing_bindings: false,
        bounds_check_policies: BoundsCheckPolicies {
            index: BoundsCheckPolicy::Restrict,
            buffer: BoundsCheckPolicy::Restrict,
            image_load: BoundsCheckPolicy::Restrict,
            binding_array: BoundsCheckPolicy::Unchecked,
        },
        ..Default::default()
    };
    for (group, bindings) in layout.groups().iter().enumerate() {
        for (index, entry) in bindings.entries().iter().enumerate() {
            options.binding_map.insert(
                ResourceBinding {
                    group: group as u32,
                    binding: entry.binding,
                },
                spv::BindingInfo {
                    descriptor_set: group as u32,
                    binding: index as u32,
                    binding_array_size: None,
                },
            );
        }
    }
    let compile_stage = |stage, name| -> Result<Vec<u32>> {
        let (stage_module, stage_info) = naga::back::pipeline_constants::process_overrides(
            &module,
            &info,
            Some((stage, name)),
            &Default::default(),
        )?;
        Ok(spv::write_vec(&stage_module, &stage_info, &options, None)?)
    };
    Ok((
        compile_stage(ShaderStage::Vertex, "vs")?,
        compile_stage(ShaderStage::Fragment, "fs")?,
    ))
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
fn supports_dxil(device: &gpu::Device) -> bool {
    use windows::Win32::Graphics::Direct3D12::{
        D3D_SHADER_MODEL_6_0, D3D12_FEATURE_DATA_SHADER_MODEL, D3D12_FEATURE_SHADER_MODEL,
    };

    // Shader Model 5.1 devices still use the HAL's FXC path.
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
