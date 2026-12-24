import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { builtinProgramsPath, webGl2ProgramsSource } from "../scripts/prepare-webgl2"
import { programsPath as shaderStudioPath, programsSource as shaderStudioSource } from "../../../examples/shader-studio/scripts/prepare-webgl2"
import { builtinBlurShader, builtinGlassShader } from "@sunglint/ui"
import { backdropHorizontalShader, backdropShader, compositeShader, quadBackdropShader, quadPaintShader, quadRecordWords, quadShader } from "@sunglint/ui/host"
import { webGl2BackdropShader, webGl2QuadShader } from "../../ui/src/render/quads"
import { runShaderTool } from "../scripts/shader-tool.mjs"

test("custom paint helpers can use ordinary names in the assembled quad shader", () => {
  const name = "Paint with its own edge and coverage"
  const wrapped = runShaderTool(`
    fn edge(x: f32) -> f32 { return 0.25 + x * 0.25; }
    fn quadCoverage(uv: vec2f) -> f32 { return edge(uv.x); }
    fn shade(uv: vec2f) -> vec4f { return vec4f(quadCoverage(uv), 0.0, 0.0, 1.0); }
  `, ["reflect-paint"], name)
  const split = wrapped.indexOf("\n")
  const wgsl = quadPaintShader({ ...JSON.parse(wrapped.slice(0, split)), id: 1, name, wgsl: wrapped.slice(split + 1) })
  const strides = Object.values(quadRecordWords).join(" ") + "\n"
  for (const target of ["msl", "hlsl"]) {
    expect(runShaderTool(strides + quadShader, [target, "quad"], "UI quads")).not.toBeEmpty()
    expect(runShaderTool(strides + backdropShader, [target, "backdrop"], "Liquid glass backdrop")).not.toBeEmpty()
    expect(runShaderTool(strides + wgsl, [target, "quad"], name)).not.toBeEmpty()
  }
})

test("registered backdrop helpers translate to Metal, HLSL and WebGL2", () => {
  const strides = Object.values(quadRecordWords).join(" ") + "\n"
  for (const shader of [builtinBlurShader, builtinGlassShader]) {
    for (const target of ["msl", "hlsl"]) {
      expect(runShaderTool(strides + quadBackdropShader(shader), [target, "backdrop"], shader.name)).not.toBeEmpty()
    }
    const glsl = JSON.parse(runShaderTool(quadBackdropShader(shader, true), ["webgl2"], shader.name))
    expect(glsl.fragment).toContain("void main")
  }
})

test("subtree composites translate to Metal and HLSL with the shared viewport and texture bindings", () => {
  const input = Object.values(quadRecordWords).join(" ") + "\n" + compositeShader
  for (const target of ["msl", "hlsl"]) {
    expect(runShaderTool(input, [target, "composite"], "subtree composite")).not.toBeEmpty()
  }
})

test("WebGL2 paint generation reflects the indexed quad tables and paint uniforms", () => {
  const name = "Animated WebGL2 paint"
  const reflected = runShaderTool(`
    struct Uniforms { tint: vec4f }
    fn shade(uv: vec2f) -> vec4f { return uniforms.tint * (uv.x + paintTime()); }
  `, ["reflect-paint"], name)
  const split = reflected.indexOf("\n")
  const wgsl = quadPaintShader({
    ...JSON.parse(reflected.slice(0, split)), id: 1, name, wgsl: reflected.slice(split + 1),
  }, true)
  const program = JSON.parse(runShaderTool(wgsl, ["webgl2"], name))
  expect(program.vertex).toStartWith("#version 300 es")
  expect(program.fragment).toStartWith("#version 300 es")
  expect(program.vertex).toContain(program.firstInstance)
  expect(new Set(Object.values(program.textures))).toEqual(new Set([0, 1, 2, 3, 4, 5]))
})

test("built-in WebGL2 shaders translate to GLSL ES 3.00 with expected texture units", () => {
  const cases = [
    { name: "WebGL2 quads", source: webGl2QuadShader, units: [0, 1, 2, 3, 5], instanced: true },
    { name: "WebGL2 composite", source: compositeShader, units: [5], instanced: false },
    { name: "WebGL2 backdrop", source: webGl2BackdropShader, units: [0, 1, 2, 3, 5, 6], instanced: true },
    { name: "WebGL2 horizontal blur", source: backdropHorizontalShader, units: [5], instanced: false },
  ] as const
  for (const item of cases) {
    const program = JSON.parse(runShaderTool(item.source, ["webgl2"], item.name))
    expect(program.vertex).toStartWith("#version 300 es")
    expect(program.fragment).toStartWith("#version 300 es")
    if (item.instanced) expect(program.vertex).toContain(program.firstInstance)
    expect(new Set(Object.values(program.textures))).toEqual(new Set(item.units))
  }
})

test("@sunglint/web ships WebGL2 programs that match the current WGSL", () => {
  // Refresh with: bun packages/native/scripts/prepare-webgl2.ts
  expect(readFileSync(builtinProgramsPath, "utf8")).toBe(webGl2ProgramsSource())
})

test("Shader Studio ships WebGL2 programs that match its WGSL", () => {
  // Refresh with: bun examples/shader-studio/scripts/prepare-webgl2.ts
  expect(readFileSync(shaderStudioPath, "utf8")).toBe(shaderStudioSource())
})
