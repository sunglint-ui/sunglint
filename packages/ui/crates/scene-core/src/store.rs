use std::cell::UnsafeCell;
use std::sync::Arc;

use crate::abi::*;
use crate::draw::DirectDrawState;
use crate::grid::{decode_grid_track, GridMeasuredPlan, GridSpec, GridTrack};
pub use crate::layout::LayoutNodeMemo;
use crate::slot::NodeTable;

/// One wrapped line inside a `Row(wrap: true)` container.
#[derive(Clone, Copy, Debug)]
pub struct WrapLine {
    pub start: usize,
    pub end: usize,
    pub height: f32,
}

/// Heap-pinned 48 KiB 4-byte-aligned backing storage for one 256-node SoA chunk.
///
/// Wrapped in `Arc<ChunkBacking>` so Native `napi_create_external_arraybuffer` can
/// retain a reference count in its finalizer without ever dangling, while WASM exposes
/// `as_byte_ptr()` directly as an offset into `wasm.memory.buffer`.
pub struct ChunkBacking {
    words: UnsafeCell<Box<[u32; SOA_CHUNK_WORDS]>>,
}

// Single-threaded Commit-before-Tick protocol guarantees JS never mutates while Rust runs.
unsafe impl Sync for ChunkBacking {}

impl ChunkBacking {
    pub fn new() -> Self {
        Self {
            words: UnsafeCell::new(vec![0u32; SOA_CHUNK_WORDS].into_boxed_slice().try_into().unwrap()),
        }
    }

    #[inline]
    pub fn as_byte_ptr(&self) -> *mut u8 {
        unsafe { (*self.words.get()).as_mut_ptr().cast::<u8>() }
    }

    #[inline]
    pub fn words(&self) -> &[u32; SOA_CHUNK_WORDS] {
        unsafe { &*self.words.get() }
    }

    #[inline]
    #[allow(clippy::mut_from_ref)]
    pub fn words_mut(&self) -> &mut [u32; SOA_CHUNK_WORDS] {
        unsafe { &mut *self.words.get() }
    }
}

impl Default for ChunkBacking {
    fn default() -> Self {
        Self::new()
    }
}

/// One fixed 256-node chunk backed by a heap-pinned 48 KiB contiguous buffer.
pub struct SoAChunk {
    pub id: usize,
    pub backing: Arc<ChunkBacking>,
    pub generations: [u8; SOA_CHUNK_SIZE],
    pub next_gen: [u8; SOA_CHUNK_SIZE],
    pub live_count: usize,
    pub bump_cursor: usize,
    pub free_slots: Vec<usize>,
    pub layout_memo: [LayoutNodeMemo; SOA_CHUNK_SIZE],
    /// Index of each slot's entry in `island_metrics` (0 = none). A nonzero index has one live owner.
    pub(crate) island_ids: [u32; SOA_CHUNK_SIZE],
}

impl SoAChunk {
    pub fn new(id: usize) -> Self {
        Self {
            id,
            backing: Arc::new(ChunkBacking::new()),
            generations: [0u8; SOA_CHUNK_SIZE],
            next_gen: [1u8; SOA_CHUNK_SIZE],
            live_count: 0,
            bump_cursor: 0,
            free_slots: Vec::new(),
            layout_memo: [LayoutNodeMemo::default(); SOA_CHUNK_SIZE],
            island_ids: [0; SOA_CHUNK_SIZE],
        }
    }

    #[inline]
    pub fn alloc_slot(&mut self) -> Option<usize> {
        if let Some(slot) = self.free_slots.pop() {
            return Some(slot);
        }
        if self.bump_cursor < SOA_CHUNK_SIZE {
            let slot = self.bump_cursor;
            self.bump_cursor += 1;
            return Some(slot);
        }
        None
    }

    #[inline]
    pub fn topo(&self) -> &[u32] {
        &self.backing.words()[SOA_TOPO_WORD_OFFSET..SOA_TOPO_WORD_OFFSET + SOA_TOPO_WORDS]
    }

    #[inline]
    pub fn topo_mut(&mut self) -> &mut [u32] {
        &mut self.backing.words_mut()[SOA_TOPO_WORD_OFFSET..SOA_TOPO_WORD_OFFSET + SOA_TOPO_WORDS]
    }

    #[inline]
    pub fn layout_f32(&self, slot: usize, field: usize) -> f32 {
        let idx = SOA_LAYOUT_WORD_OFFSET + slot * SOA_LAYOUT_STRIDE + field;
        f32::from_bits(self.backing.words()[idx])
    }

    #[inline]
    pub fn layout_u32(&self, slot: usize, field: usize) -> u32 {
        let idx = SOA_LAYOUT_WORD_OFFSET + slot * SOA_LAYOUT_STRIDE + field;
        self.backing.words()[idx]
    }

    #[inline]
    pub fn set_layout_f32(&mut self, slot: usize, field: usize, value: f32) {
        let idx = SOA_LAYOUT_WORD_OFFSET + slot * SOA_LAYOUT_STRIDE + field;
        self.backing.words_mut()[idx] = value.to_bits();
    }

    #[inline]
    pub fn set_layout_u32(&mut self, slot: usize, field: usize, value: u32) {
        let idx = SOA_LAYOUT_WORD_OFFSET + slot * SOA_LAYOUT_STRIDE + field;
        self.backing.words_mut()[idx] = value;
    }

    #[inline]
    pub fn geo_f32(&self, slot: usize, field: usize) -> f32 {
        let idx = SOA_GEO_WORD_OFFSET + slot * SOA_GEO_STRIDE + field;
        f32::from_bits(self.backing.words()[idx])
    }

    #[inline]
    pub fn set_geo_f32(&mut self, slot: usize, field: usize, value: f32) {
        let idx = SOA_GEO_WORD_OFFSET + slot * SOA_GEO_STRIDE + field;
        self.backing.words_mut()[idx] = value.to_bits();
    }

    #[inline]
    pub fn paint_u32(&self, slot: usize, field: usize) -> u32 {
        let idx = SOA_PAINT_WORD_OFFSET + slot * SOA_PAINT_STRIDE + field;
        self.backing.words()[idx]
    }

    #[inline]
    pub fn set_paint_u32(&mut self, slot: usize, field: usize, value: u32) {
        let idx = SOA_PAINT_WORD_OFFSET + slot * SOA_PAINT_STRIDE + field;
        self.backing.words_mut()[idx] = value;
    }
}

/// Host-measured metrics of one opaque island.
/// Used for `<Text>`, `<Paragraph>`, `<Layout>` and nodes with a custom layout protocol.
#[derive(Clone, Debug)]
pub struct IslandMetricEntry {
    pub ideal_width: f32,
    pub last_width: f32,
    pub last_height: f32,
    /// Speculative fit-width probe cache, populated when `last_width` is overwritten by a
    /// re-measure at a different width (e.g. `layout_overlay` Step 1 -> Step 3). ONLY consulted
    /// during speculative probes, NEVER for final placement, so JS `textCache.wrapped` always
    /// matches the placed width.
    pub probe_width: f32,
    pub probe_height: f32,
    /// When finite & >= 0, any `resolved_w >= fit_min_width` reuses `fit_height` without JS callbacks.
    /// `fit_min_width` is rounded up in f32 so f64 >= f32 never under-estimates the fit boundary.
    pub fit_min_width: f32,
    pub fit_height: f32,
}

/// Fixed-capacity heap-pinned backing for the output event ring (`4 u32` per event).
///
/// Wrapped in `Arc<EventRingBacking>` so Native `napi_create_external_arraybuffer`
/// never dangles across growth or scene disposal. Growing allocates a fresh backing
/// and bumps `events_generation` (Invariant S8-0.4).
pub struct EventRingBacking {
    words: UnsafeCell<Box<[u32]>>,
}

unsafe impl Sync for EventRingBacking {}

impl EventRingBacking {
    pub fn new(cap_words: usize) -> Self {
        let cap = cap_words.max(EVENT_STRIDE_WORDS * 64);
        Self {
            words: UnsafeCell::new(vec![0u32; cap].into_boxed_slice()),
        }
    }

    #[inline]
    pub fn cap_words(&self) -> usize {
        self.words().len()
    }

    #[inline]
    pub fn byte_len(&self) -> usize {
        self.cap_words() * 4
    }

    #[inline]
    pub fn as_byte_ptr(&self) -> *mut u8 {
        unsafe { (*self.words.get()).as_mut_ptr().cast::<u8>() }
    }

    #[inline]
    pub fn words(&self) -> &[u32] {
        unsafe { &*self.words.get() }
    }

    #[inline]
    #[allow(clippy::mut_from_ref)]
    pub fn words_mut(&self) -> &mut [u32] {
        unsafe { &mut *self.words.get() }
    }
}

/// Result of committing a batch of `CommandRing` words into `SoASceneCore`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CommandCommitStats {
    pub executed: u32,
    pub skipped: u32,
}

/// Summary returned from a single zero-callback `tick_frame` / `commit_and_tick` invocation.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TickSummary {
    pub laid_out_nodes: u32,
    pub changed_bounds: u32,
    pub need_text_measures: u32,
    pub event_words: u32,
    pub events_generation: u32,
    pub commands_executed: u32,
    pub commands_skipped: u32,
    pub live_node_count: u32,
}

impl TickSummary {
    #[inline]
    pub fn write_words(&self, out: &mut [u32; TICK_SUMMARY_WORDS]) {
        out[0] = self.laid_out_nodes;
        out[1] = self.changed_bounds;
        out[2] = self.need_text_measures;
        out[3] = self.event_words;
        out[4] = self.events_generation;
        out[5] = self.commands_executed;
        out[6] = self.commands_skipped;
        out[7] = self.live_node_count;
    }
}

/// Pre-rasterized 12-word GPU glyph records attached to a `<Text>` or `<Paragraph>` node,
/// painted by `emit_draw_tables`.
#[derive(Clone, Debug)]
pub struct NodeGlyphs {
    pub rev: u32,
    pub prev_rev: u32,
    pub glyph_count: u32,
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
    /// None means no predecessor. An empty box witnesses a visually identical replacement.
    pub diff_bounds: Option<[f32; 4]>,
    pub runs: Vec<(u32, u32)>,
    pub words: Vec<u32>,
}

/// Compares records in place. A slice `==` calls `memcmp`, for which WebAssembly has no instruction.
#[inline(always)]
pub(crate) fn words_equal(a: &[u32], b: &[u32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x == y)
}

/// Visual identity is the packed record except the placement index (word 10),
/// plus the texture at this ordinal. Run partitioning has no visual meaning.
/// Both streams have already passed the 12-word and run-length checks.
fn glyph_diff_bounds(
    old_words: &[u32],
    old_runs: &[(u32, u32)],
    new_words: &[u32],
    new_runs: &[(u32, u32)],
) -> [f32; 4] {
    fn textures(runs: &[(u32, u32)]) -> impl Iterator<Item = u32> + '_ {
        runs.iter().flat_map(|&(tex, n)| std::iter::repeat_n(tex, n as usize))
    }
    let (old, _) = old_words.as_chunks::<12>();
    let (new, _) = new_words.as_chunks::<12>();
    let same_runs = old_runs == new_runs;
    let mut before = textures(old_runs);
    let mut after = textures(new_runs);
    let mut bounds = [f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY];
    let mut include = |g: &[u32; 12]| {
        let [x, y, w, h] = [g[0], g[1], g[2], g[3]].map(f32::from_bits);
        if w > 0.0 && h > 0.0 {
            if x < bounds[0] { bounds[0] = x; }
            if y < bounds[1] { bounds[1] = y; }
            if x + w > bounds[2] { bounds[2] = x + w; }
            if y + h > bounds[3] { bounds[3] = y + h; }
        }
    };
    for (a, b) in old.iter().zip(new) {
        let same_texture = same_runs || before.next() == after.next();
        if !same_texture || a[11] != b[11] || !words_equal(&a[..10], &b[..10]) {
            include(a);
            include(b);
        }
    }
    let common = old.len().min(new.len());
    for g in old[common..].iter().chain(&new[common..]) {
        include(g);
    }
    if bounds[2] > bounds[0] && bounds[3] > bounds[1] { bounds } else { [0.0; 4] }
}

/// One outer or inset box shadow attached to a node's sparse cold paint record.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NodeShadow {
    pub color: u32,
    pub blur: f32,
    pub spread: f32,
    pub offset_x: f32,
    pub offset_y: f32,
    pub inset: bool,
}

/// Focus/decoration ring spec.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NodeRing {
    pub color: u32,
    pub offset_color: u32,
    pub offset_width: f32,
    pub width: f32,
}

/// Linear gradient fill spec (Oklab shader inputs).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NodeGradient {
    pub from: u32,
    pub to: u32,
    pub via: u32,
    pub stops: u32,
    pub direction: u32,
}

/// Per-side border spec (`widths[i].is_nan()` inherits uniform border width).
#[derive(Clone, Copy, Debug)]
pub struct NodeSideBorder {
    pub widths: [f32; 4],
    pub colors: [u32; 4],
}

impl PartialEq for NodeSideBorder {
    fn eq(&self, other: &Self) -> bool {
        self.colors == other.colors
            && self.widths[0].to_bits() == other.widths[0].to_bits()
            && self.widths[1].to_bits() == other.widths[1].to_bits()
            && self.widths[2].to_bits() == other.widths[2].to_bits()
            && self.widths[3].to_bits() == other.widths[3].to_bits()
    }
}

/// Single draw run inside `NodeExternalDraw`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExternalDrawRun {
    pub count: u32,
    pub tex_id: u32,
    /// Bit 31 == 0 => shader_id (0 = default quad shader).
    /// Bit 31 == 1 => custom_pass_id = value & 0x7fff_ffff (count must be 0).
    pub shader_or_custom: u32,
}

/// External custom-draw quads & CustomPass runs (`<Canvas>`, `<Image>`, `<Svg>`, `<Video>`, `Vector`, `CustomPass`).
#[derive(Clone, Debug)]
pub struct NodeExternalDraw {
    pub rev: u32,
    pub quad_count: u32,
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
    pub runs: Vec<ExternalDrawRun>,
    pub words: Vec<u32>,
}

/// Backdrop optical effect binding (`backdropEffect` / `--sunglint-backdrop`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NodeBackdrop {
    pub backdrop_id: u32,
    pub shader_id: u32,
    pub uniform_offset: u32,
}

/// Custom surface paint shader binding (`paintEffect` / `ShaderPaint`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NodeShaderFill {
    pub shader_id: u32,
    pub uniform_offset: u32,
}

/// Active overlay layer description submitted via `CMD_SET_OVERLAY_ROOTS`.
#[derive(Clone, Copy, Debug)]
pub struct OverlayLayerSpec {
    pub backdrop_h: u32,
    pub panel_h: u32,
    pub root_h: u32,
    pub px: f32,
    pub py: f32,
    pub pw: f32,
    pub ph: f32,
    pub flags: u32,
    pub tx: f32,
    pub ty: f32,
    pub tw: f32,
    pub th: f32,
}

impl PartialEq for OverlayLayerSpec {
    fn eq(&self, other: &Self) -> bool {
        self.backdrop_h == other.backdrop_h
            && self.panel_h == other.panel_h
            && self.root_h == other.root_h
            && self.px.to_bits() == other.px.to_bits()
            && self.py.to_bits() == other.py.to_bits()
            && self.pw.to_bits() == other.pw.to_bits()
            && self.ph.to_bits() == other.ph.to_bits()
            && self.flags == other.flags
            && self.tx.to_bits() == other.tx.to_bits()
            && self.ty.to_bits() == other.ty.to_bits()
            && self.tw.to_bits() == other.tw.to_bits()
            && self.th.to_bits() == other.th.to_bits()
    }
}

/// Sparse cold paint side-table entry (0 bytes allocated for plain solid boxes).
#[derive(Clone, Debug, Default)]
pub struct NodeColdPaint {
    pub rev: u32,
    pub mask: u32,
    pub corner_radii: [f32; 4],
    pub shadows: Vec<NodeShadow>,
    pub ring: Option<NodeRing>,
    pub gradient: Option<NodeGradient>,
    pub side_border: Option<NodeSideBorder>,
    pub backdrop: Option<NodeBackdrop>,
    pub shader_fill: Option<NodeShaderFill>,
}

/// Sparse node presentation side-table entry (clip, scroll, sticky, transform, visibility, zIndex, composition).
#[derive(Clone, Copy, Debug, Default)]
pub struct NodePresentation {
    pub rev: u32,
    pub flags: u32,
    pub z_index: i32,
    pub scroll_x: f32,
    pub scroll_y: f32,
    pub sticky_offset: f32,
    pub tx: f64,
    pub ty: f64,
    pub sx: f64,
    pub sy: f64,
    pub rotation: f64,
    pub origin_x: f64,
    pub origin_y: f64,
    /// Active offscreen `Composition` scope ID (`0` = none, `> 0` when `PRES_FLAG_COMPOSITION` is set).
    pub composition_id: u32,
}

/// Compiled static subtree template. Instances copy the prebuilt Block B and Block D words,
/// and JS receives handles only for the exposed nodes.
#[derive(Clone, Debug)]
pub struct CompiledRustTemplate {
    pub node_count: usize,
    pub topo_flags: Vec<u32>,
    pub parents: Vec<i32>,
    pub exposed_indices: Vec<usize>,
    pub layout_words: Vec<u32>,
    pub paint_words: Vec<u32>,
}

/// Presentation flags whose subtree can paint/hit/track outside its layout `[x, y, w, h]` box
/// and therefore cannot be early scissor-culled as an atomic container.
pub(crate) const UNCULLABLE_PRES_FLAGS: u32 = PRES_FLAG_TRANSFORM
    | PRES_FLAG_STICKY_TOP
    | PRES_FLAG_STICKY_BOTTOM
    | PRES_FLAG_SPATIAL_TRACK
    | PRES_FLAG_NO_IMPLICIT_CLIP
    | PRES_FLAG_COMPOSITION;

/// Cold paint flags that can paint outside `[0..w, 0..h]` or sample backdrop regions.
pub(crate) const UNCULLABLE_COLD_MASK: u32 =
    COLD_PAINT_SHADOWS | COLD_PAINT_RING | COLD_PAINT_BACKDROP;

/// Shared Chunked Generational SoA Scene Core (runs identically on Native N-API and Web WASM).
pub struct SoASceneCore {
    pub chunks: Vec<SoAChunk>,
    non_full_chunks: Vec<usize>,
    live_nodes: usize,
    /// 1-based sparse pool of opaque island metric blocks (index 0 = unused, indexed via `SoAChunk::island_ids`).
    pub island_metrics: Vec<Option<IslandMetricEntry>>,
    free_island_metrics: Vec<u32>,
    /// Zero-copy output event ring populated during `tick_frame` (`4 u32` per event).
    events_backing: Arc<EventRingBacking>,
    pub events_len: usize,
    pub events_generation: u32,
    /// Monotonic tick revision counter.
    pub tick_revision: u32,
    /// Reusable commit log for dirty nodes actually placed by a frame.
    pub(crate) placed_dirty: Vec<u32>,
    /// Temporary flex frames. A recursive call may only append above its caller's prefix.
    pub(crate) flex: Vec<crate::layout::FlexItem>,
    pub(crate) stacks: NodeTable<Box<crate::layout::StackPlan>>,
    /// Direct GPU draw tables (`order`, `instances`, `rects`, `anchors`, `batches`) + damage accumulators.
    pub draw: DirectDrawState,
    /// True only during speculative fit-width probe inside `layout_overlay`.
    pub(crate) allow_island_probe: bool,
    /// Set when a speculative probe read `probe_width` instead of `last_width`.
    pub(crate) island_probe_hit: bool,
    /// Sparse `<Grid>` track definitions keyed by node handle.
    pub grid_specs: NodeTable<GridSpec>,
    /// Sparse `<GridCell>` `(column_span, row_span)` overrides keyed by node handle.
    pub grid_cell_spans: NodeTable<(u16, u16)>,
    /// Cached measured `<Grid>` plans consumed during `place_node`.
    pub grid_plans: NodeTable<GridMeasuredPlan>,
    /// Cached wrapped lines for `Row(wrap: true)` containers.
    pub wrap_lines: NodeTable<Vec<WrapLine>>,
    /// Sparse `transition.resizes` height factors (`0..1`) keyed by node handle.
    pub height_factors: NodeTable<f32>,
    /// Sparse non-zero `flex-basis` values (px or %) keyed by node handle (`basis = 0` uses `LAYOUT_FLAG_BASIS_ZERO`).
    pub flex_basis: NodeTable<f32>,
    /// Pre-rasterized GPU glyph runs attached to `<Text>` / `<Paragraph>` handles (auto-freed on `free_node`).
    pub node_glyphs: NodeTable<NodeGlyphs>,
    glyph_rev_counter: u32,
    /// External custom-draw quads & CustomPass batches attached to handles (auto-freed on `free_node`).
    pub node_external_draws: NodeTable<NodeExternalDraw>,
    external_draw_rev_counter: u32,
    /// Sparse cold paint records (shadows, ring, gradient, per-side border, corner radii, backdrop, shader fill).
    pub node_cold_paint: NodeTable<NodeColdPaint>,
    /// Sparse presentation records (clip, scroll, sticky, transform, visibility, zIndex, composition).
    pub node_presentations: NodeTable<NodePresentation>,
    /// Sparse sets of live handles with uncullable presentation/cold-paint flags so
    /// `emit_draw_tables` can O(1) scissor-cull off-screen container subtrees safely.
    pub(crate) uncullable_pres: std::collections::HashSet<u32>,
    pub(crate) uncullable_cold: std::collections::HashSet<u32>,
    cold_paint_rev_counter: u32,
    /// Active overlay layers painted in order after Content (`CMD_SET_OVERLAY_ROOTS`).
    pub overlay_layers: Vec<OverlayLayerSpec>,
    /// Most recently ticked root handle (allows Frame-0 pre-draw spatial queries like `autoFocus`).
    pub(crate) last_tick_root: u32,
    /// Registered static subtree templates (1-based IDs).
    pub templates: Vec<CompiledRustTemplate>,
}

impl Default for SoASceneCore {
    fn default() -> Self {
        Self::new()
    }
}

impl SoASceneCore {
    pub fn new() -> Self {
        Self {
            chunks: Vec::new(),
            non_full_chunks: Vec::new(),
            live_nodes: 0,
            island_metrics: vec![None], // index 0 reserved for NULL
            free_island_metrics: Vec::new(),
            events_backing: Arc::new(EventRingBacking::new(1024)),
            events_len: 0,
            events_generation: 1,
            tick_revision: 0,
            placed_dirty: Vec::new(),
            flex: Vec::new(),
            stacks: NodeTable::default(),
            draw: DirectDrawState::new(),
            allow_island_probe: false,
            island_probe_hit: false,
            grid_specs: NodeTable::default(),
            grid_cell_spans: NodeTable::default(),
            grid_plans: NodeTable::default(),
            wrap_lines: NodeTable::default(),
            height_factors: NodeTable::default(),
            flex_basis: NodeTable::default(),
            node_glyphs: NodeTable::default(),
            glyph_rev_counter: 0,
            node_external_draws: NodeTable::default(),
            external_draw_rev_counter: 0,
            node_cold_paint: NodeTable::default(),
            node_presentations: NodeTable::default(),
            uncullable_pres: std::collections::HashSet::new(),
            uncullable_cold: std::collections::HashSet::new(),
            cold_paint_rev_counter: 0,
            overlay_layers: Vec::new(),
            last_tick_root: NULL_HANDLE,
            templates: Vec::new(),
        }
    }

    #[inline]
    pub fn events_slice(&self) -> &[u32] {
        &self.events_backing.words()[..self.events_len]
    }

    #[inline]
    pub fn events_backing(&self) -> Arc<EventRingBacking> {
        Arc::clone(&self.events_backing)
    }

    #[inline]
    pub fn events_ptr(&self) -> *const u32 {
        self.events_backing.words().as_ptr()
    }

    #[inline]
    pub fn clear_events(&mut self) {
        self.events_len = 0;
    }

    #[inline]
    pub fn node_count(&self) -> usize {
        self.live_nodes
    }

    #[inline]
    pub fn chunk_count(&self) -> usize {
        self.chunks.len()
    }

    /// O(chunks) dev-time read-only snapshot of live handles, chunks, templates,
    /// and all sparse side-table occupancies for structural zero-leak verification.
    pub fn inspect_heap_snapshot(&self, out: &mut [u32; HEAP_SNAPSHOT_WORDS]) {
        let mut free_slots: usize = 0;
        for c in &self.chunks {
            free_slots += c.free_slots.len();
        }
        out[0] = self.live_nodes as u32;
        out[1] = self.chunks.len() as u32;
        out[2] = free_slots as u32;
        out[3] = self.templates.len() as u32;
        out[4] = self.stacks.len() as u32;
        out[5] = self.grid_specs.len() as u32;
        out[6] = self.grid_cell_spans.len() as u32;
        out[7] = self.grid_plans.len() as u32;
        out[8] = self.wrap_lines.len() as u32;
        out[9] = self.height_factors.len() as u32;
        out[10] = self.node_glyphs.len() as u32;
        out[11] = self.node_external_draws.len() as u32;
        out[12] = self.node_cold_paint.len() as u32;
        out[13] = self.node_presentations.len() as u32;
        out[14] = self.island_metrics.len().saturating_sub(1 + self.free_island_metrics.len()) as u32;
        out[15] = self.flex_basis.len() as u32;
    }

    #[inline]
    pub fn chunk_backing(&self, chunk_id: usize) -> Option<Arc<ChunkBacking>> {
        self.chunks.get(chunk_id).map(|c| Arc::clone(&c.backing))
    }

    #[inline]
    pub fn is_alive(&self, handle: u32) -> bool {
        if handle == NULL_HANDLE {
            return false;
        }
        let cid = handle_chunk(handle);
        let slot = handle_slot(handle);
        let generation = handle_gen(handle);
        generation != 0
            && cid < self.chunks.len()
            && self.chunks[cid].generations[slot] == generation
    }

    #[inline]
    pub(crate) fn resolve_live(&self, handle: u32) -> Option<(usize, usize)> {
        if self.is_alive(handle) {
            Some((handle_chunk(handle), handle_slot(handle)))
        } else {
            None
        }
    }

    fn alloc_chunk_slot(&mut self) -> (usize, usize) {
        while let Some(&cid) = self.non_full_chunks.last() {
            if let Some(slot) = self.chunks[cid].alloc_slot() {
                if self.chunks[cid].live_count + 1 >= SOA_CHUNK_SIZE {
                    self.non_full_chunks.pop();
                }
                return (cid, slot);
            }
            self.non_full_chunks.pop();
        }
        let cid = self.chunks.len();
        self.chunks.push(SoAChunk::new(cid));
        self.non_full_chunks.push(cid);
        let slot = self.chunks[cid].alloc_slot().expect("fresh chunk has slot 0");
        (cid, slot)
    }

    /// Allocate one node slot initialized to the canonical defaults.
    pub fn alloc_node(&mut self, kind: u32) -> u32 {
        let (cid, slot) = self.alloc_chunk_slot();
        let chunk = &mut self.chunks[cid];
        let generation = chunk.next_gen[slot];
        chunk.generations[slot] = generation;
        chunk.live_count += 1;
        self.live_nodes += 1;

        let t_base = slot * SOA_TOPO_STRIDE;
        let flags = (kind & 0xff)
            | SOA_FLAG_IN_FLOW
            | SOA_FLAG_OBSERVE_BOUNDS
            | if is_container_kind(kind) { SOA_FLAG_CONTAINER } else { 0 };
        {
            let topo = chunk.topo_mut();
            topo[t_base + TOPO_PARENT] = NULL_HANDLE;
            topo[t_base + TOPO_FIRST_CHILD] = NULL_HANDLE;
            topo[t_base + TOPO_LAST_CHILD] = NULL_HANDLE;
            topo[t_base + TOPO_PREV_SIBLING] = NULL_HANDLE;
            topo[t_base + TOPO_NEXT_SIBLING] = NULL_HANDLE;
            topo[t_base + TOPO_KIND_FLAGS] = flags;
            topo[t_base + TOPO_DIRTY_MASK] = 0;
            topo[t_base + TOPO_COLD_SLOT] = 0;
        }

        // Block B defaults: NaN dimensions and flex-shrink, 0 padding/gaps/flex-grow, 0 flags/reserved word.
        let l_start = SOA_LAYOUT_WORD_OFFSET + slot * SOA_LAYOUT_STRIDE;
        let nan_bits = f32::NAN.to_bits();
        {
            let words = chunk.backing.words_mut();
            for i in 0..6 {
                words[l_start + i] = nan_bits;
            }
            for i in 6..SOA_LAYOUT_STRIDE {
                words[l_start + i] = 0;
            }
            words[l_start + HL_FLEX_SHRINK] = nan_bits;
            // Block C defaults: zero geometry, opacity=1, sx=1, sy=1.
            let g_start = SOA_GEO_WORD_OFFSET + slot * SOA_GEO_STRIDE;
            for i in 0..SOA_GEO_STRIDE {
                words[g_start + i] = 0;
            }
            let one_bits = 1.0f32.to_bits();
            words[g_start + HG_OPACITY] = one_bits;
            words[g_start + HG_SX] = one_bits;
            words[g_start + HG_SY] = one_bits;
            // Block D defaults: zero paint, set SOA_PAINT_IS_TEXT for text/paragraph.
            let p_start = SOA_PAINT_WORD_OFFSET + slot * SOA_PAINT_STRIDE;
            for i in 0..SOA_PAINT_STRIDE {
                words[p_start + i] = 0;
            }
            if kind == SOA_KIND_TEXT || kind == SOA_KIND_PARAGRAPH {
                words[p_start + HP_PAINT_FLAGS] = SOA_PAINT_IS_TEXT;
            }
        }

        let handle = encode_handle(cid, slot, generation);
        let init_dirty = if kind == SOA_KIND_TEXT || kind == SOA_KIND_PARAGRAPH {
            SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT | SOA_DIRTY_TEXT
        } else {
            SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT
        };
        self.mark_live_dirty(handle, init_dirty);
        handle
    }

    /// Free `handle`, atomically unlinking it from its parent & children, releasing any island metric slot
    /// and side-table entries, clearing dirty bits, and advancing its non-zero generation tag (`255 -> 1`).
    pub fn free_node(&mut self, handle: u32) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        if self.last_tick_root == handle {
            self.last_tick_root = NULL_HANDLE;
        }

        let parent = self.link(handle, TOPO_PARENT);
        if parent != NULL_HANDLE {
            self.unlink(parent, handle);
            self.children_changed(parent);
        }
        self.detach_children(handle);

        // Release the sparse island metric slot if owned.
        let metric_id = std::mem::take(&mut self.chunks[cid].island_ids[slot]);
        if metric_id != 0 {
            self.island_metrics[metric_id as usize] = None;
            self.free_island_metrics.push(metric_id);
        }

        // Release every sparse side-table entry owned by this handle (zero leaks).
        self.grid_specs.remove(&handle);
        self.grid_cell_spans.remove(&handle);
        self.grid_plans.remove(&handle);
        self.wrap_lines.remove(&handle);
        if self.chunks[cid].layout_memo[slot].retire() {
            self.stacks.remove(&handle);
        }
        self.height_factors.remove(&handle);
        self.flex_basis.remove(&handle);
        self.node_glyphs.remove(&handle);
        self.node_external_draws.remove(&handle);
        self.node_cold_paint.remove(&handle);
        self.node_presentations.remove(&handle);
        self.uncullable_pres.remove(&handle);
        self.uncullable_cold.remove(&handle);
        self.draw.retire(handle);

        let chunk = &mut self.chunks[cid];
        let start = slot * SOA_TOPO_STRIDE;
        chunk.topo_mut()[start..start + SOA_TOPO_STRIDE].fill(0);
        let was_full = chunk.live_count == SOA_CHUNK_SIZE;
        chunk.generations[slot] = 0;
        let next = chunk.next_gen[slot].wrapping_add(1);
        chunk.next_gen[slot] = if next == 0 { 1 } else { next };
        chunk.free_slots.push(slot);
        chunk.live_count -= 1;
        self.live_nodes -= 1;
        if was_full {
            self.non_full_chunks.push(cid);
        }
        true
    }

    /// Atomically free `root_handle` and every live descendant currently linked
    /// under it in Block A (post-order), releasing their sparse side-table entries and retiring draw records.
    /// Any dynamic child reparented out prior to this call has a different `TOPO_PARENT` and is untouched.
    pub fn free_subtree(&mut self, root_handle: u32) -> u32 {
        if self.resolve_live(root_handle).is_none() {
            return 0;
        }
        let mut stack = vec![root_handle];
        let mut order = Vec::new();
        while let Some(h) = stack.pop() {
            if self.resolve_live(h).is_none() {
                continue;
            }
            order.push(h);
            let mut ch = self.link(h, TOPO_FIRST_CHILD);
            while ch != NULL_HANDLE {
                let next = self.link(ch, TOPO_NEXT_SIBLING);
                stack.push(ch);
                ch = next;
            }
        }
        let mut freed = 0u32;
        for &h in order.iter().rev() {
            if self.free_node(h) {
                freed += 1;
            }
        }
        freed
    }

    /// Register a binary static subtree template from a single packed `u32` payload:
    /// `[node_count, exposed_count, ...topo_flags(N), ...parent_plus_1(N), ...exposed(E), ...layout(N*16), ...paint(N*8)]`.
    /// Returns a 1-based `template_id` (`0` on invalid descriptor).
    pub fn register_template(&mut self, payload: &[u32]) -> u32 {
        if payload.len() < 2 {
            return 0;
        }
        let node_count = payload[0] as usize;
        let exposed_count = payload[1] as usize;
        if node_count == 0 || node_count > 4096 || exposed_count > node_count {
            return 0;
        }
        let expected_len = 2 + node_count * 2 + exposed_count + node_count * (SOA_LAYOUT_STRIDE + SOA_PAINT_STRIDE);
        if payload.len() < expected_len {
            return 0;
        }
        let tf_start = 2;
        let p_start = tf_start + node_count;
        let exp_start = p_start + node_count;
        let lay_start = exp_start + exposed_count;
        let pnt_start = lay_start + node_count * SOA_LAYOUT_STRIDE;

        let topo_flags = payload[tf_start..p_start].to_vec();
        let mut parents = Vec::with_capacity(node_count);
        for i in 0..node_count {
            let p_plus_1 = payload[p_start + i] as i32;
            let p = p_plus_1 - 1;
            if i == 0 {
                if p != -1 {
                    return 0;
                }
            } else if p < 0 || (p as usize) >= i {
                return 0;
            }
            parents.push(p);
        }
        let mut exposed_indices = Vec::with_capacity(exposed_count);
        for k in 0..exposed_count {
            let idx = payload[exp_start + k] as usize;
            if idx >= node_count {
                return 0;
            }
            exposed_indices.push(idx);
        }
        let layout_words = payload[lay_start..pnt_start].to_vec();
        let paint_words = payload[pnt_start..pnt_start + node_count * SOA_PAINT_STRIDE].to_vec();
        self.templates.push(CompiledRustTemplate {
            node_count,
            topo_flags,
            parents,
            exposed_indices,
            layout_words,
            paint_words,
        });
        self.templates.len() as u32
    }

    /// Instantiate a registered template in one call: Block B & Block D are copied with one
    /// `memcpy` each when contiguous slots are free (else per node), and Block A is linked directly.
    /// Writes only `exposed_indices` handles into `out_exposed` and returns the count written.
    pub fn instantiate_template(&mut self, template_id: u32, out_exposed: &mut [u32]) -> usize {
        if template_id == 0 {
            return 0;
        }
        let tpl_idx = (template_id - 1) as usize;
        let Some(tpl) = self.templates.get(tpl_idx).cloned() else {
            return 0;
        };
        let n = tpl.node_count;
        if out_exposed.len() < tpl.exposed_indices.len() {
            return 0;
        }

        let mut handles = Vec::with_capacity(n);
        let mut contiguous_chunk: Option<(usize, usize)> = None;
        if n <= SOA_CHUNK_SIZE {
            // Fast path: reserve `n` contiguous bump slots in the active non-full chunk so Block B/D
            // copy via a single contiguous `copy_from_slice` (`memcpy`).
            if let Some(&cid) = self.non_full_chunks.last() {
                let chunk = &mut self.chunks[cid];
                if chunk.bump_cursor + n <= SOA_CHUNK_SIZE {
                    let start = chunk.bump_cursor;
                    chunk.bump_cursor += n;
                    chunk.live_count += n;
                    if chunk.live_count >= SOA_CHUNK_SIZE {
                        self.non_full_chunks.pop();
                    }
                    contiguous_chunk = Some((cid, start));
                }
            }
        }

        if let Some((cid, start_slot)) = contiguous_chunk {
            self.live_nodes += n;
            let chunk = &mut self.chunks[cid];
            for i in 0..n {
                let slot = start_slot + i;
                let generation = chunk.next_gen[slot];
                chunk.generations[slot] = generation;
                chunk.layout_memo[slot] = LayoutNodeMemo::default();
                handles.push(encode_handle(cid, slot, generation));
            }
            {
                let words = chunk.backing.words_mut();
                let l_dst = SOA_LAYOUT_WORD_OFFSET + start_slot * SOA_LAYOUT_STRIDE;
                words[l_dst..l_dst + n * SOA_LAYOUT_STRIDE].copy_from_slice(&tpl.layout_words);
                let g_dst = SOA_GEO_WORD_OFFSET + start_slot * SOA_GEO_STRIDE;
                words[g_dst..g_dst + n * SOA_GEO_STRIDE].fill(0);
                let p_dst = SOA_PAINT_WORD_OFFSET + start_slot * SOA_PAINT_STRIDE;
                words[p_dst..p_dst + n * SOA_PAINT_STRIDE].copy_from_slice(&tpl.paint_words);
            }
            let topo = chunk.topo_mut();
            let init_dirty = SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT | SOA_DIRTY_TOPOLOGY;
            for i in 0..n {
                let t_base = (start_slot + i) * SOA_TOPO_STRIDE;
                topo[t_base + TOPO_PARENT] = NULL_HANDLE;
                topo[t_base + TOPO_FIRST_CHILD] = NULL_HANDLE;
                topo[t_base + TOPO_LAST_CHILD] = NULL_HANDLE;
                topo[t_base + TOPO_PREV_SIBLING] = NULL_HANDLE;
                topo[t_base + TOPO_NEXT_SIBLING] = NULL_HANDLE;
                topo[t_base + TOPO_KIND_FLAGS] = tpl.topo_flags[i];
                topo[t_base + TOPO_DIRTY_MASK] = init_dirty;
                topo[t_base + TOPO_COLD_SLOT] = 0;
            }
        } else {
            let init_dirty = SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT | SOA_DIRTY_TOPOLOGY;
            for i in 0..n {
                let (cid, slot) = self.alloc_chunk_slot();
                let chunk = &mut self.chunks[cid];
                let generation = chunk.next_gen[slot];
                chunk.generations[slot] = generation;
                chunk.live_count += 1;
                chunk.layout_memo[slot] = LayoutNodeMemo::default();
                self.live_nodes += 1;
                handles.push(encode_handle(cid, slot, generation));

                let words = chunk.backing.words_mut();
                let t_base = slot * SOA_TOPO_STRIDE;
                words[t_base + TOPO_PARENT] = NULL_HANDLE;
                words[t_base + TOPO_FIRST_CHILD] = NULL_HANDLE;
                words[t_base + TOPO_LAST_CHILD] = NULL_HANDLE;
                words[t_base + TOPO_PREV_SIBLING] = NULL_HANDLE;
                words[t_base + TOPO_NEXT_SIBLING] = NULL_HANDLE;
                words[t_base + TOPO_KIND_FLAGS] = tpl.topo_flags[i];
                words[t_base + TOPO_DIRTY_MASK] = init_dirty;
                words[t_base + TOPO_COLD_SLOT] = 0;

                let l_dst = SOA_LAYOUT_WORD_OFFSET + slot * SOA_LAYOUT_STRIDE;
                let l_src = i * SOA_LAYOUT_STRIDE;
                words[l_dst..l_dst + SOA_LAYOUT_STRIDE].copy_from_slice(&tpl.layout_words[l_src..l_src + SOA_LAYOUT_STRIDE]);

                let g_dst = SOA_GEO_WORD_OFFSET + slot * SOA_GEO_STRIDE;
                words[g_dst..g_dst + SOA_GEO_STRIDE].fill(0);

                let p_dst = SOA_PAINT_WORD_OFFSET + slot * SOA_PAINT_STRIDE;
                let p_src = i * SOA_PAINT_STRIDE;
                words[p_dst..p_dst + SOA_PAINT_STRIDE].copy_from_slice(&tpl.paint_words[p_src..p_src + SOA_PAINT_STRIDE]);
            }
        }

        // Link parent/child/sibling chains in exact topological order and propagate subtree dirty masks.
        for i in 1..n {
            let p_idx = tpl.parents[i] as usize;
            let parent = handles[p_idx];
            let child = handles[i];
            let tail = self.link(parent, TOPO_LAST_CHILD);
            self.set_position(child, parent, tail, NULL_HANDLE);
            self.patch_gap(parent, tail, NULL_HANDLE, child, child);
        }
        // Mark parents with subtree-dirty flags bottom-up so tick_frame traverses the template subtree.
        let sub_dirty = SOA_DIRTY_SUBTREE_LAYOUT | SOA_DIRTY_SUBTREE_PAINT | SOA_DIRTY_SUBTREE_TOPOLOGY;
        for i in (1..n).rev() {
            let p_handle = handles[tpl.parents[i] as usize];
            let pc = handle_chunk(p_handle);
            let ps = handle_slot(p_handle);
            self.chunks[pc].topo_mut()[ps * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] |= sub_dirty;
        }
        self.draw.mark_full_walk();

        for (k, &idx) in tpl.exposed_indices.iter().enumerate() {
            out_exposed[k] = handles[idx];
        }
        tpl.exposed_indices.len()
    }

    // Only validated handles and links in the live forest reach these helpers.
    #[inline]
    fn link(&self, h: u32, field: usize) -> u32 {
        self.chunks[handle_chunk(h)].topo()[handle_slot(h) * SOA_TOPO_STRIDE + field]
    }

    #[inline]
    fn set_link(&mut self, h: u32, field: usize, value: u32) {
        self.chunks[handle_chunk(h)].topo_mut()[handle_slot(h) * SOA_TOPO_STRIDE + field] = value;
    }

    #[inline]
    fn set_position(&mut self, child: u32, parent: u32, prev: u32, next: u32) {
        let topo = self.chunks[handle_chunk(child)].topo_mut();
        let base = handle_slot(child) * SOA_TOPO_STRIDE;
        topo[base + TOPO_PARENT] = parent;
        topo[base + TOPO_PREV_SIBLING] = prev;
        topo[base + TOPO_NEXT_SIBLING] = next;
    }

    // A gap has two endpoints, with the parent storing the missing end
    // at the head/tail. Removal closes the gap, insertion fills it.
    #[inline]
    fn patch_gap(&mut self, parent: u32, prev: u32, next: u32, left: u32, right: u32) {
        if prev == NULL_HANDLE {
            self.set_link(parent, TOPO_FIRST_CHILD, left);
        } else {
            self.set_link(prev, TOPO_NEXT_SIBLING, left);
        }
        if next == NULL_HANDLE {
            self.set_link(parent, TOPO_LAST_CHILD, right);
        } else {
            self.set_link(next, TOPO_PREV_SIBLING, right);
        }
    }

    #[inline]
    fn unlink(&mut self, parent: u32, child: u32) {
        let prev = self.link(child, TOPO_PREV_SIBLING);
        let next = self.link(child, TOPO_NEXT_SIBLING);
        self.patch_gap(parent, prev, next, next, prev);
    }

    #[inline]
    fn children_changed(&mut self, parent: u32) {
        self.mark_live_dirty(parent, SOA_DIRTY_LAYOUT | SOA_DIRTY_TOPOLOGY);
    }

    pub fn append_child(&mut self, parent: u32, child: u32) -> bool {
        self.insert_before(parent, child, NULL_HANDLE)
    }

    #[inline]
    pub fn insert_before(&mut self, parent: u32, child: u32, before: u32) -> bool {
        if parent == child || child == before || !self.is_alive(parent) || !self.is_alive(child)
            || (before != NULL_HANDLE && self.parent_of(before) != parent)
        {
            return false;
        }
        let old = self.link(child, TOPO_PARENT);
        if old == parent {
            if self.link(child, TOPO_NEXT_SIBLING) == before {
                return true;
            }
        } else if self.link(child, TOPO_FIRST_CHILD) != NULL_HANDLE {
            // Validate before unlinking. A leaf or same-parent move cannot
            // introduce a cycle. Only a subtree transfer needs the ancestor walk.
            let mut ancestor = self.link(parent, TOPO_PARENT);
            while ancestor != NULL_HANDLE {
                if ancestor == child {
                    return false;
                }
                ancestor = self.link(ancestor, TOPO_PARENT);
            }
        }
        if old != NULL_HANDLE {
            self.unlink(old, child);
            if old != parent {
                self.children_changed(old);
            }
        }
        let prev = if before == NULL_HANDLE {
            self.link(parent, TOPO_LAST_CHILD)
        } else {
            self.link(before, TOPO_PREV_SIBLING)
        };
        self.set_position(child, parent, prev, before);
        self.patch_gap(parent, prev, before, child, child);
        self.children_changed(parent);
        true
    }

    pub fn remove_child(&mut self, parent: u32, child: u32) -> bool {
        if !self.is_alive(parent) || self.parent_of(child) != parent {
            return false;
        }
        self.unlink(parent, child);
        self.set_position(child, NULL_HANDLE, NULL_HANDLE, NULL_HANDLE);
        self.children_changed(parent);
        true
    }

    fn detach_children(&mut self, parent: u32) -> bool {
        let mut child = self.link(parent, TOPO_FIRST_CHILD);
        if child == NULL_HANDLE {
            return false;
        }
        while child != NULL_HANDLE {
            let next = self.link(child, TOPO_NEXT_SIBLING);
            self.set_position(child, NULL_HANDLE, NULL_HANDLE, NULL_HANDLE);
            child = next;
        }
        self.set_link(parent, TOPO_FIRST_CHILD, NULL_HANDLE);
        self.set_link(parent, TOPO_LAST_CHILD, NULL_HANDLE);
        true
    }

    pub fn clear_children(&mut self, parent: u32) -> bool {
        if !self.is_alive(parent) {
            return false;
        }
        if self.detach_children(parent) {
            self.children_changed(parent);
        }
        true
    }

    pub fn children_of(&self, parent: u32) -> Vec<u32> {
        let mut out = Vec::new();
        let Some((pc, ps)) = self.resolve_live(parent) else {
            return out;
        };
        let mut cur = self.chunks[pc].topo()[ps * SOA_TOPO_STRIDE + TOPO_FIRST_CHILD];
        while cur != NULL_HANDLE {
            out.push(cur);
            match self.resolve_live(cur) {
                Some((cc, cs)) => cur = self.chunks[cc].topo()[cs * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING],
                None => break,
            }
        }
        out
    }

    pub fn parent_of(&self, handle: u32) -> u32 {
        self.resolve_live(handle)
            .map(|(c, s)| self.chunks[c].topo()[s * SOA_TOPO_STRIDE + TOPO_PARENT])
            .unwrap_or(NULL_HANDLE)
    }

    pub fn mark_dirty(&mut self, handle: u32, mask: u32) {
        if mask != 0 && self.is_alive(handle) {
            self.mark_live_dirty(handle, mask);
        }
    }

    #[inline]
    fn mark_live_dirty(&mut self, handle: u32, mask: u32) {
        let (cid, slot) = (handle_chunk(handle), handle_slot(handle));
        let t_base = slot * SOA_TOPO_STRIDE;
        // Direct channel bits 0..3 map to subtree bits 8..11. Text
        // preparation contributes to layout, exactly as a layout write does.
        let channels = mask & (SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT | SOA_DIRTY_TRANSFORM | SOA_DIRTY_TOPOLOGY);
        let propagate = (channels | if mask & SOA_DIRTY_TEXT != 0 { SOA_DIRTY_LAYOUT } else { 0 }) << 8;
        let inv_memo = (mask & (SOA_DIRTY_LAYOUT | SOA_DIRTY_TEXT | SOA_DIRTY_TOPOLOGY)) != 0;
        let is_container_or_scroll = {
            let topo = self.chunks[cid].topo();
            let kind = topo[t_base + TOPO_KIND_FLAGS] & 0xff;
            topo[t_base + TOPO_FIRST_CHILD] != NULL_HANDLE || kind == SOA_KIND_SCROLL
        };
        if (mask & (SOA_DIRTY_TOPOLOGY | SOA_DIRTY_TRANSFORM | SOA_DIRTY_TEXT)) != 0
            || ((mask & SOA_DIRTY_LAYOUT) != 0 && is_container_or_scroll)
        {
            self.draw.mark_full_walk();
        } else if (mask & SOA_DIRTY_PAINT) != 0 {
            self.draw.push_dirty_paint(handle);
        }
        let mut child = handle;
        let mut anc = {
            let chunk = &mut self.chunks[cid];
            if inv_memo && chunk.layout_memo[slot].retire() {
                self.stacks.remove(&handle);
            }
            if inv_memo {
                if let Some(plan) = self.grid_plans.get_mut(&handle) {
                    plan.dirty_overflow = true;
                }
            }
            chunk.topo_mut()[t_base + TOPO_DIRTY_MASK] |= mask;
            chunk.topo()[t_base + TOPO_PARENT]
        };

        if propagate == 0 {
            return;
        }
        while anc != NULL_HANDLE {
            let (ac, aslot) = (handle_chunk(anc), handle_slot(anc));
            let a_base = aslot * SOA_TOPO_STRIDE;
            // Record the affected edge before coalescing an already dirty path.
            if inv_memo {
                if self.chunks[ac].layout_memo[aslot].wide()
                    && let Some(plan) = self.stacks.get_mut(&anc)
                {
                    plan.invalidate(self.chunks[handle_chunk(child)].layout_memo[handle_slot(child)].group);
                } else if let Some(plan) = self.grid_plans.get_mut(&anc) {
                    plan.record_dirty_child(child);
                }
            }
            child = anc;
            let chunk = &mut self.chunks[ac];
            let had_memo = inv_memo && chunk.layout_memo[aslot].any_valid();
            if inv_memo {
                chunk.layout_memo[aslot].invalidate();
            }
            let a_topo = chunk.topo_mut();
            let prev = a_topo[a_base + TOPO_DIRTY_MASK];
            if (prev & propagate) == propagate && !had_memo {
                break;
            }
            a_topo[a_base + TOPO_DIRTY_MASK] = prev | propagate;
            anc = a_topo[a_base + TOPO_PARENT];
        }
    }

    /// Attach or update cached opaque island metrics on `handle` (zero callbacks).
    /// Pass `measured_width = NaN` to update only `ideal_width` / `(fit_min_width, fit_height)` without validating a cached wrap.
    pub fn set_island_metrics(
        &mut self,
        handle: u32,
        ideal_width: f32,
        measured_width: f32,
        measured_height: f32,
        fit_min_width: f32,
        fit_height: f32,
    ) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        let flags = self.chunks[cid].layout_u32(slot, HL_LAYOUT_FLAGS);
        if (flags & LAYOUT_FLAG_ISLAND) == 0 {
            self.chunks[cid].set_layout_u32(slot, HL_LAYOUT_FLAGS, flags | LAYOUT_FLAG_ISLAND);
        }
        let mut metric_id = self.chunks[cid].island_ids[slot];
        let (probe_width, probe_height) = if measured_width.is_finite() && metric_id != 0 {
            if let Some(Some(prev)) = self.island_metrics.get(metric_id as usize) {
                if prev.last_width.is_finite() && (prev.last_width - measured_width).abs() > 0.0 {
                    (prev.last_width, prev.last_height)
                } else {
                    (prev.probe_width, prev.probe_height)
                }
            } else {
                (f32::NAN, f32::NAN)
            }
        } else {
            (f32::NAN, f32::NAN)
        };
        let entry = IslandMetricEntry {
            ideal_width,
            last_width: measured_width,
            last_height: measured_height,
            probe_width,
            probe_height,
            fit_min_width,
            fit_height,
        };
        if metric_id == 0 {
            metric_id = if let Some(reused) = self.free_island_metrics.pop() {
                self.island_metrics[reused as usize] = Some(entry);
                reused
            } else {
                let id = self.island_metrics.len() as u32;
                self.island_metrics.push(Some(entry));
                id
            };
            self.chunks[cid].island_ids[slot] = metric_id;
        } else {
            self.island_metrics[metric_id as usize] = Some(entry);
        }
        self.mark_dirty(handle, SOA_DIRTY_LAYOUT | SOA_DIRTY_TEXT);
        true
    }

    /// Invalidate the cached widths and fit proof of an opaque island so the next tick re-queries JS.
    /// `last_height` stays as the provisional height until the new measure arrives.
    pub fn invalidate_island_metrics(&mut self, handle: u32) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        let flags = self.chunks[cid].layout_u32(slot, HL_LAYOUT_FLAGS);
        if (flags & LAYOUT_FLAG_ISLAND) == 0 {
            return false;
        }
        let metric_id = self.chunks[cid].island_ids[slot] as usize;
        if let Some(Some(entry)) = self.island_metrics.get_mut(metric_id) {
            entry.last_width = f32::NAN;
            entry.probe_width = f32::NAN;
            entry.fit_min_width = f32::NAN;
            entry.fit_height = f32::NAN;
        }
        self.mark_dirty(handle, SOA_DIRTY_LAYOUT | SOA_DIRTY_TEXT);
        true
    }

    #[inline]
    pub fn push_event(&mut self, kind: u32, handle: u32, payload0: u32, payload1: u32) {
        let needed = self.events_len + EVENT_STRIDE_WORDS;
        if needed > self.events_backing.cap_words() {
            let new_cap = needed.next_power_of_two().max(1024);
            let next = Arc::new(EventRingBacking::new(new_cap));
            next.words_mut()[..self.events_len].copy_from_slice(&self.events_backing.words()[..self.events_len]);
            self.events_backing = next;
            self.events_generation = self.events_generation.wrapping_add(1).max(1);
        }
        let base = self.events_len;
        let dst = self.events_backing.words_mut();
        dst[base] = kind;
        dst[base + 1] = handle;
        dst[base + 2] = payload0;
        dst[base + 3] = payload1;
        self.events_len = needed;
    }

    /// Batch-allocate `kinds.len().min(out_handles.len())` nodes in one FFI call.
    pub fn alloc_nodes_batch(&mut self, kinds: &[u8], out_handles: &mut [u32]) -> usize {
        let count = kinds.len().min(out_handles.len());
        for i in 0..count {
            out_handles[i] = self.alloc_node(u32::from(kinds[i]));
        }
        count
    }

    /// Attach or update `<Grid>` column & row tracks on `handle`.
    pub fn set_grid_spec(&mut self, handle: u32, columns: Vec<GridTrack>, rows: Vec<GridTrack>) -> bool {
        if !self.is_alive(handle) {
            return false;
        }
        self.grid_specs.insert(handle, GridSpec { columns, rows });
        self.grid_plans.remove(&handle);
        self.mark_dirty(handle, SOA_DIRTY_LAYOUT);
        true
    }

    /// Attach or update `<GridCell>` `(column_span, row_span)` on `handle`.
    pub fn set_grid_cell_span(&mut self, handle: u32, col_span: u16, row_span: u16) -> bool {
        if !self.is_alive(handle) {
            return false;
        }
        let cs = col_span.max(1);
        let rs = row_span.max(1);
        if cs == 1 && rs == 1 {
            self.grid_cell_spans.remove(&handle);
        } else {
            self.grid_cell_spans.insert(handle, (cs, rs));
        }
        let parent = self.parent_of(handle);
        if parent != NULL_HANDLE {
            if let Some(plan) = self.grid_plans.get_mut(&parent) {
                plan.dirty_overflow = true;
            }
        }
        self.mark_dirty(handle, SOA_DIRTY_LAYOUT);
        true
    }

    /// Set or clear a `transition.resizes` height factor on `handle` (`NaN` clears).
    pub fn set_height_factor(&mut self, handle: u32, factor: f32) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        let flags = self.chunks[cid].layout_u32(slot, HL_LAYOUT_FLAGS);
        if factor.is_finite() {
            self.height_factors.insert(handle, factor.max(0.0));
            if (flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR) == 0 {
                self.chunks[cid].set_layout_u32(slot, HL_LAYOUT_FLAGS, flags | LAYOUT_FLAG_HAS_RESIZE_FACTOR);
            }
        } else {
            self.height_factors.remove(&handle);
            if (flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR) != 0 {
                self.chunks[cid].set_layout_u32(slot, HL_LAYOUT_FLAGS, flags & !LAYOUT_FLAG_HAS_RESIZE_FACTOR);
            }
        }
        self.mark_dirty(handle, SOA_DIRTY_LAYOUT);
        true
    }

    /// Set or clear a `flex-basis` value on `handle` (`NaN` clears to `auto`; `<= 0` uses `LAYOUT_FLAG_BASIS_ZERO`).
    pub fn set_flex_basis(&mut self, handle: u32, value: f32, is_pct: bool) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        const BASIS_MASK: u32 = LAYOUT_FLAG_BASIS_ZERO | LAYOUT_FLAG_HAS_BASIS | LAYOUT_FLAG_BASIS_PCT;
        let flags = self.chunks[cid].layout_u32(slot, HL_LAYOUT_FLAGS);
        let cleared = flags & !BASIS_MASK;
        let next_flags = if !value.is_finite() {
            self.flex_basis.remove(&handle);
            cleared
        } else if value <= 0.0 {
            self.flex_basis.remove(&handle);
            cleared | LAYOUT_FLAG_BASIS_ZERO
        } else {
            self.flex_basis.insert(handle, value);
            cleared | LAYOUT_FLAG_HAS_BASIS | if is_pct { LAYOUT_FLAG_BASIS_PCT } else { 0 }
        };
        if next_flags != flags {
            self.chunks[cid].set_layout_u32(slot, HL_LAYOUT_FLAGS, next_flags);
        }
        self.mark_dirty(handle, SOA_DIRTY_LAYOUT);
        true
    }

    /// Attach or replace pre-rasterized GPU glyph records for the `<Text>` or `<Paragraph>` node `handle`.
    /// Passing `glyph_count == 0` clears any stored glyphs for `handle`.
    #[allow(clippy::too_many_arguments)]
    pub fn set_node_glyphs(
        &mut self,
        handle: u32,
        glyph_count: u32,
        min_x: f32,
        min_y: f32,
        max_x: f32,
        max_y: f32,
        runs: &[(u32, u32)],
        glyph_words: &[u32],
    ) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        if glyph_count == 0 {
            if self.node_glyphs.remove(&handle).is_some() {
                self.draw.mark_full_walk();
            }
            let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
            if (flags & SOA_PAINT_IS_TEXT) != 0 {
                self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags & !SOA_PAINT_IS_TEXT);
            }
            return true;
        }
        if glyph_words.len() != (glyph_count as usize).saturating_mul(12) {
            return false;
        }
        let mut run_sum = 0u32;
        for &(_, cnt) in runs {
            run_sum = run_sum.saturating_add(cnt);
        }
        if run_sum != glyph_count {
            return false;
        }
        // Re-submitting the same command preserves its revision and damage
        // predecessor. A separate paint update may have cleared the text bit.
        if self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS) & SOA_PAINT_IS_TEXT != 0
            && self.node_glyphs.get(&handle).is_some_and(|old| {
                old.glyph_count == glyph_count
                    && old.min_x.to_bits() == min_x.to_bits()
                    && old.min_y.to_bits() == min_y.to_bits()
                    && old.max_x.to_bits() == max_x.to_bits()
                    && old.max_y.to_bits() == max_y.to_bits()
                    && old.runs == runs
                    && words_equal(&old.words, glyph_words)
            })
        {
            return true;
        }
        // Rebase live payloads as well as history. Otherwise a long-lived
        // node can still carry the next serial after the counter wraps.
        if self.glyph_rev_counter == u32::MAX {
            self.draw.invalidate_history();
            for row in self.node_glyphs.values_mut() {
                row.rev = 1;
                row.prev_rev = 0;
                row.diff_bounds = None;
            }
            self.glyph_rev_counter = 1;
        }
        self.glyph_rev_counter += 1;
        let next_rev = self.glyph_rev_counter;
        if let Some(entry) = self.node_glyphs.get_mut(&handle) {
            entry.diff_bounds = Some(glyph_diff_bounds(&entry.words, &entry.runs, glyph_words, runs));
            entry.prev_rev = entry.rev;
            entry.rev = next_rev;
            entry.glyph_count = glyph_count;
            entry.min_x = min_x;
            entry.min_y = min_y;
            entry.max_x = max_x;
            entry.max_y = max_y;
            if entry.runs != runs {
                entry.runs.clear();
                entry.runs.extend_from_slice(runs);
            }
            entry.words.clear();
            entry.words.extend_from_slice(glyph_words);
        } else {
            self.node_glyphs.insert(
                handle,
                NodeGlyphs {
                    rev: next_rev,
                    prev_rev: 0,
                    glyph_count,
                    min_x,
                    min_y,
                    max_x,
                    max_y,
                    diff_bounds: None,
                    runs: runs.to_vec(),
                    words: glyph_words.to_vec(),
                },
            );
        }
        let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
        if (flags & SOA_PAINT_IS_TEXT) == 0 {
            self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags | SOA_PAINT_IS_TEXT);
        }
        self.draw.mark_full_walk();
        true
    }

    /// Attach or replace external custom-draw quads & CustomPass runs on `handle`.
    /// Passing `quad_count == 0 && runs.is_empty()` clears any stored external draw for `handle`.
    #[allow(clippy::too_many_arguments)]
    pub fn set_node_external_draw(
        &mut self,
        handle: u32,
        quad_count: u32,
        min_x: f32,
        min_y: f32,
        max_x: f32,
        max_y: f32,
        runs: &[ExternalDrawRun],
        quad_words: &[u32],
    ) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        if quad_count == 0 && runs.is_empty() {
            if self.node_external_draws.remove(&handle).is_some() {
                self.draw.mark_full_walk();
            }
            let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
            if (flags & SOA_PAINT_HAS_EXTERNAL) != 0 {
                self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags & !SOA_PAINT_HAS_EXTERNAL);
            }
            return true;
        }
        if quad_words.len() != (quad_count as usize).saturating_mul(12) {
            return false;
        }
        let mut run_sum = 0u32;
        for r in runs {
            if r.count == 0 {
                if (r.shader_or_custom & 0x7fff_ffff) == 0 {
                    return false;
                }
            } else {
                run_sum = run_sum.saturating_add(r.count);
            }
        }
        if run_sum != quad_count {
            return false;
        }
        let next_rev = self.external_draw_rev_counter.wrapping_add(1).max(1);
        self.external_draw_rev_counter = next_rev;
        if let Some(entry) = self.node_external_draws.get_mut(&handle) {
            entry.rev = next_rev;
            entry.quad_count = quad_count;
            entry.min_x = min_x;
            entry.min_y = min_y;
            entry.max_x = max_x;
            entry.max_y = max_y;
            entry.runs.clear();
            entry.runs.extend_from_slice(runs);
            entry.words.clear();
            entry.words.extend_from_slice(quad_words);
        } else {
            self.node_external_draws.insert(
                handle,
                NodeExternalDraw {
                    rev: next_rev,
                    quad_count,
                    min_x,
                    min_y,
                    max_x,
                    max_y,
                    runs: runs.to_vec(),
                    words: quad_words.to_vec(),
                },
            );
        }
        let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
        if (flags & SOA_PAINT_HAS_EXTERNAL) == 0 {
            self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags | SOA_PAINT_HAS_EXTERNAL);
        }
        self.draw.mark_full_walk();
        true
    }

    /// Decode and attach sparse cold paint (`CMD_SET_NODE_COLD_PAINT`) directly from command words.
    pub fn set_node_cold_paint_words(&mut self, handle: u32, cold_mask: u32, payload: &[u32]) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        if cold_mask == 0 {
            self.uncullable_cold.remove(&handle);
            if self.node_cold_paint.remove(&handle).is_some() {
                self.draw.mark_full_walk();
            }
            let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
            if (flags & SOA_PAINT_HAS_COLD) != 0 {
                self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags & !SOA_PAINT_HAS_COLD);
                self.draw.mark_full_walk();
            }
            return true;
        }
        let mut pos = 0usize;
        let mut corner_radii = [0.0f32; 4];
        if (cold_mask & COLD_PAINT_CORNER_RADII) != 0 {
            if pos + 4 > payload.len() {
                return false;
            }
            corner_radii = [
                f32::from_bits(payload[pos]),
                f32::from_bits(payload[pos + 1]),
                f32::from_bits(payload[pos + 2]),
                f32::from_bits(payload[pos + 3]),
            ];
            pos += 4;
        }
        let mut shadows = Vec::new();
        if (cold_mask & COLD_PAINT_SHADOWS) != 0 {
            if pos + 1 > payload.len() {
                return false;
            }
            let count = payload[pos] as usize;
            pos += 1;
            let needed = count.saturating_mul(6);
            if pos + needed > payload.len() {
                return false;
            }
            shadows.reserve(count);
            for _ in 0..count {
                shadows.push(NodeShadow {
                    color: payload[pos],
                    blur: f32::from_bits(payload[pos + 1]),
                    spread: f32::from_bits(payload[pos + 2]),
                    offset_x: f32::from_bits(payload[pos + 3]),
                    offset_y: f32::from_bits(payload[pos + 4]),
                    inset: (payload[pos + 5] & 1) != 0,
                });
                pos += 6;
            }
        }
        let ring = if (cold_mask & COLD_PAINT_RING) != 0 {
            if pos + 4 > payload.len() {
                return false;
            }
            let r = NodeRing {
                color: payload[pos],
                offset_color: payload[pos + 1],
                offset_width: f32::from_bits(payload[pos + 2]),
                width: f32::from_bits(payload[pos + 3]),
            };
            pos += 4;
            Some(r)
        } else {
            None
        };
        let gradient = if (cold_mask & COLD_PAINT_GRADIENT) != 0 {
            if pos + 5 > payload.len() {
                return false;
            }
            let g = NodeGradient {
                from: payload[pos],
                to: payload[pos + 1],
                via: payload[pos + 2],
                stops: payload[pos + 3],
                direction: payload[pos + 4],
            };
            pos += 5;
            Some(g)
        } else {
            None
        };
        let side_border = if (cold_mask & COLD_PAINT_SIDE_BORDER) != 0 {
            if pos + 8 > payload.len() {
                return false;
            }
            let sb = NodeSideBorder {
                widths: [
                    f32::from_bits(payload[pos]),
                    f32::from_bits(payload[pos + 1]),
                    f32::from_bits(payload[pos + 2]),
                    f32::from_bits(payload[pos + 3]),
                ],
                colors: [
                    payload[pos + 4],
                    payload[pos + 5],
                    payload[pos + 6],
                    payload[pos + 7],
                ],
            };
            pos += 8;
            Some(sb)
        } else {
            None
        };
        let backdrop = if (cold_mask & COLD_PAINT_BACKDROP) != 0 {
            if pos + 3 > payload.len() {
                return false;
            }
            let b = NodeBackdrop {
                backdrop_id: payload[pos],
                shader_id: payload[pos + 1],
                uniform_offset: payload[pos + 2],
            };
            pos += 3;
            Some(b)
        } else {
            None
        };
        let shader_fill = if (cold_mask & COLD_PAINT_SHADER) != 0 {
            if pos + 2 > payload.len() {
                return false;
            }
            let sf = NodeShaderFill {
                shader_id: payload[pos],
                uniform_offset: payload[pos + 1],
            };
            pos += 2;
            Some(sf)
        } else {
            None
        };
        if pos != payload.len() {
            return false;
        }
        // Skip rev bump and full walk when cold paint payload is bit-for-bit identical (e.g. fill-only edit on shadowed card).
        if let Some(prev) = self.node_cold_paint.get(&handle) {
            if prev.mask == cold_mask
                && prev.corner_radii == corner_radii
                && prev.shadows == shadows
                && prev.ring == ring
                && prev.gradient == gradient
                && prev.side_border == side_border
                && prev.backdrop == backdrop
                && prev.shader_fill == shader_fill
            {
                let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
                if (flags & SOA_PAINT_HAS_COLD) == 0 {
                    self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags | SOA_PAINT_HAS_COLD);
                    self.draw.mark_full_walk();
                }
                return true;
            }
        }
        let rev = self.cold_paint_rev_counter.wrapping_add(1).max(1);
        self.cold_paint_rev_counter = rev;
        if (cold_mask & UNCULLABLE_COLD_MASK) != 0 {
            self.uncullable_cold.insert(handle);
        } else {
            self.uncullable_cold.remove(&handle);
        }
        self.node_cold_paint.insert(
            handle,
            NodeColdPaint {
                rev,
                mask: cold_mask,
                corner_radii,
                shadows,
                ring,
                gradient,
                side_border,
                backdrop,
                shader_fill,
            },
        );
        let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
        if (flags & SOA_PAINT_HAS_COLD) == 0 {
            self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags | SOA_PAINT_HAS_COLD);
        }
        self.draw.mark_full_walk();
        true
    }

    /// Attach or clear presentation metadata (`CMD_SET_NODE_PRESENTATION`).
    pub fn set_node_presentation_words(
        &mut self,
        handle: u32,
        pres_flags: u32,
        z_index: i32,
        payload: &[u32],
    ) -> bool {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return false;
        };
        if pres_flags == 0 && z_index == 0 {
            self.uncullable_pres.remove(&handle);
            if self.node_presentations.remove(&handle).is_some() {
                self.draw.mark_full_walk();
            }
            let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
            if (flags & SOA_PAINT_HAS_PRESENTATION) != 0 {
                self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags & !SOA_PAINT_HAS_PRESENTATION);
                self.draw.mark_full_walk();
            }
            return true;
        }
        let mut pos = 0usize;
        let (scroll_x, scroll_y) = if (pres_flags & PRES_FLAG_SCROLL) != 0 {
            if pos + 2 > payload.len() {
                return false;
            }
            let pair = (f32::from_bits(payload[pos]), f32::from_bits(payload[pos + 1]));
            pos += 2;
            pair
        } else {
            (0.0, 0.0)
        };
        let sticky_offset = if (pres_flags & (PRES_FLAG_STICKY_TOP | PRES_FLAG_STICKY_BOTTOM)) != 0 {
            if pos + 1 > payload.len() {
                return false;
            }
            let off = f32::from_bits(payload[pos]);
            pos += 1;
            off
        } else {
            0.0
        };
        let (tx, ty, sx, sy, rotation, origin_x, origin_y) = if (pres_flags & PRES_FLAG_TRANSFORM) != 0 {
            if pos + 14 > payload.len() {
                return false;
            }
            let read_f64 = |idx: usize| -> f64 {
                f64::from_bits((payload[idx] as u64) | ((payload[idx + 1] as u64) << 32))
            };
            let t = (
                read_f64(pos),
                read_f64(pos + 2),
                read_f64(pos + 4),
                read_f64(pos + 6),
                read_f64(pos + 8),
                read_f64(pos + 10),
                read_f64(pos + 12),
            );
            pos += 14;
            t
        } else {
            (0.0, 0.0, 1.0, 1.0, 0.0, 0.5, 0.5)
        };
        let composition_id = if (pres_flags & PRES_FLAG_COMPOSITION) != 0 {
            if pos + 1 > payload.len() {
                return false;
            }
            let comp_id = payload[pos];
            pos += 1;
            comp_id
        } else {
            0
        };
        if pos != payload.len() {
            return false;
        }
        let mut only_sticky_offset_changed = false;
        let mut only_transform_changed = false;
        if let Some(prev) = self.node_presentations.get(&handle) {
            let same_base = prev.flags == pres_flags
                && prev.z_index == z_index
                && prev.scroll_x.to_bits() == scroll_x.to_bits()
                && prev.scroll_y.to_bits() == scroll_y.to_bits()
                && prev.composition_id == composition_id;
            let same_transform = prev.tx.to_bits() == tx.to_bits()
                && prev.ty.to_bits() == ty.to_bits()
                && prev.sx.to_bits() == sx.to_bits()
                && prev.sy.to_bits() == sy.to_bits()
                && prev.rotation.to_bits() == rotation.to_bits()
                && prev.origin_x.to_bits() == origin_x.to_bits()
                && prev.origin_y.to_bits() == origin_y.to_bits();
            let same_sticky = prev.sticky_offset.to_bits() == sticky_offset.to_bits();
            if same_base && same_transform && same_sticky {
                let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
                if (flags & SOA_PAINT_HAS_PRESENTATION) == 0 {
                    self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags | SOA_PAINT_HAS_PRESENTATION);
                    self.draw.mark_full_walk();
                }
                return true;
            }
            if same_base
                && same_transform
                && (pres_flags & (PRES_FLAG_STICKY_TOP | PRES_FLAG_STICKY_BOTTOM)) != 0
                && (pres_flags & PRES_FLAG_TRANSFORM) == 0
            {
                only_sticky_offset_changed = true;
            } else if same_base
                && same_sticky
                && (pres_flags & PRES_FLAG_TRANSFORM) != 0
                && (pres_flags & (PRES_FLAG_STICKY_TOP | PRES_FLAG_STICKY_BOTTOM)) == 0
                && sx != 0.0
                && sy != 0.0
            {
                only_transform_changed = true;
            }
        }
        let rev = self.cold_paint_rev_counter.wrapping_add(1).max(1);
        self.cold_paint_rev_counter = rev;
        if (pres_flags & UNCULLABLE_PRES_FLAGS) != 0 {
            self.uncullable_pres.insert(handle);
        } else {
            self.uncullable_pres.remove(&handle);
        }
        self.node_presentations.insert(
            handle,
            NodePresentation {
                rev,
                flags: pres_flags,
                z_index,
                scroll_x,
                scroll_y,
                sticky_offset,
                tx,
                ty,
                sx,
                sy,
                rotation,
                origin_x,
                origin_y,
                composition_id,
            },
        );
        let flags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
        if (flags & SOA_PAINT_HAS_PRESENTATION) == 0 {
            self.chunks[cid].set_paint_u32(slot, HP_PAINT_FLAGS, flags | SOA_PAINT_HAS_PRESENTATION);
            self.draw.mark_full_walk();
        } else if only_sticky_offset_changed {
            self.draw.push_dirty_sticky(handle);
        } else if only_transform_changed {
            self.draw.push_dirty_transform(handle);
        } else {
            self.draw.mark_full_walk();
        }
        true
    }

    /// Set active overlay layer stack (`CMD_SET_OVERLAY_ROOTS`) with equality short-circuiting.
    pub fn set_overlay_roots_words(&mut self, count: usize, payload: &[u32]) -> bool {
        if payload.len() != count.saturating_mul(OVERLAY_LAYER_WORDS) {
            return false;
        }
        if count == 0 {
            if !self.overlay_layers.is_empty() {
                self.overlay_layers.clear();
                self.draw.mark_full_walk();
            }
            return true;
        }
        let mut same = self.overlay_layers.len() == count;
        let mut next = if same { Vec::new() } else { Vec::with_capacity(count) };
        for i in 0..count {
            let base = i * OVERLAY_LAYER_WORDS;
            let spec = OverlayLayerSpec {
                backdrop_h: payload[base],
                panel_h: payload[base + 1],
                root_h: payload[base + 2],
                px: f32::from_bits(payload[base + 3]),
                py: f32::from_bits(payload[base + 4]),
                pw: f32::from_bits(payload[base + 5]),
                ph: f32::from_bits(payload[base + 6]),
                flags: payload[base + 7],
                tx: f32::from_bits(payload[base + 8]),
                ty: f32::from_bits(payload[base + 9]),
                tw: f32::from_bits(payload[base + 10]),
                th: f32::from_bits(payload[base + 11]),
            };
            if same {
                if self.overlay_layers[i] != spec {
                    same = false;
                    next.reserve(count);
                    next.extend_from_slice(&self.overlay_layers[..i]);
                    next.push(spec);
                }
            } else {
                next.push(spec);
            }
        }
        if !same {
            self.overlay_layers = next;
            self.draw.mark_full_walk();
        }
        true
    }

    /// O(1) update of scroll offsets on an existing `ScrollView` handle; a change makes the next frame a full walk.
    pub fn set_scroll_offset(&mut self, handle: u32, scroll_x: f32, scroll_y: f32) -> bool {
        if !self.is_alive(handle) {
            return false;
        }
        if let Some(pres) = self.node_presentations.get_mut(&handle) {
            let nx = if scroll_x.is_finite() { scroll_x } else { 0.0 };
            let ny = if scroll_y.is_finite() { scroll_y } else { 0.0 };
            if pres.scroll_x.to_bits() != nx.to_bits() || pres.scroll_y.to_bits() != ny.to_bits() {
                pres.scroll_x = nx;
                pres.scroll_y = ny;
                pres.rev = self.cold_paint_rev_counter.wrapping_add(1).max(1);
                self.cold_paint_rev_counter = pres.rev;
                self.draw.mark_full_walk();
            }
            true
        } else {
            false
        }
    }

    /// O(1) hot update of `stickyOffset` on an existing sticky node handle.
    pub fn set_sticky_offset(&mut self, handle: u32, sticky_offset: f32) -> bool {
        if !self.is_alive(handle) {
            return false;
        }
        if let Some(pres) = self.node_presentations.get_mut(&handle) {
            let ns = if sticky_offset.is_finite() { sticky_offset } else { 0.0 };
            if pres.sticky_offset.to_bits() != ns.to_bits() {
                pres.sticky_offset = ns;
                pres.rev = self.cold_paint_rev_counter.wrapping_add(1).max(1);
                self.cold_paint_rev_counter = pres.rev;
                if (pres.flags & (PRES_FLAG_STICKY_TOP | PRES_FLAG_STICKY_BOTTOM)) != 0
                    && (pres.flags & PRES_FLAG_TRANSFORM) == 0
                {
                    self.draw.push_dirty_sticky(handle);
                } else {
                    self.draw.mark_full_walk();
                }
            }
            true
        } else {
            false
        }
    }

    /// Execute a self-framing `CommandRing` (`Uint32Array`) linearly.
    /// Unknown opcodes and stale generational handles are skipped; a truncated tail or an invalid
    /// extended length ends the batch. Neither panics or corrupts previously committed commands
    /// (Invariant S8-0.2).
    pub fn commit_commands(&mut self, words: &[u32]) -> CommandCommitStats {
        let mut stats = CommandCommitStats::default();
        let mut i = 0usize;
        let len = words.len();
        while i < len {
            let hdr = words[i];
            let op = hdr & 0xff;
            let raw_len = ((hdr >> 8) & 0xff) as usize;
            let cmd_len = if raw_len == 0 {
                // Extended variable-length self-framing command: words[i + 1] holds total word count.
                if i + 2 > len {
                    stats.skipped += 1;
                    break;
                }
                let ext = words[i + 1] as usize;
                if ext < 2 {
                    stats.skipped += 1;
                    break;
                }
                ext
            } else {
                raw_len
            };
            if i + cmd_len > len {
                stats.skipped += 1;
                break;
            }
            let ok = match op {
                CMD_FREE_NODE if cmd_len == 2 => self.free_node(words[i + 1]),
                CMD_FREE_SUBTREE if cmd_len == 2 => self.free_subtree(words[i + 1]) > 0,
                CMD_APPEND_CHILD if cmd_len == 3 => self.append_child(words[i + 1], words[i + 2]),
                CMD_INSERT_BEFORE if cmd_len == 4 => {
                    self.insert_before(words[i + 1], words[i + 2], words[i + 3])
                }
                CMD_REMOVE_CHILD if cmd_len == 3 => self.remove_child(words[i + 1], words[i + 2]),
                CMD_MARK_DIRTY if cmd_len == 3 => {
                    let handle = words[i + 1];
                    if self.is_alive(handle) {
                        self.mark_dirty(handle, words[i + 2]);
                        true
                    } else {
                        false
                    }
                }
                CMD_SET_ISLAND_METRICS if cmd_len == 7 => self.set_island_metrics(
                    words[i + 1],
                    f32::from_bits(words[i + 2]),
                    f32::from_bits(words[i + 3]),
                    f32::from_bits(words[i + 4]),
                    f32::from_bits(words[i + 5]),
                    f32::from_bits(words[i + 6]),
                ),
                CMD_SET_ISLAND_METRICS if cmd_len == 6 => {
                    let ideal = f32::from_bits(words[i + 2]);
                    self.set_island_metrics(
                        words[i + 1],
                        ideal,
                        f32::from_bits(words[i + 3]),
                        f32::from_bits(words[i + 4]),
                        ideal,
                        f32::from_bits(words[i + 5]),
                    )
                }
                CMD_INVALIDATE_ISLAND_METRICS if cmd_len == 2 => {
                    self.invalidate_island_metrics(words[i + 1])
                }
                CMD_CLEAR_CHILDREN if cmd_len == 2 => self.clear_children(words[i + 1]),
                CMD_SET_GRID_SPEC if raw_len == 0 && cmd_len >= 5 => {
                    let handle = words[i + 2];
                    let col_count = words[i + 3] as usize;
                    let row_count = words[i + 4] as usize;
                    let expected = 5usize.saturating_add((col_count.saturating_add(row_count)).saturating_mul(2));
                    if expected == cmd_len {
                        let mut cols = Vec::with_capacity(col_count);
                        let mut pos = i + 5;
                        for _ in 0..col_count {
                            cols.push(decode_grid_track(words[pos], words[pos + 1]));
                            pos += 2;
                        }
                        let mut rows = Vec::with_capacity(row_count);
                        for _ in 0..row_count {
                            rows.push(decode_grid_track(words[pos], words[pos + 1]));
                            pos += 2;
                        }
                        self.set_grid_spec(handle, cols, rows)
                    } else {
                        false
                    }
                }
                CMD_SET_GRID_CELL_SPAN if cmd_len == 3 => {
                    let packed = words[i + 2];
                    let col_span = (packed & 0xffff) as u16;
                    let row_span = ((packed >> 16) & 0xffff) as u16;
                    self.set_grid_cell_span(words[i + 1], col_span, row_span)
                }
                CMD_SET_HEIGHT_FACTOR if cmd_len == 3 => {
                    self.set_height_factor(words[i + 1], f32::from_bits(words[i + 2]))
                }
                CMD_SET_FLEX_BASIS if cmd_len == 4 => {
                    self.set_flex_basis(words[i + 1], f32::from_bits(words[i + 2]), words[i + 3] != 0)
                }
                CMD_SET_NODE_GLYPHS if raw_len == 0 && cmd_len >= 9 => {
                    let handle = words[i + 2];
                    let glyph_count = words[i + 3];
                    let run_count = words[i + 4] as usize;
                    let min_x = f32::from_bits(words[i + 5]);
                    let min_y = f32::from_bits(words[i + 6]);
                    let max_x = f32::from_bits(words[i + 7]);
                    let max_y = f32::from_bits(words[i + 8]);
                    let run_words = run_count.saturating_mul(2);
                    let glyph_word_len = (glyph_count as usize).saturating_mul(12);
                    let expected = 9usize.saturating_add(run_words).saturating_add(glyph_word_len);
                    if expected == cmd_len {
                        let mut pos = i + 9;
                        let glyph_slice = &words[pos + run_words..pos + run_words + glyph_word_len];
                        if run_count <= 8 {
                            let mut stack_runs = [(0u32, 0u32); 8];
                            for r in 0..run_count {
                                stack_runs[r] = (words[pos], words[pos + 1]);
                                pos += 2;
                            }
                            self.set_node_glyphs(
                                handle,
                                glyph_count,
                                min_x,
                                min_y,
                                max_x,
                                max_y,
                                &stack_runs[..run_count],
                                glyph_slice,
                            )
                        } else {
                            let mut runs = Vec::with_capacity(run_count);
                            for _ in 0..run_count {
                                runs.push((words[pos], words[pos + 1]));
                                pos += 2;
                            }
                            self.set_node_glyphs(
                                handle,
                                glyph_count,
                                min_x,
                                min_y,
                                max_x,
                                max_y,
                                &runs,
                                glyph_slice,
                            )
                        }
                    } else {
                        false
                    }
                }
                CMD_SET_NODE_COLD_PAINT if raw_len == 0 && cmd_len >= 4 => {
                    self.set_node_cold_paint_words(words[i + 2], words[i + 3], &words[i + 4..i + cmd_len])
                }
                CMD_SET_NODE_PRESENTATION if raw_len == 0 && cmd_len >= 5 => {
                    self.set_node_presentation_words(
                        words[i + 2],
                        words[i + 3],
                        words[i + 4] as i32,
                        &words[i + 5..i + cmd_len],
                    )
                }
                CMD_SET_SCROLL_OFFSET if cmd_len == 4 => {
                    self.set_scroll_offset(words[i + 1], f32::from_bits(words[i + 2]), f32::from_bits(words[i + 3]))
                }
                CMD_SET_STICKY_OFFSET if cmd_len == 3 => {
                    self.set_sticky_offset(words[i + 1], f32::from_bits(words[i + 2]))
                }
                CMD_SET_OVERLAY_ROOTS if raw_len == 0 && cmd_len >= 3 => {
                    let count = words[i + 2] as usize;
                    self.set_overlay_roots_words(count, &words[i + 3..i + cmd_len])
                }
                CMD_SET_NODE_EXTERNAL_DRAW if raw_len == 0 && cmd_len >= 9 => {
                    let handle = words[i + 2];
                    let quad_count = words[i + 3];
                    let run_count = words[i + 4] as usize;
                    let min_x = f32::from_bits(words[i + 5]);
                    let min_y = f32::from_bits(words[i + 6]);
                    let max_x = f32::from_bits(words[i + 7]);
                    let max_y = f32::from_bits(words[i + 8]);
                    let run_words = run_count.saturating_mul(3);
                    let quad_word_len = (quad_count as usize).saturating_mul(12);
                    let expected = 9usize.saturating_add(run_words).saturating_add(quad_word_len);
                    if expected == cmd_len {
                        let mut pos = i + 9;
                        let quad_slice = &words[pos + run_words..pos + run_words + quad_word_len];
                        if run_count <= 8 {
                            let mut stack_runs = [ExternalDrawRun { count: 0, tex_id: 0, shader_or_custom: 0 }; 8];
                            for r in 0..run_count {
                                stack_runs[r] = ExternalDrawRun {
                                    count: words[pos],
                                    tex_id: words[pos + 1],
                                    shader_or_custom: words[pos + 2],
                                };
                                pos += 3;
                            }
                            self.set_node_external_draw(
                                handle,
                                quad_count,
                                min_x,
                                min_y,
                                max_x,
                                max_y,
                                &stack_runs[..run_count],
                                quad_slice,
                            )
                        } else {
                            let mut runs = Vec::with_capacity(run_count);
                            for _ in 0..run_count {
                                runs.push(ExternalDrawRun {
                                    count: words[pos],
                                    tex_id: words[pos + 1],
                                    shader_or_custom: words[pos + 2],
                                });
                                pos += 3;
                            }
                            self.set_node_external_draw(
                                handle,
                                quad_count,
                                min_x,
                                min_y,
                                max_x,
                                max_y,
                                &runs,
                                quad_slice,
                            )
                        }
                    } else {
                        false
                    }
                }
                _ => false,
            };
            if ok {
                stats.executed += 1;
            } else {
                stats.skipped += 1;
            }
            i += cmd_len;
        }
        stats
    }

    /// Atomically commit a `CommandRing` batch and execute one zero-callback `tick_frame`
    /// in a single FFI/WASM call.
    pub fn commit_and_tick(
        &mut self,
        cmd_words: &[u32],
        root: u32,
        viewport_w: f32,
        viewport_h: f32,
        force_layout: bool,
    ) -> TickSummary {
        let cmd_stats = self.commit_commands(cmd_words);
        let mut summary = self.tick_frame(root, viewport_w, viewport_h, force_layout);
        summary.commands_executed = cmd_stats.executed;
        summary.commands_skipped = cmd_stats.skipped;
        summary
    }
}

#[cfg(test)]
mod glyph_tests {
    use super::{glyph_diff_bounds, SoASceneCore, SOA_KIND_RECT};

    #[test]
    fn damage_matches_expanded_visual_records_across_run_boundaries() {
        // A record occupies [2*i, 2*i+1). Independently vary each texture bit,
        // length, placement index, ink position and shader word.
        for n in 0..=4 {
            for m in 0..=4 {
                for bits in 0..(1 << (n + m)) {
                    let texture = |i: usize| ((bits >> i) & 1) as u32;
                    let glyphs = |count, placement: u32| {
                        let mut words = vec![0; count * 12];
                        for (i, g) in words.chunks_exact_mut(12).enumerate() {
                            g[0] = (2.0 * i as f32).to_bits();
                            g[2] = 1f32.to_bits();
                            g[3] = 1f32.to_bits();
                            g[10] = placement;
                        }
                        words
                    };
                    let old = glyphs(n, 11);
                    let mut new = glyphs(m, 12);
                    let old_runs: Vec<_> = (0..n).map(|i| (texture(i), 1)).collect();
                    let mut new_runs = vec![(97, 0)];
                    for i in 0..m {
                        let tex = texture(n + i);
                        let last = new_runs.last_mut().unwrap();
                        if last.0 == tex {
                            last.1 += 1;
                        } else {
                            new_runs.push((tex, 1));
                        }
                    }
                    for edit in 0..=m {
                        if edit < m {
                            new[edit * 12 + 11] = 1;
                            new[edit * 12 + 1] = 3f32.to_bits();
                        }
                        let mut changed = (0..n.max(m)).filter(|&i| {
                            i >= n || i >= m || (i == edit && edit < m) || texture(i) != texture(n + i)
                        });
                        let expected = match changed.next() {
                            None => [0.0; 4],
                            Some(lo) => {
                                let hi = changed.last().unwrap_or(lo);
                                let y0 = if lo == hi && lo == edit && edit >= n { 3.0 } else { 0.0 };
                                [2.0 * lo as f32, y0, 2.0 * hi as f32 + 1.0, if edit < m { 4.0 } else { 1.0 }]
                            }
                        };
                        assert_eq!(glyph_diff_bounds(&old, &old_runs, &new, &new_runs), expected);
                        if edit < m {
                            new[edit * 12 + 11] = 0;
                            new[edit * 12 + 1] = 0;
                        }
                    }
                    assert_eq!(glyph_diff_bounds(&old, &old_runs, &old, &old_runs), [0.0; 4]);
                }
            }
        }
    }

    #[test]
    fn equal_updates_are_idempotent_and_serial_reuse_rebases_live_commands() {
        let mut scene = SoASceneCore::new();
        let a = scene.alloc_node(SOA_KIND_RECT);
        let b = scene.alloc_node(SOA_KIND_RECT);
        let set = |s: &mut SoASceneCore, h, w, page, tint| {
            let mut record = [0; 12];
            record[9] = tint;
            assert!(s.set_node_glyphs(h, 1, 0., 0., w, 8., &[(page, 1)], &record));
            s.node_glyphs.get(&h).unwrap().rev
        };
        assert_eq!(set(&mut scene, a, 8., 10, 0), 1);
        assert_eq!(set(&mut scene, b, 8., 10, 0), 2);
        assert_eq!(set(&mut scene, b, 8., 10, 0), 2);
        scene.glyph_rev_counter = u32::MAX;
        set(&mut scene, a, 8., 11, 0);
        assert_eq!(scene.node_glyphs.get(&b).unwrap().rev, 1);
        assert_eq!(set(&mut scene, b, 8., 10, 1), 3);
        assert_eq!(set(&mut scene, b, 9., 10, 1), 4);
        assert_eq!(set(&mut scene, b, 9., 11, 1), 5);
        assert_eq!(set(&mut scene, b, 9., 11, 1), 5);
        assert_eq!(scene.node_glyphs.get(&b).unwrap().prev_rev, 4);
    }
}
