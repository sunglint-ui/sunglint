import { inverseAffine, sameAffine, transformBounds, transformPoint } from "../render/affine"
import type { Affine } from "../render/vector/canvas"
import { batch, type Signal } from "./reactive"
import type { Bounds, OverlayAnchor, Point, Size } from "./views"

export type GeometryOptions =
  | { readonly mode: "layout"; readonly relativeTo?: never }
  | { readonly mode?: "presentation"; readonly relativeTo?: OverlayAnchor }

export interface ViewGeometry {
  /** Allocated size in the view's local coordinates. */
  readonly size: Readonly<Size>
  /** Axis-aligned frame in the requested coordinate space, in logical CSS px. */
  readonly frame: Readonly<Bounds>
  /** Convert a point in the view's local coordinates into the requested space. */
  point(local: Readonly<Point>): Point
  /** Convert back to the view's local coordinates, if its transform is invertible. */
  localPoint(point: Readonly<Point>): Point | undefined
}

export interface GeometryRequest {
  readonly anchor: OverlayAnchor | undefined
  readonly mode: "layout" | "presentation"
  readonly relativeTo?: OverlayAnchor
}

export interface ResolvedGeometry extends Size {
  readonly matrix: Affine
}

/** A resolver records the spatial inputs it actually reads, including unsuccessful anchor lookups. */
export type GeometrySource = object | OverlayAnchor
/** Passive readers only enqueue work. The scene consumes it after all spaces have settled. */
type Reader = Query | (() => void)
export type TrackGeometry = (source: GeometrySource) => void
export type ReadGeometry = () => ResolvedGeometry | undefined
type PrepareGeometry = (request: GeometryRequest, track: TrackGeometry) => ReadGeometry | undefined
type GeometrySignal = Signal<ViewGeometry | undefined>

interface Snapshot {
  readonly geometry: ResolvedGeometry
  readonly value: ViewGeometry
}

interface Query extends GeometryRequest {
  readonly outputs: Set<Binding>
  readonly sources: Set<GeometrySource>
  queued: boolean
  retrack: boolean
  read?: ReadGeometry
  snapshot?: Snapshot
}

interface Binding {
  readonly output: GeometrySignal
  query?: Query
  snapshot?: Snapshot
}

const layoutSpace = Symbol("layout")
const sceneSpace = Symbol("scene")

function spaceOf(request: GeometryRequest): symbol {
  return request.mode === "layout" ? layoutSpace : request.relativeTo ?? sceneSpace
}

function sameGeometry(a?: ResolvedGeometry, b?: ResolvedGeometry): boolean {
  return a === b || Boolean(a && b && a.width === b.width && a.height === b.height &&
    sameAffine(a.matrix, b.matrix))
}

function snapshot(geometry: ResolvedGeometry): Snapshot {
  const { width, height, matrix } = geometry
  let inverse: Affine | null | undefined
  const value: ViewGeometry = Object.freeze({
    size: Object.freeze({ width, height }),
    frame: Object.freeze(transformBounds(matrix, { x: 0, y: 0, width, height })),
    point: (local: Readonly<Point>) => transformPoint(matrix, local),
    localPoint: (point: Readonly<Point>) => {
      if (inverse === undefined) inverse = inverseAffine(matrix) ?? null
      return inverse ? transformPoint(inverse, point) : undefined
    },
  })
  return { geometry, value }
}

/** One resolution per distinct coordinate query. Its inputs select work, and its outputs publish together. */
export class GeometryQueries {
  private readonly queries = new Map<OverlayAnchor | undefined, Map<symbol, Query>>()
  private readonly bindings = new Map<GeometrySignal, Binding>()
  private readonly readers = new Map<GeometrySource, Set<Reader>>()
  private readonly dirty: Query[] = []
  private readonly deliveries = new Set<Binding>()
  private suspended = false

  constructor(private readonly wake: () => void) {}

  get hasWork(): boolean {
    return Boolean(this.dirty.length || this.deliveries.size || (this.suspended && this.queries.size))
  }

  bind(output: GeometrySignal, anchor: OverlayAnchor | undefined, options?: GeometryOptions): void {
    const mode = options?.mode ?? "presentation"
    const relativeTo = options?.relativeTo
    const binding = this.bindings.get(output) ?? { output }
    const previous = binding.query
    if (previous && previous.anchor === anchor && previous.mode === mode && previous.relativeTo === relativeTo) return
    if (previous) this.detach(binding, previous)
    const request = { anchor, mode, relativeTo }
    const space = spaceOf(request)
    let spaces = this.queries.get(anchor)
    if (!spaces) this.queries.set(anchor, spaces = new Map())
    let query = spaces.get(space)
    if (!query) {
      spaces.set(space, query = { ...request, outputs: new Set(), sources: new Set(), queued: false, retrack: true })
      this.enqueue(query)
    }
    query.outputs.add(binding)
    binding.query = query
    this.bindings.set(output, binding)
    this.deliveries.add(binding)
    this.wake()
  }

  release(output: GeometrySignal): void {
    const binding = this.bindings.get(output)
    if (!binding?.query) return
    this.detach(binding, binding.query)
    this.deliveries.add(binding)
    this.wake()
  }

  private detach(binding: Binding, query: Query): void {
    binding.query = undefined
    query.outputs.delete(binding)
    if (query.outputs.size) return
    this.forgetSources(query)
    const spaces = this.queries.get(query.anchor)!
    spaces.delete(spaceOf(query))
    if (!spaces.size) this.queries.delete(query.anchor)
  }

  watch(source: GeometrySource, reader: Reader): void {
    let readers = this.readers.get(source)
    if (!readers) this.readers.set(source, readers = new Set())
    readers.add(reader)
  }

  unwatch(source: GeometrySource, reader: Reader): void {
    const readers = this.readers.get(source)
    if (readers?.delete(reader) && !readers.size) this.readers.delete(source)
  }

  observes(source: GeometrySource): boolean { return this.readers.has(source) }

  /** A numeric change preserves the read set. Replacing an endpoint or reparenting an edge can change it. */
  invalidate(source: GeometrySource, change: "value" | "binding" = "value"): void {
    const readers = this.readers.get(source)
    if (!readers) return
    const wake = !this.dirty.length
    for (const reader of readers) {
      if (typeof reader === "function") reader()
      else {
        if (change === "binding") reader.retrack = true
        this.enqueue(reader)
      }
    }
    if (wake && this.dirty.length) this.wake()
  }

  private enqueue(query: Query): void {
    if (query.queued) return
    query.queued = true
    this.dirty.push(query)
  }

  private forgetSources(query: Query): void {
    for (const source of query.sources) this.unwatch(source, query)
    query.sources.clear()
  }

  private prepare(query: Query, prepare?: PrepareGeometry): void {
    this.forgetSources(query)
    query.read = query.anchor === undefined ? undefined : prepare?.(query, source => {
      if (query.sources.has(source)) return
      query.sources.add(source)
      this.watch(source, query)
    })
    query.retrack = false
  }

  publish(prepare: PrepareGeometry | undefined): void {
    if (this.suspended !== !prepare) {
      this.suspended = !prepare
      for (const spaces of this.queries.values()) for (const query of spaces.values()) {
        query.retrack = true
        this.enqueue(query)
      }
    }
    if (!this.dirty.length && !this.deliveries.size) return
    const dirty = this.dirty.splice(0, this.dirty.length)
    const deliveries = this.deliveries.size ? [...this.deliveries] : undefined
    this.deliveries.clear()
    const deliverySet = deliveries ? new Set(deliveries) : undefined
    batch(() => {
      for (let i = 0; i < dirty.length; i++) {
        const query = dirty[i]
        query.queued = false
        if (!query.outputs.size) continue
        if (query.retrack) this.prepare(query, prepare)
        const next = query.read?.()
        if (sameGeometry(query.snapshot?.geometry, next)) continue
        query.snapshot = next && snapshot(next)
        for (const binding of query.outputs) {
          if (deliverySet?.has(binding)) continue
          binding.snapshot = query.snapshot
          binding.output.set(query.snapshot?.value)
        }
      }
      if (deliveries) {
        for (let i = 0; i < deliveries.length; i++) {
          const binding = deliveries[i]
          const next = binding.query?.snapshot
          if (!sameGeometry(binding.snapshot?.geometry, next?.geometry)) binding.snapshot = next
          binding.output.set(binding.snapshot?.value)
          if (!binding.query) this.bindings.delete(binding.output)
        }
      }
    })
  }

  /** Rebind every live query to the active spatial authority (used on DirectDraw <-> PaintTree transitions). */
  retrackAll(): void {
    for (const spaces of this.queries.values()) {
      for (const query of spaces.values()) {
        query.retrack = true
        this.enqueue(query)
      }
    }
  }

  suspend(): void { this.publish(undefined) }
}
