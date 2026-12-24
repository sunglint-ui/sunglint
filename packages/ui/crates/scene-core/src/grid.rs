//! Pure-Rust 2D CSS-like Grid track solver.
//! Supports `Fixed(px)`, `Fraction(fr)`, and `Auto` tracks on both axes, `columnSpan` / `rowSpan`,
//! fractional `minWidth`/`minHeight` floors (redistributed in `layout_tracks`), and `colGap`/`rowGap`.

use crate::abi::*;
use crate::slot::SlotIndex;

pub const GRID_MAX_INCREMENTAL_DIRTY: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GridTrack {
    Auto,
    Fixed(f32),
    Fraction(f32),
}

#[derive(Clone, Debug, Default)]
pub struct GridSpec {
    pub columns: Vec<GridTrack>,
    pub rows: Vec<GridTrack>,
}

#[derive(Clone, Copy, Debug)]
pub struct GridItem {
    pub child: u32,
    pub column: usize,
    pub row: usize,
    pub column_span: usize,
    pub row_span: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct TrackNeed {
    pub start: usize,
    pub span: usize,
    pub size: f32,
}

#[derive(Clone, Debug)]
pub struct TrackSizing {
    pub gap: f32,
    pub base: Vec<f32>,
    pub weights: Vec<f32>,
    pub total_weight: f32,
    pub base_extent: f32,
    pub natural_extent: f32,
    pub fractional_minimums: Option<Vec<f32>>,
}

#[derive(Clone, Debug)]
pub struct TrackLayout {
    pub sizes: Vec<f32>,
    pub starts: Vec<f32>,
}

#[derive(Clone, Debug)]
pub struct GridMeasuredPlan {
    pub items: Vec<GridItem>,
    pub columns: TrackLayout,
    pub row_tracks: TrackSizing,
    pub all_fixed: bool,
    pub fixed_rows: Option<TrackLayout>,
    pub(crate) item_slots: SlotIndex,
    pub dirty_children: Vec<u32>,
    pub dirty_overflow: bool,
    pub last_place_key: Option<[u32; 3]>,
    pub gaps: [u32; 2],
}

impl GridMeasuredPlan {
    #[inline]
    pub fn record_dirty_child(&mut self, child: u32) {
        if !self.all_fixed || self.dirty_overflow {
            return;
        }
        if self.item_slots.find(child, &self.items, |it| it.child).is_none() {
            self.dirty_overflow = true;
            return;
        }
        if self.dirty_children.contains(&child) {
            return;
        }
        if self.dirty_children.len() >= GRID_MAX_INCREMENTAL_DIRTY {
            self.dirty_overflow = true;
            self.dirty_children.clear();
            return;
        }
        self.dirty_children.push(child);
    }

    #[inline]
    pub fn acknowledge(&mut self) {
        self.dirty_children.clear();
        self.dirty_overflow = false;
    }
}

#[inline]
fn clean_dim(v: f32) -> f32 {
    if v.is_finite() && v > 0.0 { v } else { 0.0 }
}

/// Forward-cursor auto-placement with `columnSpan` and `rowSpan`.
pub fn place_grid_items(
    children: &[u32],
    column_count: usize,
    spans: impl Fn(u32) -> (usize, usize),
) -> Vec<GridItem> {
    place_grid_items_into(children.iter().copied(), Vec::with_capacity(children.len()), column_count, spans)
}

pub(crate) fn place_grid_items_into(
    children: impl Iterator<Item = u32>,
    mut items: Vec<GridItem>,
    column_count: usize,
    spans: impl Fn(u32) -> (usize, usize),
) -> Vec<GridItem> {
    let col_cnt = column_count.max(1);
    let mut occupied_until = vec![0usize; col_cnt];
    let mut column = 0usize;
    let mut row = 0usize;
    items.clear();
    for child in children {
        let (raw_col_span, raw_row_span) = spans(child);
        let column_span = raw_col_span.max(1).min(col_cnt);
        let row_span = raw_row_span.max(1);
        loop {
            if column + column_span > col_cnt {
                column = 0;
                row += 1;
            }
            let end = column + column_span;
            let mut free = column;
            while free < end && occupied_until[free] <= row {
                free += 1;
            }
            if free == end {
                break;
            }
            column = free + 1;
        }
        items.push(GridItem {
            child,
            column,
            row,
            column_span,
            row_span,
        });
        for slot in occupied_until.iter_mut().skip(column).take(column_span) {
            *slot = row + row_span;
        }
        column += column_span;
    }
    items
}

fn fractional_minimums(
    base: &[f32],
    weights: &[f32],
    gap: f32,
    needs: &mut [TrackNeed],
) -> Vec<f32> {
    let mut minimums = base.to_vec();
    needs.sort_by_key(|n| n.span);
    for need in needs.iter() {
        let end = need.start + need.span;
        let mut deficit = need.size - gap * ((need.span - 1) as f32);
        let mut weight = 0.0f32;
        for i in need.start..end {
            deficit -= minimums[i];
            weight += weights[i];
        }
        if deficit <= 0.0 || weight == 0.0 {
            continue;
        }
        for i in need.start..end {
            minimums[i] += deficit * (weights[i] / weight);
        }
    }
    minimums
}

pub fn size_tracks(
    tracks: &[GridTrack],
    gap: f32,
    needs: &[TrackNeed],
    minimums: Option<&mut [TrackNeed]>,
) -> TrackSizing {
    let mut base: Vec<f32> = tracks
        .iter()
        .map(|t| match *t {
            GridTrack::Fixed(px) => clean_dim(px),
            _ => 0.0,
        })
        .collect();
    let weights: Vec<f32> = tracks
        .iter()
        .map(|t| match *t {
            GridTrack::Fraction(fr) => clean_dim(fr),
            _ => 0.0,
        })
        .collect();
    let total_weight: f32 = weights.iter().copied().sum();

    let has_auto = tracks.iter().any(|t| matches!(t, GridTrack::Auto));
    if has_auto {
        for need in needs {
            if need.span == 1 && matches!(tracks[need.start], GridTrack::Auto) {
                if need.size > base[need.start] {
                    base[need.start] = need.size;
                }
            }
        }
        let mut spans: Vec<TrackNeed> = needs.iter().copied().filter(|n| n.span > 1).collect();
        spans.sort_by_key(|n| n.span);
        for need in spans {
            let end = need.start + need.span;
            let mut auto_count = 0usize;
            let mut deficit = need.size - gap * ((need.span - 1) as f32);
            for i in need.start..end {
                if weights[i] > 0.0 {
                    auto_count = 0;
                    break;
                }
                if matches!(tracks[i], GridTrack::Auto) {
                    auto_count += 1;
                }
                deficit -= base[i];
            }
            if auto_count == 0 || deficit <= 0.0 {
                continue;
            }
            let share = deficit / (auto_count as f32);
            for i in need.start..end {
                if matches!(tracks[i], GridTrack::Auto) {
                    base[i] += share;
                }
            }
        }
    }

    let gap_total = if tracks.len() > 1 {
        gap * ((tracks.len() - 1) as f32)
    } else {
        0.0
    };
    let base_extent: f32 = base.iter().copied().sum::<f32>() + gap_total;
    let mut unit = 0.0f32;
    if total_weight > 0.0 {
        for need in needs {
            let mut weight = 0.0f32;
            let mut deficit = need.size - gap * ((need.span - 1) as f32);
            for i in need.start..need.start + need.span {
                weight += weights[i];
                deficit -= base[i];
            }
            if weight > 0.0 {
                let candidate = deficit / weight;
                if candidate > unit {
                    unit = candidate;
                }
            }
        }
    }

    let floors = if total_weight > 0.0 {
        minimums.map(|m| fractional_minimums(&base, &weights, gap, m))
    } else {
        None
    };
    let mut natural_extent = base_extent + unit * total_weight;
    if let Some(ref fl) = floors {
        let floor_extent = fl.iter().copied().sum::<f32>() + gap_total;
        if floor_extent > natural_extent {
            natural_extent = floor_extent;
        }
    }
    TrackSizing {
        gap,
        base,
        weights,
        total_weight,
        base_extent,
        natural_extent,
        fractional_minimums: floors,
    }
}

pub fn layout_tracks(tracks: &TrackSizing, extent: f32) -> TrackLayout {
    let remaining = (extent - tracks.base_extent).max(0.0);
    let unit = if tracks.total_weight > 0.0 {
        remaining / tracks.total_weight
    } else {
        0.0
    };
    let needs_floor_redistribution = tracks.fractional_minimums.as_ref().is_some_and(|floors| {
        floors
            .iter()
            .enumerate()
            .any(|(i, &min_v)| min_v > tracks.base[i] + tracks.weights[i] * unit)
    });

    let sizes: Vec<f32> = if needs_floor_redistribution {
        let floors = tracks.fractional_minimums.as_ref().unwrap();
        let mut weights = tracks.weights.clone();
        let mut rem = remaining;
        let mut total = tracks.total_weight;
        let mut result = tracks.base.clone();
        while total > 0.0 {
            let mut next_rem = rem;
            let mut capped = false;
            for i in 0..tracks.base.len() {
                let w = weights[i];
                if w == 0.0 {
                    continue;
                }
                let proposed = tracks.base[i] + rem * (w / total);
                let clamped = proposed.max(floors[i]);
                result[i] = clamped;
                if clamped == proposed {
                    continue;
                }
                weights[i] = 0.0;
                next_rem -= clamped - tracks.base[i];
                capped = true;
            }
            if !capped {
                break;
            }
            total = weights.iter().copied().sum();
            rem = next_rem;
        }
        result
    } else {
        tracks
            .base
            .iter()
            .enumerate()
            .map(|(i, &b)| b + tracks.weights[i] * unit)
            .collect()
    };

    let mut starts = Vec::with_capacity(sizes.len());
    let mut pos = 0.0f32;
    for &s in &sizes {
        starts.push(pos);
        pos += s + tracks.gap;
    }
    TrackLayout { sizes, starts }
}

#[inline]
pub fn span_extent(layout: &TrackLayout, start: usize, span: usize) -> f32 {
    if span <= 1 {
        return layout.sizes.get(start).copied().unwrap_or(0.0);
    }
    let end = (start + span - 1).min(layout.sizes.len().saturating_sub(1));
    let s0 = layout.starts.get(start).copied().unwrap_or(0.0);
    let s1 = layout.starts.get(end).copied().unwrap_or(0.0);
    let sz1 = layout.sizes.get(end).copied().unwrap_or(0.0);
    s1 - s0 + sz1
}

/// Decode a `CMD_SET_GRID_SPEC` track pair `(tag, val_bits)`.
#[inline]
pub fn decode_grid_track(tag: u32, val_bits: u32) -> GridTrack {
    match tag {
        GRID_TRACK_FIXED => GridTrack::Fixed(f32::from_bits(val_bits)),
        GRID_TRACK_FRACTION => GridTrack::Fraction(f32::from_bits(val_bits)),
        _ => GridTrack::Auto,
    }
}
