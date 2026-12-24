import { defineShaderPaint } from "@sunglint/ui"

// Custom fragment material bound directly to style.fill (with reactive uniforms & GPU clock)
export const auroraPaint = defineShaderPaint({
  name: "aurora-card",
  uniformWords: 6,
  usesTime: true,
  fields: [
    { name: "tint", kind: "vec4f", offset: 0 },
    { name: "speed", kind: "f32", offset: 4 },
    { name: "freq", kind: "f32", offset: 5 },
  ] as const,
  wgsl: `
    var<private> tint: vec4f;
    var<private> speed: f32;
    var<private> freq: f32;
    var<private> t: f32;
    fn preparePaint(offset: u32, _size: vec2f, _scale: f32) {
      tint = vec4f(
        bitcast<f32>(sunglintPaintWord(offset + 0u)),
        bitcast<f32>(sunglintPaintWord(offset + 1u)),
        bitcast<f32>(sunglintPaintWord(offset + 2u)),
        bitcast<f32>(sunglintPaintWord(offset + 3u)),
      );
      speed = bitcast<f32>(sunglintPaintWord(offset + 4u));
      freq = bitcast<f32>(sunglintPaintWord(offset + 5u));
      t = bitcast<f32>(sunglintPaintWord(offset + 6u));
    }
    fn shade(uv: vec2f) -> vec4f {
      let wave = 0.5 + 0.5 * sin(uv.x * freq + t * speed);
      return vec4f(mix(vec3f(0.05, 0.08, 0.16), tint.rgb, wave), 1.0);
    }
  `,
})
