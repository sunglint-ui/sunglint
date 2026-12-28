import { AnimationSampler, animationActive, readNumberSource } from "../render/animation"
import { Observation } from "../runtime/reactive"
import type { HostNode } from "../runtime/tree-nodes"
import { dimension, type Bounds, type NumberSource } from "../runtime/views"

export const sizeLimitKeys = ["minWidth", "maxWidth", "minHeight", "maxHeight"] as const
export type SizeLimit = typeof sizeLimitKeys[number]
export type SizeConstraintProps = Partial<Record<SizeLimit, NumberSource>>
export type ResolvedSizeLimits = Partial<Record<SizeLimit, number>>

export interface StoredSizeLimits extends ResolvedSizeLimits {
  dynamic: boolean
}

export type LayoutProperty = "width" | "height" | "basis" | SizeLimit

/** Layout and implicit clipping must agree on which children extend outside the container. */
export function overflowsBounds({ x, y, width, height }: Bounds, child: Bounds): boolean {
  const epsilon = 1e-6
  return child.x < x - epsilon || child.y < y - epsilon ||
    child.x + child.width > x + width + epsilon || child.y + child.height > y + height + epsilon
}

export function hasSizeLimits(props: SizeConstraintProps): boolean {
  return props.minWidth !== undefined || props.maxWidth !== undefined ||
    props.minHeight !== undefined || props.maxHeight !== undefined
}

export function reconcileLimits(limits: ResolvedSizeLimits): void {
  if (limits.maxWidth !== undefined) limits.maxWidth = Math.max(limits.minWidth ?? 0, limits.maxWidth)
  if (limits.maxHeight !== undefined) limits.maxHeight = Math.max(limits.minHeight ?? 0, limits.maxHeight)
}

export function createSizeLimits(props: SizeConstraintProps): StoredSizeLimits {
  const limits: StoredSizeLimits = { dynamic: false }
  for (const key of sizeLimitKeys) {
    const source = props[key]
    if (typeof source === "number") limits[key] = normalizeLayoutValue(key, source)
    else if (source !== undefined) limits.dynamic = true
  }
  reconcileLimits(limits)
  return limits
}

export function constrainSize(size: number, min?: number, max?: number): number {
  return Math.min(max ?? Infinity, Math.max(min ?? 0, size))
}

export function normalizeLayoutValue(key: LayoutProperty, value: number): number {
  if (key === "maxWidth" || key === "maxHeight") return Number.isNaN(value) ? Infinity : Math.max(0, value)
  return dimension(value)
}

interface Binding {
  readonly node: HostNode
  readonly key: LayoutProperty
  readonly source: Exclude<NumberSource, number>
  readonly observation: Observation
  value: number
}

interface LayoutValueSlots {
  width: Binding | undefined
  height: Binding | undefined
  minWidth: Binding | undefined
  maxWidth: Binding | undefined
  minHeight: Binding | undefined
  maxHeight: Binding | undefined
  basis: Binding | undefined
}

function createLayoutValueSlots(): LayoutValueSlots {
  return {
    width: undefined, height: undefined, minWidth: undefined, maxWidth: undefined,
    minHeight: undefined, maxHeight: undefined, basis: undefined,
  }
}

/** Samples reactive layout inputs before layout and tracks only the bindings with work. */
export class LayoutValues {
  readonly animations = new AnimationSampler()
  private readonly dirty = new Set<Binding>()
  private readonly active = new Set<Binding>()
  private now = 0

  constructor(private readonly invalidate: (node: HostNode, key: LayoutProperty) => void, private readonly wake: () => void) {}

  get hasWork(): boolean { return this.dirty.size > 0 || this.active.size > 0 }
  get activeAnimations(): number { return this.active.size }

  read(node: HostNode, key: LayoutProperty, source: Exclude<NumberSource, number>): number {
    let slots = node.layoutValueSlots as LayoutValueSlots | undefined
    if (!slots) node.layoutValueSlots = slots = createLayoutValueSlots()
    const binding = slots[key]
    if (binding) return binding.value
    const next: Binding = {
      node, key, source, value: 0,
      observation: new Observation(() => {
        this.dirty.add(next)
        this.wake()
      }),
    }
    slots[key] = next
    this.sample(next)
    return next.value
  }

  advance(now: number): void {
    this.now = now
    for (const binding of this.active) this.dirty.add(binding)
    for (const binding of this.dirty) {
      this.dirty.delete(binding)
      const previous = binding.value
      this.sample(binding)
      if (!Object.is(binding.value, previous)) this.invalidate(binding.node, binding.key)
    }
  }

  private clearBinding(binding: Binding | undefined): void {
    if (!binding) return
    binding.observation.clear()
    this.dirty.delete(binding)
    this.active.delete(binding)
  }

  remove(node: HostNode, key?: LayoutProperty): void {
    const slots = node.layoutValueSlots as LayoutValueSlots | undefined
    if (!slots) return
    if (key) {
      this.clearBinding(slots[key])
      slots[key] = undefined
    } else {
      this.clearBinding(slots.width)
      this.clearBinding(slots.height)
      this.clearBinding(slots.minWidth)
      this.clearBinding(slots.maxWidth)
      this.clearBinding(slots.minHeight)
      this.clearBinding(slots.maxHeight)
      this.clearBinding(slots.basis)
      node.layoutValueSlots = undefined
    }
  }

  private sample(binding: Binding): void {
    let active = false
    const value = binding.observation.run(() =>
      readNumberSource(binding.source, animated => {
        const track = this.animations.sample(animated, this.now)
        active = animationActive(track)
        return track.value
      }),
    )
    binding.value = normalizeLayoutValue(binding.key, value)
    if (active) this.active.add(binding)
    else this.active.delete(binding)
  }
}
