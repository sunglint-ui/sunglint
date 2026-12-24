@group(0) @binding(0) var sourceSampler: sampler;
@group(0) @binding(1) var source: texture_2d<f32>;

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex fn vs(@builtin(vertex_index) index: u32) -> Varyings {
  let uv = vec2f(f32(index & 1u), f32(index >> 1u));
  return Varyings(vec4f(uv * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), uv);
}

@fragment fn fs(in: Varyings) -> @location(0) vec4f {
  return textureSampleLevel(source, sourceSampler, in.uv, 0.0);
}
