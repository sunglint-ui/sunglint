/**
 * Unified Zero-Callback Shared SoA Scene Backend interface shared by:
 * - Native (`@sunglint/native` `NativeSceneCore` via `napi_create_external_arraybuffer`),
 * - Web (`@sunglint/web` `WasmSceneCore` via single-threaded `wasm.memory.buffer` with
 *   `SoAMemoryViews` detached-buffer version guard — NO `SharedArrayBuffer` / COOP/COEP).
 */
import type { HostKind } from "../host-primitives"
import type { Composition } from "../render/compositor"
import type { Backdrop, Batch, Clip, CustomPass, PaintTables, RecordTable } from "../render/presenter"
import type { CachedTexture } from "../render/resources"
import type { Bounds } from "./views"
import {
  HG_BOUNDS_H, HG_BOUNDS_W, HG_BOUNDS_X, HG_BOUNDS_Y, HG_CONTENT_H, HG_CONTENT_W, HG_MEASURED_H, HG_MEASURED_W,
  HL_FLEX_GROW, HL_FLEX_SHRINK, HL_GAP_CROSS, HL_GAP_MAIN, HL_HEIGHT, HL_LAYOUT_FLAGS, HL_MAX_H, HL_MAX_W,
  HL_MIN_H, HL_MIN_W, HL_PAD_BOTTOM, HL_PAD_LEFT, HL_PAD_RIGHT, HL_PAD_TOP, HL_WIDTH, HOST_KIND_TO_SOA,
  SOA_CHUNK_SIZE, SOA_DIRTY_LAYOUT, SOA_GEO_BYTE_OFFSET, SOA_GEO_STRIDE, SOA_LAYOUT_BYTE_OFFSET, SOA_LAYOUT_STRIDE,
  SOA_PAINT_BYTE_OFFSET, SOA_PAINT_STRIDE, SOA_TOPO_BYTE_OFFSET, SOA_TOPO_STRIDE, soaHandleChunk, soaHandleSlot,
} from "./soa-store"

export const SCENE_EVENT_STRIDE_WORDS = 4
export const SCENE_EVENT_BOUNDS_CHANGED = 1
export const SCENE_EVENT_NEED_ISLAND_MEASURE = 3

/** Canonical Phase S8-0 8-word zero-alloc TickSummary layout (exact parity with `sunglint-scene-core::abi`). */
export const TICK_SUMMARY_WORDS = 8

/** Canonical Phase S8-0 self-framing CommandRing opcodes. */
export const CMD_FREE_NODE = 1
export const CMD_APPEND_CHILD = 2
export const CMD_INSERT_BEFORE = 3
export const CMD_REMOVE_CHILD = 4
export const CMD_MARK_DIRTY = 5
export const CMD_SET_ISLAND_METRICS = 6
export const CMD_INVALIDATE_ISLAND_METRICS = 7
export const CMD_CLEAR_CHILDREN = 8
export const CMD_SET_GRID_SPEC = 9
export const CMD_SET_GRID_CELL_SPAN = 10
export const CMD_SET_HEIGHT_FACTOR = 11
export const CMD_SET_NODE_GLYPHS = 12
export const CMD_SET_NODE_COLD_PAINT = 13
export const CMD_SET_NODE_PRESENTATION = 14
export const CMD_SET_SCROLL_OFFSET = 15
export const CMD_SET_STICKY_OFFSET = 16
export const CMD_SET_OVERLAY_ROOTS = 17
export const CMD_SET_NODE_EXTERNAL_DRAW = 18
export const CMD_FREE_SUBTREE = 19
export const CMD_SET_FLEX_BASIS = 20

// Phase S9-1 / S9-3 / S10-1: Hot Paint extra bits + Cold Paint / Presentation / Overlay ABI bitmasks
export const SOA_PAINT_HAS_COLD = 1 << 4
export const SOA_PAINT_HAS_PRESENTATION = 1 << 5
export const SOA_PAINT_HAS_EXTERNAL = 1 << 6
/** Bit 31 in batch word[9] marks a 0-quad CustomPass batch (low 31 bits = customPassId). */
export const BATCH_CUSTOM_PASS_BIT = 0x80000000

export const COLD_PAINT_CORNER_RADII = 1 << 0
export const COLD_PAINT_SHADOWS = 1 << 1
export const COLD_PAINT_RING = 1 << 2
export const COLD_PAINT_GRADIENT = 1 << 3
export const COLD_PAINT_SIDE_BORDER = 1 << 4
export const COLD_PAINT_BACKDROP = 1 << 5
export const COLD_PAINT_SHADER = 1 << 6

export const OVERLAY_LAYER_CLIP_TO_CONTENT = 1 << 0
export const OVERLAY_LAYER_UNCLIPPED_SHADOW = 1 << 1
export const OVERLAY_LAYER_WORDS = 12

export const PRES_FLAG_CLIP = 1 << 0
export const PRES_FLAG_SCROLL = 1 << 1
export const PRES_FLAG_STICKY_TOP = 1 << 2
export const PRES_FLAG_STICKY_BOTTOM = 1 << 3
export const PRES_FLAG_TRANSFORM = 1 << 4
export const PRES_FLAG_HIDDEN = 1 << 5
export const PRES_FLAG_VISIBLE = 1 << 6
export const PRES_FLAG_EXPLICIT_Z = 1 << 7
// Phase S9-4: Spatial hit-testing & zero-opacity presentation flags (exact parity with `sunglint-scene-core::abi`)
export const PRES_FLAG_POINTER_NONE = 1 << 8
export const PRES_FLAG_BOX_NONE = 1 << 9
export const PRES_FLAG_HIT_POINTER = 1 << 10
export const PRES_FLAG_HIT_CONTEXT_MENU = 1 << 11
export const PRES_FLAG_HIT_SCROLL = 1 << 12
export const PRES_FLAG_HIT_DRAG_REGION = 1 << 13
export const PRES_FLAG_ZERO_OPACITY = 1 << 14
export const PRES_FLAG_HIT_SURFACE = 1 << 15
// Phase S10-2: Offscreen Composition scopes & 3D backface culling (exact parity with `sunglint-scene-core::abi`)
export const PRES_FLAG_COMPOSITION = 1 << 16
export const PRES_FLAG_BACKFACE_CULLED = 1 << 17
// Phase S10-3: Unified spatial query tracking (anchorRef / viewRef / accessibility / drag)
export const PRES_FLAG_SPATIAL_TRACK = 1 << 18
// Phase S10-5B: Explicit `pointerEvents: "auto"` overrides inherited `pointerEvents: "none"`
export const PRES_FLAG_POINTER_AUTO = 1 << 19
// Track 2: Explicit `clip={false}` or `overflow="visible"` disables Rust implicit overflow clipping
export const PRES_FLAG_NO_IMPLICIT_CLIP = 1 << 20

export const HIT_FILTER_ANY = 0
export const HIT_FILTER_POINTER = 1 << 0
export const HIT_FILTER_CONTEXT_MENU = 1 << 1
export const HIT_FILTER_SCROLL = 1 << 2
export const HIT_FILTER_DRAG_REGION = 1 << 3

export const LOCATE_OUT_WORDS = 5
export const WORLD_BOUNDS_OUT_WORDS = 4
export const COMP_STATE_OUT_WORDS = 5
export const SPATIAL_OUT_WORDS = 13

export const SPATIAL_FLAG_HIDDEN = 1 << 0
export const SPATIAL_FLAG_INVERTIBLE = 1 << 1
export const SPATIAL_FLAG_HAS_VISIBLE = 1 << 2
export const SPATIAL_FLAG_PURE_TRANSLATE = 1 << 3
export const SPATIAL_FLAG_HIT_BLOCKED = 1 << 4
export const SPATIAL_FLAG_SELF_BOX_NONE = 1 << 5

export const GRID_TRACK_AUTO = 0
export const GRID_TRACK_FIXED = 1
export const GRID_TRACK_FRACTION = 2

export type EncodableGridTrack = number | "auto" | Readonly<{ fraction: number }>

export function encodeCmdHeader(op: number, wordLen: number): number {
  return ((op & 0xff) | ((wordLen & 0xff) << 8)) >>> 0
}

const cmdF64Buf = new ArrayBuffer(8)
const cmdF32View = new Float32Array(cmdF64Buf)
const cmdF64View = new Float64Array(cmdF64Buf)
const cmdU32View = new Uint32Array(cmdF64Buf)

export function f32Bits(v: number): number {
  cmdF32View[0] = v
  return cmdU32View[0]
}

export function writeF64Bits(out: Uint32Array, pos: number, v: number): number {
  cmdF64View[0] = v
  out[pos] = cmdU32View[0]
  out[pos + 1] = cmdU32View[1]
  return pos + 2
}

export function decodeF32Bits(bits: number): number {
  cmdU32View[0] = bits >>> 0
  return cmdF32View[0]
}

/** Round a finite non-negative number UP to the nearest f32 so `resolved_w >= fit_min_width` in Rust
 *  guarantees `resolved_w >= exact` in f64 with zero tolerance hole. */
export function f32Ceil(value: number): number {
  if (!Number.isFinite(value) || value < 0) return Number.NaN
  if (value === 0) return 0
  const rounded = Math.fround(value)
  if (!Number.isFinite(rounded)) return Number.NaN
  return rounded < value ? decodeF32Bits(f32Bits(rounded) + 1) : rounded
}

/**
 * Growable zero-allocation `Uint32Array` command encoder for Phase S8-0 batched commits.
 * Encodes topology mutations, deferred node frees, dirty marks, and island metrics into a single
 * self-framing `TypedArray` flushed in 1 N-API / WASM call (`commitCommands` / `commitAndTick`).
 */
export class CommandRingWriter {
  private buf: Uint32Array
  private cursor = 0

  constructor(initialWords = 1024) {
    this.buf = new Uint32Array(Math.max(64, initialWords))
  }

  get words(): Uint32Array {
    return this.buf
  }

  get length(): number {
    return this.cursor
  }

  reset(): void {
    this.cursor = 0
  }

  private ensure(extra: number): void {
    const need = this.cursor + extra
    if (need <= this.buf.length) return
    let nextCap = this.buf.length * 2
    while (nextCap < need) nextCap *= 2
    const next = new Uint32Array(nextCap)
    next.set(this.buf.subarray(0, this.cursor), 0)
    this.buf = next
  }

  private write2(op: number, a: number): void {
    this.ensure(2)
    const i = this.cursor
    this.buf[i] = encodeCmdHeader(op, 2)
    this.buf[i + 1] = a >>> 0
    this.cursor = i + 2
  }

  private write3(op: number, a: number, b: number): void {
    this.ensure(3)
    const i = this.cursor
    this.buf[i] = encodeCmdHeader(op, 3)
    this.buf[i + 1] = a >>> 0
    this.buf[i + 2] = b >>> 0
    this.cursor = i + 3
  }

  private write4(op: number, a: number, b: number, c: number): void {
    this.ensure(4)
    const i = this.cursor
    this.buf[i] = encodeCmdHeader(op, 4)
    this.buf[i + 1] = a >>> 0
    this.buf[i + 2] = b >>> 0
    this.buf[i + 3] = c >>> 0
    this.cursor = i + 4
  }

  private writeVarClear(op: number, totalWords: number, handle?: number): void {
    this.ensure(totalWords)
    let i = this.cursor
    this.buf[i++] = encodeCmdHeader(op, 0)
    this.buf[i++] = totalWords
    if (handle !== undefined) this.buf[i++] = handle >>> 0
    const end = this.cursor + totalWords
    while (i < end) this.buf[i++] = 0
    this.cursor = end
  }

  private writeTracks(tracks: readonly EncodableGridTrack[], i: number): number {
    for (let k = 0; k < tracks.length; k++) {
      const t = tracks[k]
      if (typeof t === "number") { this.buf[i++] = GRID_TRACK_FIXED; this.buf[i++] = f32Bits(t) }
      else if (typeof t === "object" && t !== null) { this.buf[i++] = GRID_TRACK_FRACTION; this.buf[i++] = f32Bits(t.fraction) }
      else { this.buf[i++] = GRID_TRACK_AUTO; this.buf[i++] = 0 }
    }
    return i
  }

  freeNode(handle: number): void { this.write2(CMD_FREE_NODE, handle) }
  freeSubtree(handle: number): void { this.write2(CMD_FREE_SUBTREE, handle) }
  appendChild(parent: number, child: number): void { this.write3(CMD_APPEND_CHILD, parent, child) }
  insertBefore(parent: number, child: number, before: number): void { this.write4(CMD_INSERT_BEFORE, parent, child, before) }
  removeChild(parent: number, child: number): void { this.write3(CMD_REMOVE_CHILD, parent, child) }
  markDirty(handle: number, mask: number): void { this.write3(CMD_MARK_DIRTY, handle, mask) }

  setIslandMetrics(
    handle: number, idealWidth: number, measuredWidth: number, measuredHeight: number, fitMinWidth: number, fitHeight: number,
  ): void {
    this.ensure(7)
    const i = this.cursor
    this.buf[i] = encodeCmdHeader(CMD_SET_ISLAND_METRICS, 7)
    this.buf[i + 1] = handle >>> 0
    this.buf[i + 2] = f32Bits(idealWidth)
    this.buf[i + 3] = f32Bits(measuredWidth)
    this.buf[i + 4] = f32Bits(measuredHeight)
    this.buf[i + 5] = f32Bits(fitMinWidth)
    this.buf[i + 6] = f32Bits(fitHeight)
    this.cursor = i + 7
  }

  invalidateIslandMetrics(handle: number): void { this.write2(CMD_INVALIDATE_ISLAND_METRICS, handle) }
  clearChildren(parent: number): void { this.write2(CMD_CLEAR_CHILDREN, parent) }

  /** Extended self-framing variable-length command (`hdr.len=0`, `words[1]=totalWords`) setting `<Grid>` tracks. */
  setGridSpec(handle: number, columns: readonly EncodableGridTrack[], rows: readonly EncodableGridTrack[]): void {
    const totalWords = 5 + (columns.length + rows.length) * 2
    this.ensure(totalWords)
    let i = this.cursor
    this.buf[i++] = encodeCmdHeader(CMD_SET_GRID_SPEC, 0)
    this.buf[i++] = totalWords >>> 0
    this.buf[i++] = handle >>> 0
    this.buf[i++] = columns.length >>> 0
    this.buf[i++] = rows.length >>> 0
    i = this.writeTracks(columns, i)
    this.cursor = this.writeTracks(rows, i)
  }

  setGridCellSpan(handle: number, colSpan: number, rowSpan: number): void {
    const cs = Math.max(1, colSpan | 0) & 0xffff
    const rs = Math.max(1, rowSpan | 0) & 0xffff
    this.write3(CMD_SET_GRID_CELL_SPAN, handle, cs | (rs << 16))
  }

  setHeightFactor(handle: number, factor: number): void { this.write3(CMD_SET_HEIGHT_FACTOR, handle, f32Bits(factor)) }
  setFlexBasis(handle: number, value: number, isPct: boolean): void { this.write4(CMD_SET_FLEX_BASIS, handle, f32Bits(value), isPct ? 1 : 0) }

  // The packed scratch buffer is reused. Keep only its last exact view, never its contents.
  private glyphSpan?: Uint32Array

  /** Attach pre-rasterized 12-word GPU glyph records + texture runs to `<Text>` handle `handle`. */
  setNodeGlyphs(
    handle: number, glyphCount: number, runTextures: readonly (CachedTexture | undefined)[],
    runCounts: Int32Array | readonly number[], runCount: number, glyphWords: Uint32Array,
    minX: number, minY: number, maxX: number, maxY: number,
  ): void {
    const gc = glyphCount >>> 0, rc = gc === 0 ? 0 : (runCount >>> 0), glyphWordLen = gc * 12
    if (glyphWordLen > glyphWords.length) throw new RangeError("Incomplete glyph records")
    const totalWords = 9 + rc * 2 + glyphWordLen
    this.ensure(totalWords)
    let i = this.cursor
    this.buf[i++] = encodeCmdHeader(CMD_SET_NODE_GLYPHS, 0)
    this.buf[i++] = totalWords >>> 0
    this.buf[i++] = handle >>> 0
    this.buf[i++] = gc
    this.buf[i++] = rc
    this.buf[i++] = f32Bits(minX)
    this.buf[i++] = f32Bits(minY)
    this.buf[i++] = f32Bits(maxX)
    this.buf[i++] = f32Bits(maxY)
    for (let r = 0; r < rc; r++) {
      this.buf[i++] = (runTextures[r]?.id ?? 0) >>> 0
      this.buf[i++] = runCounts[r] >>> 0
    }
    if (glyphWordLen > 0) {
      if (glyphWordLen <= 96) {
        const dst = this.buf
        for (let k = 0; k < glyphWordLen; k++) dst[i + k] = glyphWords[k]
      } else {
        let span = this.glyphSpan
        if (!span || span.buffer !== glyphWords.buffer || span.byteOffset !== glyphWords.byteOffset || span.length !== glyphWordLen) {
          span = this.glyphSpan = glyphWords.subarray(0, glyphWordLen)
        }
        this.buf.set(span, i)
      }
      i += glyphWordLen
    }
    this.cursor = i
  }

  clearNodeGlyphs(handle: number): void { this.writeVarClear(CMD_SET_NODE_GLYPHS, 9, handle) }

  /** Phase S9-1: Attach or clear sparse cold paint (`CMD_SET_NODE_COLD_PAINT`). */
  setNodeColdPaint(handle: number, coldMask: number, payload: Uint32Array, payloadLen: number): void {
    const mask = coldMask >>> 0, pLen = mask === 0 ? 0 : (payloadLen >>> 0), totalWords = 4 + pLen
    this.ensure(totalWords)
    let i = this.cursor
    this.buf[i++] = encodeCmdHeader(CMD_SET_NODE_COLD_PAINT, 0)
    this.buf[i++] = totalWords >>> 0
    this.buf[i++] = handle >>> 0
    this.buf[i++] = mask
    if (pLen > 0) { this.buf.set(payload.subarray(0, pLen), i); i += pLen }
    this.cursor = i
  }

  clearNodeColdPaint(handle: number): void { this.writeVarClear(CMD_SET_NODE_COLD_PAINT, 4, handle) }

  /** Phase S9-1: Attach or clear sparse presentation (`CMD_SET_NODE_PRESENTATION`). */
  setNodePresentation(handle: number, presFlags: number, zIndex: number, payload: Uint32Array, payloadLen: number): void {
    const flags = presFlags >>> 0, z = zIndex | 0
    const pLen = (flags === 0 && z === 0) ? 0 : (payloadLen >>> 0)
    const totalWords = 5 + pLen
    this.ensure(totalWords)
    let i = this.cursor
    this.buf[i++] = encodeCmdHeader(CMD_SET_NODE_PRESENTATION, 0)
    this.buf[i++] = totalWords >>> 0
    this.buf[i++] = handle >>> 0
    this.buf[i++] = flags
    this.buf[i++] = z >>> 0
    if (pLen > 0) { this.buf.set(payload.subarray(0, pLen), i); i += pLen }
    this.cursor = i
  }

  clearNodePresentation(handle: number): void { this.writeVarClear(CMD_SET_NODE_PRESENTATION, 5, handle) }
  setScrollOffset(handle: number, scrollX: number, scrollY: number): void { this.write4(CMD_SET_SCROLL_OFFSET, handle, f32Bits(scrollX), f32Bits(scrollY)) }
  setStickyOffset(handle: number, stickyOffset: number): void { this.write3(CMD_SET_STICKY_OFFSET, handle, f32Bits(stickyOffset)) }

  /** Phase S9-3: Submit active overlay layer stack (`CMD_SET_OVERLAY_ROOTS`). */
  setOverlayRoots(overlayWords: Uint32Array, count: number): void {
    const c = count >>> 0, payloadLen = c * OVERLAY_LAYER_WORDS, totalWords = 3 + payloadLen
    this.ensure(totalWords)
    let i = this.cursor
    this.buf[i++] = encodeCmdHeader(CMD_SET_OVERLAY_ROOTS, 0)
    this.buf[i++] = totalWords >>> 0
    this.buf[i++] = c
    if (payloadLen > 0) { this.buf.set(overlayWords.subarray(0, payloadLen), i); i += payloadLen }
    this.cursor = i
  }

  clearOverlayRoots(): void { this.writeVarClear(CMD_SET_OVERLAY_ROOTS, 3) }

  /** Upload packed external custom-draw runs and GPU quad instances (`CMD_SET_NODE_EXTERNAL_DRAW`). */
  setNodeExternalDraw(
    handle: number, quadCount: number, minX: number, minY: number, maxX: number, maxY: number,
    runs: Uint32Array, runCount: number, quadWords: Uint32Array,
  ): void {
    const qc = quadCount >>> 0, rc = runCount >>> 0, runWords = rc * 3, qWords = qc * 12
    const totalWords = 9 + runWords + qWords
    this.ensure(totalWords)
    let i = this.cursor
    this.buf[i++] = encodeCmdHeader(CMD_SET_NODE_EXTERNAL_DRAW, 0)
    this.buf[i++] = totalWords >>> 0
    this.buf[i++] = handle >>> 0
    this.buf[i++] = qc
    this.buf[i++] = rc
    this.buf[i++] = f32Bits(minX)
    this.buf[i++] = f32Bits(minY)
    this.buf[i++] = f32Bits(maxX)
    this.buf[i++] = f32Bits(maxY)
    if (runWords > 0) { this.buf.set(runs.subarray(0, runWords), i); i += runWords }
    if (qWords > 0) { this.buf.set(quadWords.subarray(0, qWords), i); i += qWords }
    this.cursor = i
  }

  clearNodeExternalDraw(handle: number): void { this.writeVarClear(CMD_SET_NODE_EXTERNAL_DRAW, 9, handle) }
}

export interface CommandCommitResult {
  readonly executed: number
  readonly skipped: number
}

export const DRAW_TABLE_ORDER = 0
export const DRAW_TABLE_INSTANCES = 1
export const DRAW_TABLE_RECTS = 2
export const DRAW_TABLE_ANCHORS = 3
export const DRAW_TABLE_BATCHES = 4
// Keep the bounded clean-gap packet in sync with scene-core/src/abi.rs.
export const DRAW_HEADER_WORDS = 28
const drawHeaderWords = DRAW_HEADER_WORDS
const drawGapStart = drawHeaderWords + DRAW_TABLE_BATCHES + 1
const drawGapBudget = 32
export const DRAW_SUMMARY_WORDS = drawGapStart + 2 * drawGapBudget

// Phase S8-2: Overlay layout & placement ABI (`params: Float32Array(16)`, `out: Float32Array(8)`)
export const OVERLAY_PARAMS_WORDS = 16
export const OVERLAY_OUT_WORDS = 8

export const OV_TARGET_X = 0
export const OV_TARGET_Y = 1
export const OV_TARGET_W = 2
export const OV_TARGET_H = 3
export const OV_MARGIN = 4
export const OV_MAX_HEIGHT = 5
export const OV_KIND = 6
export const OV_FLAGS = 7
export const OV_P0 = 8
export const OV_P1 = 9
export const OV_GAP = 10
export const OV_ANCHOR_X = 11
export const OV_ANCHOR_Y = 12
export const OV_ANCHOR_W = 13
export const OV_ANCHOR_H = 14

export const OV_OUT_PANEL_X = 0
export const OV_OUT_PANEL_Y = 1
export const OV_OUT_PANEL_W = 2
export const OV_OUT_PANEL_H = 3
export const OV_OUT_AREA_X = 4
export const OV_OUT_AREA_Y = 5
export const OV_OUT_AREA_W = 6
export const OV_OUT_AREA_H = 7

export const OVERLAY_KIND_ABSOLUTE = 0
export const OVERLAY_KIND_POINT = 1
export const OVERLAY_KIND_VIEWPORT = 2
export const OVERLAY_KIND_CENTER = 3
export const OVERLAY_KIND_ANCHOR = 4
export const OVERLAY_KIND_ANCHOR_CUSTOM_POS = 5

export const OVERLAY_FLAG_FILL_WIDTH = 1 << 0
export const OVERLAY_FLAG_FILL_HEIGHT = 1 << 1
export const OVERLAY_FLAG_HAS_ANCHOR = 1 << 2

export const OVERLAY_SIDE_TOP = 0
export const OVERLAY_SIDE_BOTTOM = 1
export const OVERLAY_SIDE_LEFT = 2
export const OVERLAY_SIDE_RIGHT = 3

// Phase S8-3: Detached subtree layout ABI (`params: Float32Array(8)`, `out: Float32Array(4)`)
export const SUBTREE_PARAMS_WORDS = 8
export const SUBTREE_OUT_WORDS = 4

export const SUBTREE_MODE_IDEAL_WIDTH = 0
export const SUBTREE_MODE_MEASURE = 1
export const SUBTREE_MODE_PLACE = 2

export const SUBTREE_AXIS_NONE = 0
export const SUBTREE_AXIS_WIDTH = 1
export const SUBTREE_AXIS_HEIGHT = 2

export const ST_MODE = 0
export const ST_AXIS = 1
export const ST_P0 = 2
export const ST_P1 = 3
export const ST_P2 = 4

export const ST_OUT_PRIMARY = 0
export const ST_OUT_SECONDARY = 1
export const ST_OUT_NATURAL_H = 2
export const ST_OUT_PAINT_H = 3

export interface SceneChunkViews {
  readonly buffer: ArrayBuffer
  readonly byteOffset: number
  readonly topo: Uint32Array
  readonly layoutF32: Float32Array
  readonly layoutU32: Uint32Array
  readonly geoF32: Float32Array
  readonly paintU32: Uint32Array
  readonly paintF32: Float32Array
}

export interface SceneTickResult {
  readonly laidOutNodes: number
  readonly changedBounds: number
  readonly needTextMeasures: number
  readonly events: Uint32Array
  readonly commandsExecuted?: number
  readonly commandsSkipped?: number
}

export interface SceneDirectDrawResult {
  readonly quadCount: number
  readonly rectCount: number
  readonly anchorCount: number
  readonly batches: readonly Batch[]
  readonly contentBatches: readonly Batch[]
  readonly overlayBatches: readonly Batch[]
  readonly hasOverlay: boolean
  readonly overlayDirty: boolean
  readonly contentDirty: boolean
  readonly tables: PaintTables
  readonly fullDamage: boolean
  readonly hasDamage: boolean
  readonly damage?: Readonly<Bounds>
  attachBackdrops?(resolve: (backdropId: number, startQuad: number, measure: () => Bounds) => Backdrop | undefined): void
  attachCustomPasses?(
    resolve: (
      customPassId: number,
      measureSubRect: (x: number, y: number, width: number, height: number) => Bounds,
    ) => CustomPass | undefined,
  ): void
  attachCompositions?(resolve: (compId: number) => Composition | undefined): void
}

const emptyDrawBuffer = new ArrayBuffer(64)

/** Single zero-copy GPU RecordTable backed by Rust `DrawTableBacking` (Native) or live WASM linear memory slice (Web). */
export class DirectRecordTable implements RecordTable {
  private buf: ArrayBuffer = emptyDrawBuffer
  private baseOffset = 0
  private capBytes = emptyDrawBuffer.byteLength
  private resolveBuf?: () => ArrayBuffer
  private compatStage?: Uint8Array
  private gen = 0
  private activeCount = 0
  private readonly pending: number[] = []
  private forceFull = true

  constructor(readonly wordsPerRecord: number) {}

  get byteLength(): number { return this.capBytes }
  get byteOffset(): number { return this.baseOffset }
  get generation(): number { return this.gen }
  get count(): number { return this.activeCount }

  get buffer(): ArrayBuffer {
    if (this.resolveBuf) { const live = this.resolveBuf(); if (live !== this.buf) this.buf = live }
    return this.buf
  }

  setBuffer(buffer: ArrayBuffer, generation: number): void {
    if (this.buf !== buffer || this.baseOffset !== 0 || this.capBytes !== buffer.byteLength || this.gen !== generation) {
      this.buf = buffer; this.baseOffset = 0; this.capBytes = buffer.byteLength
      this.resolveBuf = this.compatStage = undefined; this.gen = generation; this.forceFull = true
    }
  }

  /** Point directly at a live byte slice inside a shared buffer (e.g. WASM linear memory) with zero JS copy. */
  setSlice(buffer: ArrayBuffer, byteOffset: number, byteLength: number, generation: number, resolveBuffer?: () => ArrayBuffer): void {
    const sourceChanged = resolveBuffer ? this.resolveBuf !== resolveBuffer : this.buf !== buffer || this.resolveBuf !== undefined
    this.resolveBuf = resolveBuffer
    if (this.buf !== buffer) this.buf = buffer
    if (sourceChanged || this.baseOffset !== byteOffset || this.capBytes !== byteLength || this.gen !== generation) {
      this.baseOffset = byteOffset; this.capBytes = byteLength; this.gen = generation; this.forceFull = true
    }
  }

  setRange(activeCount: number, dirtyStart: number, dirtyEnd: number): void {
    this.activeCount = activeCount
    if (this.forceFull || dirtyStart >= dirtyEnd) return
    const spans = this.pending, n = spans.length
    if (n && (dirtyStart < spans[n - 1] || n >= 2 * (drawGapBudget + 1))) {
      spans[0] = Math.min(spans[0], dirtyStart); spans[1] = Math.max(spans[n - 1], dirtyEnd); spans.length = 2
    } else if (n && dirtyStart === spans[n - 1]) spans[n - 1] = dirtyEnd
    else spans.push(dirtyStart, dirtyEnd)
  }

  markFullUpload(): void { this.forceFull = true }

  flushSlices(write: (data: ArrayBuffer, dstByteOffset: number, srcByteOffset: number, byteLength: number) => void, full = false): number {
    const stride = this.wordsPerRecord * 4, count = this.activeCount, spans = this.pending, data = this.buffer, base = this.baseOffset
    let written = 0
    if (full || this.forceFull) {
      if (count > 0) write(data, 0, base, count * stride)
      this.forceFull = false; written = count
    } else {
      for (let i = 0; i < spans.length; i += 2) {
        const start = spans[i], end = Math.min(count, spans[i + 1])
        if (end <= start) break
        const dst = start * stride
        write(data, dst, base + dst, (end - start) * stride)
        written += end - start
      }
    }
    spans.length = 0
    return written
  }

  flush(write: (data: ArrayBuffer, byteOffset: number, byteLength: number) => void, full = false): number {
    if (this.baseOffset === 0) return this.flushSlices((data, dst, _src, length) => write(data, dst, length), full)
    return this.flushSlices((data, dst, src, length) => {
      if (!this.compatStage || this.compatStage.byteLength !== this.capBytes) this.compatStage = new Uint8Array(new ArrayBuffer(this.capBytes))
      this.compatStage.set(new Uint8Array(data, src, length), dst)
      write(this.compatStage.buffer as ArrayBuffer, dst, length)
    }, full)
  }
}

class TableViewCache {
  private buf?: ArrayBuffer
  private off = -1
  private len = -1
  private u32View?: Uint32Array
  private f32View?: Float32Array

  private sync(table: DirectRecordTable): boolean {
    const b = table.buffer, o = table.byteOffset, l = table.byteLength
    if (this.buf === b && this.off === o && this.len === l) return false
    this.buf = b; this.off = o; this.len = l
    this.u32View = undefined; this.f32View = undefined
    return true
  }

  u32(table: DirectRecordTable): Uint32Array {
    this.sync(table)
    return this.u32View ?? (this.u32View = new Uint32Array(this.buf!, this.off, this.len >>> 2))
  }

  f32(table: DirectRecordTable): Float32Array {
    this.sync(table)
    return this.f32View ?? (this.f32View = new Float32Array(this.buf!, this.off, this.len >>> 2))
  }
}

/**
 * Reusable 4-table GPU `PaintTables` adapter driven by `sunglint-scene-core::emit_draw_tables`.
 * Shared identically between Native (`ExternalArrayBuffer`) and Web (`WasmSceneCore`).
 */
export class DirectDrawTableSet {
  readonly order = new DirectRecordTable(1)
  readonly instances = new DirectRecordTable(12)
  readonly rects = new DirectRecordTable(12)
  readonly anchors = new DirectRecordTable(16)
  readonly batchesTable = new DirectRecordTable(12)
  readonly tables: PaintTables
  readonly summaryU32 = new Uint32Array(DRAW_SUMMARY_WORDS)
  private readonly summaryF32 = new Float32Array(this.summaryU32.buffer)
  private readonly damageBox: Bounds = { x: 0, y: 0, width: 0, height: 0 }
  private readonly batchView = new TableViewCache()
  private readonly orderView = new TableViewCache()
  private readonly instView = new TableViewCache()
  private readonly rectView = new TableViewCache()
  private readonly anchorView = new TableViewCache()
  private readonly decodedBatches: Batch[] = []
  private readonly decodedContentBatches: Batch[] = []
  private readonly decodedOverlayBatches: Batch[] = []
  private readonly decodedClips: Clip[] = []
  private readonly decodedBackdropIds: number[] = []
  private readonly backdropBatchIndices: number[] = []
  private readonly decodedCustomIds: number[] = []
  private readonly decodedCustomRectIdxs: number[] = []
  private readonly customBatchIndices: number[] = []
  private readonly decodedCompIds: number[] = []
  private readonly compBatchIndices: number[] = []
  private readonly measureFns: (() => Bounds)[] = []
  private readonly measureSubRectFns: ((x: number, y: number, width: number, height: number) => Bounds)[] = []

  constructor() {
    this.tables = { order: this.order, instances: this.instances, rects: this.rects, anchors: this.anchors }
  }

  private measureAnchoredRect(rectIdx: number, ox: number, oy: number, w: number, h: number): Bounds {
    const rBase = rectIdx * 12
    const rf = this.rectView.f32(this.rects)
    const lx = rf[rBase] + ox, ly = rf[rBase + 1] + oy
    const aBase = this.rectView.u32(this.rects)[rBase + 6] * 16
    const af = this.anchorView.f32(this.anchors)
    const a = af[aBase], b = af[aBase + 1], c = af[aBase + 2], d = af[aBase + 3], tx = af[aBase + 4], ty = af[aBase + 5]
    if (b === 0 && c === 0 && a >= 0 && d >= 0) {
      return { x: a * lx + tx, y: d * ly + ty, width: a * w, height: d * h }
    }
    const x1 = lx + w, y1 = ly + h
    const px0 = a * lx + c * ly + tx, py0 = b * lx + d * ly + ty
    const px1 = a * x1 + c * ly + tx, py1 = b * x1 + d * ly + ty
    const px2 = a * lx + c * y1 + tx, py2 = b * lx + d * y1 + ty
    const px3 = a * x1 + c * y1 + tx, py3 = b * x1 + d * y1 + ty
    const minX = Math.min(px0, px1, px2, px3), minY = Math.min(py0, py1, py2, py3)
    return { x: minX, y: minY, width: Math.max(px0, px1, px2, px3) - minX, height: Math.max(py0, py1, py2, py3) - minY }
  }

  /** Compute exact world-space AABB for a quad at `startQuad` directly from live GPU tables (0 ULP vs PaintTree). */
  measureQuadWorldBounds(startQuad: number): Bounds {
    const instIdx = this.orderView.u32(this.order)[startQuad]
    const rectIdx = this.instView.u32(this.instances)[instIdx * 12 + 10]
    const rf = this.rectView.f32(this.rects)
    return this.measureAnchoredRect(rectIdx, 0, 0, rf[rectIdx * 12 + 2], rf[rectIdx * 12 + 3])
  }

  /** Compute exact world-space AABB for a sub-rect `(x, y, width, height)` inside placement `rectIdx`. */
  measurePlacementSubRect(rectIdx: number, x: number, y: number, width: number, height: number): Bounds {
    return this.measureAnchoredRect(rectIdx, x, y, width, height)
  }

  private readonly attachBackdropsBound = (
    resolve: (backdropId: number, startQuad: number, measure: () => Bounds) => Backdrop | undefined,
  ): void => {
    for (let k = 0; k < this.backdropBatchIndices.length; k++) {
      const bi = this.backdropBatchIndices[k], batch = this.decodedBatches[bi]
      const measure = this.measureFns[bi] ?? (this.measureFns[bi] = () => this.measureQuadWorldBounds(this.decodedBatches[bi].start))
      batch.backdrop = resolve(this.decodedBackdropIds[bi], batch.start, measure)
    }
  }

  private readonly attachCustomPassesBound = (
    resolve: (customPassId: number, measureSubRect: (x: number, y: number, width: number, height: number) => Bounds) => CustomPass | undefined,
  ): void => {
    for (let k = 0; k < this.customBatchIndices.length; k++) {
      const bi = this.customBatchIndices[k]
      const measureSubRect = this.measureSubRectFns[bi] ?? (this.measureSubRectFns[bi] = (x, y, w, h) =>
        this.measurePlacementSubRect(this.decodedCustomRectIdxs[bi], x, y, w, h))
      this.decodedBatches[bi].custom = resolve(this.decodedCustomIds[bi], measureSubRect)
    }
  }

  private readonly attachCompositionsBound = (resolve: (compId: number) => Composition | undefined): void => {
    for (let k = 0; k < this.compBatchIndices.length; k++) {
      const bi = this.compBatchIndices[k]
      this.decodedBatches[bi].composition = resolve(this.decodedCompIds[bi])
    }
  }

  markFullUpload(): void {
    this.order.markFullUpload()
    this.instances.markFullUpload()
    this.rects.markFullUpload()
    this.anchors.markFullUpload()
    this.batchesTable.markFullUpload()
  }

  applySummary(
    summary: Uint32Array,
    syncTable: (tableId: number, table: DirectRecordTable, gen: number, activeCount: number, dirtyStart: number, dirtyEnd: number) => void,
  ): SceneDirectDrawResult {
    const quadCount = summary[0], rectCount = summary[1], anchorCount = summary[2], batchCount = summary[20]
    const instanceCount = summary[26], rectSlotCount = summary[27]
    const contentBatchCount = Math.min(batchCount, summary[24]), ovFlags = summary[25]
    let offset = drawGapStart
    const sync = (id: number, table: DirectRecordTable, gen: number, count: number, start: number, end: number) => {
      const limit = offset + 2 * summary[drawHeaderWords + id]
      while (offset < limit) {
        syncTable(id, table, gen, count, start, summary[offset++])
        start = summary[offset++]
      }
      syncTable(id, table, gen, count, start, end)
    }
    sync(DRAW_TABLE_ORDER, this.order, summary[3], quadCount, summary[7], summary[8])
    sync(DRAW_TABLE_INSTANCES, this.instances, summary[4], instanceCount, summary[9], summary[10])
    sync(DRAW_TABLE_RECTS, this.rects, summary[5], rectSlotCount, summary[11], summary[12])
    sync(DRAW_TABLE_ANCHORS, this.anchors, summary[6], anchorCount, summary[13], summary[14])
    sync(DRAW_TABLE_BATCHES, this.batchesTable, summary[21], batchCount, summary[22], summary[23])

    const bWords = this.batchView.u32(this.batchesTable)
    const bFloats = this.batchView.f32(this.batchesTable)
    const outBatches = this.decodedBatches, outClips = this.decodedClips
    const bdIndices = this.backdropBatchIndices, customIndices = this.customBatchIndices, compIndices = this.compBatchIndices
    bdIndices.length = 0; customIndices.length = 0; compIndices.length = 0
    for (let i = 0; i < batchCount; i++) {
      const off = i * 12
      const start = bWords[off], count = bWords[off + 1], texId = bWords[off + 2]
      const word8 = bWords[off + 8], word9 = bWords[off + 9], compId = bWords[off + 10]
      const isCustom = (word9 & BATCH_CUSTOM_PASS_BIT) !== 0
      const shaderId = isCustom ? 0 : word8, backdropId = isCustom ? 0 : word9, customId = isCustom ? (word9 & 0x7fffffff) : 0
      let clip: Clip | undefined
      if (bWords[off + 3] !== 0) {
        const c = outClips[i] ?? (outClips[i] = { bounds: { x: 0, y: 0, width: 0, height: 0 } })
        c.bounds.x = bFloats[off + 4]; c.bounds.y = bFloats[off + 5]; c.bounds.width = bFloats[off + 6]; c.bounds.height = bFloats[off + 7]
        clip = c
      }
      const existing = outBatches[i]
      if (existing) {
        existing.start = start; existing.count = count
        existing.texture = !isCustom && texId > 0 ? texId : undefined
        existing.shader = shaderId > 0 ? shaderId : undefined
        existing.clip = clip; existing.backdrop = undefined; existing.custom = undefined; existing.composition = undefined
      } else {
        const b: Batch = { start, count }
        if (!isCustom && texId > 0) b.texture = texId
        if (shaderId > 0) b.shader = shaderId
        if (clip) b.clip = clip
        outBatches[i] = b
      }
      this.decodedBackdropIds[i] = backdropId
      if (backdropId > 0) bdIndices.push(i)
      this.decodedCustomIds[i] = customId
      if (isCustom && customId > 0) { this.decodedCustomRectIdxs[i] = word8; customIndices.push(i) }
      this.decodedCompIds[i] = compId
      if (compId > 0) compIndices.push(i)
    }
    outBatches.length = batchCount

    let contentBatches: readonly Batch[] = outBatches
    const overlayBatches = this.decodedOverlayBatches
    if (contentBatchCount < batchCount) {
      const outContent = this.decodedContentBatches
      for (let i = 0; i < contentBatchCount; i++) outContent[i] = outBatches[i]
      outContent.length = contentBatchCount
      contentBatches = outContent
      const ovLen = batchCount - contentBatchCount
      for (let i = 0; i < ovLen; i++) overlayBatches[i] = outBatches[contentBatchCount + i]
      overlayBatches.length = ovLen
    } else {
      overlayBatches.length = 0
    }

    const dmgFlags = summary[15], fullDamage = (dmgFlags & 1) !== 0, hasDamage = (dmgFlags & 2) !== 0
    let damage: Readonly<Bounds> | undefined
    if (!fullDamage && hasDamage) {
      const f = summary === this.summaryU32 ? this.summaryF32 : new Float32Array(summary.buffer, summary.byteOffset, 20)
      this.damageBox.x = f[16]; this.damageBox.y = f[17]; this.damageBox.width = f[18]; this.damageBox.height = f[19]
      damage = this.damageBox
    }
    return {
      quadCount, rectCount, anchorCount, batches: outBatches, contentBatches, overlayBatches,
      hasOverlay: (ovFlags & 1) !== 0, overlayDirty: (ovFlags & 2) !== 0, contentDirty: (ovFlags & 4) !== 0,
      tables: this.tables, fullDamage, hasDamage, damage,
      attachBackdrops: bdIndices.length > 0 ? this.attachBackdropsBound : undefined,
      attachCustomPasses: customIndices.length > 0 ? this.attachCustomPassesBound : undefined,
      attachCompositions: compIndices.length > 0 ? this.attachCompositionsBound : undefined,
    }
  }
}

/** Track 3 (F8): Dev-time O(1) read-only snapshot of Rust `SoASceneCore` heap & sparse side tables. */
export interface SceneHeapSnapshot {
  readonly liveNodes: number
  readonly chunkCount: number
  readonly freeSlots: number
  readonly templateCount: number
  readonly stacks: number
  readonly gridSpecs: number
  readonly gridCellSpans: number
  readonly gridPlans: number
  readonly wrapLines: number
  readonly heightFactors: number
  readonly nodeGlyphs: number
  readonly nodeExternalDraws: number
  readonly nodeColdPaint: number
  readonly nodePresentations: number
  readonly activeIslandMetrics: number
  readonly flexBasis: number
}

export const HEAP_SNAPSHOT_WORDS = 16

export function decodeHeapSnapshot(words: Uint32Array): SceneHeapSnapshot {
  return {
    liveNodes: words[0] >>> 0, chunkCount: words[1] >>> 0, freeSlots: words[2] >>> 0, templateCount: words[3] >>> 0,
    stacks: words[4] >>> 0, gridSpecs: words[5] >>> 0, gridCellSpans: words[6] >>> 0, gridPlans: words[7] >>> 0,
    wrapLines: words[8] >>> 0, heightFactors: words[9] >>> 0, nodeGlyphs: words[10] >>> 0, nodeExternalDraws: words[11] >>> 0,
    nodeColdPaint: words[12] >>> 0, nodePresentations: words[13] >>> 0, activeIslandMetrics: words[14] >>> 0, flexBasis: words[15] >>> 0,
  }
}

export interface SharedSceneBackend {
  readonly disposed: boolean
  readonly nodeCount: number
  readonly chunkCount: number
  readonly viewGeneration: number
  readonly tickRevision?: number
  allocNode(kind: HostKind): number
  freeNode(handle: number): boolean
  isAlive(handle: number): boolean
  appendChild(parent: number, child: number): boolean
  insertBefore(parent: number, child: number, before: number): boolean
  removeChild(parent: number, child: number): boolean
  markDirty(handle: number, mask: number): void
  setIslandMetrics(handle: number, idealWidth: number, measuredWidth: number, measuredHeight: number, fitMinWidth: number, fitHeight: number): boolean
  invalidateIslandMetrics(handle: number): boolean
  chunkViews(chunkId: number): SceneChunkViews
  tickFrame(root: number, viewportWidth: number, viewportHeight: number, forceLayout?: boolean): SceneTickResult
  allocNodesBatch(kinds: Uint8Array, count: number, outHandles: Uint32Array): number
  commitCommands(cmdWords: Uint32Array, wordLen: number): CommandCommitResult
  commitAndTick(cmdWords: Uint32Array, wordLen: number, root: number, viewportWidth: number, viewportHeight: number, forceLayout?: boolean): SceneTickResult
  layoutOverlay(cmdWords: Uint32Array, wordLen: number, root: number, params: Float32Array, outOverlay: Float32Array): SceneTickResult
  layoutSubtree(cmdWords: Uint32Array, wordLen: number, root: number, params: Float32Array, outSubtree: Float32Array): SceneTickResult
  emitDrawTables(root: number): SceneDirectDrawResult
  markDirectDrawFullUpload(): void
  hitTest(x: number, y: number, filterMask: number, outHandles: Uint32Array): number
  locateNodePoint(handle: number, x: number, y: number, outLocal: Float32Array): boolean
  queryNodeWorldBounds(handle: number, outBox: Float32Array): boolean
  /** World rect covering everything the overlay panels paint, outer shadows and transforms included. */
  queryOverlayPaintedBounds(outBox: Float32Array): boolean
  queryCompositionState(compId: number, outState: Float32Array): boolean
  queryNodeSpatial(handle: number, outSpatial: Float64Array): boolean
  computeNodeSpatial(handle: number, originX: number, originY: number, outSpatial: Float64Array): boolean
  queryRelativeMatrix(nodeHandle: number, refHandle: number, outMatrix: Float64Array): boolean
  queryDragRegions(outRects: Float32Array): number
  queryDamageRects(maxRects: number, outRects: Float32Array): number
  registerTemplate?(payload: Uint32Array, wordLen: number): number
  instantiateTemplate?(templateId: number, outExposed: Uint32Array): number
  freeSubtree?(handle: number): number
  inspectHeapSnapshot?(): SceneHeapSnapshot
  dispose(): void
}

/** Build zero-copy block views over any 48 KiB canonical SoA chunk slice (`ExternalArrayBuffer` or `wasm.memory.buffer`). */
export function createChunkViews(buffer: ArrayBuffer, byteOffset: number): SceneChunkViews {
  return {
    buffer, byteOffset,
    topo: new Uint32Array(buffer, byteOffset + SOA_TOPO_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_TOPO_STRIDE),
    layoutF32: new Float32Array(buffer, byteOffset + SOA_LAYOUT_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_LAYOUT_STRIDE),
    layoutU32: new Uint32Array(buffer, byteOffset + SOA_LAYOUT_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_LAYOUT_STRIDE),
    geoF32: new Float32Array(buffer, byteOffset + SOA_GEO_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_GEO_STRIDE),
    paintU32: new Uint32Array(buffer, byteOffset + SOA_PAINT_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_PAINT_STRIDE),
    paintF32: new Float32Array(buffer, byteOffset + SOA_PAINT_BYTE_OFFSET, SOA_CHUNK_SIZE * SOA_PAINT_STRIDE),
  }
}

export function hostKindCode(kind: HostKind): number { return HOST_KIND_TO_SOA[kind] }

export interface HotLayoutSpecInput {
  width?: number; height?: number; minWidth?: number; maxWidth?: number; minHeight?: number; maxHeight?: number
  padTop?: number; padRight?: number; padBottom?: number; padLeft?: number
  gapMain?: number; gapCross?: number; flexGrow?: number; flexShrink?: number; layoutFlags?: number
}

const hotLayoutFields: readonly (readonly [Exclude<keyof HotLayoutSpecInput, "layoutFlags">, number])[] = [
  ["width", HL_WIDTH], ["height", HL_HEIGHT], ["minWidth", HL_MIN_W], ["maxWidth", HL_MAX_W],
  ["minHeight", HL_MIN_H], ["maxHeight", HL_MAX_H], ["padTop", HL_PAD_TOP], ["padRight", HL_PAD_RIGHT],
  ["padBottom", HL_PAD_BOTTOM], ["padLeft", HL_PAD_LEFT], ["gapMain", HL_GAP_MAIN], ["gapCross", HL_GAP_CROSS],
  ["flexGrow", HL_FLEX_GROW], ["flexShrink", HL_FLEX_SHRINK],
]

/** Write Hot Layout fields directly into shared memory (zero copies, zero callbacks) and mark layout dirty. */
export function writeSharedHotLayout(backend: SharedSceneBackend, handle: number, spec: HotLayoutSpecInput): void {
  const views = backend.chunkViews(soaHandleChunk(handle)), base = soaHandleSlot(handle) * SOA_LAYOUT_STRIDE, f = views.layoutF32
  for (let i = 0; i < hotLayoutFields.length; i++) {
    const v = spec[hotLayoutFields[i][0]]
    if (v !== undefined) f[base + hotLayoutFields[i][1]] = v
  }
  if (spec.layoutFlags !== undefined) views.layoutU32[base + HL_LAYOUT_FLAGS] = spec.layoutFlags >>> 0
  backend.markDirty(handle, SOA_DIRTY_LAYOUT)
}

export interface ComputedNodeGeometry {
  readonly x: number; readonly y: number; readonly width: number; readonly height: number
  readonly measuredWidth: number; readonly measuredHeight: number; readonly contentWidth: number; readonly contentHeight: number
}

/** Read computed Block C geometry directly from shared memory after `tickFrame()`. */
export function readSharedGeometry(backend: SharedSceneBackend, handle: number): ComputedNodeGeometry {
  const g = backend.chunkViews(soaHandleChunk(handle)).geoF32, base = soaHandleSlot(handle) * SOA_GEO_STRIDE
  return {
    x: g[base + HG_BOUNDS_X], y: g[base + HG_BOUNDS_Y], width: g[base + HG_BOUNDS_W], height: g[base + HG_BOUNDS_H],
    measuredWidth: g[base + HG_MEASURED_W], measuredHeight: g[base + HG_MEASURED_H],
    contentWidth: g[base + HG_CONTENT_W], contentHeight: g[base + HG_CONTENT_H],
  }
}
