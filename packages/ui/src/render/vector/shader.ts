export const vectorVertexFloats = 6

export const vectorMeshShader = /* wgsl */ `
struct MeshVaryings {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
}

@vertex fn vs(@location(0) position: vec2f, @location(1) color: vec4f) -> MeshVaryings {
  return MeshVaryings(vec4f(position, 0.0, 1.0), color);
}

@fragment fn fs(input: MeshVaryings) -> @location(0) vec4f {
  return vec4f(input.color.rgb * input.color.a, input.color.a);
}
`
