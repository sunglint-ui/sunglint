use std::fmt::Write as _;

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{AddressSpace, Scalar, ScalarKind, TypeInner, VectorSize};

const CONTEXT: &str = "
struct PaintContext {
  size: vec2f,
  scale: f32,
}
var<private> paint: PaintContext;
var<private> sunglintPaintTime: f32;
fn paintTime() -> f32 { return sunglintPaintTime; }
";
const UNIFORMS: &str = "var<private> uniforms: Uniforms;\n";
const CHECK_ENTRY: &str = "
@fragment fn sunglintCheckPaint(@location(0) uv: vec2f) -> @location(0) vec4f {
  return shade(uv);
}
";

pub(crate) fn reflect(source: &str) -> Result<(), Box<dyn std::error::Error>> {
    let base = format!("{source}\n{CONTEXT}");
    let with_uniforms = format!("{base}{UNIFORMS}{CHECK_ENTRY}");
    let (module, has_uniforms) = match naga::front::wgsl::parse_str(&with_uniforms) {
        Ok(module) => (module, true),
        Err(error) => match naga::front::wgsl::parse_str(&format!("{base}{CHECK_ENTRY}")) {
            Ok(module)
                if !module
                    .global_variables
                    .iter()
                    .any(|(_, var)| var.name.as_deref() == Some("uniforms")) =>
            {
                (module, false)
            }
            _ => return Err(error.emit_to_string(&with_uniforms).into()),
        },
    };
    if module.entry_points.len() != 1
        || !module.overrides.is_empty()
        || module
            .global_variables
            .iter()
            .any(|(_, var)| var.space != AddressSpace::Private)
    {
        return Err(
            "A paint shader defines shade and may use helpers, constants and private variables."
                .into(),
        );
    }
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module)?;
    let (shade, _) = module
        .functions
        .iter()
        .find(|(_, function)| function.name.as_deref() == Some("shade"))
        .ok_or("A paint shader requires fn shade(uv: vec2f) -> vec4f.")?;
    let uses_time = module.global_variables.iter().any(|(handle, var)| {
        var.name.as_deref() == Some("sunglintPaintTime") && !info[shade][handle].is_empty()
    });

    let mut fields = Vec::new();
    let mut values = Vec::new();
    let mut uniform_words = 0;
    if has_uniforms {
        let (_, uniforms) = module
            .global_variables
            .iter()
            .find(|(_, var)| var.name.as_deref() == Some("uniforms"))
            .ok_or("Missing paint uniform storage.")?;
        let TypeInner::Struct { members, span } = &module.types[uniforms.ty].inner else {
            return Err("Paint Uniforms must be a WGSL struct.".into());
        };
        uniform_words = span.div_ceil(4);
        for member in members {
            let name = member
                .name
                .as_deref()
                .ok_or("Expected a named paint uniform.")?;
            let (kind, components) = uniform_type(&module.types[member.ty].inner)
                .ok_or_else(|| format!("Unsupported type for paint uniform {name}."))?;
            let offset = member.offset / 4;
            fields.push(format!(
                r#"{{"name":"{name}","kind":"{kind}","offset":{offset}}}"#
            ));
            let value = |word| format!("sunglintPaintWord(offset + {word}u)");
            let expression = match components {
                1 if kind == "u32" => value(offset),
                1 => format!("bitcast<{kind}>({})", value(offset)),
                _ => {
                    let scalars = (0..components)
                        .map(|index| format!("bitcast<f32>({})", value(offset + index)))
                        .collect::<Vec<_>>()
                        .join(", ");
                    format!("{kind}({scalars})")
                }
            };
            values.push(expression);
        }
    }
    let mut wgsl = base;
    if has_uniforms {
        wgsl.push_str(UNIFORMS);
    }
    wgsl.push_str("fn preparePaint(offset: u32, size: vec2f, scale: f32) {\n  paint = PaintContext(size, scale);\n");
    if has_uniforms {
        writeln!(wgsl, "  uniforms = Uniforms({});", values.join(", "))?;
    }
    if uses_time {
        writeln!(
            wgsl,
            "  sunglintPaintTime = bitcast<f32>(sunglintPaintWord(offset + {uniform_words}u));"
        )?;
    }
    wgsl.push_str("}\n");
    println!(
        r#"{{"uniformWords":{uniform_words},"usesTime":{uses_time},"fields":[{}]}}"#,
        fields.join(",")
    );
    print!("{wgsl}");
    Ok(())
}

fn uniform_type(ty: &TypeInner) -> Option<(&'static str, u32)> {
    match *ty {
        TypeInner::Scalar(Scalar { width: 4, kind }) => match kind {
            ScalarKind::Float => Some(("f32", 1)),
            ScalarKind::Sint => Some(("i32", 1)),
            ScalarKind::Uint => Some(("u32", 1)),
            _ => None,
        },
        TypeInner::Vector {
            size,
            scalar:
                Scalar {
                    width: 4,
                    kind: ScalarKind::Float,
                },
        } => Some(match size {
            VectorSize::Bi => ("vec2f", 2),
            VectorSize::Tri => ("vec3f", 3),
            VectorSize::Quad => ("vec4f", 4),
        }),
        _ => None,
    }
}
