//! Spatial projection in painter order. The hit list owns its geometry once;
//! clipped, singular and tracking-only nodes use a separate compact stream.
//! BVH leaves summarize fixed ordinal ranges. Refit is deferred until a hit query.

use crate::abi::*;
use crate::slot::SlotIndex;

const BVH_LEAF_SIZE: usize = 8;
const NO_CLIP: u32 = u32::MAX;

#[derive(Clone, Copy, Debug)]
pub(crate) struct SpatialRecord {
    pub handle: u32,
    pub anchor_idx: u32,
    pub matrix: [f64; 6],
    pub local_origin: [f32; 2],
    pub size: [f32; 2],
    pub vis_aabb: [f64; 4],
    pub flags: u32,
}

#[inline]
pub(crate) fn compute_spatial_flags(
    hidden: bool,
    pointer_none: bool,
    self_box_none: bool,
    matrix: [f64; 6],
    vis_aabb: [f64; 4],
) -> u32 {
    let mut f = 0u32;
    if hidden {
        f |= SPATIAL_FLAG_HIDDEN;
    }
    if invert_affine_f64(matrix).is_some() {
        f |= SPATIAL_FLAG_INVERTIBLE;
    }
    if !hidden && vis_aabb[2] > 0.0 && vis_aabb[3] > 0.0 {
        f |= SPATIAL_FLAG_HAS_VISIBLE;
    }
    if matrix[1] == 0.0 && matrix[2] == 0.0 && matrix[0] == 1.0 && matrix[3] == 1.0 {
        f |= SPATIAL_FLAG_PURE_TRANSLATE;
    }
    if hidden || pointer_none {
        f |= SPATIAL_FLAG_HIT_BLOCKED;
    }
    if self_box_none {
        f |= SPATIAL_FLAG_SELF_BOX_NONE;
    }
    f
}

#[inline]
fn refresh_dynamic_flags(prev: u32, matrix: [f64; 6], vis_aabb: [f64; 4]) -> u32 {
    let mut f = prev & (SPATIAL_FLAG_HIDDEN | SPATIAL_FLAG_HIT_BLOCKED | SPATIAL_FLAG_SELF_BOX_NONE);
    if invert_affine_f64(matrix).is_some() {
        f |= SPATIAL_FLAG_INVERTIBLE;
    }
    if (f & SPATIAL_FLAG_HIDDEN) == 0 && vis_aabb[2] > 0.0 && vis_aabb[3] > 0.0 {
        f |= SPATIAL_FLAG_HAS_VISIBLE;
    }
    if matrix[1] == 0.0 && matrix[2] == 0.0 && matrix[0] == 1.0 && matrix[3] == 1.0 {
        f |= SPATIAL_FLAG_PURE_TRANSLATE;
    }
    f
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct HitShape {
    pub scissor: [f32; 4],
    pub has_scissor: bool,
    pub radii: [f32; 4],
    pub clip_anchor_idx: u32,
    pub kinds: u32,
}

#[derive(Clone, Copy, Debug)]
struct HitItem {
    geo: SpatialRecord,
    shape: HitShape,
}

// No identity, transform or clip in the summary: they are read from the
// current item in the narrow phase. Only these five values can prune a hit.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Summary {
    min_x: f32,
    min_y: f32,
    max_x: f32,
    max_y: f32,
    kinds: u32,
}

impl Summary {
    const EMPTY: Self = Self {
        min_x: f32::INFINITY,
        min_y: f32::INFINITY,
        max_x: f32::NEG_INFINITY,
        max_y: f32::NEG_INFINITY,
        kinds: 0,
    };

    #[inline]
    fn join(self, other: Self) -> Self {
        Self {
            min_x: self.min_x.min(other.min_x),
            min_y: self.min_y.min(other.min_y),
            max_x: self.max_x.max(other.max_x),
            max_y: self.max_y.max(other.max_y),
            kinds: self.kinds | other.kinds,
        }
    }
}

#[derive(Clone, Copy)]
struct Branch {
    summary: Summary,
    dirty: bool,
}

// Implicit complete binary tree. Slot 1 is the root, the right child always
// represents later paint ordinals. No parent pointers or per-item leaf map.
#[derive(Default)]
struct Bvh {
    nodes: Vec<Branch>,
}

impl Bvh {
    fn invalidate(&mut self, ordinal: usize) {
        let mut i = self.nodes.len() / 2 + ordinal / BVH_LEAF_SIZE;
        // A new leaf outside the current capacity forces a rebuild at query time.
        if i >= self.nodes.len() {
            return;
        }
        while i != 0 && !self.nodes[i].dirty {
            self.nodes[i].dirty = true;
            i /= 2;
        }
    }

    fn prepare(&mut self, items: &[HitItem], previous_len: usize) {
        let leaves = items.len().div_ceil(BVH_LEAF_SIZE);
        let capacity = leaves.next_power_of_two();
        if self.nodes.len() != capacity * 2 {
            self.nodes.clear();
            self.nodes.resize(capacity * 2, Branch { summary: Summary::EMPTY, dirty: true });
        } else if previous_len > items.len() {
            // A shorter stream can shrink the last surviving leaf as well.
            for leaf in items.len() / BVH_LEAF_SIZE..previous_len.div_ceil(BVH_LEAF_SIZE).min(capacity) {
                self.invalidate(leaf * BVH_LEAF_SIZE);
            }
        }
        if self.nodes[1].dirty {
            self.refit(1, items);
        }
    }

    fn refit(&mut self, i: usize, items: &[HitItem]) -> Summary {
        if !self.nodes[i].dirty {
            return self.nodes[i].summary;
        }
        let base = self.nodes.len() / 2;
        let summary = if i < base {
            self.refit(i * 2, items).join(self.refit(i * 2 + 1, items))
        } else {
            let start = (i - base) * BVH_LEAF_SIZE;
            let mut acc = Summary::EMPTY;
            for item in &items[start.min(items.len())..(start + BVH_LEAF_SIZE).min(items.len())] {
                let [x, y, w, h] = item.geo.vis_aabb;
                acc = acc.join(Summary {
                    min_x: x as f32,
                    min_y: y as f32,
                    max_x: (x + w) as f32,
                    max_y: (y + h) as f32,
                    kinds: item.shape.kinds,
                });
            }
            acc
        };
        self.nodes[i] = Branch { summary, dirty: false };
        summary
    }
}

#[derive(Default)]
pub struct SpatialHitIndex {
    // Only the prefix [0, len) is live. Keeping the previous suffix until
    // the first query lets a full walk compare summaries by painter ordinal.
    items: Vec<HitItem>,
    len: usize,
    hit_slots: SlotIndex,
    tracked: Vec<SpatialRecord>,
    tracked_slots: SlotIndex,
    bvh: Bvh,
    stack: Vec<usize>,
}

impl SpatialHitIndex {
    pub fn new() -> Self {
        Self { stack: Vec::with_capacity(32), ..Self::default() }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    #[inline]
    pub(crate) fn tracked_len(&self) -> usize {
        self.tracked.len()
    }

    pub fn begin_frame(&mut self) {
        self.len = 0;
        self.tracked.clear();
    }

    #[inline]
    fn hit_slot(&self, handle: u32) -> Option<usize> {
        self.hit_slots.find(handle, &self.items[..self.len], |item| item.geo.handle)
    }

    #[inline]
    fn tracked_slot(&self, handle: u32) -> Option<usize> {
        self.tracked_slots.find(handle, &self.tracked, |rec| rec.handle)
    }

    #[inline]
    pub(crate) fn record(&mut self, geo: SpatialRecord, shape: Option<HitShape>) {
        if let Some(shape) = shape
            && geo.vis_aabb[2] > 0.0 && geo.vis_aabb[3] > 0.0
            && invert_affine_f64(geo.matrix).is_some()
        {
            let i = self.len;
            self.hit_slots.bind(geo.handle, i);
            let item = HitItem { geo, shape };
            if let Some(prev) = self.items.get_mut(i) {
                if !self.bvh.nodes.is_empty()
                    && (prev.geo.vis_aabb != geo.vis_aabb || prev.shape.kinds != shape.kinds)
                {
                    self.bvh.invalidate(i);
                }
                *prev = item;
            } else {
                self.items.push(item);
                self.bvh.invalidate(i);
            }
            self.len += 1;
        } else {
            self.tracked_slots.bind(geo.handle, self.tracked.len());
            self.tracked.push(geo);
        }
    }

    // The last published frame remains queryable between commits. Retiring a
    // handle removes its narrow-phase membership immediately; its old bounds
    // remain a conservative cover until the next projection replaces the item.
    pub(crate) fn retire(&mut self, handle: u32) {
        if let Some(i) = self.hit_slot(handle) {
            self.items[i].geo.handle = NULL_HANDLE;
        } else if let Some(i) = self.tracked_slot(handle) {
            self.tracked[i].handle = NULL_HANDLE;
        }
    }

    /// Only for a validated motion that preserves membership and painter order.
    pub fn update_item_transform(&mut self, handle: u32, world_aabb: [f64; 4], matrix: [f64; 6]) -> bool {
        if let Some(i) = self.hit_slot(handle) {
            if world_aabb[2] <= 0.0 || world_aabb[3] <= 0.0 || invert_affine_f64(matrix).is_none() {
                return false;
            }
            let geo = &mut self.items[i].geo;
            if geo.vis_aabb != world_aabb {
                self.bvh.invalidate(i);
            }
            geo.vis_aabb = world_aabb;
            geo.matrix = matrix;
            geo.flags = refresh_dynamic_flags(geo.flags, matrix, world_aabb);
            return true;
        }
        if let Some(i) = self.tracked_slot(handle) {
            let rec = &mut self.tracked[i];
            rec.matrix = matrix;
            rec.vis_aabb = world_aabb;
            rec.flags = refresh_dynamic_flags(rec.flags, matrix, world_aabb);
        }
        false
    }

    /// Only for a validated leaf resize/reposition that preserves membership and painter order.
    pub fn update_item_geometry(
        &mut self,
        handle: u32,
        local_origin: [f32; 2],
        size: [f32; 2],
        world_aabb: [f64; 4],
        radii: [f32; 4],
    ) -> bool {
        if let Some(i) = self.hit_slot(handle) {
            if world_aabb[2] <= 0.0 || world_aabb[3] <= 0.0 {
                return false;
            }
            let item = &mut self.items[i];
            if item.geo.vis_aabb != world_aabb {
                self.bvh.invalidate(i);
            }
            item.geo.local_origin = local_origin;
            item.geo.size = size;
            item.geo.vis_aabb = world_aabb;
            item.geo.flags = refresh_dynamic_flags(item.geo.flags, item.geo.matrix, world_aabb);
            item.shape.radii = radii;
            return true;
        }
        if let Some(i) = self.tracked_slot(handle) {
            let rec = &mut self.tracked[i];
            rec.local_origin = local_origin;
            rec.size = size;
            rec.vis_aabb = world_aabb;
            rec.flags = refresh_dynamic_flags(rec.flags, rec.matrix, world_aabb);
        }
        false
    }

    /// Batch-update a contiguous range of unclipped descendants sharing one container anchor.
    pub(crate) fn update_range_transform(
        &mut self,
        hit_start: usize,
        hit_end: usize,
        tracked_start: usize,
        tracked_end: usize,
        anchor_idx: u32,
        matrix: [f64; 6],
    ) {
        let live_end = hit_end.min(self.len);
        if hit_start < live_end {
            for item in &mut self.items[hit_start..live_end] {
                if item.geo.handle == NULL_HANDLE || item.geo.anchor_idx != anchor_idx {
                    continue;
                }
                item.geo.matrix = matrix;
                item.geo.vis_aabb = crate::draw::transform_aabb_f64(
                    matrix,
                    item.geo.local_origin[0] as f64,
                    item.geo.local_origin[1] as f64,
                    item.geo.size[0] as f64,
                    item.geo.size[1] as f64,
                );
                item.geo.flags = refresh_dynamic_flags(item.geo.flags, matrix, item.geo.vis_aabb);
            }
            if !self.bvh.nodes.is_empty() {
                let first_leaf = hit_start / BVH_LEAF_SIZE;
                let last_leaf = (live_end - 1) / BVH_LEAF_SIZE;
                for leaf in first_leaf..=last_leaf {
                    self.bvh.invalidate(leaf * BVH_LEAF_SIZE);
                }
            }
        }
        let t_end = tracked_end.min(self.tracked.len());
        if tracked_start < t_end {
            for rec in &mut self.tracked[tracked_start..t_end] {
                if rec.handle == NULL_HANDLE || rec.anchor_idx != anchor_idx {
                    continue;
                }
                rec.matrix = matrix;
                if rec.vis_aabb[2] > 0.0 && rec.vis_aabb[3] > 0.0 {
                    rec.vis_aabb = crate::draw::transform_aabb_f64(
                        matrix,
                        rec.local_origin[0] as f64,
                        rec.local_origin[1] as f64,
                        rec.size[0] as f64,
                        rec.size[1] as f64,
                    );
                }
                rec.flags = refresh_dynamic_flags(rec.flags, matrix, rec.vis_aabb);
            }
        }
    }

    pub fn hit_test(
        &mut self,
        x: f32,
        y: f32,
        filter_mask: u32,
        anchors_words: &[u32],
        out_handles: &mut [u32],
    ) -> usize {
        if out_handles.is_empty() || self.is_empty() || !x.is_finite() || !y.is_finite() {
            return 0;
        }
        self.bvh.prepare(&self.items[..self.len], self.items.len());
        self.items.truncate(self.len);
        let base = self.bvh.nodes.len() / 2;
        self.stack.clear();
        self.stack.push(1);
        let mut written = 0;
        while let Some(i) = self.stack.pop() {
            let node = self.bvh.nodes[i].summary;
            if x < node.min_x || x > node.max_x || y < node.min_y || y > node.max_y
                || (filter_mask != HIT_FILTER_ANY && (node.kinds & filter_mask) == 0)
            {
                continue;
            }
            if i < base {
                self.stack.push(i * 2);
                self.stack.push(i * 2 + 1);
                continue;
            }
            let first = (i - base) * BVH_LEAF_SIZE;
            for item in self.items[first..(first + BVH_LEAF_SIZE).min(self.len)].iter().rev() {
                let [bx, by, w, h] = item.geo.vis_aabb;
                let xf = x as f64;
                let yf = y as f64;
                if xf < bx || xf > bx + w || yf < by || yf > by + h
                    || item.geo.handle == NULL_HANDLE
                    || (filter_mask != HIT_FILTER_ANY && (item.shape.kinds & filter_mask) == 0)
                {
                    continue;
                }
                if point_hits_item(item, x, y, anchors_words).2 {
                    out_handles[written] = item.geo.handle;
                    written += 1;
                    if written == out_handles.len() {
                        return written;
                    }
                }
            }
        }
        written
    }

    pub fn locate_node_point(
        &self,
        handle: u32,
        x: f32,
        y: f32,
        anchors_words: &[u32],
        out: &mut [f32; LOCATE_OUT_WORDS],
    ) -> bool {
        let Some(i) = self.hit_slot(handle) else { return false };
        let item = &self.items[i];
        let (lx, ly, inside) = point_hits_item(item, x, y, anchors_words);
        *out = [lx, ly, item.geo.size[0], item.geo.size[1], if inside { 1.0 } else { 0.0 }];
        true
    }

    pub fn query_world_bounds(&self, handle: u32, out: &mut [f32; WORLD_BOUNDS_OUT_WORDS]) -> bool {
        let Some(i) = self.hit_slot(handle) else { return false };
        let b = self.items[i].geo.vis_aabb;
        *out = [b[0] as f32, b[1] as f32, b[2] as f32, b[3] as f32];
        true
    }

    pub fn query_node_spatial(&self, handle: u32, out: &mut [f64; SPATIAL_OUT_WORDS]) -> bool {
        let rec = if let Some(i) = self.hit_slot(handle) {
            &self.items[i].geo
        } else if let Some(i) = self.tracked_slot(handle) {
            &self.tracked[i]
        } else {
            return false;
        };
        let [a, b, c, d, tx, ty] = rec.matrix;
        let lx = rec.local_origin[0] as f64;
        let ly = rec.local_origin[1] as f64;
        out[..6].copy_from_slice(&[a, b, c, d, a * lx + c * ly + tx, b * lx + d * ly + ty]);
        out[6] = rec.size[0] as f64;
        out[7] = rec.size[1] as f64;
        out[8..12].copy_from_slice(&rec.vis_aabb);
        out[12] = rec.flags as f64;
        true
    }

    pub fn query_drag_regions(&self, out_rects: &mut [f32]) -> usize {
        let mut written = 0;
        for item in &self.items[..self.len] {
            if item.shape.kinds & HIT_FILTER_DRAG_REGION == 0 || item.geo.handle == NULL_HANDLE {
                continue;
            }
            if written >= out_rects.len() / 4 {
                break;
            }
            let b = item.geo.vis_aabb;
            out_rects[written * 4] = b[0] as f32;
            out_rects[written * 4 + 1] = b[1] as f32;
            out_rects[written * 4 + 2] = b[2] as f32;
            out_rects[written * 4 + 3] = b[3] as f32;
            written += 1;
        }
        written
    }
}

#[inline]
pub fn invert_affine_f64(m: [f64; 6]) -> Option<[f64; 6]> {
    if m[1] == 0.0 && m[2] == 0.0 && m[0] == 1.0 && m[3] == 1.0 {
        return Some([1.0, 0.0, 0.0, 1.0, -m[4], -m[5]]);
    }
    let [a, b, c, d, e, f] = m;
    let det = a * d - b * c;
    if det.abs() < 1e-12 || !det.is_finite() {
        return None;
    }
    let inv_det = 1.0 / det;
    Some([
        d * inv_det,
        -b * inv_det,
        -c * inv_det,
        a * inv_det,
        (c * f - d * e) * inv_det,
        (b * e - a * f) * inv_det,
    ])
}

#[inline]
pub fn invert_affine(m: [f32; 6]) -> Option<[f32; 6]> {
    let inv = invert_affine_f64([m[0] as f64, m[1] as f64, m[2] as f64, m[3] as f64, m[4] as f64, m[5] as f64])?;
    Some([inv[0] as f32, inv[1] as f32, inv[2] as f32, inv[3] as f32, inv[4] as f32, inv[5] as f32])
}

#[inline]
fn transform_point(m: [f32; 6], x: f32, y: f32) -> (f32, f32) {
    (
        (m[0] as f64 * x as f64 + m[2] as f64 * y as f64 + m[4] as f64) as f32,
        (m[1] as f64 * x as f64 + m[3] as f64 * y as f64 + m[5] as f64) as f32,
    )
}

/// Exact CSS 4-corner rounded-rect containment, the same test as `insideCorners` in `render/box.ts`.
#[inline]
fn inside_corners(px: f32, py: f32, w: f32, h: f32, radii: [f32; 4]) -> bool {
    let [tl, tr, br, bl] = radii;
    if tl > 0.0 && px < tl && py < tl {
        let dx = tl - px;
        let dy = tl - py;
        if dx * dx + dy * dy > tl * tl {
            return false;
        }
    }
    if tr > 0.0 && px > w - tr && py < tr {
        let dx = px - (w - tr);
        let dy = tr - py;
        if dx * dx + dy * dy > tr * tr {
            return false;
        }
    }
    if br > 0.0 && px > w - br && py > h - br {
        let dx = px - (w - br);
        let dy = py - (h - br);
        if dx * dx + dy * dy > br * br {
            return false;
        }
    }
    if bl > 0.0 && px < bl && py > h - bl {
        let dx = bl - px;
        let dy = py - (h - bl);
        if dx * dx + dy * dy > bl * bl {
            return false;
        }
    }
    true
}

/// Walk nested rotated/rounded clip anchors in `draw.anchors` (`16 u32` per anchor).
fn contains_clip_chain(mut clip_idx: u32, x: f32, y: f32, anchors_words: &[u32]) -> bool {
    let mut guard = 0u32;
    while clip_idx != NO_CLIP && guard < 128 {
        guard += 1;
        let base = (clip_idx as usize) * 16;
        if base + 16 > anchors_words.len() {
            return false;
        }
        let m = [
            f32::from_bits(anchors_words[base]),
            f32::from_bits(anchors_words[base + 1]),
            f32::from_bits(anchors_words[base + 2]),
            f32::from_bits(anchors_words[base + 3]),
            f32::from_bits(anchors_words[base + 4]),
            f32::from_bits(anchors_words[base + 5]),
        ];
        let Some(inv) = invert_affine(m) else {
            return false;
        };
        let (lx, ly) = transform_point(inv, x, y);
        let cx = f32::from_bits(anchors_words[base + 6]);
        let cy = f32::from_bits(anchors_words[base + 7]);
        let cw = f32::from_bits(anchors_words[base + 8]);
        let ch = f32::from_bits(anchors_words[base + 9]);
        if lx < cx || ly < cy || lx >= cx + cw || ly >= cy + ch {
            return false;
        }
        let radii = [
            f32::from_bits(anchors_words[base + 12]),
            f32::from_bits(anchors_words[base + 13]),
            f32::from_bits(anchors_words[base + 14]),
            f32::from_bits(anchors_words[base + 15]),
        ];
        if (radii[0] > 0.0 || radii[1] > 0.0 || radii[2] > 0.0 || radii[3] > 0.0)
            && !inside_corners(lx - cx, ly - cy, cw, ch, radii)
        {
            return false;
        }
        let parent_clip = anchors_words[base + 11];
        if parent_clip == clip_idx {
            break;
        }
        clip_idx = parent_clip;
    }
    true
}

#[inline]
fn point_hits_item(item: &HitItem, x: f32, y: f32, anchors_words: &[u32]) -> (f32, f32, bool) {
    let Some(inv) = invert_affine_f64(item.geo.matrix) else { return (0.0, 0.0, false) };
    let mx = (inv[0] * x as f64 + inv[2] * y as f64 + inv[4]) as f32;
    let my = (inv[1] * x as f64 + inv[3] * y as f64 + inv[5]) as f32;
    let lx = mx - item.geo.local_origin[0];
    let ly = my - item.geo.local_origin[1];
    let in_scissor = !item.shape.has_scissor
        || (x >= item.shape.scissor[0]
            && x < item.shape.scissor[0] + item.shape.scissor[2]
            && y >= item.shape.scissor[1]
            && y < item.shape.scissor[1] + item.shape.scissor[3]);
    let inside = lx >= 0.0
        && ly >= 0.0
        && lx < item.geo.size[0]
        && ly < item.geo.size[1]
        && in_scissor
        && inside_corners(lx, ly, item.geo.size[0], item.geo.size[1], item.shape.radii)
        && (item.shape.clip_anchor_idx == NO_CLIP || contains_clip_chain(item.shape.clip_anchor_idx, x, y, anchors_words));
    (lx, ly, inside)
}

#[cfg(test)]
mod tests;
