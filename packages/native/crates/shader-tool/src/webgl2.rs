use std::collections::BTreeMap;

use naga::back::glsl;
use naga::proc::BoundsCheckPolicies;
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{ResourceBinding, ShaderStage};

pub(crate) fn translate(source: &str) -> Result<(), Box<dyn std::error::Error>> {
    let module =
        naga::front::wgsl::parse_str(source).map_err(|error| error.emit_to_string(source))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty())
        .validate(&module)
        .map_err(|error| error.emit_to_string(source))?;
    let options = glsl::Options {
        version: glsl::Version::Embedded {
            version: 300,
            is_webgl: true,
        },
        ..Default::default()
    };
    let mut textures = BTreeMap::new();
    let mut write = |stage, entry: &str| -> Result<String, Box<dyn std::error::Error>> {
        let mut glsl = String::new();
        let pipeline = glsl::PipelineOptions {
            shader_stage: stage,
            entry_point: entry.to_owned(),
            multiview: None,
        };
        let reflection = glsl::Writer::new(
            &mut glsl,
            &module,
            &info,
            &options,
            &pipeline,
            BoundsCheckPolicies::default(),
        )?
        .write()?;
        for (name, mapping) in reflection.texture_mapping {
            let unit = match module.global_variables[mapping.texture].binding {
                Some(ResourceBinding {
                    group: 0,
                    binding: binding @ 1..=5,
                }) => binding - 1,
                Some(ResourceBinding {
                    group: 1,
                    binding: binding @ 1..=2,
                }) => binding + 4,
                _ => return Err(format!("Unsupported WebGL2 texture binding for {name}.").into()),
            };
            textures.insert(name, unit);
        }
        for handle in reflection.uniforms.keys() {
            if module.global_variables[*handle].binding
                != Some(ResourceBinding {
                    group: 0,
                    binding: 0,
                })
            {
                return Err(
                    "WebGL2 paint shaders require their uniform block at group 0 binding 0.".into(),
                );
            }
        }
        Ok(glsl)
    };
    let vertex = write(ShaderStage::Vertex, "vs")?;
    let fragment = write(ShaderStage::Fragment, "fs")?;
    println!(
        "{}",
        serde_json::json!({
            "vertex": vertex,
            "fragment": fragment,
            "textures": textures,
            "firstInstance": glsl::FIRST_INSTANCE_BINDING,
        })
    );
    Ok(())
}
