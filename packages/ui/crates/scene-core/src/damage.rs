//! Sparse multi-rect viewport damage accumulator (multi-rect covers need a presenter with `maxDamageRects > 1`).
//!
//! - Tracks exact viewport-clipped damage envelope + up to `MAX_DAMAGE_RECTS` (32) disjoint boxes.
//! - Uses overlap + `DAMAGE_SCISSOR_COST` (64 logical px²) transitive merge closure.
//! - Lazily upgrades to a `32×32` bitmask tile grid (`[u32; 32]`) past `MAX_DAMAGE_RECTS` boxes;
//!   `finish` projects into a temporary grid when the caller's limit is smaller.
//! - Compares multi-rect scissor cover cost `(k - 1) * 64 + sum(area)` against both the single
//!   envelope area and the 65% viewport area budget to pick the presenter's
//!   `dirtyRect` / `dirtyRects` cover.

pub const MAX_DAMAGE_RECTS: usize = 32;
pub const DAMAGE_TILE_COUNT: usize = 32;
pub const DAMAGE_SCISSOR_COST: f32 = 64.0;
pub const DAMAGE_AREA_BUDGET_RATIO: f32 = 0.65;

#[inline]
fn rect_area(r: [f32; 4]) -> f32 {
    r[2] * r[3]
}

#[inline]
fn same_rect(a: [f32; 4], b: [f32; 4]) -> bool {
    a[0] == b[0] && a[1] == b[1] && a[2] == b[2] && a[3] == b[3]
}

#[inline]
fn rects_overlap(a: [f32; 4], b: [f32; 4]) -> bool {
    a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
}

#[inline]
fn union_rect(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    let x0 = a[0].min(b[0]);
    let y0 = a[1].min(b[1]);
    let x1 = (a[0] + a[2]).max(b[0] + b[2]);
    let y1 = (a[1] + a[3]).max(b[1] + b[3]);
    [x0, y0, (x1 - x0).max(0.0), (y1 - y0).max(0.0)]
}

#[inline]
fn intersect_viewport(r: [f32; 4], vw: f32, vh: f32) -> [f32; 4] {
    let x0 = r[0].max(0.0);
    let y0 = r[1].max(0.0);
    let x1 = (r[0] + r[2]).min(vw);
    let y1 = (r[1] + r[3]).min(vh);
    let w = x1 - x0;
    let h = y1 - y0;
    if w > 0.0 && h > 0.0 {
        [x0, y0, w, h]
    } else {
        [0.0; 4]
    }
}

/// Transitive overlap + `DAMAGE_SCISSOR_COST` merge closure.
fn insert_merged(boxes: &mut Vec<[f32; 4]>, mut rect: [f32; 4]) {
    let mut i = boxes.len();
    while i > 0 {
        i -= 1;
        let other = boxes[i];
        if same_rect(other, rect) {
            return;
        }
        let merged = union_rect(other, rect);
        if !rects_overlap(other, rect)
            && rect_area(merged) > rect_area(other) + rect_area(rect) + DAMAGE_SCISSOR_COST
        {
            continue;
        }
        boxes.swap_remove(i);
        rect = merged;
        i = boxes.len();
    }
    boxes.push(rect);
}

#[derive(Clone, Debug)]
pub struct DamageAccumulator {
    viewport_w: f32,
    viewport_h: f32,
    full_dirty: bool,
    has_envelope: bool,
    envelope: [f32; 4],
    has_previous: bool,
    previous: [f32; 4],
    boxes: Vec<[f32; 4]>,
    tiles_active: bool,
    tile_rows: [u32; DAMAGE_TILE_COUNT],
    tile_w: f32,
    tile_h: f32,
}

impl Default for DamageAccumulator {
    fn default() -> Self {
        Self::new()
    }
}

impl DamageAccumulator {
    pub fn new() -> Self {
        Self {
            viewport_w: 0.0,
            viewport_h: 0.0,
            full_dirty: true,
            has_envelope: false,
            envelope: [0.0; 4],
            has_previous: false,
            previous: [0.0; 4],
            boxes: Vec::with_capacity(MAX_DAMAGE_RECTS),
            tiles_active: false,
            tile_rows: [0; DAMAGE_TILE_COUNT],
            tile_w: 1.0,
            tile_h: 1.0,
        }
    }

    pub fn reset(&mut self, viewport_w: f32, viewport_h: f32, full_dirty: bool) {
        self.viewport_w = viewport_w.max(0.0);
        self.viewport_h = viewport_h.max(0.0);
        self.full_dirty = full_dirty;
        self.has_envelope = false;
        self.envelope = [0.0; 4];
        self.has_previous = false;
        self.previous = [0.0; 4];
        self.boxes.clear();
        self.tiles_active = false;
        self.tile_rows = [0; DAMAGE_TILE_COUNT];
        self.tile_w = (self.viewport_w / DAMAGE_TILE_COUNT as f32).ceil().max(1.0);
        self.tile_h = (self.viewport_h / DAMAGE_TILE_COUNT as f32).ceil().max(1.0);
    }

    #[inline]
    pub fn mark_full(&mut self) {
        self.full_dirty = true;
    }

    #[inline]
    pub fn is_full_dirty(&self) -> bool {
        self.full_dirty
    }

    #[inline]
    pub fn has_damage(&self) -> bool {
        self.full_dirty || self.has_envelope
    }

    #[inline]
    pub fn envelope(&self) -> Option<[f32; 4]> {
        if self.has_envelope {
            Some(self.envelope)
        } else {
            None
        }
    }

    fn add_to_tiles(&mut self, r: [f32; 4]) {
        let left = ((r[0] / self.tile_w).floor() as i32).clamp(0, (DAMAGE_TILE_COUNT - 1) as i32) as u32;
        let right = (((r[0] + r[2]) / self.tile_w).ceil() as i32).clamp(1, DAMAGE_TILE_COUNT as i32) as u32;
        let right_shift = (DAMAGE_TILE_COUNT as u32).saturating_sub(right);
        let mask = (u32::MAX >> right_shift) & (u32::MAX << left);
        let y0 = ((r[1] / self.tile_h).floor() as i32).clamp(0, (DAMAGE_TILE_COUNT - 1) as i32) as usize;
        let y1 = (((r[1] + r[3]) / self.tile_h).ceil() as i32).clamp(0, DAMAGE_TILE_COUNT as i32) as usize;
        for y in y0..y1 {
            self.tile_rows[y] |= mask;
        }
    }

    pub fn add_rect(&mut self, x: f32, y: f32, w: f32, h: f32) {
        if self.full_dirty || w <= 0.0 || h <= 0.0 {
            return;
        }
        if !(x + w).is_finite() || !(y + h).is_finite() {
            self.full_dirty = true;
            return;
        }
        let clipped = if self.viewport_w > 0.0 && self.viewport_h > 0.0 {
            intersect_viewport([x, y, w, h], self.viewport_w, self.viewport_h)
        } else {
            [x, y, w, h]
        };
        if clipped[2] <= 0.0 || clipped[3] <= 0.0 {
            return;
        }
        if self.has_previous && same_rect(self.previous, clipped) {
            return;
        }
        self.has_previous = true;
        self.previous = clipped;
        if self.has_envelope {
            self.envelope = union_rect(self.envelope, clipped);
        } else {
            self.envelope = clipped;
            self.has_envelope = true;
        }
        if self.tiles_active {
            self.add_to_tiles(clipped);
            return;
        }
        insert_merged(&mut self.boxes, clipped);
        if self.boxes.len() > MAX_DAMAGE_RECTS {
            self.tiles_active = true;
            self.tile_rows = [0; DAMAGE_TILE_COUNT];
            let pending = core::mem::take(&mut self.boxes);
            for b in pending {
                self.add_to_tiles(b);
            }
        }
    }

    /// Resolve optimal damage rectangle cover (`<= limit`, capped at `MAX_DAMAGE_RECTS`),
    /// writing `[x, y, w, h]` per rect into `out_rects` and returning the rect count.
    /// Returns `0` when full redraw is required or no damage was recorded.
    pub fn finish(&self, max_rects: usize, out_rects: &mut [f32]) -> usize {
        if self.full_dirty || !self.has_envelope || self.viewport_w <= 0.0 || self.viewport_h <= 0.0 {
            return 0;
        }
        let max_slots = (out_rects.len() / 4).min(MAX_DAMAGE_RECTS);
        let limit = max_rects.clamp(1, MAX_DAMAGE_RECTS).min(max_slots);
        if limit == 0 {
            return 0;
        }

        let env = intersect_viewport(self.envelope, self.viewport_w, self.viewport_h);
        if env[2] <= 0.0 || env[3] <= 0.0 {
            return 0;
        }
        let budget = self.viewport_w * self.viewport_h * DAMAGE_AREA_BUDGET_RATIO;

        if limit > 1 {
            let mut candidate: Vec<[f32; 4]> = Vec::new();
            let valid = if self.tiles_active {
                self.extract_tile_cover(limit, &mut candidate)
            } else if self.boxes.len() <= limit {
                candidate.extend_from_slice(&self.boxes);
                true
            } else {
                // Re-project boxes into a temporary 32×32 tile grid for the smaller caller limit.
                let mut tmp = Self::new();
                tmp.reset(self.viewport_w, self.viewport_h, false);
                tmp.tiles_active = true;
                for &b in &self.boxes {
                    tmp.add_to_tiles(b);
                }
                tmp.extract_tile_cover(limit, &mut candidate)
            };

            if valid && !candidate.is_empty() && candidate.len() <= limit {
                if candidate.len() == 1 && !self.tiles_active {
                    if rect_area(candidate[0]) < budget {
                        out_rects[0..4].copy_from_slice(&candidate[0]);
                        return 1;
                    }
                    return 0;
                }
                let mut cost = (candidate.len().saturating_sub(1) as f32) * DAMAGE_SCISSOR_COST;
                for &b in &candidate {
                    cost += rect_area(b);
                }
                if cost < budget && cost < rect_area(env) {
                    for (i, b) in candidate.iter().enumerate() {
                        let off = i * 4;
                        out_rects[off..off + 4].copy_from_slice(b);
                    }
                    return candidate.len();
                }
            }
        }

        if rect_area(env) < budget {
            out_rects[0..4].copy_from_slice(&env);
            1
        } else {
            0
        }
    }

    fn extract_tile_cover(&self, limit: usize, out: &mut Vec<[f32; 4]>) -> bool {
        out.clear();
        for y in 0..DAMAGE_TILE_COUNT {
            let row = self.tile_rows[y];
            if row == 0 {
                continue;
            }
            let mut x = 0usize;
            while x < DAMAGE_TILE_COUNT {
                if (row & (1u32 << x)) == 0 {
                    x += 1;
                    continue;
                }
                let start = x;
                x += 1;
                while x < DAMAGE_TILE_COUNT && (row & (1u32 << x)) != 0 {
                    x += 1;
                }
                let tile_rect = intersect_viewport(
                    [
                        (start as f32) * self.tile_w,
                        (y as f32) * self.tile_h,
                        ((x - start) as f32) * self.tile_w,
                        self.tile_h,
                    ],
                    self.viewport_w,
                    self.viewport_h,
                );
                if tile_rect[2] > 0.0 && tile_rect[3] > 0.0 {
                    insert_merged(out, tile_rect);
                    if out.len() > limit {
                        return false;
                    }
                }
            }
        }
        true
    }
}
