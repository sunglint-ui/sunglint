use naga::back::{hlsl, msl, spv};
use naga::proc::{BoundsCheckPolicies, BoundsCheckPolicy};
use naga::valid::{Capabilities, ModuleInfo, ValidationFlags, Validator};
use naga::{Module, ResourceBinding, ShaderStage};
use wgpu_types as wgt;

use crate::shader_layout::{Bindings, MESH_ATTRIBUTES, MESH_VERTEX_FLOATS, ShaderLayout};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(crate) fn translate(source: &str, target: Option<&str>, layout: Option<&str>) -> Result<()> {
    let layout = match layout {
        Some("Quad") => ShaderLayout::Quad,
        Some("Backdrop") => ShaderLayout::Backdrop,
        Some("Surface") => ShaderLayout::Surface,
        Some("Image") => ShaderLayout::Image,
        Some("Clear") => ShaderLayout::Clear,
        Some("Mesh") => ShaderLayout::Mesh,
        _ => return Err("Expected a HAL render pipeline layout".into()),
    };
    let module =
        naga::front::wgsl::parse_str(source).map_err(|error| error.emit_to_string(source))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty())
        .validate(&module)
        .map_err(|error| error.emit_to_string(source))?;
    if module.entry_points.len() != 2
        || !module
            .entry_points
            .iter()
            .any(|entry| entry.stage == ShaderStage::Vertex && entry.name == "vs")
        || !module
            .entry_points
            .iter()
            .any(|entry| entry.stage == ShaderStage::Fragment && entry.name == "fs")
    {
        return Err("Expected HAL vertex and fragment entry points vs and fs".into());
    }
    let (module, info) = naga::back::pipeline_constants::process_overrides(
        &module,
        &info,
        None,
        &Default::default(),
    )?;
    match target {
        Some("metal") => write_metal(&module, &info, layout),
        Some("dx12") => write_dx12(&module, &info, layout),
        Some("vulkan") => write_vulkan(&module, &info, layout),
        _ => Err("Expected HAL shader target metal, dx12 or vulkan".into()),
    }
}

const CHECKS: BoundsCheckPolicies = BoundsCheckPolicies {
    index: BoundsCheckPolicy::Restrict,
    buffer: BoundsCheckPolicy::Restrict,
    image_load: BoundsCheckPolicy::Restrict,
    binding_array: BoundsCheckPolicy::Unchecked,
};

fn write_metal(module: &Module, info: &ModuleInfo, layout: ShaderLayout) -> Result<()> {
    // HAL Metal reserves buffer 0 for immediates when present. Passthrough
    // libraries get their Naga table lengths there through set_immediates.
    let mut buffers = u8::from(layout.has_tables());
    let mut textures = 0;
    let mut samplers = 0;
    let mut resources = msl::EntryPointResources::default();
    for (group, bindings) in layout.groups().iter().enumerate() {
        for entry in bindings.entries() {
            let mut target = msl::BindTarget::default();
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
                    target.sampler = Some(msl::BindSamplerTarget::Resource(samplers));
                    samplers += 1;
                }
                _ => return Err("Unsupported binding in a fixed Metal pipeline".into()),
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
    let mesh = matches!(layout, ShaderLayout::Mesh);
    let vertex_buffers = if mesh {
        vec![msl::VertexBufferMapping {
            // HAL Metal assigns vertex buffers from the top of its 31 slots.
            id: 30,
            stride: (MESH_VERTEX_FLOATS * size_of::<f32>()) as u32,
            step_mode: msl::VertexBufferStepMode::ByVertex,
            attributes: MESH_ATTRIBUTES
                .iter()
                .map(|attribute| msl::AttributeMapping {
                    shader_location: attribute.shader_location,
                    offset: attribute.offset as u32,
                    format: match attribute.format {
                        wgt::VertexFormat::Float32x2 => naga_types::VertexFormat::Float32x2,
                        wgt::VertexFormat::Float32x4 => naga_types::VertexFormat::Float32x4,
                        _ => unreachable!("Unexpected mesh vertex format"),
                    },
                })
                .collect(),
        }]
    } else {
        Vec::new()
    };
    if layout.has_tables() {
        let lengths = module
            .global_variables
            .iter()
            .filter(|(_, var)| {
                module.types[var.ty]
                    .inner
                    .needs_host_buffer_byte_size(&module.types)
            })
            .map(|(_, var)| var.binding)
            .collect::<Vec<_>>();
        let expected = Bindings::Tables.entries().iter().skip(1).map(|entry| {
            Some(ResourceBinding {
                group: 0,
                binding: entry.binding,
            })
        });
        if !lengths.into_iter().eq(expected) {
            return Err("Metal table lengths must match the shared table bindings".into());
        }
        resources.sizes_buffer = Some(0);
    } else if mesh {
        // HAL supplies vertex-pulling sizes to the slot after regular buffers.
        resources.sizes_buffer = Some(buffers);
    }
    let options = msl::Options {
        lang_version: (3, 1),
        fake_missing_bindings: false,
        per_entry_point_map: module
            .entry_points
            .iter()
            .map(|entry| (entry.name.clone(), resources.clone()))
            .collect(),
        bounds_check_policies: CHECKS,
        ..Default::default()
    };
    let (source, translation) = msl::write_string(
        module,
        info,
        &options,
        &msl::PipelineOptions {
            vertex_pulling_transform: mesh,
            vertex_buffer_mappings: vertex_buffers,
            ..Default::default()
        },
    )?;
    print_translation(module, translation.entry_point_names, &source)
}

fn write_dx12(module: &Module, info: &ModuleInfo, layout: ShaderLayout) -> Result<()> {
    // Match the fixed subset of HAL DX12 root signatures. Each descriptor
    // category advances independently. A sampler group gets its index SRV
    // after the group's texture and storage SRVs.
    let mut cbv = 0;
    let mut srv = 0;
    let mut options = hlsl::Options {
        shader_model: hlsl::ShaderModel::V6_0,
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
                _ => return Err("Unsupported binding in a fixed D3D12 pipeline".into()),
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
    let translation =
        hlsl::Writer::new(&mut source, &options, &pipeline).write(module, info, None)?;
    print_translation(module, translation.entry_point_names, &source)
}

fn write_vulkan(module: &Module, info: &ModuleInfo, layout: ShaderLayout) -> Result<()> {
    let mut options = spv::Options {
        flags: spv::WriterFlags::FORCE_POINT_SIZE,
        fake_missing_bindings: false,
        bounds_check_policies: CHECKS,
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
    // Separate modules also work on Vulkan drivers that require one entry point.
    for (stage, name) in [(ShaderStage::Vertex, "vs"), (ShaderStage::Fragment, "fs")] {
        let (stage_module, stage_info) = naga::back::pipeline_constants::process_overrides(
            module,
            info,
            Some((stage, name)),
            &Default::default(),
        )?;
        let words = spv::write_vec(&stage_module, &stage_info, &options, None)?;
        println!("{words:?}");
    }
    Ok(())
}

fn print_translation<E: std::fmt::Debug>(
    module: &Module,
    names: Vec<std::result::Result<String, E>>,
    source: &str,
) -> Result<()> {
    let mut entry_points = [None, None];
    for (entry, name) in module.entry_points.iter().zip(names) {
        let index = if entry.stage == ShaderStage::Vertex {
            0
        } else {
            1
        };
        entry_points[index] =
            Some(name.map_err(|error| format!("Translating {}: {error:?}", entry.name))?);
    }
    let [Some(vertex), Some(fragment)] = entry_points else {
        return Err("Missing translated render entry point".into());
    };
    println!("{vertex} {fragment}\n{source}");
    Ok(())
}
