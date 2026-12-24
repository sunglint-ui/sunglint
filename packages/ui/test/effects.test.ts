import { describe, expect, test } from "bun:test"
import {
  MAX_BACKDROP_DISPLACEMENT_LOGICAL, builtinBlurShader, builtinGlassShader, createAnimatedValue,
  createSignal, defineBackdropShader, defineShaderPaint, lookupEffect, registerEffect,
} from "../src"
import {
  Compositor, isBackdrop, lookupBackdropShader, quadBackdropShader, resolveBackdropEffectBinding,
  resolvePaintEffectBinding, type Batch,
} from "../src/host"
import { PaintUniforms } from "../src/render/paint-uniforms"
import type { Color } from "../src/render/color"

const identityColor = (source: unknown): Color => {
  if (typeof source === "string" && source.startsWith("#")) return source as Color
  if (source === "glassTint") return "#ffffff2e"
  if (source === "accent") return "#2563eb"
  if (source === "transparent") return "#00000000"
  return "#000000ff"
}

describe("Phase 1: defineBackdropShader, registerEffect, and unified PaintUniforms", () => {
  test("pre-registers built-in blur and glass backdrop shaders", () => {
    const blur = lookupEffect("blur")
    const glass = lookupEffect("glass")
    expect(blur?.stage).toBe("backdrop")
    expect(glass?.stage).toBe("backdrop")
    expect(lookupBackdropShader(builtinBlurShader.id)).toBe(builtinBlurShader)
    expect(lookupBackdropShader(builtinGlassShader.id)).toBe(builtinGlassShader)
    expect(builtinBlurShader.maxDisplacement).toBe(0)
    expect(builtinGlassShader.maxDisplacement).toBe(40)
    expect(quadBackdropShader(builtinGlassShader)).toContain("fn shadeBackdrop")
    expect(quadBackdropShader(builtinGlassShader, true)).toContain("texture_2d<u32>")
  })

  test("clamps custom backdrop maxDisplacement and preserves needsBlur=false", () => {
    const magnifier = defineBackdropShader({
      name: "test-magnifier",
      uniformWords: 1,
      usesTime: false,
      maxDisplacement: 200,
      needsBlur: false,
      fields: [{ name: "zoom", kind: "f32", offset: 0 }] as const,
      wgsl: `
        var<private> _zoom: f32;
        fn preparePaint(offset: u32, _size: vec2f, _scale: f32) {
          _zoom = bitcast<f32>(sunglintPaintWord(offset + 0u));
        }
        fn shadeBackdrop(_uv: vec2f) -> vec4f {
          return sunglintSampleOriginal(vec2f(0.0));
        }
      `,
    })
    expect(magnifier.maxDisplacement).toBe(MAX_BACKDROP_DISPLACEMENT_LOGICAL)
    expect(magnifier.needsBlur).toBe(false)
    expect(lookupBackdropShader(magnifier.id)).toBe(magnifier)

    registerEffect("test-magnifier", {
      stage: "backdrop",
      shader: magnifier,
      defaults: { zoom: 1.5 },
    })
    const resolved = resolveBackdropEffectBinding({ name: "test-magnifier", params: { zoom: 2.0 } }, identityColor)
    expect(resolved.needsBlur).toBe(false)
    expect(resolved.sigma).toBe(0)
    expect(resolved.maxDisplacement).toBe(MAX_BACKDROP_DISPLACEMENT_LOGICAL)
    expect(resolved.paint.uniforms).toEqual([2.0])
  })

  test("rejects mismatched stage resolution between paint and backdrop effects", () => {
    const customPaint = defineShaderPaint({
      name: "test-aura-p1",
      uniformWords: 1,
      usesTime: false,
      fields: [{ name: "intensity", kind: "f32", offset: 0 }] as const,
      wgsl: `
        var<private> _intensity: f32;
        fn preparePaint(offset: u32, _size: vec2f, _scale: f32) { _intensity = bitcast<f32>(sunglintPaintWord(offset)); }
        fn shade(_uv: vec2f) -> vec4f { return vec4f(_intensity, 0.0, 0.0, 1.0); }
      `,
    })
    registerEffect("test-aura-p1", { stage: "paint", shader: customPaint, defaults: { intensity: 0.5 } })
    expect(() => resolvePaintEffectBinding({ name: "glass" }, identityColor)).toThrow(/backdrop effect/)
    expect(() => resolveBackdropEffectBinding({ name: "test-aura-p1" }, identityColor)).toThrow(/not a backdrop effect/)
    const paint = resolvePaintEffectBinding({ name: "test-aura-p1", params: { intensity: 0.9 } }, identityColor)
    expect(paint.shader).toBe(customPaint)
    expect(paint.uniforms).toEqual([0.9])
  })

  test("PaintUniforms encodes BackdropPaint uniforms reactively for shader batches", () => {
    const refraction = createAnimatedValue(16)
    const [spotX, setSpotX] = createSignal(0.25)
    const resolved = resolveBackdropEffectBinding({
      name: "glass",
      params: { blur: 6, refraction, spotX: { get: spotX }, spotIntensity: 0.8 },
    }, identityColor)

    const uniforms = new PaintUniforms(() => {})
    const entry = uniforms.retain(resolved.paint)
    expect(entry.paint.shader.id).toBe(builtinGlassShader.id)
    expect(resolved.maxDisplacement).toBe(40)
    expect(resolved.needsBlur).toBe(true)

    uniforms.update(0)
    const floats = new Float32Array(16)
    uniforms.table.flush((buf, off, len) => {
      floats.set(new Float32Array(buf, off, len / 4))
    }, true)
    // field offsets: tint[0..3], refraction[4], vibrancy[5], rim[6], spotX[7], spotY[8], spotIntensity[9]
    expect(floats[4]).toBeCloseTo(16, 4)
    expect(floats[7]).toBeCloseTo(0.25, 4)
    expect(floats[9]).toBeCloseTo(0.8, 4)

    setSpotX(0.75)
    refraction.set(24)
    uniforms.update(16)
    uniforms.table.flush((buf, off, len) => {
      floats.set(new Float32Array(buf, off, len / 4))
    }, true)
    expect(floats[4]).toBeCloseTo(24, 4)
    expect(floats[7]).toBeCloseTo(0.75, 4)
    uniforms.release(entry)
  })

  test("Compositor expands backdrop sample area by maxDisplacement and skips blur filter sizing when needsBlur=false", () => {
    const compositor = new Compositor()
    const viewport = { width: 800, height: 600, pixelWidth: 800, pixelHeight: 600 }
    const batches: Batch[] = [
      {
        start: 0, count: 1, shader: builtinBlurShader.id,
        backdrop: { sigma: 6, maxDisplacement: 0, needsBlur: true, measure: () => ({ x: 100, y: 100, width: 200, height: 100 }) },
      },
      {
        start: 1, count: 1, shader: builtinGlassShader.id,
        backdrop: { sigma: 6, maxDisplacement: 40, needsBlur: true, measure: () => ({ x: 100, y: 100, width: 200, height: 100 }) },
      },
      {
        start: 2, count: 1, shader: 999,
        backdrop: { sigma: 0, maxDisplacement: 12, needsBlur: false, measure: () => ({ x: 100, y: 100, width: 200, height: 100 }) },
      },
    ]
    const plan = compositor.plan(batches, viewport)
    const bd = plan.commands.filter(isBackdrop)
    expect(bd.length).toBe(3)
    // Pure blur: pad = 3*6 + 3 = 21 -> width = 200 + 42 = 242
    expect(bd[0].bounds.width).toBe(242)
    expect(bd[0].needsBlur).toBe(true)
    // Glass: pad = 3*6 + 40 + 3 = 61 -> width = 200 + 122 = 322
    expect(bd[1].bounds.width).toBe(322)
    expect(bd[1].maxDisplacement).toBe(40)
    expect(bd[1].needsBlur).toBe(true)
    // Non-blur lens: pad = 12 + 3 = 15 -> width = 200 + 30 = 230, filterSize = 1x1
    expect(bd[2].bounds.width).toBe(230)
    expect(bd[2].needsBlur).toBe(false)
    expect(bd[2].filterSize).toEqual({ width: 1, height: 1 })
  })
})
