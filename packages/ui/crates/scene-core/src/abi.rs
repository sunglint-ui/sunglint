//! Canonical 48 KiB/chunk SoA binary memory layout shared verbatim with
//! `packages/ui/src/runtime/soa-store.ts` across both Native
//! `napi_create_external_arraybuffer` and Web single-threaded WASM Linear Memory.

pub const NULL_HANDLE: u32 = 0;
pub const SOA_CHUNK_SIZE: usize = 256;
pub const SOA_CHUNK_SHIFT: u32 = 8;
pub const SOA_SLOT_MASK: usize = 0xff;

pub const SOA_TOPO_STRIDE: usize = 8;
pub const SOA_LAYOUT_STRIDE: usize = 16;
pub const SOA_GEO_STRIDE: usize = 16;
pub const SOA_PAINT_STRIDE: usize = 8;

pub const SOA_TOPO_WORD_OFFSET: usize = 0;
pub const SOA_TOPO_WORDS: usize = SOA_CHUNK_SIZE * SOA_TOPO_STRIDE; // 2,048 u32 = 8,192 B
pub const SOA_LAYOUT_WORD_OFFSET: usize = SOA_TOPO_WORD_OFFSET + SOA_TOPO_WORDS; // 2,048
pub const SOA_LAYOUT_WORDS: usize = SOA_CHUNK_SIZE * SOA_LAYOUT_STRIDE; // 4,096 f32 = 16,384 B
pub const SOA_GEO_WORD_OFFSET: usize = SOA_LAYOUT_WORD_OFFSET + SOA_LAYOUT_WORDS; // 6,144
pub const SOA_GEO_WORDS: usize = SOA_CHUNK_SIZE * SOA_GEO_STRIDE; // 4,096 f32 = 16,384 B
pub const SOA_PAINT_WORD_OFFSET: usize = SOA_GEO_WORD_OFFSET + SOA_GEO_WORDS; // 10,240
pub const SOA_PAINT_WORDS: usize = SOA_CHUNK_SIZE * SOA_PAINT_STRIDE; // 2,048 u32 = 8,192 B
pub const SOA_CHUNK_WORDS: usize = SOA_PAINT_WORD_OFFSET + SOA_PAINT_WORDS; // 12,288 u32
pub const SOA_CHUNK_BYTE_LENGTH: usize = SOA_CHUNK_WORDS * 4; // 49,152 B (48 KiB)
/// Fixed-size read-only heap introspection snapshot buffer.
pub const HEAP_SNAPSHOT_WORDS: usize = 16;

// Block A — Topology & Flags offsets (stride 8 u32)
pub const TOPO_PARENT: usize = 0;
pub const TOPO_FIRST_CHILD: usize = 1;
pub const TOPO_LAST_CHILD: usize = 2;
pub const TOPO_PREV_SIBLING: usize = 3;
pub const TOPO_NEXT_SIBLING: usize = 4;
pub const TOPO_KIND_FLAGS: usize = 5;
pub const TOPO_DIRTY_MASK: usize = 6;
pub const TOPO_COLD_SLOT: usize = 7;

// Block B — Hot Layout Spec offsets (stride 16 f32/u32; NaN = auto/unset)
pub const HL_WIDTH: usize = 0;
pub const HL_HEIGHT: usize = 1;
pub const HL_MIN_W: usize = 2;
pub const HL_MAX_W: usize = 3;
pub const HL_MIN_H: usize = 4;
pub const HL_MAX_H: usize = 5;
pub const HL_PAD_TOP: usize = 6;
pub const HL_PAD_RIGHT: usize = 7;
pub const HL_PAD_BOTTOM: usize = 8;
pub const HL_PAD_LEFT: usize = 9;
pub const HL_GAP_MAIN: usize = 10;
pub const HL_GAP_CROSS: usize = 11;
pub const HL_FLEX_GROW: usize = 12;
pub const HL_FLEX_SHRINK: usize = 13;
pub const HL_LAYOUT_FLAGS: usize = 14;
/// Always 0. The host can write this whole block, so no Rust-owned index may live here.
pub const HL_RESERVED: usize = 15;

// Block C — Hot Computed Geometry & Transform offsets (stride 16 f32, GPU-uploadable)
pub const HG_BOUNDS_X: usize = 0;
pub const HG_BOUNDS_Y: usize = 1;
pub const HG_BOUNDS_W: usize = 2;
pub const HG_BOUNDS_H: usize = 3;
pub const HG_MEASURED_W: usize = 4;
pub const HG_MEASURED_H: usize = 5;
pub const HG_CONTENT_W: usize = 6;
pub const HG_CONTENT_H: usize = 7;
pub const HG_NATURAL_H: usize = 8;
pub const HG_PAINT_H: usize = 9;
pub const HG_OPACITY: usize = 10;
pub const HG_TX: usize = 11;
pub const HG_TY: usize = 12;
pub const HG_SX: usize = 13;
pub const HG_SY: usize = 14;
pub const HG_ROTATION: usize = 15;

// Block D — Hot Paint & Draw Link offsets (stride 8 u32/f32)
pub const HP_FILL_COLOR: usize = 0;
pub const HP_BORDER_COLOR: usize = 1;
pub const HP_BORDER_WIDTH: usize = 2;
pub const HP_RADIUS: usize = 3;
pub const HP_TEXT_COLOR: usize = 4;
pub const HP_PAINT_FLAGS: usize = 5;
pub const HP_GROUP_ID: usize = 6;
pub const HP_DRAW_ITEM_ID: usize = 7;

// Node kind codes (stored in low 8 bits of TOPO_KIND_FLAGS)
pub const SOA_KIND_COL: u32 = 1;
pub const SOA_KIND_ROW: u32 = 2;
pub const SOA_KIND_LAYERS: u32 = 3;
pub const SOA_KIND_GRID: u32 = 4;
pub const SOA_KIND_GRID_CELL: u32 = 5;
pub const SOA_KIND_LAYOUT: u32 = 6;
pub const SOA_KIND_RECT: u32 = 7;
pub const SOA_KIND_TEXT: u32 = 8;
pub const SOA_KIND_PARAGRAPH: u32 = 9;
pub const SOA_KIND_SPACER: u32 = 10;
pub const SOA_KIND_SCROLL: u32 = 11;

// Node flags (upper 24 bits of TOPO_KIND_FLAGS)
pub const SOA_FLAG_IN_FLOW: u32 = 1 << 8;
pub const SOA_FLAG_CONTAINER: u32 = 1 << 9;
pub const SOA_FLAG_HAS_COLD: u32 = 1 << 10;
pub const SOA_FLAG_EXITING: u32 = 1 << 11;
pub const SOA_FLAG_POP_LAYOUT: u32 = 1 << 12;
pub const SOA_FLAG_DIRECT_PLACEMENT: u32 = 1 << 13;
pub const SOA_FLAG_HAS_TRANSITION: u32 = 1 << 14;
pub const SOA_FLAG_CLIPPED: u32 = 1 << 15;
pub const SOA_FLAG_OBSERVE_BOUNDS: u32 = 1 << 16;

// Layout flags inside HL_LAYOUT_FLAGS (u32)
// bits 0..2: align (0=start, 1=center, 2=end, 3=stretch)
// bits 3..5: justify (0=start, 1=center, 2=end, 3=between, 4=around, 5=evenly)
pub const LAYOUT_ALIGN_MASK: u32 = 0b111;
pub const LAYOUT_ALIGN_START: u32 = 0;
pub const LAYOUT_ALIGN_CENTER: u32 = 1;
pub const LAYOUT_ALIGN_END: u32 = 2;
pub const LAYOUT_ALIGN_STRETCH: u32 = 3;

pub const LAYOUT_JUSTIFY_SHIFT: u32 = 3;
pub const LAYOUT_JUSTIFY_MASK: u32 = 0b111 << LAYOUT_JUSTIFY_SHIFT;
pub const LAYOUT_JUSTIFY_START: u32 = 0;
pub const LAYOUT_JUSTIFY_CENTER: u32 = 1;
pub const LAYOUT_JUSTIFY_END: u32 = 2;
pub const LAYOUT_JUSTIFY_BETWEEN: u32 = 3;
pub const LAYOUT_JUSTIFY_AROUND: u32 = 4;
pub const LAYOUT_JUSTIFY_EVENLY: u32 = 5;

// Extra layout behavior flags in upper bits of HL_LAYOUT_FLAGS (u32)
pub const LAYOUT_FLAG_WIDTH_PCT: u32 = 1 << 6;
pub const LAYOUT_FLAG_HEIGHT_PCT: u32 = 1 << 7;
pub const LAYOUT_FLAG_ISLAND: u32 = 1 << 8;
pub const LAYOUT_FLAG_SCROLL_H: u32 = 1 << 9;
pub const LAYOUT_FLAG_ROW_WRAP: u32 = 1 << 10;

// Per-child alignment overrides (0=unset, 1=start, 2=center, 3=end, 4=stretch)
pub const LAYOUT_ALIGN_SELF_SHIFT: u32 = 11;
pub const LAYOUT_ALIGN_SELF_MASK: u32 = 0b111 << LAYOUT_ALIGN_SELF_SHIFT;
pub const LAYOUT_JUSTIFY_SELF_SHIFT: u32 = 14;
pub const LAYOUT_JUSTIFY_SELF_MASK: u32 = 0b111 << LAYOUT_JUSTIFY_SELF_SHIFT;

// Per-child sizing mode (0=normal, 1=matchParent, 2=overlay)
pub const LAYOUT_SIZING_SHIFT: u32 = 17;
pub const LAYOUT_SIZING_MASK: u32 = 0b11 << LAYOUT_SIZING_SHIFT;
pub const LAYOUT_SIZING_NORMAL: u32 = 0;
pub const LAYOUT_SIZING_MATCH_PARENT: u32 = 1;
pub const LAYOUT_SIZING_OVERLAY: u32 = 2;

pub const LAYOUT_FLAG_SEAM: u32 = 1 << 19;
pub const LAYOUT_FLAG_HAS_RESIZE_FACTOR: u32 = 1 << 20;
pub const LAYOUT_FLAG_FIXED_HEIGHT: u32 = 1 << 21;
/// Flex-basis hot-path flag: `basis = 0` / `"0%"` (e.g. Tailwind `flex-1`, `basis-0`) with zero sidecar lookup.
pub const LAYOUT_FLAG_BASIS_ZERO: u32 = 1 << 22;
/// Flex-basis sidecar flag: non-zero `flex_basis` entry stored in `SoASceneCore::flex_basis`.
pub const LAYOUT_FLAG_HAS_BASIS: u32 = 1 << 23;
/// Flex-basis percentage flag: `flex_basis` entry is a percentage of the parent's inner main-axis extent.
pub const LAYOUT_FLAG_BASIS_PCT: u32 = 1 << 24;

// Grid track encoding tags (used by CMD_SET_GRID_SPEC)
pub const GRID_TRACK_AUTO: u32 = 0;
pub const GRID_TRACK_FIXED: u32 = 1;
pub const GRID_TRACK_FRACTION: u32 = 2;

// Hot Paint flags (stored in HP_PAINT_FLAGS)
pub const SOA_PAINT_HAS_FILL: u32 = 1 << 0;
pub const SOA_PAINT_HAS_BORDER: u32 = 1 << 1;
pub const SOA_PAINT_HAS_TEXT_COLOR: u32 = 1 << 2;
pub const SOA_PAINT_IS_TEXT: u32 = 1 << 3;
pub const SOA_PAINT_HAS_COLD: u32 = 1 << 4;
pub const SOA_PAINT_HAS_PRESENTATION: u32 = 1 << 5;
pub const SOA_PAINT_HAS_EXTERNAL: u32 = 1 << 6;

// Batch table word 9 high-bit tag distinguishing CustomPass IDs from Backdrop IDs.
pub const BATCH_CUSTOM_PASS_BIT: u32 = 0x8000_0000;

// Cold Paint section bitmask (used by CMD_SET_NODE_COLD_PAINT)
pub const COLD_PAINT_CORNER_RADII: u32 = 1 << 0;
pub const COLD_PAINT_SHADOWS: u32 = 1 << 1;
pub const COLD_PAINT_RING: u32 = 1 << 2;
pub const COLD_PAINT_GRADIENT: u32 = 1 << 3;
pub const COLD_PAINT_SIDE_BORDER: u32 = 1 << 4;
pub const COLD_PAINT_BACKDROP: u32 = 1 << 5;
pub const COLD_PAINT_SHADER: u32 = 1 << 6;

// Overlay layer flags (used by CMD_SET_OVERLAY_ROOTS)
pub const OVERLAY_LAYER_CLIP_TO_CONTENT: u32 = 1 << 0;
pub const OVERLAY_LAYER_UNCLIPPED_SHADOW: u32 = 1 << 1;
pub const OVERLAY_LAYER_WORDS: usize = 12;

// Canonical DrawSummary word count shared by Native N-API and Web WASM.
// The header contains a covering interval per table. Only proven clean gaps
// can be omitted. A fixed packet bounds bridge traffic for fragmented updates.
pub const DRAW_HEADER_WORDS: usize = 28;
pub const DRAW_TABLE_COUNT: usize = 5;
pub const DRAW_GAP_BUDGET: usize = 32;
pub const DRAW_SUMMARY_WORDS: usize = DRAW_HEADER_WORDS + DRAW_TABLE_COUNT + 2 * DRAW_GAP_BUDGET;

// Node Presentation & Spatial Hit flags (used by CMD_SET_NODE_PRESENTATION)
pub const PRES_FLAG_CLIP: u32 = 1 << 0;
pub const PRES_FLAG_SCROLL: u32 = 1 << 1;
pub const PRES_FLAG_STICKY_TOP: u32 = 1 << 2;
pub const PRES_FLAG_STICKY_BOTTOM: u32 = 1 << 3;
pub const PRES_FLAG_TRANSFORM: u32 = 1 << 4;
pub const PRES_FLAG_HIDDEN: u32 = 1 << 5;
pub const PRES_FLAG_VISIBLE: u32 = 1 << 6;
pub const PRES_FLAG_EXPLICIT_Z: u32 = 1 << 7;
pub const PRES_FLAG_POINTER_NONE: u32 = 1 << 8;
pub const PRES_FLAG_BOX_NONE: u32 = 1 << 9;
pub const PRES_FLAG_HIT_POINTER: u32 = 1 << 10;
pub const PRES_FLAG_HIT_CONTEXT_MENU: u32 = 1 << 11;
pub const PRES_FLAG_HIT_SCROLL: u32 = 1 << 12;
pub const PRES_FLAG_HIT_DRAG_REGION: u32 = 1 << 13;
pub const PRES_FLAG_ZERO_OPACITY: u32 = 1 << 14;
pub const PRES_FLAG_HIT_SURFACE: u32 = 1 << 15;
// Offscreen Composition scope & 3D backface culling flags
pub const PRES_FLAG_COMPOSITION: u32 = 1 << 16;
pub const PRES_FLAG_BACKFACE_CULLED: u32 = 1 << 17;
// Keep a spatial record for this node even when it is clipped or not hit-testable
// (anchors, drag regions, accessibility and focus targets).
pub const PRES_FLAG_SPATIAL_TRACK: u32 = 1 << 18;
// Explicit `pointerEvents: "auto"` overrides inherited `pointerEvents: "none"`.
pub const PRES_FLAG_POINTER_AUTO: u32 = 1 << 19;
// Explicit `clip={false}` or `overflow="visible"` disables Rust implicit overflow clipping.
pub const PRES_FLAG_NO_IMPLICIT_CLIP: u32 = 1 << 20;

// Rust 2D BVH Spatial Hit-Test filter bitmask & output sizes
pub const HIT_FILTER_ANY: u32 = 0;
pub const HIT_FILTER_POINTER: u32 = 1 << 0;
pub const HIT_FILTER_CONTEXT_MENU: u32 = 1 << 1;
pub const HIT_FILTER_SCROLL: u32 = 1 << 2;
pub const HIT_FILTER_DRAG_REGION: u32 = 1 << 3;
pub const LOCATE_OUT_WORDS: usize = 5;
pub const WORLD_BOUNDS_OUT_WORDS: usize = 4;
pub const COMP_STATE_OUT_WORDS: usize = 5;
/// `[a, b, c, d, tx, ty, width, height, vis_x, vis_y, vis_w, vis_h, flags]`.
pub const SPATIAL_OUT_WORDS: usize = 13;

// Bitflags packed as an exact integer f32 in `spatial_out[12]`.
pub const SPATIAL_FLAG_HIDDEN: u32 = 1 << 0;
pub const SPATIAL_FLAG_INVERTIBLE: u32 = 1 << 1;
pub const SPATIAL_FLAG_HAS_VISIBLE: u32 = 1 << 2;
pub const SPATIAL_FLAG_PURE_TRANSLATE: u32 = 1 << 3;
pub const SPATIAL_FLAG_HIT_BLOCKED: u32 = 1 << 4;
pub const SPATIAL_FLAG_SELF_BOX_NONE: u32 = 1 << 5;

// Dirty channel bits
pub const SOA_DIRTY_LAYOUT: u32 = 1 << 0;
pub const SOA_DIRTY_PAINT: u32 = 1 << 1;
pub const SOA_DIRTY_TRANSFORM: u32 = 1 << 2;
pub const SOA_DIRTY_TOPOLOGY: u32 = 1 << 3;
pub const SOA_DIRTY_TEXT: u32 = 1 << 4;
pub const SOA_DIRTY_SUBTREE_LAYOUT: u32 = 1 << 8;
pub const SOA_DIRTY_SUBTREE_PAINT: u32 = 1 << 9;
pub const SOA_DIRTY_SUBTREE_TRANSFORM: u32 = 1 << 10;
pub const SOA_DIRTY_SUBTREE_TOPOLOGY: u32 = 1 << 11;

pub const SOA_CHANNEL_LAYOUT: usize = 0;
pub const SOA_CHANNEL_PAINT: usize = 1;
pub const SOA_CHANNEL_TRANSFORM: usize = 2;
pub const SOA_CHANNEL_TOPOLOGY: usize = 3;

// Output event ring (`EventRingBacking`) record stride: 4 x u32 = 16 bytes
// [kind, handle, payload0, payload1]
pub const EVENT_STRIDE_WORDS: usize = 4;
pub const EVENT_BOUNDS_CHANGED: u32 = 1;
pub const EVENT_NEED_ISLAND_MEASURE: u32 = 3;

// Canonical 8-word zero-alloc TickSummary layout
// [0]=laidOutNodes, [1]=changedBounds, [2]=needTextMeasures, [3]=eventWords,
// [4]=eventsGeneration, [5]=commandsExecuted, [6]=commandsSkipped, [7]=liveNodeCount
pub const TICK_SUMMARY_WORDS: usize = 8;

// Self-framing CommandRing opcodes
// Header word = (op & 0xff) | ((word_len & 0xff) << 8)
pub const CMD_FREE_NODE: u32 = 1; // len=2: [hdr, handle]
pub const CMD_APPEND_CHILD: u32 = 2; // len=3: [hdr, parent, child]
pub const CMD_INSERT_BEFORE: u32 = 3; // len=4: [hdr, parent, child, before]
pub const CMD_REMOVE_CHILD: u32 = 4; // len=3: [hdr, parent, child]
pub const CMD_MARK_DIRTY: u32 = 5; // len=3: [hdr, handle, mask]
pub const CMD_SET_ISLAND_METRICS: u32 = 6; // len=7: [hdr, handle, ideal_w, measured_w, measured_h, fit_min_w, fit_h]; len=6 omits fit_min_w (= ideal_w)
pub const CMD_INVALIDATE_ISLAND_METRICS: u32 = 7; // len=2: [hdr, handle]
pub const CMD_CLEAR_CHILDREN: u32 = 8; // len=2: [hdr, parent]
// Extended variable-length command (header word_len=0, words[1]=total_words):
// [hdr(op=9,len=0), total_words, handle, col_count, row_count, ...(tag, val_bits) * (col_count + row_count)]
pub const CMD_SET_GRID_SPEC: u32 = 9;
// len=3: [hdr, handle, (col_span & 0xffff) | ((row_span & 0xffff) << 16)]
pub const CMD_SET_GRID_CELL_SPAN: u32 = 10;
// len=3: [hdr, handle, factor_f32_bits (NaN clears resize factor)]
pub const CMD_SET_HEIGHT_FACTOR: u32 = 11;
// Extended self-framing (hdr.len=0, words[1]=total_words):
// [hdr, total_words, handle, glyph_count, run_count, min_x_bits, min_y_bits, max_x_bits, max_y_bits,
//  run_tex_0, run_cnt_0, ..., glyph_0_w0..w11, ...]
pub const CMD_SET_NODE_GLYPHS: u32 = 12;
// Extended self-framing (hdr.len=0, words[1]=total_words):
// [hdr, total_words, handle, cold_mask, ...sections in bit order]
pub const CMD_SET_NODE_COLD_PAINT: u32 = 13;
// Extended self-framing (hdr.len=0, words[1]=total_words):
// [hdr, total_words, handle, pres_flags, z_index_bits, ...optional scroll(2), sticky(1), transform(7 f64 as lo/hi pairs = 14), composition_id(1)]
pub const CMD_SET_NODE_PRESENTATION: u32 = 14;
// Fixed len=4: [hdr, handle, scroll_x_bits, scroll_y_bits]
pub const CMD_SET_SCROLL_OFFSET: u32 = 15;
// Fixed len=3: [hdr, handle, sticky_offset_bits]
pub const CMD_SET_STICKY_OFFSET: u32 = 16;
// Extended self-framing (hdr.len=0, words[1]=total_words):
// [hdr, total_words, overlay_count, ...(backdrop_h, panel_h, root_h, px, py, pw, ph, flags, tx, ty, tw, th) * overlay_count]
pub const CMD_SET_OVERLAY_ROOTS: u32 = 17;
// Extended self-framing (hdr.len=0, words[1]=total_words):
// [hdr, total_words, handle, quad_count, run_count, min_x_bits, min_y_bits, max_x_bits, max_y_bits,
//  ...(run_count_0, run_tex_0, run_shader_or_custom_0), ...quad_words (quad_count * 12)]
pub const CMD_SET_NODE_EXTERNAL_DRAW: u32 = 18;
// Fixed len=2: [hdr, root_handle] — atomically frees `root_handle` and all currently-linked
// Block A descendants + all their sparse side-table entries in post-order without harming reparented nodes.
pub const CMD_FREE_SUBTREE: u32 = 19;
// Fixed len=4: [hdr, handle, value_f32_bits (NaN clears basis), is_pct (0|1)]
pub const CMD_SET_FLEX_BASIS: u32 = 20;

// Overlay placement & layout ABI (`params: [f32; 16]`, `out: [f32; 8]`).
pub const OVERLAY_PARAMS_WORDS: usize = 16;
pub const OVERLAY_OUT_WORDS: usize = 8;

pub const OV_TARGET_X: usize = 0;
pub const OV_TARGET_Y: usize = 1;
pub const OV_TARGET_W: usize = 2;
pub const OV_TARGET_H: usize = 3;
pub const OV_MARGIN: usize = 4;
pub const OV_MAX_HEIGHT: usize = 5;
pub const OV_KIND: usize = 6;
pub const OV_FLAGS: usize = 7;
pub const OV_P0: usize = 8;
pub const OV_P1: usize = 9;
pub const OV_GAP: usize = 10;
pub const OV_ANCHOR_X: usize = 11;
pub const OV_ANCHOR_Y: usize = 12;
pub const OV_ANCHOR_W: usize = 13;
pub const OV_ANCHOR_H: usize = 14;

pub const OV_OUT_PANEL_X: usize = 0;
pub const OV_OUT_PANEL_Y: usize = 1;
pub const OV_OUT_PANEL_W: usize = 2;
pub const OV_OUT_PANEL_H: usize = 3;
pub const OV_OUT_AREA_X: usize = 4;
pub const OV_OUT_AREA_Y: usize = 5;
pub const OV_OUT_AREA_W: usize = 6;
pub const OV_OUT_AREA_H: usize = 7;

pub const OVERLAY_KIND_ABSOLUTE: u32 = 0;
pub const OVERLAY_KIND_POINT: u32 = 1;
pub const OVERLAY_KIND_VIEWPORT: u32 = 2;
pub const OVERLAY_KIND_CENTER: u32 = 3;
pub const OVERLAY_KIND_ANCHOR: u32 = 4;
pub const OVERLAY_KIND_ANCHOR_CUSTOM_POS: u32 = 5;

pub const OVERLAY_FLAG_FILL_WIDTH: u32 = 1 << 0;
pub const OVERLAY_FLAG_FILL_HEIGHT: u32 = 1 << 1;
pub const OVERLAY_FLAG_HAS_ANCHOR: u32 = 1 << 2;

pub const OVERLAY_SIDE_TOP: u32 = 0;
pub const OVERLAY_SIDE_BOTTOM: u32 = 1;
pub const OVERLAY_SIDE_LEFT: u32 = 2;
pub const OVERLAY_SIDE_RIGHT: u32 = 3;

/// Detached subtree layout entrypoint (`layout_subtree`) parameters & outputs.
pub const SUBTREE_PARAMS_WORDS: usize = 8;
pub const SUBTREE_OUT_WORDS: usize = 4;

pub const SUBTREE_MODE_IDEAL_WIDTH: u32 = 0;
pub const SUBTREE_MODE_MEASURE: u32 = 1;
pub const SUBTREE_MODE_PLACE: u32 = 2;

pub const SUBTREE_AXIS_NONE: u32 = 0;
pub const SUBTREE_AXIS_WIDTH: u32 = 1;
pub const SUBTREE_AXIS_HEIGHT: u32 = 2;

pub const ST_MODE: usize = 0;
pub const ST_AXIS: usize = 1;
pub const ST_P0: usize = 2;
pub const ST_P1: usize = 3;
pub const ST_P2: usize = 4;

pub const ST_OUT_PRIMARY: usize = 0;
pub const ST_OUT_SECONDARY: usize = 1;
pub const ST_OUT_NATURAL_H: usize = 2;
pub const ST_OUT_PAINT_H: usize = 3;

#[inline]
pub const fn encode_cmd_header(op: u32, word_len: u32) -> u32 {
    (op & 0xff) | ((word_len & 0xff) << 8)
}

#[inline]
pub const fn encode_handle(chunk_id: usize, slot: usize, generation: u8) -> u32 {
    (((chunk_id as u32) & 0xffff) << 16) | (((slot as u32) & 0xff) << 8) | (generation as u32)
}

#[inline]
pub const fn handle_chunk(handle: u32) -> usize {
    ((handle >> 16) & 0xffff) as usize
}

#[inline]
pub const fn handle_slot(handle: u32) -> usize {
    ((handle >> 8) & 0xff) as usize
}

#[inline]
pub const fn handle_gen(handle: u32) -> u8 {
    (handle & 0xff) as u8
}

#[inline]
pub const fn is_container_kind(kind: u32) -> bool {
    matches!(
        kind,
        SOA_KIND_COL
            | SOA_KIND_ROW
            | SOA_KIND_LAYERS
            | SOA_KIND_GRID
            | SOA_KIND_GRID_CELL
            | SOA_KIND_LAYOUT
            | SOA_KIND_SCROLL
    )
}
