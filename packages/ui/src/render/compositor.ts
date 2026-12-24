import { batchScissor, type Backdrop, type Batch, type Clip, type CustomPass } from "./presenter"
import { backdropDisplacement } from "./shader-paint"
import type { Bounds, Size } from "../runtime/views"

let nextComposition = 1
let ancestryVersion = 0

export interface CompositionTransform3D {
  readonly rotateX: number
  readonly rotateY: number
  readonly perspective: number
  readonly backfaceHidden: boolean
  readonly pivotX: number
  readonly pivotY: number
}

/** Stable presentation scope. Revisions describe its contents, excluding its own opacity and 3D projection. */
export class Composition {
  readonly id = nextComposition++
  revision = 0
  private alpha = 1
  private owner?: Composition
  rotateX = 0
  rotateY = 0
  perspective = 0
  backfaceHidden = false
  pivotX = 0.5
  pivotY = 0.5

  constructor(public measure?: () => Bounds | undefined) {}

  get parent(): Composition | undefined { return this.owner }
  set parent(parent: Composition | undefined) {
    if (this.owner === parent) return
    invalidateComposition(this.owner)
    this.owner = parent
    invalidateComposition(parent)
    ancestryVersion++
  }

  get opacity(): number { return this.alpha }
  set opacity(opacity: number) {
    if (this.alpha === opacity) return
    this.alpha = opacity
    invalidateComposition(this.owner)
  }

  get has3d(): boolean {
    return Math.abs(Math.sin(this.rotateX)) > 1e-4 ||
      Math.abs(Math.sin(this.rotateY)) > 1e-4 ||
      Math.cos(this.rotateX) * Math.cos(this.rotateY) < 0
  }

  get isBackfaceCulled(): boolean {
    return this.backfaceHidden && Math.cos(this.rotateX) * Math.cos(this.rotateY) <= 0
  }

  configure(parent: Composition | undefined, opacity: number, transform3d?: CompositionTransform3D): void {
    this.parent = parent
    this.opacity = opacity
    const rx = transform3d?.rotateX ?? 0
    const ry = transform3d?.rotateY ?? 0
    const persp = transform3d?.perspective ?? 0
    const bf = transform3d?.backfaceHidden ?? false
    const px = transform3d?.pivotX ?? 0.5
    const py = transform3d?.pivotY ?? 0.5
    if (this.rotateX !== rx || this.rotateY !== ry || this.perspective !== persp ||
        this.backfaceHidden !== bf || this.pivotX !== px || this.pivotY !== py) {
      this.rotateX = rx
      this.rotateY = ry
      this.perspective = persp
      this.backfaceHidden = bf
      this.pivotX = px
      this.pivotY = py
      invalidateComposition(this.owner)
    }
  }
}

export function invalidateComposition(scope: Composition | undefined): void {
  for (; scope; scope = scope.parent) scope.revision++
}

export interface CompositePass {
  readonly kind: "composite"
  readonly scope: Composition
  readonly capture: boolean
  /** Pixel-aligned capture and destination rectangle in the root surface. */
  readonly bounds: Readonly<Bounds>
  readonly children: readonly CompositeCommand[]
}

export interface BackdropPass {
  readonly kind: "backdrop"
  readonly batch: Batch
  readonly opacity: number
  readonly sigma: number
  readonly maxDisplacement: number
  readonly needsBlur: boolean
  /** Covered pixels in the active target, before adding the filter sampling margin. */
  readonly scissor: Readonly<Bounds>
  readonly filterSize: Readonly<Size>
  /** The area read from the active target, in root-surface pixels. */
  readonly bounds: Readonly<Bounds>
}

export interface CustomPassCommand {
  readonly kind: "custom"
  readonly pass: CustomPass
  readonly clip?: Clip
  /** Destination rectangle in root-surface pixels. */
  readonly bounds: Readonly<Bounds>
  /** Hardware scissor clipped to the ancestor clip and active render target, in root-surface pixels. */
  readonly scissor: Readonly<Bounds>
}

export type CompositeCommand = Batch | CompositePass | BackdropPass | CustomPassCommand
export function isComposite(command: CompositeCommand): command is CompositePass {
  return "kind" in command && command.kind === "composite"
}

export function isBackdrop(command: CompositeCommand): command is BackdropPass {
  return "kind" in command && command.kind === "backdrop"
}

export function isCustomPass(command: CompositeCommand): command is CustomPassCommand {
  return "kind" in command && command.kind === "custom"
}

/** Ordinary draws with the same clip in the published order. */
interface BatchSpan {
  readonly kind: "draws"
  readonly clip?: Clip
  readonly batches: Batch[]
}
type ScopeItem = Batch | ScopeCommands | BatchSpan
interface ScopeCommands { scope: Composition; parent?: Composition; children: ScopeItem[] }

/** All presenters can consume spans without expanding a stable background into individual commands. */
export type CompositeSegment =
  | { readonly kind: "draws"; readonly clip?: Clip; readonly batches: readonly Batch[] }
  | BackdropPass | CustomPassCommand
  | (CompositePass & { readonly segments: readonly CompositeSegment[] })

interface CapturedComposition { revision: number; bounds: Readonly<Bounds>; customPasses?: readonly CustomPassCommand[] }
export interface CompositeFrame {
  /** Without live passes the merged batches are already the complete packet input. */
  readonly plain?: readonly Batch[]
  readonly segments: readonly CompositeSegment[]
  readonly commands: readonly CompositeCommand[]
  /** Visible custom passes emitted in this frame (including inside recaptured compositions). */
  readonly customPasses: readonly CustomPassCommand[]
  /** Surfaces referenced by this frame; descendants hidden by a cached ancestor can be released. */
  readonly retained: ReadonlySet<number>
  /** Root damage can be replayed without rebuilding any isolated composition surfaces. */
  readonly allowsPartialRedraw: boolean
  readonly textureBytes: number
  readonly backdropSize?: Readonly<Size>
  readonly backdropFilterSize?: Readonly<Size>
  commit(): void
}

export interface CompositeViewport extends Size {
  pixelWidth: number
  pixelHeight: number
  /** Logical origin of this surface in world coordinates (defaults to 0). */
  originX?: number
  originY?: number
}

/** Guard derivatives at capture edges; bucket extents to avoid reallocating for every animated pixel. */
function isFiniteBox(box: Readonly<Bounds>): boolean {
  return Number.isFinite(box.x) && Number.isFinite(box.y) && Number.isFinite(box.width) && Number.isFinite(box.height)
}

function captureBounds(scope: Composition, viewport: CompositeViewport): Bounds | undefined {
  const { width, height, pixelWidth, pixelHeight } = viewport
  const ox = viewport.originX ?? 0
  const oy = viewport.originY ?? 0
  const box = scope.measure ? scope.measure() : { x: ox, y: oy, width, height }
  if (!box || box.width <= 0 || box.height <= 0) return
  if (!isFiniteBox(box)) throw new RangeError("Composition paint bounds must be finite.")
  const sx = pixelWidth / width
  const sy = pixelHeight / height
  const rx = box.x - ox
  const ry = box.y - oy
  if (rx >= width || ry >= height || rx + box.width <= 0 || ry + box.height <= 0) return
  const x = Math.max(0, Math.floor((rx * sx - 1) / 16) * 16)
  const y = Math.max(0, Math.floor((ry * sy - 1) / 16) * 16)
  const right = Math.min(pixelWidth, Math.ceil(((rx + box.width) * sx + 1) / 16) * 16)
  const bottom = Math.min(pixelHeight, Math.ceil(((ry + box.height) * sy + 1) / 16) * 16)
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined
}

/** Clip a root-surface scissor and express it relative to an offscreen pass. */
export function passScissor(scissor: Readonly<Bounds>, area: Readonly<Bounds>): Bounds | undefined {
  const x = Math.max(scissor.x, area.x)
  const y = Math.max(scissor.y, area.y)
  const right = Math.min(scissor.x + scissor.width, area.x + area.width)
  const bottom = Math.min(scissor.y + scissor.height, area.y + area.height)
  if (right > x && bottom > y) return { x: x - area.x, y: y - area.y, width: right - x, height: bottom - y }
}

/** Plan and invalidate from the same footprint. Sigma is in target pixels, displacement in logical pixels. */
export function backdropFilter(backdrop: Backdrop, scale = 1) {
  const raw = backdrop.needsBlur === false ? 0 : backdrop.sigma
  const sigma = raw > 0 ? Math.fround(Math.min(65536, raw * scale)) : 0
  const maxDisplacement = backdropDisplacement(backdrop.maxDisplacement)
  const pad = Math.ceil(3 * sigma + maxDisplacement * scale) + 3
  return { sigma, maxDisplacement, pad }
}

function clipBatchBox(
  batch: Batch, box: Readonly<Bounds>, area: Bounds, viewport: CompositeViewport, round: boolean,
): { bounds: Bounds; scissor: Bounds; sx: number; sy: number } | undefined {
  if (!isFiniteBox(box) || box.width <= 0 || box.height <= 0) return
  const { width, height, pixelWidth, pixelHeight } = viewport
  const ox = viewport.originX ?? 0
  const oy = viewport.originY ?? 0
  const sx = pixelWidth / width
  const sy = pixelHeight / height
  const clipScissor = batchScissor(batch.clip, pixelWidth, pixelHeight, sx, sy, ox, oy)
  if (!clipScissor) return
  const bx = Math.floor((box.x - ox) * sx)
  const by = Math.floor((box.y - oy) * sy)
  const br = Math.ceil((box.x + box.width - ox) * sx)
  const bb = Math.ceil((box.y + box.height - oy) * sy)
  if (br <= bx || bb <= by) return
  const left = Math.max(clipScissor.x, area.x, bx)
  const top = Math.max(clipScissor.y, area.y, by)
  const right = Math.min(clipScissor.x + clipScissor.width, area.x + area.width, br)
  const bottom = Math.min(clipScissor.y + clipScissor.height, area.y + area.height, bb)
  if (right <= left || bottom <= top) return
  return {
    bounds: { x: bx, y: by, width: br - bx, height: bb - by },
    scissor: { x: left, y: top, width: right - left, height: bottom - top },
    sx, sy,
  }
}

function backdropRegion(batch: Batch, area: Bounds, viewport: CompositeViewport) {
  const clipped = clipBatchBox(batch, batch.backdrop!.measure(), area, viewport, false)
  if (!clipped) return
  const { scissor, sx, sy } = clipped
  const { sigma, maxDisplacement, pad } = backdropFilter(batch.backdrop!, Math.min(sx, sy))
  const sampleX = Math.max(area.x, scissor.x - pad)
  const sampleY = Math.max(area.y, scissor.y - pad)
  return {
    sigma, maxDisplacement,
    bounds: {
      x: sampleX, y: sampleY,
      width: Math.min(area.x + area.width, scissor.x + scissor.width + pad) - sampleX,
      height: Math.min(area.y + area.height, scissor.y + scissor.height + pad) - sampleY,
    },
    scissor,
  }
}

function customPassBounds(
  batch: Batch, area: Bounds, viewport: CompositeViewport,
): { bounds: Bounds; scissor: Bounds } | undefined {
  const clipped = clipBatchBox(batch, batch.custom!.measure(), area, viewport, true)
  return clipped && { bounds: clipped.bounds, scissor: clipped.scissor }
}

// A leading backdrop may cross empty opacity groups. Once a group has paint, it is
// the sample source: crossing it would read different pixels and apply opacity twice.
function backdropScope(batch: Batch, painted?: Composition): Composition | undefined {
  let scope = batch.composition
  if (batch.backdrop?.sampleThroughOpacity) {
    while (scope && scope !== painted && scope.opacity < 1 && !scope.has3d) scope = scope.parent
  } else if (batch.backdrop?.sampleParent) {
    scope = scope?.parent
  }
  return scope
}

function backdropOpacity(batch: Batch, target?: Composition): number {
  let opacity = 1
  for (let scope = batch.composition; scope && scope !== target; scope = scope.parent) {
    if (scope.isBackfaceCulled) return 0
    opacity *= scope.opacity
  }
  return opacity
}

interface BatchPublication {
  /** null when any batch needs a composition surface. */
  damageBackdrops?: readonly Backdrop[] | null
  order?: ScopeOrder
}

// DrawList replaces its batch array on rebuild. Host-supplied arrays can be edited in place.
const publications = new WeakMap<readonly Batch[], BatchPublication>()
/** Declare batch fields and order stable until the next publication, including when reusing the same array. */
export function publishBatches(batches: readonly Batch[]): readonly Batch[] {
  publications.set(batches, {})
  return batches
}

/** Identity of the structural batch fields. Unpublished host arrays have no stable identity. */
export function batchPublication(batches: readonly Batch[]): object | undefined {
  return publications.get(batches)
}

/** Clip membership identifies one publication of ordinary draws. Each clip's geometry stays live. */
export function publishedBatchClips(batches: readonly Batch[]): readonly Clip[] | undefined {
  const publication = publications.get(batches)
  if (publication) return (publication.order ??= new ScopeOrder(batches)).plainClips()
}

/** Published membership is stable. Bounds and sigma are read from the live effects when damage is consumed. */
export function damageBackdrops(batches: readonly Batch[]): readonly Backdrop[] | null {
  const publication = publications.get(batches)
  if (publication && publication.damageBackdrops !== undefined) return publication.damageBackdrops
  let effects: Backdrop[] | null = []
  for (const batch of batches) {
    if (batch.composition) {
      effects = null
      break
    }
    const backdrop = batch.backdrop
    if (backdrop) effects.push(backdrop)
  }
  if (publication) publication.damageBackdrops = effects
  return effects
}

/** Group batches at their first occurrence. Only reparenting or a redirected backdrop can change this order. */
class ScopeOrder {
  readonly roots: ScopeItem[] = []
  private readonly scopes = new Map<Composition, ScopeCommands>()
  private readonly routed: { batch: Batch; scope?: Composition; painted?: Composition }[] = []
  private ancestry = ancestryVersion
  readonly plain?: readonly Batch[]
  private split?: readonly CompositeSegment[]
  private clips?: readonly Clip[]

  constructor(batches: readonly Batch[]) {
    const prefix: Batch[] = []
    let plain = true
    for (const batch of batches) {
      let scope = batch.composition
      if (plain && !scope && !batch.backdrop && !batch.custom) {
        appendBatch(prefix, batch)
        continue
      }
      if (plain) for (const draw of prefix) appendSpan(this.roots, draw)
      plain = false
      if (batch.backdrop) {
        let painted = scope
        while (painted && !this.scopes.has(painted)) painted = painted.parent
        scope = backdropScope(batch, painted)
        this.routed.push({ batch, scope, painted })
      }
      const items = scope ? this.group(scope).children : this.roots
      if (batch.backdrop || batch.custom) items.push(batch)
      else appendSpan(items, batch)
    }
    if (plain) this.plain = prefix
  }

  // A native plain packet needs no per-clip objects. Web presenters request
  // the grouped view, built once for the same immutable draw order.
  plainSegments(): readonly CompositeSegment[] {
    if (!this.split) {
      const spans: BatchSpan[] = []
      for (const batch of this.plain!) appendSpan(spans, batch)
      this.split = spans
    }
    return this.split
  }

  plainClips(): readonly Clip[] | undefined {
    if (!this.plain) return
    if (!this.clips) {
      const unique = new Set<Clip>()
      for (const { clip } of this.plain) if (clip) unique.add(clip)
      // Even an empty dependency list has its own publication identity.
      this.clips = [...unique]
    }
    return this.clips
  }

  get allowsPartialRedraw(): boolean { return this.scopes.size === 0 }

  private group(scope: Composition): ScopeCommands {
    let group = this.scopes.get(scope)
    if (!group) {
      const parent = scope.parent
      this.scopes.set(scope, group = { scope, parent, children: [] })
      const siblings = parent ? this.group(parent).children : this.roots
      siblings.push(group)
    }
    return group
  }

  current(): boolean {
    if (this.ancestry !== ancestryVersion) {
      if (this.routed.length) return false
      for (const group of this.scopes.values()) if (group.parent !== group.scope.parent) return false
      this.ancestry = ancestryVersion
    }
    for (const { batch, scope, painted } of this.routed) if (backdropScope(batch, painted) !== scope) return false
    return true
  }

  samplesContentBackdrop(): boolean {
    return this.routed.some(({ batch, scope }) => {
      if (backdropOpacity(batch, scope) <= 0) return false
      for (let s = scope; s; s = s.parent) if (s.opacity < 1 || s.has3d) return false
      return true
    })
  }
}

function appendSpan(items: ScopeItem[], batch: Batch): void {
  const last = items[items.length - 1]
  if (last && "kind" in last && last.clip === batch.clip) last.batches.push(batch)
  else items.push({ kind: "draws", batches: [batch], clip: batch.clip })
}

function joins(last: Batch, batch: Batch): boolean {
  return last.start + last.count === batch.start && last.shader === batch.shader && last.clip === batch.clip &&
    (last.texture === batch.texture || (last.shader === undefined && (last.texture === undefined || batch.texture === undefined)))
}

function appendBatch(commands: Batch[], batch: Batch): void {
  const last = commands[commands.length - 1]
  if (last && joins(last, batch)) {
    commands[commands.length - 1] = { ...last, count: last.count + batch.count, texture: last.texture ?? batch.texture }
  } else commands.push(batch)
}

interface JoinedSpan { inputs: readonly BatchSpan[]; output: BatchSpan }
type SpanIndex = Map<BatchSpan, JoinedSpan>

// A transparent scope or a culled pass can expose a join. A, untextured, B must fold
// left to (A + untextured), B. Folding the second span in isolation is not equivalent.
class SegmentList {
  private pending?: BatchSpan[]
  private expanded?: readonly CompositeCommand[]

  readonly segments: CompositeSegment[] = []

  constructor(private readonly previous: SpanIndex, private readonly next: SpanIndex) {}

  append(span: BatchSpan): void {
    const last = this.pending?.at(-1)
    if (last && !joins(last.batches[last.batches.length - 1], span.batches[0])) this.flush()
    if (this.pending) this.pending.push(span)
    else this.pending = [span]
  }

  flush(): void {
    const inputs = this.pending
    if (!inputs) return
    // Ownership of the entire input sequence passes to the index. Never append
    // the next group's dependencies to it, even when this was a single span.
    this.pending = undefined
    const first = inputs[0]
    const cached = this.previous.get(first)
    let joined: JoinedSpan
    if (cached && cached.inputs.length === inputs.length && inputs.every((span, i) => span === cached.inputs[i])) {
      joined = cached
    } else {
      const batches: Batch[] = []
      for (const span of inputs) for (const batch of span.batches) appendBatch(batches, batch)
      joined = { inputs, output: { kind: "draws", batches, clip: first.clip } }
    }
    this.next.set(first, joined)
    this.segments.push(joined.output)
  }

  push(pass: CompositeSegment): void {
    this.flush()
    this.segments.push(pass)
  }

  get commands(): readonly CompositeCommand[] {
    if (this.expanded) return this.expanded
    if (this.segments.length === 1 && this.segments[0].kind === "draws") return this.segments[0].batches
    const commands: CompositeCommand[] = []
    for (const part of this.segments) {
      if (part.kind === "draws") for (const batch of part.batches) commands.push(batch)
      else commands.push(part)
    }
    return this.expanded = commands
  }
}

function scopeOrder(batches: readonly Batch[]): ScopeOrder {
  const publication = publications.get(batches)
  if (!publication) return new ScopeOrder(batches)
  if (!publication.order?.current()) publication.order = new ScopeOrder(batches)
  return publication.order
}

/** Whether this layer's blur can sample the scene behind it, outside isolated opacity groups. */
export function samplesContentBackdrop(batches: readonly Batch[]): boolean {
  return scopeOrder(batches).samplesContentBackdrop()
}

/** Shared capture policy. A failed presentation never commits new cache revisions. */
export class Compositor {
  private captured = new Map<number, CapturedComposition>()
  private spans: SpanIndex = new Map()
  private extent = ""
  private generation = 0

  invalidate(): void { this.extent = ""; this.generation++ }

  /** The backend can overwrite textures even if it later rejects the frame. Only
   * the current submission may publish its revisions. Pure plan() calls are speculative. */
  beginFrame(batches: readonly Batch[], viewport: CompositeViewport): CompositeFrame {
    this.generation++
    const frame = this.plan(batches, viewport)
    this.extent = ""
    return frame
  }

  plan(batches: readonly Batch[], viewport: CompositeViewport): CompositeFrame {
    const ox = viewport.originX ?? 0
    const oy = viewport.originY ?? 0
    const generation = this.generation
    const extent = `${viewport.pixelWidth},${viewport.pixelHeight},${viewport.width},${viewport.height},${ox},${oy}`
    const captured = extent === this.extent ? this.captured : new Map<number, CapturedComposition>()
    const order = scopeOrder(batches)
    const spans: SpanIndex = new Map()
    const retained = new Set<number>()
    const revisions = new Map<number, CapturedComposition>()
    const customPasses: CustomPassCommand[] = []
    let textureBytes = 0
    let backdropSize: Size | undefined
    let backdropFilterSize: Size | undefined
    const visit = (items: ScopeItem[], area: Bounds, commands: SegmentList, target?: Composition): void => {
      for (const item of items) {
        if ("kind" in item) { commands.append(item); continue }
        if (!("scope" in item)) {
          if (item.custom) {
            const resolved = customPassBounds(item, area, viewport)
            if (!resolved) continue
            const command: CustomPassCommand = {
              kind: "custom", pass: item.custom, clip: item.clip,
              bounds: resolved.bounds, scissor: resolved.scissor,
            }
            customPasses.push(command)
            commands.push(command)
          } else {
            const opacity = backdropOpacity(item, target)
            if (opacity <= 0) continue
            const region = backdropRegion(item, area, viewport)
            if (!region) continue
            const { bounds, scissor, sigma, maxDisplacement } = region
            const needsBlur = sigma > 0
            const divisor = sigma >= 2 ? 2 : 1
            const filterSize = needsBlur
              ? { width: Math.ceil(bounds.width / divisor), height: Math.ceil(bounds.height / divisor) }
              : { width: 1, height: 1 }
            backdropSize ??= { width: 0, height: 0 }
            backdropSize.width = Math.max(backdropSize.width, bounds.width)
            backdropSize.height = Math.max(backdropSize.height, bounds.height)
            backdropFilterSize ??= { width: 1, height: 1 }
            backdropFilterSize.width = Math.max(backdropFilterSize.width, filterSize.width)
            backdropFilterSize.height = Math.max(backdropFilterSize.height, filterSize.height)
            commands.push({ kind: "backdrop", batch: item, bounds, scissor, opacity, sigma, maxDisplacement, needsBlur, filterSize })
          }
          continue
        }
        const { scope, children } = item
        if (scope.opacity <= 0 || scope.isBackfaceCulled) continue
        if (scope.opacity >= 1 && !scope.has3d) { visit(children, area, commands, scope); continue }
        const bounds = captureBounds(scope, viewport)
        if (!bounds) continue
        retained.add(scope.id)
        textureBytes += bounds.width * bounds.height * 4
        const previous = captured.get(scope.id)
        const capture = !previous || previous.revision !== scope.revision || previous.bounds.x !== bounds.x ||
          previous.bounds.y !== bounds.y || previous.bounds.width !== bounds.width || previous.bounds.height !== bounds.height
        const capturedChildren = new SegmentList(this.spans, spans)
        let scopeCustomPasses: readonly CustomPassCommand[] | undefined
        if (capture) {
          const customStart = customPasses.length
          visit(children, bounds, capturedChildren, scope)
          capturedChildren.flush()
          if (customPasses.length > customStart) scopeCustomPasses = customPasses.slice(customStart)
        } else {
          scopeCustomPasses = previous.customPasses
          if (scopeCustomPasses) {
            for (let i = 0; i < scopeCustomPasses.length; i++) customPasses.push(scopeCustomPasses[i])
          }
        }
        revisions.set(scope.id, capture ? { revision: scope.revision, bounds, customPasses: scopeCustomPasses } : previous)
        commands.push({ kind: "composite", scope, capture, bounds, segments: capturedChildren.segments,
          get children() { return capturedChildren.commands } })
      }
    }
    const list = order.plain ? undefined : new SegmentList(this.spans, spans)
    if (list) {
      visit(order.roots, { x: 0, y: 0, width: viewport.pixelWidth, height: viewport.pixelHeight }, list)
      list.flush()
    }
    return {
      plain: order.plain,
      get segments() { return list ? list.segments : order.plainSegments() },
      get commands() { return list ? list.commands : order.plain! },
      customPasses, retained, textureBytes, backdropSize, backdropFilterSize,
      allowsPartialRedraw: order.allowsPartialRedraw,
      commit: () => {
        if (generation !== this.generation) return
        this.generation++
        this.extent = extent
        this.captured = revisions
        this.spans = spans
      },
    }
  }
}

/** A premultiplied subtree texture is faded once and optionally projected with 3D perspective. */
export const compositeShader = /* wgsl */ `
struct Viewport {
  size: vec2f, scale: f32, opacity: f32,
  origin: vec2f, extent: vec2f,
  rot3d: vec4f,
  pivot3d: vec4f,
}
@group(0) @binding(0) var<uniform> viewport: Viewport;
@group(1) @binding(0) var imageSampler: sampler;
@group(1) @binding(1) var image: texture_2d<f32>;
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) opacity: f32,
  @location(2) @interpolate(flat) shade: f32,
}
@vertex fn vs(@builtin(vertex_index) index: u32) -> Vertex {
  let uv = vec2f(f32(index & 1u), f32(index >> 1u));
  let rx = viewport.rot3d.x;
  let ry = viewport.rot3d.y;
  let persp = viewport.rot3d.z;
  let has3d = abs(rx) > 0.0001 || abs(ry) > 0.0001;
  if (!has3d) {
    let position = (viewport.origin + uv * viewport.extent) / viewport.size;
    return Vertex(vec4f(position * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), uv, viewport.opacity, 1.0);
  }
  let pivot = viewport.pivot3d.xy;
  let p = (uv - pivot) * viewport.extent;
  let cx = cos(rx);
  let sx = sin(rx);
  let cy = cos(ry);
  let sy = sin(ry);
  let y1 = p.y * cx;
  let z1 = p.y * sx;
  let x2 = p.x * cy + z1 * sy;
  let z2 = -p.x * sy + z1 * cy;
  let w = select(1.0, max(1.0 + z2 / persp, 0.15), persp > 0.0);
  let centerPx = viewport.origin + pivot * viewport.extent;
  let centerNdc = (centerPx / viewport.size) * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0);
  let localNdc = vec2f(x2, -y1) * (2.0 / viewport.size);
  let clipPos = vec4f(centerNdc * w + localNdc, 0.0, w);
  let facing = abs(cx * cy);
  let shade = mix(0.86, 1.0, facing);
  return Vertex(clipPos, uv, viewport.opacity, shade);
}
@fragment fn fs(in: Vertex) -> @location(0) vec4f {
  let sampled = textureSample(image, imageSampler, in.uv);
  return vec4f(sampled.rgb * in.shade, sampled.a) * in.opacity;
}
`
