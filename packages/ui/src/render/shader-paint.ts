import type { ReadonlySignal } from "../runtime/reactive"
import type { NumberSource } from "../runtime/views"
import type { AnimatedValue } from "./animation"
import type { Color } from "./color"
import type { PaintColor } from "./theme"

type Scalar = number | AnimatedValue | Extract<NumberSource, { map: unknown }>
type ScalarInput = Scalar | ReadonlySignal<Scalar>
type UniformTypes = {
  f32: Scalar
  i32: Scalar
  u32: Scalar
  vec2f: readonly [ScalarInput, ScalarInput]
  vec3f: readonly [ScalarInput, ScalarInput, ScalarInput] | Color
  vec4f: readonly [ScalarInput, ScalarInput, ScalarInput, ScalarInput] | Color
}

export type UniformKind = keyof UniformTypes
export type UniformInput<K extends UniformKind = UniformKind> = UniformTypes[K] | ReadonlySignal<UniformTypes[K]>

export interface UniformField {
  readonly name: string
  readonly kind: UniformKind
  readonly offset: number
}

/** Shared upper bound (in logical pixels per axis) on backdrop shader sampling displacement.
 * Encoded as a whole-pixel upper bound in `packages/native/draw_stream.rs`. */
export const MAX_BACKDROP_DISPLACEMENT_LOGICAL = 48

export function backdropDisplacement(value: number | undefined): number {
  return Math.max(0, Math.min(MAX_BACKDROP_DISPLACEMENT_LOGICAL, value || 0))
}

export interface PaintShader {
  readonly id: number
  readonly name: string
  readonly wgsl: string
  readonly uniformWords: number
  readonly fields: readonly UniformField[]
  readonly usesTime: boolean
}

export interface ShaderPaint {
  readonly shader: PaintShader
  readonly uniforms: readonly UniformInput[]
  readonly paused: boolean | ReadonlySignal<boolean>
}

export interface BackdropShader extends PaintShader {
  /** Maximum logical-pixel sampling displacement per axis (clamped to `MAX_BACKDROP_DISPLACEMENT_LOGICAL`). */
  readonly maxDisplacement: number
  /** Whether the engine runs a horizontal Gaussian blur pass before invoking this shader. Defaults to `true`. */
  readonly needsBlur: boolean
}

export interface BackdropPaint extends ShaderPaint {
  readonly shader: BackdropShader
  /** Sampled in the same observation as the uniforms. No GPU word is needed for this value. */
  readonly filter?: { read(): NumberSource; sigma?: number }
}

export type ShaderBinding = ShaderPaint | BackdropPaint
export type Paint = PaintColor | ShaderPaint

type UniformBindings<Fields extends readonly UniformField[]> = {
  [Field in Fields[number] as Field["name"]]: UniformInput<Field["kind"]>
}

export interface PaintBindingOptions {
  /** Stop the shader's clock and resume from the same phase. Uniform changes still draw. */
  paused?: boolean | ReadonlySignal<boolean>
}

/** Derive the shared 32-bit FNV-1a ID used by the JS runtime and native shader build. */
export function hashShaderKey(key: string): number {
  let hash = 2166136261
  for (let index = 0; index < key.length; index++) hash = Math.imul(hash ^ key.charCodeAt(index), 16777619)
  const raw = hash >>> 0
  return raw === 0 || raw === 0xffffffff ? 1 : raw
}

const paintShaders = new Map<number, PaintShader>()
const backdropShaders = new Map<number, BackdropShader>()

/** Look up a paint shader defined via `defineShaderPaint()` by its deterministic 32-bit ID. */
export function lookupPaintShader(id: number): PaintShader | undefined {
  return paintShaders.get(id)
}

/** Return all registered `PaintShader` definitions (used by shader precompilation tools). */
export function registeredPaintShaders(): readonly PaintShader[] {
  return [...paintShaders.values()]
}

/** Look up a backdrop shader defined via `defineBackdropShader()` by its deterministic 32-bit ID. */
export function lookupBackdropShader(id: number): BackdropShader | undefined {
  return backdropShaders.get(id)
}

/** Return all registered `BackdropShader` definitions (used by shader precompilation tools). */
export function registeredBackdropShaders(): readonly BackdropShader[] {
  return [...backdropShaders.values()]
}

function packUniformList(
  name: string,
  fields: readonly UniformField[],
  values: Readonly<Record<string, UniformInput | undefined>>,
): readonly UniformInput[] {
  return fields.map(field => {
    const value = values[field.name]
    if (!Object.hasOwn(values, field.name) || value === undefined) {
      throw new TypeError(`Missing uniform "${field.name}" for shader "${name}".`)
    }
    return value
  })
}

/** Used by the WGSL build to create a surface paint program from its reflected uniform layout. */
export function defineShaderPaint<const Fields extends readonly UniformField[]>(
  definition: Omit<PaintShader, "id" | "fields"> & { readonly fields: Fields },
): PaintShader & { bind(values: UniformBindings<Fields>, options?: PaintBindingOptions): ShaderPaint } {
  // The app bundle and the native shader build independently derive the same ID.
  const id = hashShaderKey(definition.name + "\0" + definition.wgsl)
  const shader = {
    ...definition, id,
    bind(values: UniformBindings<Fields>, { paused = false }: PaintBindingOptions = {}): ShaderPaint {
      return {
        shader,
        uniforms: packUniformList(definition.name, definition.fields, values as Readonly<Record<string, UniformInput | undefined>>),
        paused,
      }
    },
  }
  paintShaders.set(id, shader)
  return shader
}

/**
 * Define a portable backdrop WGSL fragment shader bound to any box host via `registerEffect()`.
 *
 * The WGSL body implements `preparePaint(offset: u32, size: vec2f, scale: f32)` and
 * `shadeBackdrop(uv: vec2f) -> vec4f`, with built-in helpers `sunglintSampleOriginal(offsetPx)`,
 * `sunglintSampleBlurred(offsetPx)`, `sunglintBoxSdf()`, `sunglintBoxNormal()`, and `sunglintRectSize()`.
 */
export function defineBackdropShader<const Fields extends readonly UniformField[]>(
  definition: Omit<BackdropShader, "id" | "fields" | "maxDisplacement" | "needsBlur"> & {
    readonly fields: Fields
    readonly maxDisplacement?: number
    readonly needsBlur?: boolean
  },
): BackdropShader & { bind(values: UniformBindings<Fields>, options?: PaintBindingOptions): BackdropPaint } {
  const maxDisplacement = backdropDisplacement(definition.maxDisplacement)
  const needsBlur = definition.needsBlur ?? true
  const id = hashShaderKey("backdrop:" + definition.name + "\0" + maxDisplacement + "\0" + definition.wgsl)
  const shader = {
    ...definition,
    id,
    maxDisplacement,
    needsBlur,
    bind(values: UniformBindings<Fields>, { paused = false }: PaintBindingOptions = {}): BackdropPaint {
      return {
        shader,
        uniforms: packUniformList(definition.name, definition.fields, values as Readonly<Record<string, UniformInput | undefined>>),
        paused,
      }
    },
  }
  backdropShaders.set(id, shader)
  return shader
}
