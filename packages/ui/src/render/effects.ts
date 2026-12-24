import type { ReadonlySignal } from "../runtime/reactive"
import type { NumberSource } from "../runtime/views"
import { AnimatedValue, isMappedSource, readNumberSource } from "./animation"
import { colorChannels, rawColor, type Color, type RawColor } from "./color"
import { MAX_GLASS_DISPLACEMENT_LOGICAL } from "./quads"
import {
  defineBackdropShader,
  type BackdropPaint,
  type BackdropShader,
  type PaintShader,
  type ShaderPaint,
  type UniformField,
  type UniformInput,
} from "./shader-paint"
import { constantPaintColor, type PaintColor, type ThemeColor } from "./theme"

type EffectColorSource = PaintColor | ReadonlySignal<PaintColor>

export type EffectStage = "paint" | "backdrop"

export type EffectScalarValue = NumberSource | ReadonlySignal<number | AnimatedValue>
export type EffectParamValue =
  | EffectScalarValue
  | string
  | EffectColorSource
  | readonly EffectScalarValue[]
  | ReadonlySignal<EffectScalarValue | string | EffectColorSource | readonly EffectScalarValue[]>

/** Compiled or runtime-authored reference to a registered shader effect and its parameter overrides. */
export interface EffectSpec {
  readonly name: string
  readonly params?: Readonly<Record<string, EffectParamValue>>
}

export interface RegisteredPaintEffect {
  readonly stage: "paint"
  readonly name: string
  readonly shader: PaintShader
  readonly defaults?: Readonly<Record<string, EffectParamValue>>
}

export interface RegisteredBackdropEffect {
  readonly stage: "backdrop"
  readonly name: string
  readonly shader: BackdropShader
  readonly defaults?: Readonly<Record<string, EffectParamValue>>
  /** Resolve Gaussian blur sigma (CSS px) from merged parameters. Defaults to `params.blur ?? 0`. */
  readonly sigma?: (params: Readonly<Record<string, EffectParamValue>>) => EffectScalarValue
  /** Fallback solid fill used when the frame degradation controller disables backdrop passes. */
  readonly fallbackFill?: (params: Readonly<Record<string, EffectParamValue>>) => EffectColorSource | undefined
}

export type RegisteredEffect = RegisteredPaintEffect | RegisteredBackdropEffect

const effects = new Map<string, RegisteredEffect>()

/** Register a named Paint or Backdrop shader effect so Tailwind `@utility` presets can bind to it. */
export function registerEffect(
  name: string,
  definition: Omit<RegisteredPaintEffect, "name"> | Omit<RegisteredBackdropEffect, "name">,
): void {
  const key = name.trim()
  if (!key) throw new Error("Effect name must be a non-empty string.")
  effects.set(key, { ...definition, name: key } as RegisteredEffect)
}

/** Look up a registered shader effect by name. */
export function lookupEffect(name: string): RegisteredEffect | undefined {
  return effects.get(name)
}

/** List all registered shader effects (useful for diagnostics and shader precompilation). */
export function registeredEffects(): readonly RegisteredEffect[] {
  return [...effects.values()]
}

/** Built-in Gaussian backdrop blur shader with optional translucent color tint. */
export const builtinBlurShader = defineBackdropShader({
  name: "sunglint:blur",
  uniformWords: 4,
  usesTime: false,
  maxDisplacement: 0,
  needsBlur: true,
  fields: [
    { name: "tint", kind: "vec4f", offset: 0 },
  ] as const,
  wgsl: /* wgsl */ `
var<private> _sunglintBlurTint: vec4f;

fn preparePaint(offset: u32, _size: vec2f, _scale: f32) {
  _sunglintBlurTint = vec4f(
    bitcast<f32>(sunglintPaintWord(offset + 0u)),
    bitcast<f32>(sunglintPaintWord(offset + 1u)),
    bitcast<f32>(sunglintPaintWord(offset + 2u)),
    bitcast<f32>(sunglintPaintWord(offset + 3u)),
  );
}

fn shadeBackdrop(_uv: vec2f) -> vec4f {
  let blurred = sunglintSampleBlurred(vec2f(0.0));
  let rgb = mix(blurred.rgb, _sunglintBlurTint.rgb, _sunglintBlurTint.a);
  return vec4f(rgb, blurred.a);
}
`,
})

/** Built-in Apple-inspired Liquid Glass optical backdrop shader driven via `paintUniforms`. */
export const builtinGlassShader = defineBackdropShader({
  name: "sunglint:glass",
  uniformWords: 10,
  usesTime: false,
  maxDisplacement: MAX_GLASS_DISPLACEMENT_LOGICAL,
  needsBlur: true,
  fields: [
    { name: "tint", kind: "vec4f", offset: 0 },
    { name: "refraction", kind: "f32", offset: 4 },
    { name: "vibrancy", kind: "f32", offset: 5 },
    { name: "rim", kind: "f32", offset: 6 },
    { name: "spotX", kind: "f32", offset: 7 },
    { name: "spotY", kind: "f32", offset: 8 },
    { name: "spotIntensity", kind: "f32", offset: 9 },
  ] as const,
  wgsl: /* wgsl */ `
var<private> _sunglintGlassTint: vec4f;
var<private> _sunglintGlassRefraction: f32;
var<private> _sunglintGlassVibrancy: f32;
var<private> _sunglintGlassRim: f32;
var<private> _sunglintGlassSpot: vec3f;

fn preparePaint(offset: u32, _size: vec2f, _scale: f32) {
  _sunglintGlassTint = vec4f(
    bitcast<f32>(sunglintPaintWord(offset + 0u)),
    bitcast<f32>(sunglintPaintWord(offset + 1u)),
    bitcast<f32>(sunglintPaintWord(offset + 2u)),
    bitcast<f32>(sunglintPaintWord(offset + 3u)),
  );
  _sunglintGlassRefraction = clamp(bitcast<f32>(sunglintPaintWord(offset + 4u)), 0.0, 32.0);
  _sunglintGlassVibrancy = clamp(bitcast<f32>(sunglintPaintWord(offset + 5u)), 0.0, 2.0);
  _sunglintGlassRim = clamp(bitcast<f32>(sunglintPaintWord(offset + 6u)), 0.0, 1.0);
  _sunglintGlassSpot = vec3f(
    clamp(bitcast<f32>(sunglintPaintWord(offset + 7u)), 0.0, 1.0),
    clamp(bitcast<f32>(sunglintPaintWord(offset + 8u)), 0.0, 1.0),
    clamp(bitcast<f32>(sunglintPaintWord(offset + 9u)), 0.0, 1.0),
  );
}

fn shadeBackdrop(uv: vec2f) -> vec4f {
  let rectSize = sunglintRectSize();
  let halfSize = rectSize * 0.5;
  let localP = (uv - vec2f(0.5)) * rectSize;
  let d = sunglintBoxSdf();
  let normal = sunglintBoxNormal();
  let tint = _sunglintGlassTint;
  let refraction = _sunglintGlassRefraction;
  let vibrancy = _sunglintGlassVibrancy;
  let rim = _sunglintGlassRim;
  let spotStrength = _sunglintGlassSpot.z;

  // Convex superellipse dome profile h(s) = (1 - s^4)^0.25 with C2-smooth plateau transition
  let minHalf = min(halfSize.x, halfSize.y);
  let bevel = clamp(minHalf * 0.44, 10.0, 32.0);
  let distIn = max(-d, 0.0);
  let t = clamp(distIn / bevel, 0.0, 1.0);
  let s = 1.0 - t;
  let s2 = s * s;
  let s4 = s2 * s2;
  let h = pow(max(1.0 - s4, 0.0025), 0.25);
  let slope = min((s2 * s) / max(h * h * h, 0.14), 3.2);
  let n3 = normalize(vec3f(normal * slope, 1.0));

  // Snell's Law refraction (n_air / n_glass = 1 / 1.50) + subtle convex interior magnification
  let cosI = n3.z;
  let sin2T = 0.444444 * max(1.0 - cosI * cosI, 0.0);
  let cosT = sqrt(max(1.0 - sin2T, 0.04));
  let snellK = 0.666667 * cosI - cosT;
  let refractDir = (n3.xy * snellK) / max(0.666667 - snellK * cosI, 0.25);
  let interiorPull = -(localP / max(halfSize, vec2f(1.0))) * (refraction * 0.09 * (1.0 - s2));
  let maxDisp = vec2f(_sunglintMaxDisplacement);
  let refractOffset = clamp(refractDir * (refraction * 1.75 * (0.45 + 0.55 * h)) + interiorPull, -maxDisp, maxDisp);

  // Crisp refracted sample with Cauchy RGB chromatic dispersion along the curved bevel
  let sharpG = sunglintSampleOriginal(refractOffset);
  var sharp = sharpG;
  let dispStrength = clamp(refraction / 14.0, 0.0, 1.6) * s2;
  if (dispStrength > 0.01) {
    let dispOffset = refractOffset * (0.20 * dispStrength);
    let sharpR = sunglintSampleOriginal(refractOffset - dispOffset);
    let sharpB = sunglintSampleOriginal(refractOffset + dispOffset);
    sharp = vec4f(sharpR.r, sharpG.g, sharpB.b, sharpG.a);
  }

  // Blend soft interior Gaussian frost with crystal-clear refracted optics along the lens rim
  var blurred = sharp;
  if (viewport.sigma > 0.0) {
    blurred = sunglintSampleBlurred(refractOffset);
  }
  let blurWeight = clamp(viewport.sigma / 16.0, 0.0, 1.0);
  let rimClarity = mix(0.42, 0.06, blurWeight) + s2 * mix(0.56, 0.52, blurWeight);
  let glassSample = mix(blurred, sharp, clamp(rimClarity, 0.0, 0.96));

  var rgb = glassSample.rgb;
  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  rgb = clamp(mix(vec3f(luma), rgb, vibrancy), vec3f(0.0), vec3f(1.0));
  rgb = mix(rgb, tint.rgb, tint.a);

  // Fresnel thickness depth + subtle inner refraction contrast along shadowed bevel
  let fresnel = pow(1.0 - clamp(n3.z, 0.0, 1.0), 2.1);
  let innerShadow = smoothstep(0.0, 3.5, distIn) * (1.0 - smoothstep(3.5, bevel * 0.65, distIn));
  let shadowDir = clamp(dot(normal, normalize(vec2f(0.55, 0.83))), 0.0, 1.0);
  rgb *= 1.0 - innerShadow * (0.04 + 0.09 * shadowDir) * rim;

  // Sculpted dual opposing-corner specular rim (tight peak + wide Fresnel wrap)
  let lightTL = normalize(vec2f(-0.66, -0.75));
  let lightBR = normalize(vec2f(0.66, 0.75));
  let dotTL = max(dot(normal, lightTL), 0.0);
  let dotBR = max(dot(normal, lightBR), 0.0);
  let specTL = pow(dotTL, 2.2) * 0.55 + pow(dotTL, 7.0) * 0.65;
  let specBR = pow(dotBR, 2.6) * 0.36 + pow(dotBR, 7.5) * 0.42;
  let outerStroke = 1.0 - smoothstep(0.0, 1.8, distIn);
  let innerGlow = (1.0 - smoothstep(0.0, min(bevel * 0.6, 13.0), distIn)) * fresnel;
  let causticTint = mix(vec3f(1.0), clamp(glassSample.rgb * 1.45 + vec3f(0.18), vec3f(0.0), vec3f(1.0)), 0.35);
  let rimLight = outerStroke * (0.09 + specTL * 0.92 + specBR * 0.62) +
                 innerGlow * (0.08 + specTL * 0.36 + specBR * 0.24);
  let topSheen = (1.0 - smoothstep(0.0, 0.38, uv.y)) * 0.045 * rim;
  rgb += causticTint * (rimLight * rim) + vec3f(1.0) * topSheen;

  if (spotStrength > 0.0) {
    let spotUv = _sunglintGlassSpot.xy;
    let aspect = vec2f(rectSize.x / max(min(rectSize.x, rectSize.y), 1.0), rectSize.y / max(min(rectSize.x, rectSize.y), 1.0));
    let delta = (uv - spotUv) * aspect;
    let distSq = dot(delta, delta);
    let internalSpot = exp(-distSq * 4.5) * 0.24;
    let rimSpot = exp(-distSq * 2.4) * (outerStroke * 0.65 + innerGlow * 0.35);
    rgb += vec3f(1.0) * ((internalSpot + rimSpot) * spotStrength);
  }
  return vec4f(clamp(rgb, vec3f(0.0), vec3f(1.0)), glassSample.a);
}
`,
})

// Pre-register built-in optical backdrop effects.
registerEffect("blur", {
  stage: "backdrop",
  shader: builtinBlurShader,
  defaults: {
    blur: 12,
    tint: "transparent" as ThemeColor,
  },
})

registerEffect("glass", {
  stage: "backdrop",
  shader: builtinGlassShader,
  defaults: {
    blur: 5,
    refraction: 18,
    vibrancy: 1.38,
    rim: 0.95,
    tint: "transparent" as ThemeColor,
    spotX: 0.5,
    spotY: 0.5,
    spotIntensity: 0,
  },
})

function isSignalLike(value: unknown): value is ReadonlySignal<unknown> {
  return typeof value === "object" && value !== null && "get" in value && typeof (value as ReadonlySignal<unknown>).get === "function"
}

function coerceUniformField(
  field: UniformField,
  raw: EffectParamValue | undefined,
  resolveColor: (source: EffectColorSource) => Color,
): UniformInput {
  if (raw === undefined) {
    switch (field.kind) {
      case "f32":
      case "i32":
      case "u32":
        return 0
      case "vec2f":
        return [0, 0]
      case "vec3f":
        return [0, 0, 0]
      case "vec4f":
        return [0, 0, 0, 0]
    }
  }
  if (field.kind === "vec4f" || field.kind === "vec3f") {
    if (typeof raw === "string") {
      // A literal name is still a live theme dependency. Retained uniforms own this read, just like signal colours.
      const color = raw as PaintColor
      return constantPaintColor(color) === undefined ? { get: () => resolveColor(color) } : resolveColor(color)
    }
    if (isSignalLike(raw)) {
      return {
        get() {
          const next = raw.get()
          if (typeof next === "string") return resolveColor(next as EffectColorSource)
          return next as readonly [number, number, number, number]
        },
      } as UniformInput
    }
    if (Array.isArray(raw)) return raw as unknown as UniformInput
    return (field.kind === "vec3f" ? [0, 0, 0] : [0, 0, 0, 0]) as UniformInput
  }
  if (field.kind === "vec2f") {
    if (Array.isArray(raw) && raw.length === 2) return raw as unknown as UniformInput
    if (isSignalLike(raw)) return raw as UniformInput
    return [0, 0]
  }
  // Scalar f32 / i32 / u32
  if (typeof raw === "number" || raw instanceof AnimatedValue || isSignalLike(raw) || isMappedSource(raw)) {
    return raw as UniformInput
  }
  return 0
}

function mergeEffectParams(
  defaults: Readonly<Record<string, EffectParamValue>> | undefined,
  overrides: Readonly<Record<string, EffectParamValue>> | undefined,
): Record<string, EffectParamValue> {
  if (!defaults && !overrides) return {}
  if (!overrides) return { ...defaults }
  if (!defaults) return { ...overrides }
  const out: Record<string, EffectParamValue> = { ...defaults }
  for (const key of Object.keys(overrides)) {
    const val = overrides[key]
    if (val !== undefined) out[key] = val
  }
  return out
}

/** Resolve a compiled `EffectSpec` targeting `stage: "paint"` into a `ShaderPaint` ready for `PaintUniforms`. */
export function resolvePaintEffectBinding(
  spec: EffectSpec,
  resolveColor: (source: EffectColorSource) => Color,
): ShaderPaint {
  const registered = effects.get(spec.name)
  if (!registered) {
    throw new Error(`Unknown shader effect "${spec.name}". Register it via registerEffect("${spec.name}", ...).`)
  }
  if (registered.stage !== "paint") {
    throw new Error(`Effect "${spec.name}" is a backdrop effect and must be bound via backdropEffect / --sunglint-backdrop, not paintEffect / --sunglint-paint.`)
  }
  const merged = mergeEffectParams(registered.defaults, spec.params)
  const uniforms = registered.shader.fields.map(field => coerceUniformField(field, merged[field.name], resolveColor))
  return { shader: registered.shader, uniforms, paused: false }
}

export interface ResolvedBackdropEffect {
  readonly paint: BackdropPaint
  readonly sigma: number
  readonly maxDisplacement: number
  readonly needsBlur: boolean
  readonly fallbackColor?: RawColor
}

/** Resolve a compiled `EffectSpec` targeting `stage: "backdrop"` into a `BackdropPaint` + compositor metadata. */
export function resolveBackdropEffectBinding(
  spec: EffectSpec,
  resolveColor: (source: EffectColorSource) => Color,
): ResolvedBackdropEffect {
  const registered = effects.get(spec.name)
  if (!registered) {
    throw new Error(`Unknown backdrop effect "${spec.name}". Register it via registerEffect("${spec.name}", ...).`)
  }
  if (registered.stage !== "backdrop") {
    throw new Error(`Effect "${spec.name}" is a paint effect, not a backdrop effect.`)
  }
  const merged = mergeEffectParams(registered.defaults, spec.params)
  const uniforms = registered.shader.fields.map(field => coerceUniformField(field, merged[field.name], resolveColor))
  // Bind sources once. The uniform table owns the subscription and advances animated
  // inputs only while this effect is retained. Standalone callers can read the initial value.
  const filter: BackdropPaint["filter"] = registered.shader.needsBlur ? {
    read(): NumberSource {
      const raw = registered.sigma ? registered.sigma(merged) : merged.blur
      const value = isSignalLike(raw) ? raw.get() : raw
      if (value instanceof AnimatedValue || isMappedSource(value)) return value
      if (typeof value === "number" && Number.isFinite(value)) return value
      const fallback = registered.defaults?.blur
      return typeof fallback === "number" && Number.isFinite(fallback) ? fallback : 0
    },
  } : undefined
  return {
    paint: { shader: registered.shader, uniforms, paused: false, filter },
    get sigma() { return filter ? filter.sigma ?? Math.max(0, readNumberSource(filter.read(), value => value.peek())) : 0 },
    maxDisplacement: registered.shader.maxDisplacement,
    get needsBlur() { return this.sigma > 0 },
    get fallbackColor() {
      const source = registered.fallbackFill ? registered.fallbackFill(merged) : merged.tint as EffectColorSource | undefined
      if (source === undefined) return
      const color = resolveColor(source)
      return colorChannels(color)[3] > 0 ? rawColor(color) : undefined
    },
  }
}
