//! Pure-Rust Overlay viewport, anchor/flip/clamp placement, and
//! the zero-callback `SoASceneCore::layout_overlay` fit-measure / remeasure / place solver.

use crate::abi::*;
use crate::layout::Axis;
use crate::store::{SoASceneCore, TickSummary};

#[derive(Clone, Copy, Debug, Default)]
pub struct OverlayRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverlaySide {
    Top = 0,
    Bottom = 1,
    Left = 2,
    Right = 3,
}

impl OverlaySide {
    #[inline]
    pub fn from_u32(v: u32) -> Self {
        match v {
            0 => Self::Top,
            1 => Self::Bottom,
            2 => Self::Left,
            3 => Self::Right,
            _ => Self::Bottom,
        }
    }

    #[inline]
    pub fn opposite(self) -> Self {
        match self {
            Self::Top => Self::Bottom,
            Self::Bottom => Self::Top,
            Self::Left => Self::Right,
            Self::Right => Self::Left,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct OverlaySpec {
    pub kind: u32,
    pub fill_width: bool,
    pub fill_height: bool,
    pub has_anchor: bool,
    pub margin: f32,
    pub max_height: f32,
    pub p0: f32,
    pub p1: f32,
    pub gap: f32,
    pub target: OverlayRect,
    pub anchor: OverlayRect,
}

impl OverlaySpec {
    pub fn decode(params: &[f32]) -> Self {
        let get = |idx: usize| params.get(idx).copied().unwrap_or(f32::NAN);
        let flags = get(OV_FLAGS).to_bits();
        // Also accept integer-encoded f32 flags (e.g. `1.0`, `3.0`, `7.0`) from JS Float32Array.
        let flags_u32 = {
            let f = get(OV_FLAGS);
            if f.is_finite() && f >= 0.0 && f <= 255.0 {
                f as u32
            } else {
                flags
            }
        };
        let kind_f = get(OV_KIND);
        let kind = if kind_f.is_finite() && kind_f >= 0.0 {
            kind_f as u32
        } else {
            OVERLAY_KIND_CENTER
        };
        Self {
            kind,
            fill_width: (flags_u32 & OVERLAY_FLAG_FILL_WIDTH) != 0,
            fill_height: (flags_u32 & OVERLAY_FLAG_FILL_HEIGHT) != 0,
            has_anchor: (flags_u32 & OVERLAY_FLAG_HAS_ANCHOR) != 0,
            margin: get(OV_MARGIN),
            max_height: get(OV_MAX_HEIGHT),
            p0: get(OV_P0),
            p1: get(OV_P1),
            gap: get(OV_GAP),
            target: OverlayRect {
                x: zero_if_nan(get(OV_TARGET_X)),
                y: zero_if_nan(get(OV_TARGET_Y)),
                w: clean_dim(get(OV_TARGET_W)),
                h: clean_dim(get(OV_TARGET_H)),
            },
            anchor: OverlayRect {
                x: zero_if_nan(get(OV_ANCHOR_X)),
                y: zero_if_nan(get(OV_ANCHOR_Y)),
                w: clean_dim(get(OV_ANCHOR_W)),
                h: clean_dim(get(OV_ANCHOR_H)),
            },
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct OverlayPlan {
    pub width: f32,
    pub height: f32,
    pub side: OverlaySide,
    pub vertical: bool,
    pub gap: f32,
    pub align: f32,
}

#[inline]
fn clean_dim(v: f32) -> f32 {
    if v.is_finite() && v > 0.0 {
        v
    } else {
        0.0
    }
}

#[inline]
fn zero_if_nan(v: f32) -> f32 {
    if v.is_finite() { v } else { 0.0 }
}

#[inline]
fn place_from_point(coordinate: f32, start: f32, extent: f32, size: f32) -> f32 {
    let end = start + extent;
    let point = if coordinate.is_finite() { coordinate } else { start };
    let after = end - point;
    let preferred = if after < size && point - start > after {
        point - size
    } else {
        point
    };
    start.max((end - size).min(preferred))
}

#[inline]
fn clamp_position(x: f32, y: f32, area: OverlayRect, size_w: f32, size_h: f32) -> (f32, f32) {
    let px = if x.is_finite() { x } else { area.x };
    let py = if y.is_finite() { y } else { area.y };
    (
        area.x.max((area.x + area.w - size_w).min(px)),
        area.y.max((area.y + area.h - size_h).min(py)),
    )
}

pub fn overlay_viewport(target: OverlayRect, margin: f32, absolute: bool) -> OverlayRect {
    let inset = if absolute {
        0.0
    } else {
        let m = if margin.is_finite() { clean_dim(margin) } else { 8.0 };
        m.min(target.w / 2.0).min(target.h / 2.0)
    };
    OverlayRect {
        x: target.x + inset,
        y: target.y + inset,
        w: target.w - 2.0 * inset,
        h: target.h - 2.0 * inset,
    }
}

pub fn plan_overlay(
    spec: &OverlaySpec,
    area: OverlayRect,
    desired_w: f32,
    desired_h: f32,
    max_height: f32,
) -> OverlayPlan {
    let width = desired_w;
    let height = area.h.min(max_height);

    if spec.kind != OVERLAY_KIND_ANCHOR || !spec.has_anchor {
        return OverlayPlan {
            width,
            height,
            side: OverlaySide::Bottom,
            vertical: true,
            gap: 0.0,
            align: 0.0,
        };
    }

    let gap = if spec.gap.is_finite() { clean_dim(spec.gap) } else { 6.0 };
    let preferred = OverlaySide::from_u32(if spec.p0.is_finite() && spec.p0 >= 0.0 {
        spec.p0 as u32
    } else {
        OVERLAY_SIDE_BOTTOM
    });
    let vertical = matches!(preferred, OverlaySide::Top | OverlaySide::Bottom);
    let room = |s: OverlaySide| -> f32 {
        match s {
            OverlaySide::Top => spec.anchor.y - gap - area.y,
            OverlaySide::Bottom => area.y + area.h - spec.anchor.y - spec.anchor.h - gap,
            OverlaySide::Left => spec.anchor.x - gap - area.x,
            OverlaySide::Right => area.x + area.w - spec.anchor.x - spec.anchor.w - gap,
        }
    };
    let needed = if vertical { desired_h.min(height) } else { width };
    let flipped = preferred.opposite();
    let pref_room = room(preferred);
    let flip_room = room(flipped);
    let side = if pref_room < needed && flip_room > pref_room {
        flipped
    } else {
        preferred
    };
    let space = room(side).max(0.0);
    let align = if spec.p1.is_finite() { spec.p1 } else { 0.0 };

    OverlayPlan {
        width: if vertical { width } else { width.min(space) },
        height: if vertical { height.min(space) } else { height },
        side,
        vertical,
        gap,
        align,
    }
}

pub fn position_overlay(
    spec: &OverlaySpec,
    plan: &OverlayPlan,
    area: OverlayRect,
    size_w: f32,
    size_h: f32,
) -> (f32, f32) {
    match spec.kind {
        OVERLAY_KIND_ABSOLUTE => (
            if spec.p0.is_finite() { spec.p0 } else { 0.0 },
            if spec.p1.is_finite() { spec.p1 } else { 0.0 },
        ),
        OVERLAY_KIND_POINT => (
            place_from_point(spec.p0, area.x, area.w, size_w),
            place_from_point(spec.p1, area.y, area.h, size_h),
        ),
        OVERLAY_KIND_VIEWPORT => {
            let h = if spec.p0.is_finite() { spec.p0 } else { 0.0 };
            let v = if spec.p1.is_finite() { spec.p1 } else { 0.0 };
            (
                area.x.max(area.x + h * (area.w - size_w)),
                area.y.max(area.y + v * (area.h - size_h)),
            )
        }
        OVERLAY_KIND_ANCHOR if spec.has_anchor => {
            let x = if plan.vertical {
                spec.anchor.x + plan.align * (spec.anchor.w - size_w)
            } else if plan.side == OverlaySide::Left {
                spec.anchor.x - size_w - plan.gap
            } else {
                spec.anchor.x + spec.anchor.w + plan.gap
            };
            let y = if plan.vertical {
                if plan.side == OverlaySide::Top {
                    spec.anchor.y - size_h - plan.gap
                } else {
                    spec.anchor.y + spec.anchor.h + plan.gap
                }
            } else {
                spec.anchor.y + plan.align * (spec.anchor.h - size_h)
            };
            clamp_position(x, y, area, size_w, size_h)
        }
        OVERLAY_KIND_ANCHOR_CUSTOM_POS => (area.x, area.y),
        _ => (
            area.x.max(area.x + (area.w - size_w) / 2.0),
            area.y.max(area.y + (area.h - size_h) / 2.0),
        ),
    }
}

impl SoASceneCore {
    /// Atomically commit `cmd_words` and execute fit-content overlay layout +
    /// anchor/flip/clamp placement in Rust without any JS callback.
    ///
    /// Writes `[panel_x, panel_y, panel_w, panel_h, area_x, area_y, area_w, area_h]` to
    /// `out_overlay` (length >= `OVERLAY_OUT_WORDS`).
    pub fn layout_overlay(
        &mut self,
        cmd_words: &[u32],
        root: u32,
        params: &[f32],
        out_overlay: &mut [f32; OVERLAY_OUT_WORDS],
    ) -> TickSummary {
        let mut commands_executed = 0u32;
        let mut commands_skipped = 0u32;
        if !cmd_words.is_empty() {
            let stats = self.commit_commands(cmd_words);
            commands_executed = stats.executed;
            commands_skipped = stats.skipped;
        }
        self.clear_events();
        self.tick_revision = self.tick_revision.wrapping_add(1);
        let mut summary = TickSummary {
            events_generation: self.events_generation,
            commands_executed,
            commands_skipped,
            live_node_count: self.node_count() as u32,
            ..TickSummary::default()
        };
        *out_overlay = [0.0; OVERLAY_OUT_WORDS];

        let Some((cid, slot)) = self.resolve_live(root) else {
            return summary;
        };

        let spec = OverlaySpec::decode(params);
        let area = overlay_viewport(spec.target, spec.margin, spec.kind == OVERLAY_KIND_ABSOLUTE);
        let max_h = if spec.max_height.is_finite() {
            clean_dim(spec.max_height)
        } else {
            area.h
        };

        out_overlay[OV_OUT_AREA_X] = area.x;
        out_overlay[OV_OUT_AREA_Y] = area.y;
        out_overlay[OV_OUT_AREA_W] = area.w;
        out_overlay[OV_OUT_AREA_H] = area.h;

        // 1. Fit-content initial measurement within `area.w` (matches `measureRoot(root, area.width, true)`).
        let ideal_w = self.ideal_width(root, Axis::None);
        let fit_w = ideal_w.min(area.w);
        self.allow_island_probe = true;
        self.island_probe_hit = false;
        let desired_h = self.measure_node(root, fit_w, Axis::None, f32::NAN, &mut summary);
        self.allow_island_probe = false;
        let used_probe = self.island_probe_hit;
        self.island_probe_hit = false;
        if summary.need_text_measures > 0 {
            summary.event_words = self.events_len as u32;
            summary.events_generation = self.events_generation;
            summary.live_node_count = self.node_count() as u32;
            return summary;
        }

        let measured_w = self.chunks[cid].geo_f32(slot, HG_MEASURED_W);
        let desired_w = if spec.fill_width { area.w } else { measured_w };

        // 2. Plan overlay box (handles flip/space clamp for anchored overlays).
        let plan = plan_overlay(&spec, area, desired_w, desired_h, max_h);

        // 3. Re-measure if `plan.width` differs from the initial fit width OR if Step 1 relied on
        //    a speculative `probe_width` (ensuring placed JS `textCache.wrapped` always matches final width).
        if (plan.width - measured_w).abs() > 0.0 || used_probe {
            self.measure_node(root, plan.width, Axis::None, f32::NAN, &mut summary);
            if summary.need_text_measures > 0 {
                summary.event_words = self.events_len as u32;
                summary.events_generation = self.events_generation;
                summary.live_node_count = self.node_count() as u32;
                return summary;
            }
        }

        let final_measured_h = self.chunks[cid].geo_f32(slot, HG_MEASURED_H);
        let final_h = if spec.fill_height {
            plan.height
        } else {
            final_measured_h.min(plan.height)
        };

        // 4. Place overlay subtree at local origin (0, 0) with `final_h`.
        let final_w = self.chunks[cid].geo_f32(slot, HG_MEASURED_W);
        self.place_node(root, [0.0, 0.0, final_w, final_h], &mut summary, None);

        // 5. Compute final panel position in overlay coordinates.
        let (panel_x, panel_y) = position_overlay(&spec, &plan, area, plan.width, final_h);
        out_overlay[OV_OUT_PANEL_X] = panel_x;
        out_overlay[OV_OUT_PANEL_Y] = panel_y;
        out_overlay[OV_OUT_PANEL_W] = plan.width;
        out_overlay[OV_OUT_PANEL_H] = final_h;

        summary.event_words = self.events_len as u32;
        summary.events_generation = self.events_generation;
        summary.live_node_count = self.node_count() as u32;
        summary
    }
}
