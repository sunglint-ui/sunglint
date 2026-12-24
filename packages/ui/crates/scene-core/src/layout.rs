//! Pure-Rust zero-callback two-pass layout engine operating directly on the
//! canonical 48 KiB/chunk SoA memory layout (`Block A` topology, `Block B` hot layout,
//! writing `Block C` hot geometry + compact output events in `EventRingBacking`).
//!
//! Covers all built-in Sunglint layout containers:
//! `Col`, `Row` (including `wrap: true`), `Layers` (including `matchParent`/`overlay`/`alignSelf`/`justifySelf`),
//! `ScrollView`, `Grid` / `GridCell` (2D `fixed`/`fr`/`auto` tracks + spans), `Rect`, `Spacer`,
//! `layoutRole="seam"`, `justify="around"|"evenly"`, `transition.resizes` height factors, and
//! zero-callback Opaque Islands (`LAYOUT_FLAG_ISLAND`).

use crate::abi::*;
use crate::grid::{
    layout_tracks, place_grid_items_into, size_tracks, span_extent, GridItem, GridMeasuredPlan, GridTrack, TrackNeed, TrackSizing,
};
use crate::store::{SoAChunk, SoASceneCore, TickSummary, WrapLine};

mod stack;
pub(crate) use stack::StackPlan;
use stack::{StackBox, StackInputs};

const LAYOUT_MEMO_DIRTY_MASK: u32 =
    SOA_DIRTY_LAYOUT | SOA_DIRTY_TEXT | SOA_DIRTY_TOPOLOGY | SOA_DIRTY_SUBTREE_LAYOUT | SOA_DIRTY_SUBTREE_TOPOLOGY;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum Axis {
    #[default]
    None = 0,
    Width = 1,
    Height = 2,
}

/// Block C and the grid/wrap plan belong to one completed measurement.
/// Adjusted is a valid placement, but it overwrote an input to its own plan.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Phase {
    #[default]
    Empty,
    Measured,
    Placed,
    Adjusted,
}

const HAS_IDEAL: u8 = 1;
const WIDE_STACK: u8 = 2;

/// Intrinsic width and stack size are independent of the last placement.
/// The group ordinal is meaningful only under a live plan for this parent.
#[derive(Clone, Copy, Debug, Default)]
pub struct LayoutNodeMemo {
    phase: Phase,
    axis: Axis,
    flags: u8,
    pub(crate) group: u8,
    ideal: f32,
    proposal: [u32; 2],
    at: [u32; 3],
}

impl LayoutNodeMemo {
    #[inline]
    pub fn invalidate(&mut self) {
        self.phase = Phase::Empty;
        self.flags &= !HAS_IDEAL;
    }

    /// An edit to the owner itself also retires its child partition.
    /// Keep the group assigned by its own parent until that parent repartitions.
    #[inline]
    pub(crate) fn retire(&mut self) -> bool {
        let wide = self.wide();
        self.phase = Phase::Empty;
        self.flags = 0;
        wide
    }

    #[inline]
    pub fn any_valid(&self) -> bool {
        self.flags & HAS_IDEAL != 0 || self.phase != Phase::Empty
    }

    #[inline]
    pub(crate) fn wide(&self) -> bool {
        self.flags & WIDE_STACK != 0
    }

    #[inline]
    fn placed(&mut self, at: [u32; 3], adjusted: bool) {
        if self.phase != Phase::Empty {
            self.phase = if adjusted { Phase::Adjusted } else { Phase::Placed };
            self.at = at;
        }
    }
}

#[inline]
fn clamp_limits(value: f32, min_v: f32, max_v: f32) -> f32 {
    let mut v = value;
    let eff_min = if min_v.is_finite() { min_v.max(0.0) } else { 0.0 };
    if max_v.is_finite() {
        let eff_max = max_v.max(eff_min);
        if v > eff_max {
            v = eff_max;
        }
    }
    if v < eff_min {
        v = eff_min;
    }
    v.max(0.0)
}

#[inline]
fn clean_dim(v: f32) -> f32 {
    if v.is_finite() && v > 0.0 { v } else { 0.0 }
}

/// Prevent `f32` ULP rounding from pushing a non-overflowing child past its parent edge
/// (which would falsely trip the exact implicit-clip comparison in `draw/walk.rs`).
#[inline]
fn clamp_f32_edge(origin: f32, extent: f32, limit: f32) -> f32 {
    let mut e = extent;
    if origin + e > limit && e > 0.0 {
        e = (limit - origin).max(0.0);
        if origin + e > limit && e > 0.0 {
            e = f32::from_bits(e.to_bits() - 1);
        }
    }
    e
}

#[inline]
fn aligned(align: u32, available: f32, actual: f32) -> f32 {
    match align {
        LAYOUT_ALIGN_CENTER => (available - actual) * 0.5,
        LAYOUT_ALIGN_END => available - actual,
        _ => 0.0,
    }
}

#[inline]
fn justify_offsets(justify: u32, available: f64, used: f64, count: usize) -> (f64, f64) {
    let remaining = available - used;
    if justify == LAYOUT_JUSTIFY_START || remaining <= 0.0 || count == 0 {
        return (0.0, 0.0);
    }
    match justify {
        LAYOUT_JUSTIFY_CENTER => (remaining * 0.5, 0.0),
        LAYOUT_JUSTIFY_END => (remaining, 0.0),
        LAYOUT_JUSTIFY_BETWEEN => {
            if count > 1 {
                (0.0, remaining / ((count - 1) as f64))
            } else {
                (0.0, 0.0)
            }
        }
        LAYOUT_JUSTIFY_AROUND => (remaining / ((count * 2) as f64), remaining / (count as f64)),
        LAYOUT_JUSTIFY_EVENLY => {
            let step = remaining / ((count + 1) as f64);
            (step, step)
        }
        _ => (0.0, 0.0),
    }
}

#[inline]
fn resolve_child_align(parent_align: u32, child_flags: u32) -> u32 {
    let self_raw = (child_flags & LAYOUT_ALIGN_SELF_MASK) >> LAYOUT_ALIGN_SELF_SHIFT;
    if self_raw > 0 { self_raw - 1 } else { parent_align }
}

#[inline]
fn resolve_child_justify(parent_justify: u32, child_flags: u32) -> u32 {
    let self_raw = (child_flags & LAYOUT_JUSTIFY_SELF_MASK) >> LAYOUT_JUSTIFY_SELF_SHIFT;
    if self_raw > 0 { self_raw - 1 } else { parent_justify }
}

#[inline]
fn child_sizing(flags: u32) -> u32 {
    (flags & LAYOUT_SIZING_MASK) >> LAYOUT_SIZING_SHIFT
}

#[inline]
fn is_seam(flags: u32) -> bool {
    (flags & LAYOUT_FLAG_SEAM) != 0
}

/// Text is always measured by the host's typesetting authority, flagged or not.
#[inline]
fn is_island(kind: u32, flags: u32) -> bool {
    (flags & LAYOUT_FLAG_ISLAND) != 0 || matches!(kind, SOA_KIND_TEXT | SOA_KIND_PARAGRAPH)
}

#[inline]
pub(crate) fn has_basis(flags: u32) -> bool {
    (flags & (LAYOUT_FLAG_BASIS_ZERO | LAYOUT_FLAG_HAS_BASIS)) != 0
}

/// A cursor owns only the next handle. During layout the ordered forest is
/// immutable, even across recursive calls that rewrite geometry or grow scratch.
#[derive(Clone, Copy)]
struct Flow(u32);

impl Flow {
    fn iter(mut self, scene: &SoASceneCore) -> impl Iterator<Item = u32> + '_ {
        std::iter::from_fn(move || self.next(scene))
    }

    #[inline]
    fn next(&mut self, scene: &SoASceneCore) -> Option<u32> {
        self.before(scene, NULL_HANDLE)
    }

    #[inline]
    fn advance(&mut self, scene: &SoASceneCore) -> (u32, u32) {
        let h = self.0;
        let (chunk, slot) = scene.node(h);
        let topo = chunk.topo();
        let base = slot * SOA_TOPO_STRIDE;
        self.0 = topo[base + TOPO_NEXT_SIBLING];
        (h, topo[base + TOPO_KIND_FLAGS])
    }

    #[inline]
    fn before(&mut self, scene: &SoASceneCore, stop: u32) -> Option<u32> {
        while self.0 != stop && self.0 != NULL_HANDLE {
            let (h, flags) = self.advance(scene);
            if flags & (SOA_FLAG_IN_FLOW | SOA_FLAG_POP_LAYOUT) == SOA_FLAG_IN_FLOW {
                return Some(h);
            }
        }
        None
    }
}

/// Prefix weight gives each non-seam item its share of the gap after the
/// first unit of height. Preserve the single multiply for ordinary stacks.
#[derive(Clone, Copy, Default, PartialEq)]
struct Gaps {
    count: usize,
    weight: f32,
    sum: f32,
    custom: bool,
}

impl Gaps {
    #[inline]
    fn push(&mut self, gap: f32, flags: u32, factor: f32) -> f32 {
        if is_seam(flags) {
            self.custom = true;
            return 0.0;
        }
        self.count += 1;
        self.custom |= flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR != 0;
        let prev = (self.weight - 1.0).max(0.0);
        self.weight += factor;
        let delta = gap * ((self.weight - 1.0).max(0.0) - prev);
        self.sum += delta;
        delta
    }

    fn total(&self, gap: f32) -> f32 {
        if self.custom { self.sum } else { gap * self.count.saturating_sub(1) as f32 }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct FlexItem {
    child: u32,
    base: f32,
    hypothetical: f32,
    size: f32,
    weight: f32,
    gap: f32,
    frozen: bool,
}

impl FlexItem {
    fn new(child: u32, base: f32, hypothetical: f32, gap: f32) -> Self {
        Self { child, base, hypothetical, size: hypothetical, weight: 0.0, gap, frozen: false }
    }
}

#[inline]
fn flex_weight(c: &SoAChunk, slot: usize, flags: u32, extent: usize, base: f32, growing: bool) -> f32 {
    if is_seam(flags)
        || (!has_basis(flags) && c.layout_f32(slot, extent).is_finite())
        || child_sizing(flags) == LAYOUT_SIZING_MATCH_PARENT
        || (extent == HL_HEIGHT && flags & (LAYOUT_FLAG_HAS_RESIZE_FACTOR | LAYOUT_FLAG_FIXED_HEIGHT) != 0)
    {
        0.0
    } else if growing {
        clean_dim(c.layout_f32(slot, HL_FLEX_GROW))
    } else if c.topo()[slot * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] & 0xff == SOA_KIND_SPACER {
        0.0
    } else {
        let shrink = c.layout_f32(slot, HL_FLEX_SHRINK);
        base * if shrink.is_finite() { clean_dim(shrink) } else { 1.0 }
    }
}

impl SoASceneCore {
    /// The root was resolved at the entry point. Flow edges always lead to
    /// live nodes until control returns to the host.
    #[inline]
    fn node(&self, h: u32) -> (&SoAChunk, usize) {
        debug_assert!(self.is_alive(h));
        (&self.chunks[handle_chunk(h)], handle_slot(h))
    }

    #[inline]
    fn flow(&self, h: u32) -> Flow {
        let (chunk, slot) = self.node(h);
        Flow(chunk.topo()[slot * SOA_TOPO_STRIDE + TOPO_FIRST_CHILD])
    }

    /// Distribute a line's main-axis space using CSS Flexbox §9.7 water-filling.
    /// Direction (`growing`) is decided from hypothetical (limit-clamped) bases,
    /// inflexible and pre-violating items freeze up front, and each retry freezes
    /// only the sign-matching violators (`total_violation > 0` => min, `< 0` => max),
    /// strictly decreasing the unfrozen count on every pass (bounded rank `<= N`).
    fn distribute(&mut self, start: usize, axis: Axis, available: f64) {
        let items = &mut self.flex[start..];
        if items.is_empty() {
            return;
        }
        let hyp_sum: f64 = items.iter().map(|item| item.hypothetical as f64).sum();
        let hyp_remaining = available - hyp_sum;
        if hyp_remaining == 0.0 {
            return;
        }
        let growing = hyp_remaining > 0.0;
        let horizontal = axis == Axis::Width;
        let (extent, min, max) = if horizontal {
            (HL_WIDTH, HL_MIN_W, HL_MAX_W)
        } else {
            (HL_HEIGHT, HL_MIN_H, HL_MAX_H)
        };
        let mut limited = false;
        let mut total = 0.0f64;
        for item in items.iter_mut() {
            let c = &self.chunks[handle_chunk(item.child)];
            let slot = handle_slot(item.child);
            let flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
            limited |= c.layout_f32(slot, min).is_finite()
                || c.layout_f32(slot, max).is_finite()
                || item.base != item.hypothetical;
            let w = flex_weight(c, slot, flags, extent, item.base, growing);
            let pre_frozen = w == 0.0
                || (growing && item.base > item.hypothetical)
                || (!growing && item.base < item.hypothetical);
            if pre_frozen {
                item.frozen = true;
                item.weight = 0.0;
                item.size = item.hypothetical;
            } else {
                item.frozen = false;
                item.weight = w;
                item.size = item.base;
                total += w as f64;
            }
        }
        if total <= 0.0 {
            return;
        }
        // Unconstrained row growth uses direct double-precision arithmetic.
        if horizontal && growing && !limited {
            for item in items {
                if !item.frozen {
                    item.size = (item.base as f64 + hyp_remaining * (item.weight as f64 / total)).max(0.0) as f32;
                }
            }
            return;
        }
        loop {
            let mut used = 0.0f64;
            let mut total_weight = 0.0f64;
            for item in items.iter() {
                if item.frozen {
                    used += item.size as f64;
                } else {
                    used += item.base as f64;
                    total_weight += item.weight as f64;
                }
            }
            if total_weight <= 0.0 {
                break;
            }
            let free_space = available - used;
            let mut total_violation = 0.0f64;
            let mut any_violated = false;
            for item in items.iter_mut() {
                if item.frozen {
                    continue;
                }
                let proposed = (item.base as f64 + free_space * (item.weight as f64 / total_weight)) as f32;
                let c = &self.chunks[handle_chunk(item.child)];
                let slot = handle_slot(item.child);
                let clamped = clamp_limits(proposed, c.layout_f32(slot, min), c.layout_f32(slot, max));
                item.size = clamped;
                if clamped != proposed {
                    any_violated = true;
                    total_violation += clamped as f64 - proposed as f64;
                }
            }
            if !any_violated || total_violation == 0.0 {
                break;
            }
            let freeze_min = total_violation > 0.0;
            let mut froze_any = false;
            for item in items.iter_mut() {
                if item.frozen {
                    continue;
                }
                let proposed = (item.base as f64 + free_space * (item.weight as f64 / total_weight)) as f32;
                if (freeze_min && item.size > proposed) || (!freeze_min && item.size < proposed) {
                    item.frozen = true;
                    item.weight = 0.0;
                    froze_any = true;
                }
            }
            if !froze_any {
                break;
            }
        }
    }

    /// Execute one pure-compute unidirectional `Commit-before-Tick` frame pass.
    ///
    /// Never invokes any JS callback. Computes layout for `root` within `(viewport_w, viewport_h)`,
    /// writes Block C (`bounds`, `measured`, `content`, `naturalH`, `paintH`), records any
    /// `EVENT_BOUNDS_CHANGED` or `EVENT_NEED_ISLAND_MEASURE` entries in `EventRingBacking`, and clears
    /// the `LAYOUT_MEMO_DIRTY_MASK` bits of the placed nodes once no island measure is pending.
    pub fn tick_frame(&mut self, root: u32, viewport_w: f32, viewport_h: f32, force_layout: bool) -> TickSummary {
        self.clear_events();
        self.tick_revision = self.tick_revision.wrapping_add(1);
        let mut summary = TickSummary {
            events_generation: self.events_generation,
            live_node_count: self.node_count() as u32,
            ..TickSummary::default()
        };

        let Some((rc, rs)) = self.resolve_live(root) else {
            return summary;
        };
        self.last_tick_root = root;

        let root_dirty = self.chunks[rc].topo()[rs * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK];
        let needs_layout = force_layout || root_dirty & LAYOUT_MEMO_DIRTY_MASK != 0;
        if needs_layout {
            let vw = clean_dim(viewport_w);
            let vh = clean_dim(viewport_h);
            let measured_h = self.measure_node(root, vw, Axis::None, f32::NAN, &mut summary);
            let root_h = if vh > 0.0 { vh } else { measured_h };
            // No callbacks, frees or slot reuse during a tick. Commit exactly
            // this root's placed dirty nodes, and only after all measures resolve.
            let mut placed = std::mem::take(&mut self.placed_dirty);
            let root_w = self.chunks[rc].geo_f32(rs, HG_MEASURED_W);
            self.place_node(root, [0.0, 0.0, root_w, root_h], &mut summary, Some(&mut placed));
            if summary.need_text_measures == 0 {
                for &handle in &placed {
                    let offset = handle_slot(handle) * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK;
                    self.chunks[handle_chunk(handle)].topo_mut()[offset] &= !LAYOUT_MEMO_DIRTY_MASK;
                    if self.chunks[handle_chunk(handle)].layout_memo[handle_slot(handle)].wide()
                        && let Some(plan) = self.stacks.get_mut(&handle)
                    {
                        plan.acknowledge();
                    } else if let Some(plan) = self.grid_plans.get_mut(&handle) {
                        plan.acknowledge();
                    }
                }
            }
            placed.clear();
            self.placed_dirty = placed;
        }

        summary.event_words = self.events_len as u32;
        summary.events_generation = self.events_generation;
        summary.live_node_count = self.node_count() as u32;
        summary
    }

    /// Execute a single isolated subtree layout step (`idealWidth`, `measure`, or `place`)
    /// after atomically committing `cmd_words`. Used by opaque container islands (`<Layout>`, `LazyList`)
    /// to delegate built-in child subtrees (`Col`/`Row`/`Grid`/`Layers`/`ScrollView`) back to Rust
    /// without clearing global outer-tree dirty channels.
    pub fn layout_subtree(
        &mut self,
        cmd_words: &[u32],
        root: u32,
        params: &[f32],
        out: &mut [f32; SUBTREE_OUT_WORDS],
    ) -> TickSummary {
        let cmd_stats = if cmd_words.is_empty() {
            crate::store::CommandCommitStats::default()
        } else {
            self.commit_commands(cmd_words)
        };
        self.clear_events();
        self.tick_revision = self.tick_revision.wrapping_add(1);
        *out = [0.0; SUBTREE_OUT_WORDS];

        let mut summary = TickSummary {
            events_generation: self.events_generation,
            live_node_count: self.node_count() as u32,
            commands_executed: cmd_stats.executed,
            commands_skipped: cmd_stats.skipped,
            ..TickSummary::default()
        };

        let Some((rc, rs)) = self.resolve_live(root) else {
            return summary;
        };

        let mode_f = params.get(ST_MODE).copied().unwrap_or(0.0);
        let mode = if mode_f.is_finite() && mode_f >= 0.0 { mode_f as u32 } else { SUBTREE_MODE_IDEAL_WIDTH };
        let axis_f = params.get(ST_AXIS).copied().unwrap_or(0.0);
        let axis = match if axis_f.is_finite() && axis_f >= 0.0 { axis_f as u32 } else { SUBTREE_AXIS_NONE } {
            SUBTREE_AXIS_WIDTH => Axis::Width,
            SUBTREE_AXIS_HEIGHT => Axis::Height,
            _ => Axis::None,
        };
        let p0 = params.get(ST_P0).copied().unwrap_or(f32::NAN);
        let p1 = params.get(ST_P1).copied().unwrap_or(f32::NAN);
        let p2 = params.get(ST_P2).copied().unwrap_or(f32::NAN);

        match mode {
            SUBTREE_MODE_IDEAL_WIDTH => {
                let mut preferred = if p0.is_finite() {
                    let min_w = self.chunks[rc].layout_f32(rs, HL_MIN_W);
                    let max_w = self.chunks[rc].layout_f32(rs, HL_MAX_W);
                    clamp_limits(p0, min_w, max_w)
                } else {
                    self.ideal_width(root, axis)
                };
                if p1.is_finite() {
                    preferred = preferred.min(p1);
                }
                out[ST_OUT_PRIMARY] = preferred;
            }
            SUBTREE_MODE_MEASURE => {
                let width = clean_dim(p0);
                let measured_h = self.measure_node(root, width, axis, p1, &mut summary);
                if let Some((c2, s2)) = self.resolve_live(root) {
                    let chunk = &self.chunks[c2];
                    out[ST_OUT_PRIMARY] = measured_h;
                    out[ST_OUT_SECONDARY] = chunk.geo_f32(s2, HG_MEASURED_W);
                    out[ST_OUT_NATURAL_H] = chunk.geo_f32(s2, HG_NATURAL_H);
                    out[ST_OUT_PAINT_H] = chunk.geo_f32(s2, HG_PAINT_H);
                }
            }
            SUBTREE_MODE_PLACE => {
                let x = if p0.is_finite() { p0 } else { 0.0 };
                let y = if p1.is_finite() { p1 } else { 0.0 };
                let h = clean_dim(p2);
                let w = self.chunks[rc].geo_f32(rs, HG_MEASURED_W);
                self.place_node(root, [x, y, w, h], &mut summary, None);
                if let Some((c2, s2)) = self.resolve_live(root) {
                    let chunk = &self.chunks[c2];
                    out[ST_OUT_PRIMARY] = chunk.geo_f32(s2, HG_BOUNDS_W);
                    out[ST_OUT_SECONDARY] = chunk.geo_f32(s2, HG_BOUNDS_H);
                    out[ST_OUT_NATURAL_H] = chunk.geo_f32(s2, HG_NATURAL_H);
                    out[ST_OUT_PAINT_H] = chunk.geo_f32(s2, HG_PAINT_H);
                }
            }
            _ => {}
        }

        if summary.changed_bounds > 0 {
            self.draw.mark_full_walk();
        }
        summary.event_words = self.events_len as u32;
        summary.events_generation = self.events_generation;
        summary.live_node_count = self.node_count() as u32;
        summary
    }

    #[inline]
    fn height_factor_of(&self, handle: u32, layout_flags: u32) -> f32 {
        if (layout_flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR) != 0 {
            self.height_factors.get(&handle).copied().unwrap_or(1.0)
        } else {
            1.0
        }
    }

    #[inline]
    pub(crate) fn flex_basis_of(&self, handle: u32, layout_flags: u32, extent: f32) -> Option<f32> {
        if (layout_flags & LAYOUT_FLAG_BASIS_ZERO) != 0 {
            return Some(0.0);
        }
        if (layout_flags & LAYOUT_FLAG_HAS_BASIS) != 0 {
            let raw = clean_dim(self.flex_basis.get(&handle).copied().unwrap_or(0.0));
            if (layout_flags & LAYOUT_FLAG_BASIS_PCT) != 0 {
                return extent.is_finite().then_some(extent * (raw / 100.0));
            }
            return Some(raw);
        }
        None
    }

    #[inline]
    fn proportional_width(&self, ch_spec_w: f32, ch_flags: u32, extent: f32) -> Option<f32> {
        if !extent.is_finite() {
            return None;
        }
        if (ch_flags & LAYOUT_FLAG_WIDTH_PCT) != 0 && ch_spec_w.is_finite() {
            return Some(extent * (clean_dim(ch_spec_w) / 100.0));
        }
        if !ch_spec_w.is_finite() && child_sizing(ch_flags) == LAYOUT_SIZING_MATCH_PARENT {
            return Some(extent);
        }
        None
    }

    #[inline]
    fn proportional_height(&self, ch_spec_h: f32, ch_flags: u32, extent: f32) -> f32 {
        if !extent.is_finite() {
            return f32::NAN;
        }
        if (ch_flags & LAYOUT_FLAG_HEIGHT_PCT) != 0 && ch_spec_h.is_finite() {
            return extent * (clean_dim(ch_spec_h) / 100.0);
        }
        if !ch_spec_h.is_finite() && child_sizing(ch_flags) == LAYOUT_SIZING_MATCH_PARENT {
            return extent;
        }
        f32::NAN
    }

    pub(crate) fn ideal_width(&mut self, handle: u32, axis: Axis) -> f32 {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return 0.0;
        };
        let chunk = &self.chunks[cid];
        if chunk.layout_memo[slot].flags & HAS_IDEAL != 0 {
            return chunk.layout_memo[slot].ideal;
        }
        let kind = chunk.topo()[slot * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] & 0xff;
        let layout_flags = chunk.layout_u32(slot, HL_LAYOUT_FLAGS);
        let explicit_w = chunk.layout_f32(slot, HL_WIDTH);
        let min_w = chunk.layout_f32(slot, HL_MIN_W);
        let max_w = chunk.layout_f32(slot, HL_MAX_W);
        if explicit_w.is_finite() && (layout_flags & LAYOUT_FLAG_WIDTH_PCT) == 0 {
            return clamp_limits(explicit_w, min_w, max_w);
        }

        if is_island(kind, layout_flags) {
            let metric_id = chunk.island_ids[slot] as usize;
            let raw = self
                .island_metrics
                .get(metric_id)
                .and_then(|e| e.as_ref())
                .map(|m| m.ideal_width)
                .unwrap_or(0.0);
            return clamp_limits(raw, min_w, max_w);
        }

        let pad_h = clean_dim(chunk.layout_f32(slot, HL_PAD_LEFT)) + clean_dim(chunk.layout_f32(slot, HL_PAD_RIGHT));
        let gap_main = clean_dim(chunk.layout_f32(slot, HL_GAP_MAIN));

        // Only Spacer reads the caller's axis. Each container selects a
        // fresh axis for its own children, so its intrinsic key needs no axis.
        let mut flow = self.flow(handle);
        let raw = match kind {
            SOA_KIND_SPACER => {
                if axis == Axis::Width { gap_main } else { 0.0 }
            }
            SOA_KIND_RECT => 0.0,
            SOA_KIND_ROW => {
                let mut sum = 0.0f32;
                let mut count = 0usize;
                while let Some(ch) = flow.next(self) {
                    let (c, slot) = self.node(ch);
                    let flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
                    count += usize::from(!is_seam(flags));
                    let mut w = self.ideal_width(ch, Axis::Width);
                    if (flags & (LAYOUT_FLAG_HAS_BASIS | LAYOUT_FLAG_BASIS_PCT)) == LAYOUT_FLAG_HAS_BASIS {
                        let c = &self.chunks[handle_chunk(ch)];
                        let b = clean_dim(self.flex_basis.get(&ch).copied().unwrap_or(0.0));
                        w = w.max(clamp_limits(b, c.layout_f32(slot, HL_MIN_W), c.layout_f32(slot, HL_MAX_W)));
                    }
                    sum += w;
                }
                sum + gap_main * count.saturating_sub(1) as f32 + pad_h
            }
            SOA_KIND_GRID => {
                let columns = self.grid_columns_for(handle);
                let items = if columns.iter().all(|t| matches!(t, GridTrack::Fixed(_))) {
                    Vec::new()
                } else {
                    self.grid_items(flow, columns.len(), Vec::new())
                };
                self.size_columns(&columns, &items, gap_main).natural_extent + pad_h
            }
            SOA_KIND_LAYERS => {
                let mut widest = 0.0f32;
                while let Some(ch) = flow.next(self) {
                    let (c, slot) = self.node(ch);
                    if child_sizing(c.layout_u32(slot, HL_LAYOUT_FLAGS)) == LAYOUT_SIZING_NORMAL {
                        widest = widest.max(self.ideal_width(ch, Axis::None));
                    }
                }
                widest + pad_h
            }
            _ => self.stack_ideal(handle) + pad_h,
        };
        let width = clamp_limits(raw, min_w, max_w);
        if !matches!(kind, SOA_KIND_SPACER | SOA_KIND_RECT) {
            let memo = &mut self.chunks[cid].layout_memo[slot];
            memo.ideal = width;
            memo.flags |= HAS_IDEAL;
        }
        width
    }

    fn grid_columns_for(&self, handle: u32) -> Vec<GridTrack> {
        if let Some(spec) = self.grid_specs.get(&handle) {
            if !spec.columns.is_empty() {
                return spec.columns.clone();
            }
        }
        vec![GridTrack::Fraction(1.0)]
    }

    fn grid_items(&self, flow: Flow, count: usize, mut reuse: Vec<GridItem>) -> Vec<GridItem> {
        // Grid items outlive layout. Size the first plan to the actual flow
        // and reuse that storage on subsequent measurements.
        if reuse.capacity() == 0 {
            reuse.reserve_exact(flow.iter(self).count());
        }
        place_grid_items_into(flow.iter(self), reuse, count, |ch| {
            self.grid_cell_spans.get(&ch).map_or((1, 1), |&(cs, rs)| (cs as usize, rs as usize))
        })
    }

    fn size_columns(&mut self, columns: &[GridTrack], items: &[GridItem], gap: f32) -> TrackSizing {
        if columns.iter().all(|t| matches!(t, GridTrack::Fixed(_))) {
            return size_tracks(columns, gap, &[], None);
        }
        let fractional = columns.iter().any(|t| matches!(t, GridTrack::Fraction(_)));
        let mut needs = Vec::with_capacity(items.len());
        let mut mins = Vec::new();
        for item in items {
            let need = TrackNeed {
                start: item.column,
                span: item.column_span,
                size: self.ideal_width(item.child, Axis::None),
            };
            needs.push(need);
            if fractional {
                let (c, slot) = self.node(item.child);
                let min = c.layout_f32(slot, HL_MIN_W);
                if min.is_finite() && min > 0.0 {
                    mins.push(TrackNeed { size: min, ..need });
                }
            }
        }
        let minimums = (!mins.is_empty()).then_some(mins.as_mut_slice());
        size_tracks(columns, gap, &needs, minimums)
    }

    /// The suffix [start, len) is one line. Recursion may grow and relocate
    /// the buffer, so never retain a slice or pointer across measure_node.
    fn measure_line(
        &mut self, start: usize, count: usize, gap: f32, width: f32, height: f32, summary: &mut TickSummary,
    ) -> (f32, f32) {
        let available = (width as f64 - gap as f64 * count.saturating_sub(1) as f64).max(0.0);
        self.distribute(start, Axis::Width, available);
        let mut line_w = 0.0f64;
        let mut line_h = 0.0f32;
        let mut seen = false;
        for i in start..self.flex.len() {
            let item = self.flex[i];
            let (c, slot) = self.node(item.child);
            let flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
            let assigned = self.proportional_height(c.layout_f32(slot, HL_HEIGHT), flags, height);
            line_h = line_h.max(self.measure_node(item.child, item.size, Axis::Width, assigned, summary));
            if !is_seam(flags) {
                if seen {
                    line_w += gap as f64;
                }
                line_w += self.chunks[handle_chunk(item.child)].geo_f32(slot, HG_MEASURED_W) as f64;
                seen = true;
            }
        }
        self.flex.truncate(start);
        (line_w as f32, line_h)
    }

    pub(crate) fn measure_node(&mut self, handle: u32, available_w: f32, axis: Axis, assigned_h: f32, summary: &mut TickSummary) -> f32 {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return 0.0;
        };
        let dirty_bits = self.chunks[cid].topo()[slot * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] & LAYOUT_MEMO_DIRTY_MASK;
        let proposal = [
            available_w.to_bits(),
            if assigned_h.is_nan() { f32::NAN.to_bits() } else { assigned_h.to_bits() },
        ];
        let memo = &self.chunks[cid].layout_memo[slot];
        if dirty_bits == 0 && !self.allow_island_probe && memo.phase != Phase::Empty
            && memo.axis == axis && memo.proposal == proposal
        {
            return self.chunks[cid].geo_f32(slot, HG_MEASURED_H);
        }
        let start_need_measures = summary.need_text_measures;
        let start_probe_hit = self.island_probe_hit;
        summary.laid_out_nodes += 1;

        let kind = self.chunks[cid].topo()[slot * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] & 0xff;
        let layout_flags = self.chunks[cid].layout_u32(slot, HL_LAYOUT_FLAGS);
        let spec_h = self.chunks[cid].layout_f32(slot, HL_HEIGHT);
        let min_w = self.chunks[cid].layout_f32(slot, HL_MIN_W);
        let max_w = self.chunks[cid].layout_f32(slot, HL_MAX_W);
        let min_h = self.chunks[cid].layout_f32(slot, HL_MIN_H);
        let max_h = self.chunks[cid].layout_f32(slot, HL_MAX_H);
        let pad_top = clean_dim(self.chunks[cid].layout_f32(slot, HL_PAD_TOP));
        let pad_right = clean_dim(self.chunks[cid].layout_f32(slot, HL_PAD_RIGHT));
        let pad_bottom = clean_dim(self.chunks[cid].layout_f32(slot, HL_PAD_BOTTOM));
        let pad_left = clean_dim(self.chunks[cid].layout_f32(slot, HL_PAD_LEFT));
        let gap_main = clean_dim(self.chunks[cid].layout_f32(slot, HL_GAP_MAIN));
        let gap_cross = clean_dim(self.chunks[cid].layout_f32(slot, HL_GAP_CROSS));
        let pad_h = pad_left + pad_right;
        let pad_v = pad_top + pad_bottom;

        let height_is_pct = (layout_flags & LAYOUT_FLAG_HEIGHT_PCT) != 0;
        // Always respect the parent's proposed `available_w` (only applying
        // `minWidth`/`maxWidth`), since parents already incorporate `spec_w` via `ideal_width`
        // unless overriding it (e.g. `Layers` `matchParent`, `Row` flex shrink, `Grid` span clamp).
        let resolved_w = clamp_limits(available_w, min_w, max_w);
        let inner_w = (resolved_w - pad_h).max(0.0);

        let requested_h = if assigned_h.is_finite() {
            clamp_limits(assigned_h, min_h, max_h)
        } else if spec_h.is_finite() && !height_is_pct {
            clamp_limits(spec_h, min_h, max_h)
        } else {
            f32::NAN
        };
        let inner_h_opt = if requested_h.is_finite() {
            (requested_h - pad_v).max(0.0)
        } else {
            f32::NAN
        };

        let (measured_w, content_w, content_h) = if is_island(kind, layout_flags) {
            let metric_id = self.chunks[cid].island_ids[slot] as usize;
            let cached = self.island_metrics.get(metric_id).and_then(Option::as_ref);
            let h = if let Some(entry) = cached {
                if entry.last_width.is_finite() && (entry.last_width - resolved_w).abs() == 0.0 {
                    entry.last_height
                } else if entry.fit_height.is_finite()
                    && entry.fit_height >= 0.0
                    && entry.fit_min_width.is_finite()
                    && resolved_w >= entry.fit_min_width
                {
                    entry.fit_height
                } else if self.allow_island_probe
                    && entry.probe_width.is_finite()
                    && (entry.probe_width - resolved_w).abs() == 0.0
                {
                    self.island_probe_hit = true;
                    entry.probe_height
                } else {
                    summary.need_text_measures += 1;
                    let last = entry.last_height;
                    self.push_event(EVENT_NEED_ISLAND_MEASURE, handle, resolved_w.to_bits(), 0);
                    if last.is_finite() { last } else { 0.0 }
                }
            } else {
                summary.need_text_measures += 1;
                self.push_event(EVENT_NEED_ISLAND_MEASURE, handle, resolved_w.to_bits(), 0);
                0.0
            };
            (resolved_w, resolved_w, h)
        } else {
            match kind {
                SOA_KIND_SPACER => {
                    let h = if axis == Axis::Height { gap_main } else { 0.0 };
                    (resolved_w, 0.0, h)
                }
                SOA_KIND_RECT => {
                    let mut flow = self.flow(handle);
                    let mut max_w = 0.0f32;
                    let mut max_h = 0.0f32;
                    while let Some(ch) = flow.next(self) {
                        max_h = max_h.max(self.measure_node(ch, inner_w, Axis::None, f32::NAN, summary));
                        let (c, slot) = self.node(ch);
                        max_w = max_w.max(c.geo_f32(slot, HG_MEASURED_W));
                    }
                    (resolved_w, max_w, max_h)
                }
                SOA_KIND_ROW => {
                    let wrap = layout_flags & LAYOUT_FLAG_ROW_WRAP != 0;
                    let mut lines = self.wrap_lines.remove(&handle).unwrap_or_default();
                    lines.clear();
                    let start = self.flex.len();
                    let mut flow = self.flow(handle);
                    let mut offset = 0;
                    let mut count = 0;
                    let mut used = 0.0;
                    let mut total_h = 0.0;
                    while let Some(ch) = flow.next(self) {
                        let (c, slot) = self.node(ch);
                        let flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
                        let ch_w = c.layout_f32(slot, HL_WIDTH);
                        let ch_min_w = c.layout_f32(slot, HL_MIN_W);
                        let ch_max_w = c.layout_f32(slot, HL_MAX_W);
                        let (base, hypothetical) = if let Some(b) = self.flex_basis_of(ch, flags, inner_w) {
                            (b, clamp_limits(b, ch_min_w, ch_max_w))
                        } else if let Some(pw) = self.proportional_width(ch_w, flags, inner_w) {
                            let clamped = clamp_limits(pw, ch_min_w, ch_max_w);
                            (clamped, clamped)
                        } else {
                            let iw = self.ideal_width(ch, Axis::Width);
                            (iw, iw)
                        };
                        if wrap {
                            if count > 0 && used + gap_main + hypothetical > inner_w + 1e-6 {
                                let (_, height) = self.measure_line(start, count, gap_main, inner_w, inner_h_opt, summary);
                                lines.push(WrapLine { start: offset, end: offset + count, height });
                                total_h += height;
                                total_h += gap_cross;
                                offset += count;
                                count = 0;
                            }
                            used = if count == 0 { hypothetical } else { used + gap_main + hypothetical };
                        }
                        count += usize::from(wrap || !is_seam(flags));
                        self.flex.push(FlexItem::new(ch, base, hypothetical, 0.0));
                    }
                    let (width, height) = self.measure_line(start, count, gap_main, inner_w, inner_h_opt, summary);
                    if wrap {
                        if count > 0 {
                            lines.push(WrapLine { start: offset, end: offset + count, height });
                        }
                        self.wrap_lines.insert(handle, lines);
                        (resolved_w, if count == 0 { pad_h } else { resolved_w }, total_h + height + pad_v)
                    } else {
                        (resolved_w, width + pad_h, height + pad_v)
                    }
                }
                SOA_KIND_LAYERS => {
                    let mut flow = self.flow(handle);
                    let mut max_w_c = 0.0f32;
                    let mut max_h_c = 0.0f32;
                    while let Some(ch) = flow.next(self) {
                        let (c, slot) = self.node(ch);
                        let ch_spec_w = c.layout_f32(slot, HL_WIDTH);
                        let ch_spec_h = c.layout_f32(slot, HL_HEIGHT);
                        let ch_flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
                        // Decorators (`sizing="matchParent"` / `"overlay"`) are measured in `place_node`
                        // and never contribute to parent maxima.
                        if child_sizing(ch_flags) != LAYOUT_SIZING_NORMAL {
                            continue;
                        }
                        let ch_w = self
                            .proportional_width(ch_spec_w, ch_flags, inner_w)
                            .unwrap_or_else(|| self.ideal_width(ch, Axis::None).min(inner_w));
                        let ch_assigned_h = self.proportional_height(ch_spec_h, ch_flags, inner_h_opt);
                        let ch_h = self.measure_node(ch, ch_w, Axis::None, ch_assigned_h, summary);
                        if ch_h > max_h_c {
                            max_h_c = ch_h;
                        }
                        max_w_c = max_w_c.max(self.chunks[handle_chunk(ch)].geo_f32(slot, HG_MEASURED_W));
                    }
                    (resolved_w, max_w_c + pad_h, max_h_c + pad_v)
                }
                SOA_KIND_GRID => {
                    let col_gap = gap_main;
                    let row_gap = gap_cross;
                    let gaps_key = [col_gap.to_bits(), row_gap.to_bits()];
                    let can_inc = (dirty_bits & (SOA_DIRTY_LAYOUT | SOA_DIRTY_TOPOLOGY)) == 0
                        && !self.allow_island_probe
                        && self.grid_plans.get(&handle).is_some_and(|p| {
                            p.all_fixed && !p.dirty_overflow && p.gaps == gaps_key
                        });
                    if can_inc {
                        let plan = self.grid_plans.remove(&handle).unwrap();
                        for &ch in &plan.dirty_children {
                            let Some(idx) = plan.item_slots.find(ch, &plan.items, |it| it.child) else {
                                continue;
                            };
                            let item = plan.items[idx];
                            let extent = span_extent(&plan.columns, item.column, item.column_span);
                            let (c, slot) = self.node(item.child);
                            let ch_w = c.layout_f32(slot, HL_WIDTH);
                            let ch_flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
                            let child_w = if let Some(pw) = self.proportional_width(ch_w, ch_flags, extent) {
                                pw.min(extent)
                            } else if ch_w.is_finite() {
                                extent.min(self.ideal_width(item.child, Axis::None))
                            } else {
                                extent
                            };
                            self.measure_node(item.child, child_w, Axis::None, f32::NAN, summary);
                        }
                        let grid_h = plan.row_tracks.natural_extent;
                        self.grid_plans.insert(handle, plan);
                        (resolved_w, resolved_w, grid_h + pad_v)
                    } else {
                        let columns = self.grid_columns_for(handle);
                        let prev = self.grid_plans.remove(&handle);
                        let (reuse, mut item_slots) = match prev {
                            Some(p) => (p.items, p.item_slots),
                            None => (Vec::new(), crate::slot::SlotIndex::default()),
                        };
                        let items = self.grid_items(self.flow(handle), columns.len(), reuse);
                        let col_tracks = self.size_columns(&columns, &items, col_gap);
                        let col_layout = layout_tracks(&col_tracks, inner_w);
                        let mut rows = self.grid_specs.get(&handle).map(|s| s.rows.clone()).unwrap_or_default();
                        if let Some(count) = items.iter().map(|i| i.row + i.row_span).max() {
                            rows.resize(rows.len().max(count), GridTrack::Auto);
                        }
                        let col_fixed = !columns.is_empty() && columns.iter().all(|t| matches!(t, GridTrack::Fixed(_)));
                        let fixed = !rows.is_empty() && rows.iter().all(|t| matches!(t, GridTrack::Fixed(_)));
                        let all_fixed = col_fixed && fixed;
                        let fractional = rows.iter().any(|t| matches!(t, GridTrack::Fraction(_)));
                        let mut heights = Vec::with_capacity(if fixed { 0 } else { items.len() });
                        let mut mins = Vec::new();
                        for (idx, item) in items.iter().enumerate() {
                            if all_fixed {
                                item_slots.bind(item.child, idx);
                            }
                            let extent = span_extent(&col_layout, item.column, item.column_span);
                            let (c, slot) = self.node(item.child);
                            let ch_w = c.layout_f32(slot, HL_WIDTH);
                            let ch_flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
                            let child_w = if let Some(pw) = self.proportional_width(ch_w, ch_flags, extent) {
                                pw.min(extent)
                            } else if ch_w.is_finite() {
                                extent.min(self.ideal_width(item.child, Axis::None))
                            } else {
                                extent
                            };
                            let h = self.measure_node(item.child, child_w, Axis::None, f32::NAN, summary);
                            let need = TrackNeed { start: item.row, span: item.row_span, size: h };
                            if !fixed {
                                heights.push(need);
                            }
                            if fractional {
                                let (c, slot) = self.node(item.child);
                                let min = c.layout_f32(slot, HL_MIN_H);
                                if min.is_finite() && min > 0.0 {
                                    let factor = self.height_factor_of(item.child, c.layout_u32(slot, HL_LAYOUT_FLAGS));
                                    mins.push(TrackNeed { size: min * factor, ..need });
                                }
                            }
                        }
                        let minimums = (!mins.is_empty()).then_some(mins.as_mut_slice());
                        let row_tracks = size_tracks(&rows, row_gap, &heights, minimums);
                        let grid_h = row_tracks.natural_extent;
                        let fixed_rows = if all_fixed {
                            Some(layout_tracks(&row_tracks, 0.0))
                        } else {
                            None
                        };
                        let incomplete = summary.need_text_measures != start_need_measures
                            || self.allow_island_probe
                            || self.island_probe_hit != start_probe_hit;
                        self.grid_plans.insert(
                            handle,
                            GridMeasuredPlan {
                                items,
                                columns: col_layout,
                                row_tracks,
                                all_fixed,
                                fixed_rows,
                                item_slots,
                                dirty_children: Vec::new(),
                                dirty_overflow: incomplete,
                                last_place_key: None,
                                gaps: gaps_key,
                            },
                        );
                        (resolved_w, resolved_w, grid_h + pad_v)
                    }
                }
                _ => {
                    // col / scroll / grid-cell / layout (vertical stack)
                    let align = layout_flags & LAYOUT_ALIGN_MASK;
                    let scrolls_h = kind == SOA_KIND_SCROLL && (layout_flags & LAYOUT_FLAG_SCROLL_H) != 0;
                    let content_w_inner = if scrolls_h {
                        inner_w.max(self.stack_ideal(handle))
                    } else {
                        inner_w
                    };

                    let metrics = self.measure_stack(handle, StackInputs {
                        align, width: content_w_inner, height: inner_h_opt, gap: gap_main,
                    }, dirty_bits, summary);
                    let content_w = if kind == SOA_KIND_SCROLL {
                        if scrolls_h { content_w_inner + pad_h } else { resolved_w }
                    } else {
                        metrics.widest + pad_h
                    };
                    (resolved_w, content_w, metrics.height + metrics.gaps.total(gap_main) + pad_v)
                }
            }
        };

        let raw_h = if requested_h.is_finite() {
            requested_h
        } else {
            clamp_limits(content_h, min_h, max_h)
        };
        let factor = self.height_factor_of(handle, layout_flags);
        let measured_h = raw_h * factor;
        let natural_h = if (layout_flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR) != 0 {
            raw_h
        } else {
            measured_h
        };

        let prev_content_h = self.chunks[cid].geo_f32(slot, HG_CONTENT_H);
        let chunk = &mut self.chunks[cid];
        chunk.set_geo_f32(slot, HG_MEASURED_W, measured_w);
        chunk.set_geo_f32(slot, HG_MEASURED_H, measured_h);
        chunk.set_geo_f32(slot, HG_CONTENT_W, content_w);
        chunk.set_geo_f32(slot, HG_CONTENT_H, content_h);
        chunk.set_geo_f32(slot, HG_NATURAL_H, natural_h);
        chunk.set_geo_f32(slot, HG_PAINT_H, natural_h);
        if kind == SOA_KIND_SCROLL && prev_content_h.to_bits() != content_h.to_bits() {
            self.draw.mark_full_walk();
        }
        // Even an equal-sized remeasure rewrites paint height and may replace
        // a descendant plan. Only a new placement can certify those outputs.
        let memo = &mut chunk.layout_memo[slot];
        memo.phase = if !self.allow_island_probe
            && summary.need_text_measures == start_need_measures
            && self.island_probe_hit == start_probe_hit
        {
            memo.axis = axis;
            memo.proposal = proposal;
            Phase::Measured
        } else {
            Phase::Empty
        };
        measured_h
    }

    fn child_height(&self, ch: u32, flags: u32, extent: f32, stretch: bool) -> f32 {
        let (c, slot) = self.node(ch);
        let spec_h = c.layout_f32(slot, HL_HEIGHT);
        let height_is_pct = (flags & LAYOUT_FLAG_HEIGHT_PCT) != 0 && spec_h.is_finite();
        let fixed = spec_h.is_finite()
            || flags & (LAYOUT_FLAG_HAS_RESIZE_FACTOR | LAYOUT_FLAG_FIXED_HEIGHT) != 0;
        let h = if height_is_pct && extent.is_finite() {
            (extent * (clean_dim(spec_h) / 100.0)).min(extent)
        } else if stretch && !fixed {
            extent
        } else {
            c.geo_f32(slot, HG_MEASURED_H).min(extent)
        };
        if flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR != 0 {
            h
        } else {
            clamp_limits(h, c.layout_f32(slot, HL_MIN_H), c.layout_f32(slot, HL_MAX_H))
        }
    }

    pub(crate) fn place_node(
        &mut self, handle: u32, [x, y, w, assigned_h]: [f32; 4],
        summary: &mut TickSummary, mut placed: Option<&mut Vec<u32>>,
    ) {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return;
        };
        let dirty_bits = self.chunks[cid].topo()[slot * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] & LAYOUT_MEMO_DIRTY_MASK;
        if dirty_bits != 0 && let Some(log) = placed.as_deref_mut() {
            log.push(handle);
        }
        let at = [x.to_bits(), y.to_bits(), assigned_h.to_bits()];
        let start_need_measures = summary.need_text_measures;
        let memo = self.chunks[cid].layout_memo[slot];
        if dirty_bits == 0 && matches!(memo.phase, Phase::Placed | Phase::Adjusted) && memo.at == at
            && self.chunks[cid].geo_f32(slot, HG_BOUNDS_W).to_bits() == w.to_bits()
        {
            return;
        }
        if memo.phase == Phase::Adjusted {
            // A different placement needs the original inputs. Restore this
            // frame only. Unmodified children still hit their own keys.
            self.chunks[cid].layout_memo[slot].phase = Phase::Empty;
            let [width, height] = memo.proposal.map(f32::from_bits);
            self.measure_node(handle, width, memo.axis, height, summary);
        }
        let mut adjusted = false;
        let (
            prev_x, prev_y, prev_w, prev_h, measured_w, measured_h, natural_h,
            kind_flags, parent_handle, pad_left, pad_top, pad_right, pad_bottom, gap_main, gap_cross,
            layout_flags, min_h_self, max_h_self,
        ) = {
            let chunk = &self.chunks[cid];
            let topo = chunk.topo();
            let t_base = slot * SOA_TOPO_STRIDE;
            (
                chunk.geo_f32(slot, HG_BOUNDS_X),
                chunk.geo_f32(slot, HG_BOUNDS_Y),
                chunk.geo_f32(slot, HG_BOUNDS_W),
                chunk.geo_f32(slot, HG_BOUNDS_H),
                chunk.geo_f32(slot, HG_MEASURED_W),
                chunk.geo_f32(slot, HG_MEASURED_H),
                chunk.geo_f32(slot, HG_NATURAL_H),
                topo[t_base + TOPO_KIND_FLAGS],
                topo[t_base + TOPO_PARENT],
                clean_dim(chunk.layout_f32(slot, HL_PAD_LEFT)),
                clean_dim(chunk.layout_f32(slot, HL_PAD_TOP)),
                clean_dim(chunk.layout_f32(slot, HL_PAD_RIGHT)),
                clean_dim(chunk.layout_f32(slot, HL_PAD_BOTTOM)),
                clean_dim(chunk.layout_f32(slot, HL_GAP_MAIN)),
                clean_dim(chunk.layout_f32(slot, HL_GAP_CROSS)),
                chunk.layout_u32(slot, HL_LAYOUT_FLAGS),
                chunk.layout_f32(slot, HL_MIN_H),
                chunk.layout_f32(slot, HL_MAX_H),
            )
        };
        let kind = kind_flags & 0xff;

        let is_resizing = (layout_flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR) != 0;
        let h = if is_resizing {
            assigned_h.min(measured_h).max(0.0)
        } else {
            clamp_limits(assigned_h.max(0.0), min_h_self, max_h_self)
        };
        let paint_h = if is_resizing { natural_h } else { h };
        {
            let chunk = &mut self.chunks[cid];
            // A parent may align the last edge to an f32 pixel boundary.
            // Publish the adjusted width only after restoring our own inputs.
            if w.to_bits() != measured_w.to_bits() {
                chunk.set_geo_f32(slot, HG_MEASURED_W, w);
                chunk.layout_memo[slot].phase = Phase::Empty;
            }
            chunk.set_geo_f32(slot, HG_BOUNDS_X, x);
            chunk.set_geo_f32(slot, HG_BOUNDS_Y, y);
            chunk.set_geo_f32(slot, HG_BOUNDS_W, w);
            chunk.set_geo_f32(slot, HG_BOUNDS_H, h);
            chunk.set_geo_f32(slot, HG_PAINT_H, paint_h);
        }

        let mut flow = self.flow(handle);
        if prev_x != x || prev_y != y || prev_w != w || prev_h != h {
            summary.changed_bounds += 1;
            let first_child = self.chunks[cid].topo()[slot * SOA_TOPO_STRIDE + TOPO_FIRST_CHILD];
            if flow.0 == NULL_HANDLE && first_child == NULL_HANDLE && (kind_flags & SOA_FLAG_CONTAINER) == 0 {
                self.draw.push_dirty_geo(handle);
            } else {
                self.draw.mark_full_walk();
            }
            if (kind_flags & SOA_FLAG_OBSERVE_BOUNDS) != 0
                || kind == SOA_KIND_SCROLL
                || parent_handle == NULL_HANDLE
            {
                self.push_event(EVENT_BOUNDS_CHANGED, handle, w.to_bits(), h.to_bits());
            }
        }

        if layout_flags & LAYOUT_FLAG_ISLAND != 0 || flow.0 == NULL_HANDLE {
            self.chunks[cid].layout_memo[slot].placed(at, adjusted);
            return;
        }

        let inner_x = x + pad_left;
        let inner_y = y + pad_top;
        let inner_w = (w - pad_left - pad_right).max(0.0);
        let inner_h = (h - pad_top - pad_bottom).max(0.0);
        let inner_nat_h = (paint_h - pad_top - pad_bottom).max(0.0);
        let align = layout_flags & LAYOUT_ALIGN_MASK;
        let justify = (layout_flags & LAYOUT_JUSTIFY_MASK) >> LAYOUT_JUSTIFY_SHIFT;

        match kind {
            SOA_KIND_ROW => {
                let wrap = layout_flags & LAYOUT_FLAG_ROW_WRAP != 0;
                let mut line_y = inner_y;
                let mut index = 0;
                loop {
                    let (length, height) = if wrap {
                        let Some(line) = self.wrap_lines.get(&handle).and_then(|lines| lines.get(index)) else {
                            break;
                        };
                        (line.end - line.start, line.height)
                    } else {
                        (usize::MAX, inner_nat_h)
                    };
                    let mut scan = flow;
                    let mut count = 0usize;
                    let mut used = if wrap { gap_main as f64 * length.saturating_sub(1) as f64 } else { 0.0 };
                    for _ in 0..length {
                        let Some(ch) = scan.next(self) else { break };
                        let (c, slot) = self.node(ch);
                        if wrap || !is_seam(c.layout_u32(slot, HL_LAYOUT_FLAGS)) {
                            count += 1;
                            used += c.geo_f32(slot, HG_MEASURED_W) as f64;
                        }
                    }
                    if !wrap {
                        used += gap_main as f64 * count.saturating_sub(1) as f64;
                    }
                    let (lead, between) = justify_offsets(justify, inner_w as f64, used, count);
                    let mut cur_x = inner_x as f64 + lead;
                    let step = gap_main as f64 + between;
                    let mut seen = 0;
                    let right = inner_x + inner_w;
                    while flow.0 != scan.0 {
                        let Some(ch) = flow.next(self) else { break };
                        let (c, slot) = self.node(ch);
                        let mut cw = c.geo_f32(slot, HG_MEASURED_W);
                        let flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
                        let seam = !wrap && is_seam(flags);
                        let cx = if seam && seen > 0 && seen < count {
                            (cur_x + step * 0.5) as f32
                        } else {
                            if !wrap && !seam && seen > 0 {
                                cur_x += step;
                            }
                            cur_x as f32
                        };
                        if !wrap && !seam && used <= inner_w as f64 + 1e-3 && cx + cw > right {
                            cw = clamp_f32_edge(cx, cw, right);
                            adjusted = true;
                        }
                        let ch_align = resolve_child_align(align, flags);
                        let stretch = ch_align == LAYOUT_ALIGN_STRETCH || child_sizing(flags) == LAYOUT_SIZING_MATCH_PARENT;
                        let final_h = self.child_height(ch, flags, height, stretch);
                        let cy = line_y + aligned(ch_align, height, final_h);
                        self.place_node(ch, [cx, cy, cw, final_h], summary, placed.as_deref_mut());
                        if wrap {
                            cur_x += cw as f64 + gap_main as f64 + between;
                        } else if !seam {
                            cur_x += cw as f64;
                            seen += 1;
                        }
                    }
                    if !wrap {
                        break;
                    }
                    index += 1;
                    line_y += height + gap_cross;
                }
            }
            SOA_KIND_LAYERS => {
                while let Some(ch) = flow.next(self) {
                    let (c, slot) = self.node(ch);
                    let ch_spec_w = c.layout_f32(slot, HL_WIDTH);
                    let ch_spec_h = c.layout_f32(slot, HL_HEIGHT);
                    let ch_flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
                    let cur_mw = c.geo_f32(slot, HG_MEASURED_W);
                    let cur_mh = c.geo_f32(slot, HG_MEASURED_H);
                    let ch_align = resolve_child_align(align, ch_flags);
                    let ch_justify = resolve_child_justify(justify, ch_flags);
                    let stretch_w = ch_justify == LAYOUT_ALIGN_STRETCH && !ch_spec_w.is_finite();
                    let stretch_h = ch_align == LAYOUT_ALIGN_STRETCH && !ch_spec_h.is_finite();
                    let pref_w = if stretch_w {
                        Some(inner_w)
                    } else {
                        self.proportional_width(ch_spec_w, ch_flags, inner_w)
                    };
                    let pref_h = if stretch_h {
                        inner_nat_h
                    } else {
                        self.proportional_height(ch_spec_h, ch_flags, inner_nat_h)
                    };
                    let sizing = child_sizing(ch_flags);
                    if sizing == LAYOUT_SIZING_MATCH_PARENT {
                        self.measure_node(ch, inner_w, Axis::None, inner_nat_h, summary);
                    } else if sizing == LAYOUT_SIZING_OVERLAY {
                        let iw = self.ideal_width(ch, Axis::None);
                        let w_c = pref_w.unwrap_or_else(|| iw.min(inner_w));
                        self.measure_node(ch, w_c, Axis::None, pref_h, summary);
                    } else if (pref_w.is_some_and(|pw| pw != cur_mw)) || (pref_h.is_finite() && pref_h != cur_mh) {
                        adjusted = true;
                        self.measure_node(ch, pref_w.unwrap_or(cur_mw), Axis::None, pref_h, summary);
                    }
                    let (c, slot) = self.node(ch);
                    let cw = c.geo_f32(slot, HG_MEASURED_W);
                    let ch_h = c.geo_f32(slot, HG_MEASURED_H);
                    let min_h_c = c.layout_f32(slot, HL_MIN_H);
                    let max_h_c = c.layout_f32(slot, HL_MAX_H);
                    let raw_alloc = if stretch_h { inner_nat_h } else { ch_h.min(inner_nat_h) };
                    let alloc_h = if (ch_flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR) != 0 {
                        raw_alloc
                    } else {
                        clamp_limits(raw_alloc, min_h_c, max_h_c)
                    };
                    let cx = inner_x + aligned(ch_justify, inner_w, cw);
                    let cy = inner_y + aligned(ch_align, inner_nat_h, alloc_h);
                    self.place_node(ch, [cx, cy, cw, alloc_h], summary, placed.as_deref_mut());
                }
            }
            SOA_KIND_GRID => {
                // Each descendant owns a different plan. Temporarily move this
                // one out so recursive placement cannot invalidate a borrow.
                if let Some(mut plan) = self.grid_plans.remove(&handle) {
                    let place_key = [inner_x.to_bits(), inner_y.to_bits(), align];
                    let can_inc_place = plan.all_fixed
                        && !plan.dirty_overflow
                        && plan.last_place_key == Some(place_key)
                        && (dirty_bits & (SOA_DIRTY_LAYOUT | SOA_DIRTY_TOPOLOGY)) == 0;
                    if can_inc_place {
                        let rows = plan.fixed_rows.as_ref().unwrap();
                        for &ch in &plan.dirty_children {
                            let Some(idx) = plan.item_slots.find(ch, &plan.items, |it| it.child) else {
                                continue;
                            };
                            let item = plan.items[idx];
                            let Some((cc, cs)) = self.resolve_live(item.child) else { continue };
                            let flags = self.chunks[cc].layout_u32(cs, HL_LAYOUT_FLAGS);
                            let extent = span_extent(rows, item.row, item.row_span);
                            let final_h = self.child_height(item.child, flags, extent, align == LAYOUT_ALIGN_STRETCH);
                            let cx = inner_x + plan.columns.starts.get(item.column).copied().unwrap_or(0.0);
                            let cy = inner_y
                                + rows.starts.get(item.row).copied().unwrap_or(0.0)
                                + aligned(align, extent, final_h);
                            let cw = self.chunks[cc].geo_f32(cs, HG_MEASURED_W);
                            self.place_node(item.child, [cx, cy, cw, final_h], summary, placed.as_deref_mut());
                        }
                    } else {
                        let dynamic_rows;
                        let rows = if let Some(ref fixed) = plan.fixed_rows {
                            fixed
                        } else {
                            dynamic_rows = layout_tracks(&plan.row_tracks, inner_nat_h);
                            &dynamic_rows
                        };
                        for item in &plan.items {
                            let Some((cc, cs)) = self.resolve_live(item.child) else { continue };
                            let flags = self.chunks[cc].layout_u32(cs, HL_LAYOUT_FLAGS);
                            let extent = span_extent(rows, item.row, item.row_span);
                            let final_h = self.child_height(item.child, flags, extent, align == LAYOUT_ALIGN_STRETCH);
                            let cx = inner_x + plan.columns.starts.get(item.column).copied().unwrap_or(0.0);
                            let cy = inner_y
                                + rows.starts.get(item.row).copied().unwrap_or(0.0)
                                + aligned(align, extent, final_h);
                            let cw = self.chunks[cc].geo_f32(cs, HG_MEASURED_W);
                            self.place_node(item.child, [cx, cy, cw, final_h], summary, placed.as_deref_mut());
                        }
                        if summary.need_text_measures == start_need_measures {
                            plan.last_place_key = Some(place_key);
                        } else {
                            plan.last_place_key = None;
                        }
                    }
                    self.grid_plans.insert(handle, plan);
                }
            }
            SOA_KIND_RECT => {
                while let Some(ch) = flow.next(self) {
                    let (c, slot) = self.node(ch);
                    let rect = [inner_x, inner_y, c.geo_f32(slot, HG_MEASURED_W), c.geo_f32(slot, HG_MEASURED_H)];
                    self.place_node(ch, rect, summary, placed.as_deref_mut());
                }
            }
            _ => {
                let scroll = kind == SOA_KIND_SCROLL;
                let width = if scroll {
                    (self.chunks[cid].geo_f32(slot, HG_CONTENT_W) - pad_left - pad_right).max(0.0)
                } else {
                    inner_w
                };
                self.place_stack(handle, StackBox {
                    x: inner_x, y: inner_y, width, height: inner_h, gap: gap_main, align, justify,
                    natural: scroll || is_resizing,
                }, summary, placed);
            }
        }
        let memo = &mut self.chunks[cid].layout_memo[slot];
        if summary.need_text_measures == start_need_measures {
            memo.placed(at, adjusted);
        } else {
            memo.phase = Phase::Empty;
        }
    }
}
