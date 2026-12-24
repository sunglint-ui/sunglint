import { Observation, type ReadonlySignal } from "../runtime/reactive"
import { AnimatedValue, AnimationSampler, animationActive, isMappedSource, readNumberSource } from "./animation"
import { Records } from "./records"
import type { ShaderBinding } from "./shader-paint"
import { readColorChannels } from "./color"
import { invalidateComposition, type Composition } from "./compositor"

export interface PaintUniformBinding {
  readonly paint: ShaderBinding
  readonly offset: number
  readonly words: Uint32Array<ArrayBuffer>
  readonly floats: Float32Array<ArrayBuffer>
  readonly observation: Observation
  readonly compositions: Map<Composition, number>
  /** Ref-counted DrawItems currently referencing this uniform binding (used for dirty-rect attribution). */
  readonly items: Map<object, number>
  references: number
  /** Scheduled work without a new input. A dirty input always forces a full sample. */
  nextFrame: "idle" | "clock" | "sample"
  elapsedMs: number
  lastClockFrame?: number
}

const vectorSize = { vec2f: 2, vec3f: 3, vec4f: 4 } as const

function read<T>(source: T | ReadonlySignal<T>): T {
  return source && typeof source === "object" && "get" in source && typeof source.get === "function"
    ? (source as ReadonlySignal<T>).get() : source as T
}

export class PaintUniforms {
  readonly table = new Records(1)
  private readonly bindings = new Map<ShaderBinding, PaintUniformBinding>()
  private readonly dirty = new Set<PaintUniformBinding>()
  private readonly active = new Set<PaintUniformBinding>()

  constructor(
    private readonly wake: () => void,
    private readonly animations = new AnimationSampler(),
  ) {}

  get hasWork(): boolean { return this.dirty.size > 0 || this.active.size > 0 }
  get activeAnimations(): number { return this.active.size }

  retain(paint: ShaderBinding): PaintUniformBinding {
    const current = this.bindings.get(paint)
    if (current) {
      current.references++
      return current
    }
    const words = new Uint32Array(Math.max(1, paint.shader.uniformWords + Number(paint.shader.usesTime)))
    const offset = this.table.allocate(words.length)
    const binding: PaintUniformBinding = {
      paint, offset, words, floats: new Float32Array(words.buffer),
      references: 1, nextFrame: "idle", elapsedMs: 0,
      compositions: new Map(), items: new Map(),
      observation: new Observation(() => {
        this.dirty.add(binding)
        this.wake()
      }),
    }
    this.bindings.set(paint, binding)
    this.dirty.add(binding)
    return binding
  }

  release(binding: PaintUniformBinding): void {
    if (--binding.references > 0) return
    this.bindings.delete(binding.paint)
    this.active.delete(binding)
    this.dirty.delete(binding)
    binding.observation.clear()
    if ("filter" in binding.paint && binding.paint.filter) binding.paint.filter.sigma = undefined
    this.table.release(binding.offset, binding.words.length)
  }

  /** A clock can start or stop without changing any packed word. Only value changes invalidate caches. */
  update(now: number, publish?: (binding: PaintUniformBinding, reason: "values" | "activity") => void): void {
    if (!this.hasWork) return
    const update = (binding: PaintUniformBinding, clockOnly: boolean) => {
      const active = binding.nextFrame !== "idle"
      let changed: boolean
      if (clockOnly) {
        const word = this.advanceClock(binding, now)
        changed = this.table.writeWord(binding.offset + word, binding.words[word])
      } else {
        binding.nextFrame = "idle"
        const filterChanged = binding.observation.run(() => this.pack(binding, now))
        changed = this.table.writePacked(binding.offset, binding.words) || filterChanged
        if (binding.nextFrame === "idle") this.active.delete(binding)
        else this.active.add(binding)
      }
      if (changed) {
        for (const scope of binding.compositions.keys()) invalidateComposition(scope)
        publish?.(binding, "values")
      } else if (active !== (binding.nextFrame !== "idle")) {
        publish?.(binding, "activity")
      }
    }
    for (const binding of this.dirty) update(binding, false)
    for (const binding of this.active) {
      if (!this.dirty.has(binding)) update(binding, binding.nextFrame === "clock")
    }
    this.dirty.clear()
  }

  private advanceClock(binding: PaintUniformBinding, now: number): number {
    // Use frame deltas so host uptime does not lose precision when converted to f32.
    if (binding.lastClockFrame !== undefined) binding.elapsedMs += Math.max(0, now - binding.lastClockFrame)
    binding.lastClockFrame = now
    const word = binding.paint.shader.uniformWords
    binding.floats[word] = binding.elapsedMs / 1000
    return word
  }

  private pack(binding: PaintUniformBinding, now: number): boolean {
    const { paint, floats, words } = binding
    const { shader } = paint
    for (let index = 0; index < shader.fields.length; index++) {
      const field = shader.fields[index]
      const value = read(paint.uniforms[index])
      if (field.kind === "vec2f" || field.kind === "vec3f" || field.kind === "vec4f") {
        const length = vectorSize[field.kind]
        if (typeof value === "string" && length >= 3) {
          const channels = readColorChannels(value)
          for (let component = 0; component < length; component++) {
            floats[field.offset + component] = channels[component]
          }
          continue
        }
        if (!Array.isArray(value) || value.length !== length) {
          throw new TypeError(`Uniform "${field.name}" expects ${field.kind}.`)
        }
        for (let component = 0; component < length; component++) {
          floats[field.offset + component] = this.number(read(value[component]), field.name, "f32", binding, now)
        }
      } else {
        const scalar = this.number(value, field.name, field.kind, binding, now)
        if (field.kind === "f32") floats[field.offset] = scalar
        else words[field.offset] = scalar
      }
    }
    if (shader.usesTime) {
      if (read(paint.paused)) binding.lastClockFrame = undefined
      else {
        this.advanceClock(binding, now)
        if (binding.nextFrame === "idle") binding.nextFrame = "clock"
      }
    }
    const filter = "filter" in paint && paint.filter
    if (!filter) return false
    const sigma = Math.max(0, this.number(read(filter.read()), "sigma", "f32", binding, now))
    if (sigma === filter.sigma) return false
    filter.sigma = sigma
    return true
  }

  private number(source: unknown, name: string, kind: "f32" | "i32" | "u32", binding: PaintUniformBinding, now: number): number {
    let value = source
    if (source instanceof AnimatedValue || isMappedSource(source)) {
      value = readNumberSource(source, animated => {
        const track = this.animations.sample(animated, now)
        if (animationActive(track)) binding.nextFrame = "sample"
        return track.value
      })
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new TypeError(`Uniform "${name}" expects a finite ${kind}.`)
    }
    if (kind === "f32") {
      if (Number.isFinite(Math.fround(value))) return value
    } else {
      const integer = Math.trunc(value)
      const min = kind === "i32" ? -0x80000000 : 0
      const max = kind === "i32" ? 0x7fffffff : 0xffffffff
      if (integer >= min && integer <= max) return integer
    }
    throw new RangeError(`Uniform "${name}" is outside the ${kind} range.`)
  }
}
