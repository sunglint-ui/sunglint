use std::io::{self, Read};

use naga::back::hlsl;
use naga::back::msl::{self, BindSamplerTarget, BindTarget, EntryPointResources};
use naga::proc::{BoundsCheckPolicies, BoundsCheckPolicy};
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{
    AddressSpace, ArraySize, ImageClass, ImageDimension, ResourceBinding, ScalarKind, ShaderStage,
    TypeInner,
};

mod hal;
mod paint;
mod webgl2;
#[path = "../../hal/src/shader_layout.rs"]
mod shader_layout;

const SIZES_SLOT: u8 = 6;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let target = args.next();
    let mut input = String::new();
    io::stdin().read_to_string(&mut input)?;
    if target.as_deref() == Some("reflect-paint") {
        return paint::reflect(&input);
    }
    if target.as_deref() == Some("hal") {
        return hal::translate(&input, args.next().as_deref(), args.next().as_deref());
    }
    if target.as_deref() == Some("webgl2") {
        return webgl2::translate(&input);
    }
    let kind = args.next();
    if kind.as_deref() == Some("mesh") {
        return write_mesh(&input, target.as_deref());
    }
    let (words, wgsl) = input.split_once('\n').ok_or("Missing quad table strides")?;
    let words = words
        .split_whitespace()
        .map(str::parse::<u32>)
        .collect::<Result<Vec<_>, _>>()?;
    let [order, instances, rects, anchors, uniforms] = words.as_slice() else {
        return Err("Expected five quad table strides".into());
    };
    let backdrop = kind.as_deref() == Some("backdrop");
    let composite = kind.as_deref() == Some("composite");
    let standalone = matches!(kind.as_deref(), Some("composite" | "backdrop-horizontal"));
    let expected = [
        if backdrop || composite { 64 } else { 32 },
        order * 4,
        instances * 4,
        rects * 4,
        anchors * 4,
        uniforms * 4,
    ];

    let module = naga::front::wgsl::parse_str(wgsl).map_err(|error| error.emit_to_string(wgsl))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module)?;
    let mut resources = EntryPointResources {
        sizes_buffer: Some(SIZES_SLOT),
        ..Default::default()
    };
    let mut size_order = Vec::new();
    for (_, global) in module.global_variables.iter() {
        let Some(binding) = global.binding else {
            continue;
        };
        let ty = &module.types[global.ty].inner;
        let target = match (binding.group, binding.binding, ty) {
            (0, 0, TypeInner::Struct { span, .. })
                if global.space == AddressSpace::Uniform && *span == expected[0] =>
            {
                BindTarget {
                    buffer: Some(0),
                    ..Default::default()
                }
            }
            (
                0,
                slot @ 1..=5,
                TypeInner::Array {
                    size: ArraySize::Dynamic,
                    stride,
                    ..
                },
            ) if global.space
                == (AddressSpace::Storage {
                    access: naga::StorageAccess::LOAD,
                })
                && *stride == expected[slot as usize] =>
            {
                size_order.push(slot - 1);
                BindTarget {
                    buffer: Some(slot as u8),
                    ..Default::default()
                }
            }
            (1, 0, TypeInner::Sampler { comparison: false }) => BindTarget {
                sampler: Some(BindSamplerTarget::Resource(0)),
                ..Default::default()
            },
            (
                1,
                slot @ 1..=2,
                TypeInner::Image {
                    dim: ImageDimension::D2,
                    arrayed,
                    class:
                        ImageClass::Sampled {
                            kind: ScalarKind::Float,
                            multi: false,
                        },
                },
            ) if (slot == 1 && *arrayed == (!backdrop && !standalone))
                || (slot == 2 && backdrop && !*arrayed) =>
            {
                BindTarget {
                    texture: Some(slot as u8 - 1),
                    ..Default::default()
                }
            }
            _ => {
                return Err(format!("Quad shader binding or stride changed at {binding:?}").into());
            }
        };
        resources.resources.insert(
            ResourceBinding {
                group: binding.group,
                binding: binding.binding,
            },
            target,
        );
    }
    if resources.resources.len()
        != if standalone {
            3
        } else if backdrop {
            9
        } else {
            8
        }
        || module.entry_points.len() != 2
    {
        return Err("Expected the quad shader resource and entry point layout".into());
    }
    if (standalone && !size_order.is_empty()) || (!standalone && size_order != [0, 1, 2, 3, 4]) {
        return Err("Expected quad storage buffers in their shared table order".into());
    }
    match target.as_deref() {
        Some("hlsl") => return write_quad_hlsl(&module, &info),
        None | Some("msl") => {}
        Some(_) => return Err("Expected the shader target msl or hlsl".into()),
    }
    let options = msl::Options {
        lang_version: (2, 3),
        fake_missing_bindings: false,
        bounds_check_policies: BoundsCheckPolicies {
            buffer: BoundsCheckPolicy::Restrict,
            ..Default::default()
        },
        per_entry_point_map: module
            .entry_points
            .iter()
            .map(|entry| (entry.name.clone(), resources.clone()))
            .collect(),
        ..Default::default()
    };
    let (source, translation) =
        msl::write_string(&module, &info, &options, &msl::PipelineOptions::default())?;
    println!("pub(crate) const QUAD_SOURCE: &str = {source:?};");
    println!("pub(crate) const QUAD_SIZES_SLOT: usize = {SIZES_SLOT};");
    let table_bytes = &expected[1..];
    println!(
        "pub(crate) const QUAD_TABLE_BYTES: [u32; {}] = {table_bytes:?};",
        table_bytes.len()
    );
    println!(
        "pub(crate) const QUAD_SIZES_ORDER: [usize; {}] = {size_order:?};",
        size_order.len()
    );
    for (entry, name) in module
        .entry_points
        .iter()
        .zip(translation.entry_point_names)
    {
        let symbol = match (entry.stage, entry.name.as_str()) {
            (ShaderStage::Vertex, "vs") => "QUAD_VERTEX",
            (ShaderStage::Fragment, "fs") => "QUAD_FRAGMENT",
            _ => return Err("Unexpected quad shader entry point".into()),
        };
        let name = name.map_err(|error| format!("Could not translate {symbol}: {error:?}"))?;
        println!("pub(crate) const {symbol}: &str = {name:?};");
    }
    Ok(())
}

fn write_mesh(wgsl: &str, target: Option<&str>) -> Result<(), Box<dyn std::error::Error>> {
    let module = naga::front::wgsl::parse_str(wgsl).map_err(|error| error.emit_to_string(wgsl))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module)?;
    if !module.global_variables.is_empty() || module.entry_points.len() != 2 {
        return Err("Expected an unbound vertex and fragment mesh shader".into());
    }
    if target == Some("hlsl") {
        return write_hlsl(
            &module,
            &info,
            &hlsl::Options {
                shader_model: hlsl::ShaderModel::V6_0,
                fake_missing_bindings: false,
                ..Default::default()
            },
        );
    }
    if target != Some("msl") {
        return Err("Expected the mesh shader target msl or hlsl".into());
    }
    let options = msl::Options {
        lang_version: (2, 3),
        fake_missing_bindings: false,
        ..Default::default()
    };
    let (source, translation) =
        msl::write_string(&module, &info, &options, &msl::PipelineOptions::default())?;
    println!("pub(crate) const MESH_SOURCE: &str = {source:?};");
    for (entry, name) in module
        .entry_points
        .iter()
        .zip(translation.entry_point_names)
    {
        let symbol = match (entry.stage, entry.name.as_str()) {
            (ShaderStage::Vertex, "vs") => "MESH_VERTEX",
            (ShaderStage::Fragment, "fs") => "MESH_FRAGMENT",
            _ => return Err("Unexpected mesh shader entry point".into()),
        };
        let name = name.map_err(|error| format!("Could not translate {symbol}: {error:?}"))?;
        println!("pub(crate) const {symbol}: &str = {name:?};");
    }
    Ok(())
}

fn write_quad_hlsl(
    module: &naga::Module,
    info: &naga::valid::ModuleInfo,
) -> Result<(), Box<dyn std::error::Error>> {
    let binding_map = module
        .global_variables
        .iter()
        .filter_map(|(_, global)| global.binding)
        .map(|binding| {
            let register = match (binding.group, binding.binding) {
                (0, slot) => slot,
                (1, 0) => 0, // Index of the single sampler in its group buffer.
                (1, 1) => 6, // Texture SRV, after the quad table SRVs.
                (1, 2) => 8, // Backdrop filter SRV, after the sampler-index buffer.
                _ => unreachable!("The quad shader bindings were validated above"),
            };
            (
                binding,
                hlsl::BindTarget {
                    register,
                    ..Default::default()
                },
            )
        })
        .collect();
    let options = hlsl::Options {
        shader_model: hlsl::ShaderModel::V6_0,
        binding_map,
        fake_missing_bindings: false,
        special_constants_binding: Some(hlsl::BindTarget {
            register: 1,
            ..Default::default()
        }),
        sampler_buffer_binding_map: [(
            hlsl::SamplerIndexBufferKey { group: 1 },
            hlsl::BindTarget {
                register: 7,
                ..Default::default()
            },
        )]
        .into(),
        ..Default::default()
    };
    write_hlsl(module, info, &options)
}

fn write_hlsl(
    module: &naga::Module,
    info: &naga::valid::ModuleInfo,
    options: &hlsl::Options,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut source = String::new();
    let pipeline = hlsl::PipelineOptions::default();
    let reflection =
        hlsl::Writer::new(&mut source, options, &pipeline).write(module, info, None)?;
    let mut names = [None, None];
    for (entry, name) in module.entry_points.iter().zip(reflection.entry_point_names) {
        let stage = match (entry.stage, entry.name.as_str()) {
            (ShaderStage::Vertex, "vs") => 0,
            (ShaderStage::Fragment, "fs") => 1,
            _ => return Err("Unexpected quad shader entry point".into()),
        };
        names[stage] =
            Some(name.map_err(|error| format!("Could not translate HLSL entry: {error:?}"))?);
    }
    let [Some(vertex), Some(fragment)] = names else {
        return Err("Missing HLSL shader entry point".into());
    };
    println!("{vertex} {fragment}\n{source}");
    Ok(())
}
