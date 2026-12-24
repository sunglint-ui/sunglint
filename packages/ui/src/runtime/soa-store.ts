/**
 * Chunked Generational SoA (Structure-of-Arrays) Binary ABI & Subtree Template Descriptor for Sunglint.
 *
 * Defines the canonical binary memory layout shared between JS and Rust `sunglint-scene-core`
 * via External ArrayBuffer / single-threaded WASM Linear Memory:
 *
 *   NodeHandle (u32): [chunkId: 16 bit | slotInChunk: 8 bit | generation: 8 bit]
 *   - `0` is NULL_HANDLE; live generations cycle `1..=255` (never `0`).
 *
 *   Per-Chunk Contiguous ArrayBuffer (256 nodes/chunk = 48 KiB, 4-byte aligned):
 *     - Block A (Topology & Flags):          256 *  8 u32 =  8 KiB  [offset      0]
 *     - Block B (Hot Layout Spec):           256 * 16 f32 = 16 KiB  [offset  8,192]
 *     - Block C (Hot Geometry & Transform):  256 * 16 f32 = 16 KiB  [offset 24,576]
 *     - Block D (Hot Paint & Draw Link):     256 *  8 u32 =  8 KiB  [offset 40,960]
 */

import type { HostKind } from "../host-primitives"

export const NULL_HANDLE = 0
export const SOA_CHUNK_SIZE = 256
export const SOA_CHUNK_SHIFT = 8
export const SOA_SLOT_MASK = 0xff

export const SOA_TOPO_STRIDE = 8
export const SOA_LAYOUT_STRIDE = 16
export const SOA_GEO_STRIDE = 16
export const SOA_PAINT_STRIDE = 8

export const SOA_TOPO_BYTE_OFFSET = 0
export const SOA_TOPO_BYTE_LENGTH = SOA_CHUNK_SIZE * SOA_TOPO_STRIDE * 4 // 8,192
export const SOA_LAYOUT_BYTE_OFFSET = SOA_TOPO_BYTE_OFFSET + SOA_TOPO_BYTE_LENGTH // 8,192
export const SOA_LAYOUT_BYTE_LENGTH = SOA_CHUNK_SIZE * SOA_LAYOUT_STRIDE * 4 // 16,384
export const SOA_GEO_BYTE_OFFSET = SOA_LAYOUT_BYTE_OFFSET + SOA_LAYOUT_BYTE_LENGTH // 24,576
export const SOA_GEO_BYTE_LENGTH = SOA_CHUNK_SIZE * SOA_GEO_STRIDE * 4 // 16,384
export const SOA_PAINT_BYTE_OFFSET = SOA_GEO_BYTE_OFFSET + SOA_GEO_BYTE_LENGTH // 40,960
export const SOA_PAINT_BYTE_LENGTH = SOA_CHUNK_SIZE * SOA_PAINT_STRIDE * 4 // 8,192
export const SOA_CHUNK_BYTE_LENGTH = SOA_PAINT_BYTE_OFFSET + SOA_PAINT_BYTE_LENGTH // 49,152 (48 KiB)

// Block A — Topology & Flags offsets (stride 8 u32)
export const TOPO_PARENT = 0
export const TOPO_FIRST_CHILD = 1
export const TOPO_LAST_CHILD = 2
export const TOPO_PREV_SIBLING = 3
export const TOPO_NEXT_SIBLING = 4
export const TOPO_KIND_FLAGS = 5
export const TOPO_DIRTY_MASK = 6
export const TOPO_COLD_SLOT = 7

// Block B — Hot Layout Spec offsets (stride 16 f32/u32; NaN = auto/unset)
export const HL_WIDTH = 0
export const HL_HEIGHT = 1
export const HL_MIN_W = 2
export const HL_MAX_W = 3
export const HL_MIN_H = 4
export const HL_MAX_H = 5
export const HL_PAD_TOP = 6
export const HL_PAD_RIGHT = 7
export const HL_PAD_BOTTOM = 8
export const HL_PAD_LEFT = 9
export const HL_GAP_MAIN = 10
export const HL_GAP_CROSS = 11
export const HL_FLEX_GROW = 12
export const HL_FLEX_SHRINK = 13
export const HL_LAYOUT_FLAGS = 14 // u32 view
export const HL_RESERVED = 15 // u32 view; always 0

// Block C — Hot Computed Geometry & Transform offsets (stride 16 f32, GPU-uploadable)
export const HG_BOUNDS_X = 0
export const HG_BOUNDS_Y = 1
export const HG_BOUNDS_W = 2
export const HG_BOUNDS_H = 3
export const HG_MEASURED_W = 4
export const HG_MEASURED_H = 5
export const HG_CONTENT_W = 6
export const HG_CONTENT_H = 7
export const HG_NATURAL_H = 8
export const HG_PAINT_H = 9
export const HG_OPACITY = 10
export const HG_TX = 11
export const HG_TY = 12
export const HG_SX = 13
export const HG_SY = 14
export const HG_ROTATION = 15

// Block D — Hot Paint & Draw Link offsets (stride 8 u32/f32)
export const HP_FILL_COLOR = 0 // u32 RGBA
export const HP_BORDER_COLOR = 1 // u32 RGBA
export const HP_BORDER_WIDTH = 2 // f32
export const HP_RADIUS = 3 // f32
export const HP_TEXT_COLOR = 4 // u32 RGBA
export const HP_PAINT_FLAGS = 5 // u32
export const HP_GROUP_ID = 6 // u32
export const HP_DRAW_ITEM_ID = 7 // u32

// Node kind codes (stored in low 8 bits of TOPO_KIND_FLAGS)
export const SOA_KIND_COL = 1
export const SOA_KIND_ROW = 2
export const SOA_KIND_LAYERS = 3
export const SOA_KIND_GRID = 4
export const SOA_KIND_GRID_CELL = 5
export const SOA_KIND_LAYOUT = 6
export const SOA_KIND_RECT = 7
export const SOA_KIND_TEXT = 8
export const SOA_KIND_PARAGRAPH = 9
export const SOA_KIND_SPACER = 10
export const SOA_KIND_SCROLL = 11

export const HOST_KIND_TO_SOA: Record<HostKind, number> = {
  col: SOA_KIND_COL,
  row: SOA_KIND_ROW,
  layers: SOA_KIND_LAYERS,
  grid: SOA_KIND_GRID,
  "grid-cell": SOA_KIND_GRID_CELL,
  layout: SOA_KIND_LAYOUT,
  rect: SOA_KIND_RECT,
  text: SOA_KIND_TEXT,
  paragraph: SOA_KIND_PARAGRAPH,
  spacer: SOA_KIND_SPACER,
  scroll: SOA_KIND_SCROLL,
}

export const SOA_TO_HOST_KIND: readonly (HostKind | undefined)[] = [
  undefined,
  "col",
  "row",
  "layers",
  "grid",
  "grid-cell",
  "layout",
  "rect",
  "text",
  "paragraph",
  "spacer",
  "scroll",
]

// Node flags (stored in upper 24 bits of TOPO_KIND_FLAGS)
export const SOA_FLAG_IN_FLOW = 1 << 8
export const SOA_FLAG_CONTAINER = 1 << 9
export const SOA_FLAG_HAS_COLD = 1 << 10
export const SOA_FLAG_EXITING = 1 << 11
export const SOA_FLAG_POP_LAYOUT = 1 << 12
export const SOA_FLAG_DIRECT_PLACEMENT = 1 << 13
export const SOA_FLAG_HAS_TRANSITION = 1 << 14
export const SOA_FLAG_CLIPPED = 1 << 15
export const SOA_FLAG_OBSERVE_BOUNDS = 1 << 16

// Hot Paint flags (stored in HP_PAINT_FLAGS)
export const SOA_PAINT_HAS_FILL = 1 << 0
export const SOA_PAINT_HAS_BORDER = 1 << 1
export const SOA_PAINT_HAS_TEXT_COLOR = 1 << 2
export const SOA_PAINT_IS_TEXT = 1 << 3

// Dirty channel bits (stored in TOPO_DIRTY_MASK and chunk bitset channels 0..3)
export const SOA_DIRTY_LAYOUT = 1 << 0
export const SOA_DIRTY_PAINT = 1 << 1
export const SOA_DIRTY_TRANSFORM = 1 << 2
export const SOA_DIRTY_TOPOLOGY = 1 << 3
export const SOA_DIRTY_TEXT = 1 << 4
export const SOA_DIRTY_SUBTREE_LAYOUT = 1 << 8
export const SOA_DIRTY_SUBTREE_PAINT = 1 << 9
export const SOA_DIRTY_SUBTREE_TRANSFORM = 1 << 10
export const SOA_DIRTY_SUBTREE_TOPOLOGY = 1 << 11

export const SOA_CHANNEL_LAYOUT = 0
export const SOA_CHANNEL_PAINT = 1
export const SOA_CHANNEL_TRANSFORM = 2
export const SOA_CHANNEL_TOPOLOGY = 3

/** Encode `(chunkId, slot, generation)` into a non-zero `u32` handle. */
export function encodeSoAHandle(chunkId: number, slot: number, generation: number): number {
  return (((chunkId & 0xffff) << 16) | ((slot & 0xff) << 8) | (generation & 0xff)) >>> 0
}

export function soaHandleChunk(handle: number): number {
  return (handle >>> 16) & 0xffff
}

export function soaHandleSlot(handle: number): number {
  return (handle >>> 8) & 0xff
}

export function soaHandleGen(handle: number): number {
  return handle & 0xff
}

/** Static node description authored by `@sunglint/compiler` for compile-time static subtree hoisting. */
export interface SubtreeTemplateNodeSpec {
  readonly kind: HostKind
  readonly props?: Readonly<Record<string, unknown>>
  /** Parent index within the template (`-1` for the template root at index `0`). */
  readonly parentIndex: number
}

/**
 * Pre-compiled binary descriptor for a static host subtree.
 * Created once at module initialization via `compileSubtreeTemplate()`; instantiated in one tight loop.
 */
export interface CompiledSubtreeTemplate {
  readonly nodeCount: number
  readonly kinds: Uint8Array
  readonly parentIndices: Int16Array
  /** Indices of nodes exposed to JS (root + dynamic bindings + dynamic child slot parents). */
  readonly exposedIndices: Uint16Array
  /** Static host prop objects retained for runtime compatibility with `HostNode.spec.props`. */
  readonly staticProps: readonly (Readonly<Record<string, unknown>> | undefined)[]
  /** Optional compile-time baked static CapabilityMask per node (Axiom A2). */
  readonly staticCaps?: Uint8Array
  /** Internal runtime pre-baked metadata cache populated lazily on first `instantiateTemplate()`. */
  _rt?: unknown
}

/** Bake static layout & paint metadata into a pre-compiled `CompiledSubtreeTemplate`. */
export function compileSubtreeTemplate(
  nodes: readonly SubtreeTemplateNodeSpec[],
  exposedIndices: readonly number[],
  staticCaps?: readonly number[],
): CompiledSubtreeTemplate {
  const nodeCount = nodes.length
  const kinds = new Uint8Array(nodeCount)
  const parentIndices = new Int16Array(nodeCount)
  const staticProps: (Readonly<Record<string, unknown>> | undefined)[] = new Array(nodeCount)

  for (let i = 0; i < nodeCount; i++) {
    const spec = nodes[i]
    kinds[i] = HOST_KIND_TO_SOA[spec.kind]
    parentIndices[i] = spec.parentIndex
    staticProps[i] = spec.props
  }

  return {
    nodeCount,
    kinds,
    parentIndices,
    exposedIndices: Uint16Array.from(exposedIndices),
    staticProps,
    staticCaps: staticCaps ? Uint8Array.from(staticCaps) : undefined,
  }
}
