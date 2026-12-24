//! Runtime WGSL validation and translation for portable custom GPU passes (Metal MSL & D3D12 HLSL).
//!
//! Standardized `group(0)` binding contract:
//! - `binding(0)`: `var<uniform>` `PassViewport` (32 bytes: origin.xy, size.xy, scale, time, params0, params1)
//! - `binding(1)`: `var<uniform>` user uniform block (optional)
//! - `binding(2)`: `var<storage, read>` `data0` (optional)
//! - `binding(3)`: `var<storage, read>` `data1` (optional)
//! - `binding(4)`: `var<storage, read_write>` `rwData` (optional)

use naga::valid::{Capabilities, ModuleInfo, ValidationFlags, Validator};
use naga::{AddressSpace, ArraySize, Module, ShaderStage, StorageAccess, TypeInner};

use crate::node_api::Result;

#[allow(dead_code)]
pub(crate) const SIZES_SLOT: u8 = 5;

#[allow(dead_code)]
pub(crate) struct ValidatedCustomPass {
    pub(crate) module: Module,
    pub(crate) info: ModuleInfo,
    pub(crate) has_compute: bool,
    pub(crate) runtime_sized_slots: Vec<u8>,
    /// Bitmask of `@group(0) @binding(0..=4)` actually referenced by `vs` or `fs`.
    pub(crate) graphics_bindings: u8,
    /// Bitmask of `@group(0) @binding(0..=4)` actually referenced by `cs`.
    pub(crate) compute_bindings: u8,
}

pub(crate) fn validate_custom_pass(wgsl: &str) -> Result<ValidatedCustomPass> {
    let module = naga::front::wgsl::parse_str(wgsl)
        .map_err(|error| format!("WGSL parse error:\n{}", error.emit_to_string(wgsl)))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty())
        .validate(&module)
        .map_err(|error| format!("WGSL validation error:\n{}", error.emit_to_string(wgsl)))?;

    let mut has_vertex = false;
    let mut has_fragment = false;
    let mut has_compute = false;
    for entry in &module.entry_points {
        match (entry.stage, entry.name.as_str()) {
            (ShaderStage::Vertex, "vs") => has_vertex = true,
            (ShaderStage::Fragment, "fs") => has_fragment = true,
            (ShaderStage::Compute, "cs") => has_compute = true,
            (stage, name) => {
                return Err(format!(
                    "Unsupported custom pass entry point {stage:?} \"{name}\". Expected vs, fs, and optional cs."
                )
                .into());
            }
        }
    }
    if !has_vertex || !has_fragment {
        return Err("Custom pass WGSL must define both @vertex fn vs and @fragment fn fs.".into());
    }

    let mut runtime_sized_slots = Vec::new();
    for (_, global) in module.global_variables.iter() {
        let Some(binding) = global.binding else {
            continue;
        };
        if binding.group != 0 {
            return Err(format!(
                "Custom pass bindings must use @group(0); found @group({}) @binding({}).",
                binding.group, binding.binding
            )
            .into());
        }
        let ty = &module.types[global.ty].inner;
        let is_runtime_array = matches!(
            ty,
            TypeInner::Array {
                size: ArraySize::Dynamic,
                ..
            }
        ) || matches!(ty, TypeInner::Struct { members, .. } if members.last().is_some_and(|m| matches!(
            module.types[m.ty].inner,
            TypeInner::Array { size: ArraySize::Dynamic, .. }
        )));

        match (binding.binding, global.space) {
            (0, AddressSpace::Uniform) | (1, AddressSpace::Uniform) => {}
            (slot @ 2..=3, AddressSpace::Storage { access }) if access == StorageAccess::LOAD => {
                if is_runtime_array {
                    runtime_sized_slots.push(slot as u8);
                }
            }
            (4, AddressSpace::Storage { access }) if access.contains(StorageAccess::STORE) => {
                if is_runtime_array {
                    runtime_sized_slots.push(4);
                }
            }
            _ => {
                return Err(format!(
                    "Invalid custom pass binding at @group(0) @binding({}) with address space {:?}. \
                     Expected: 0..1 uniform, 2..3 storage<read>, 4 storage<read_write>.",
                    binding.binding, global.space
                )
                .into());
            }
        }
    }

    let mut graphics_bindings = 0u8;
    let mut compute_bindings = 0u8;
    for (ep_index, entry) in module.entry_points.iter().enumerate() {
        let ep_info = info.get_entry_point(ep_index);
        for (handle, global) in module.global_variables.iter() {
            let Some(binding) = global.binding else {
                continue;
            };
            if ep_info[handle].is_empty() {
                continue;
            }
            let bit = 1u8 << binding.binding;
            match entry.stage {
                ShaderStage::Vertex | ShaderStage::Fragment => graphics_bindings |= bit,
                ShaderStage::Compute => compute_bindings |= bit,
                _ => {}
            }
        }
    }

    Ok(ValidatedCustomPass {
        module,
        info,
        has_compute,
        runtime_sized_slots,
        graphics_bindings,
        compute_bindings,
    })
}

#[cfg(target_os = "macos")]
pub(crate) struct TranslatedMsl {
    pub(crate) source: String,
    pub(crate) vertex: String,
    pub(crate) fragment: String,
    pub(crate) compute: Option<String>,
    pub(crate) compute_workgroup_size: [u32; 3],
    pub(crate) runtime_sized_slots: Vec<u8>,
}

#[cfg(target_os = "macos")]
pub(crate) fn translate_to_msl(wgsl: &str) -> Result<TranslatedMsl> {
    use naga::back::msl::{self, BindTarget, EntryPointResources};
    use naga::proc::{BoundsCheckPolicies, BoundsCheckPolicy};
    use naga::ResourceBinding;

    let validated = validate_custom_pass(wgsl)?;
    let mut resources = EntryPointResources {
        sizes_buffer: if validated.runtime_sized_slots.is_empty() {
            None
        } else {
            Some(SIZES_SLOT)
        },
        ..Default::default()
    };
    for (_, global) in validated.module.global_variables.iter() {
        let Some(binding) = global.binding else {
            continue;
        };
        resources.resources.insert(
            ResourceBinding {
                group: binding.group,
                binding: binding.binding,
            },
            BindTarget {
                buffer: Some(binding.binding as u8),
                ..Default::default()
            },
        );
    }

    let options = msl::Options {
        lang_version: (2, 3),
        fake_missing_bindings: false,
        bounds_check_policies: BoundsCheckPolicies {
            buffer: BoundsCheckPolicy::Restrict,
            ..Default::default()
        },
        per_entry_point_map: validated
            .module
            .entry_points
            .iter()
            .map(|entry| (entry.name.clone(), resources.clone()))
            .collect(),
        ..Default::default()
    };

    let (source, translation) = msl::write_string(
        &validated.module,
        &validated.info,
        &options,
        &msl::PipelineOptions::default(),
    )
    .map_err(|error| format!("MSL translation failed: {error}"))?;

    let mut vertex = None;
    let mut fragment = None;
    let mut compute = None;
    let mut compute_workgroup_size = [1u32, 1, 1];
    for (entry, name) in validated
        .module
        .entry_points
        .iter()
        .zip(translation.entry_point_names)
    {
        let resolved = name.map_err(|error| format!("MSL entry point error: {error:?}"))?;
        match entry.stage {
            ShaderStage::Vertex => vertex = Some(resolved),
            ShaderStage::Fragment => fragment = Some(resolved),
            ShaderStage::Compute => {
                compute = Some(resolved);
                compute_workgroup_size = entry.workgroup_size;
            }
            _ => {}
        }
    }

    Ok(TranslatedMsl {
        source,
        vertex: vertex.ok_or("Missing translated MSL vertex entry point.")?,
        fragment: fragment.ok_or("Missing translated MSL fragment entry point.")?,
        compute,
        compute_workgroup_size,
        runtime_sized_slots: validated.runtime_sized_slots,
    })
}

#[cfg(windows)]
pub(crate) struct TranslatedHlsl {
    pub(crate) source: String,
    pub(crate) vertex: String,
    pub(crate) fragment: String,
    pub(crate) compute: Option<String>,
    pub(crate) graphics_bindings: u8,
    pub(crate) compute_bindings: u8,
}

#[cfg(windows)]
pub(crate) fn translate_to_hlsl(wgsl: &str) -> Result<TranslatedHlsl> {
    use naga::back::hlsl;

    let validated = validate_custom_pass(wgsl)?;
    let mut binding_map = hlsl::BindingMap::default();
    for (_, global) in validated.module.global_variables.iter() {
        let Some(binding) = global.binding else {
            continue;
        };
        let register = match (binding.binding, global.space) {
            (0, AddressSpace::Uniform) => 0,        // b0: PassViewport
            (1, AddressSpace::Uniform) => 1,        // b1: user uniforms
            (2, AddressSpace::Storage { .. }) => 0, // t0: data0
            (3, AddressSpace::Storage { .. }) => 1, // t1: data1
            (4, AddressSpace::Storage { .. }) => 0, // u0: rwData (UAV)
            _ => unreachable!("bindings validated above"),
        };
        binding_map.insert(
            binding,
            hlsl::BindTarget {
                register,
                ..Default::default()
            },
        );
    }

    let options = hlsl::Options {
        shader_model: hlsl::ShaderModel::V5_1,
        binding_map,
        fake_missing_bindings: false,
        special_constants_binding: Some(hlsl::BindTarget {
            register: 2, // b2: Naga special constants
            ..Default::default()
        }),
        ..Default::default()
    };

    let mut source = String::new();
    let pipeline = hlsl::PipelineOptions::default();
    let reflection = hlsl::Writer::new(&mut source, &options, &pipeline)
        .write(&validated.module, &validated.info, None)
        .map_err(|error| format!("HLSL translation failed: {error}"))?;

    let mut vertex = None;
    let mut fragment = None;
    let mut compute = None;
    for (entry, name) in validated
        .module
        .entry_points
        .iter()
        .zip(reflection.entry_point_names)
    {
        let resolved = name.map_err(|error| format!("HLSL entry point error: {error:?}"))?;
        match entry.stage {
            ShaderStage::Vertex => vertex = Some(resolved),
            ShaderStage::Fragment => fragment = Some(resolved),
            ShaderStage::Compute => compute = Some(resolved),
            _ => {}
        }
    }

    Ok(TranslatedHlsl {
        source,
        vertex: vertex.ok_or("Missing translated HLSL vertex entry point.")?,
        fragment: fragment.ok_or("Missing translated HLSL fragment entry point.")?,
        compute,
        graphics_bindings: validated.graphics_bindings,
        compute_bindings: validated.compute_bindings,
    })
}
