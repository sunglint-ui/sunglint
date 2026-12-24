//! O(dirty) frames: patch the previous frame's tables without walking the tree.
//!
//! Preflight evaluates every dirty handle first and returns `None` so that `frame` falls back to a
//! full walk. The commit repeats the same projections, so its own `?` exits are not expected.
//! Container transforms defer their snapshot and hit-index refresh to
//! `flush_pending_container_transforms`, which every reader of that data calls first.

use crate::abi::*;
use crate::store::SoASceneCore;
use super::math::{
    aabb_to_f32, clean_non_neg, encode_anchor_record, intersect_rect, intersect_rect_f64,
    matrix_f32_bits, transform_aabb_f64, unpack_rgba,
};
use super::summary::DrawSummary;

impl SoASceneCore {
    #[inline]
    pub(crate) fn flush_pending_container_transforms(&mut self) {
        if !self.draw.has_pending_container_sync {
            return;
        }
        self.draw.has_pending_container_sync = false;
        let prev_len = self.draw.prev_painted.len();
        for entry in &mut self.draw.container_transform_inplace {
            if !entry.pending_sync {
                continue;
            }
            entry.pending_sync = false;
            let m = entry.current_matrix;
            let m_bits = matrix_f32_bits(m);
            let rs = entry.rect_start as usize;
            let re = (entry.rect_end as usize).min(prev_len);
            if rs < re {
                for snap in &mut self.draw.prev_painted[rs..re] {
                    if snap.anchor_idx != entry.anchor_idx {
                        continue;
                    }
                    snap.matrix_bits = m_bits;
                    let dmg = aabb_to_f32(transform_aabb_f64(
                        m,
                        (snap.x + snap.ink_ox) as f64,
                        (snap.y + snap.ink_oy) as f64,
                        snap.ink_w as f64,
                        snap.ink_h as f64,
                    ));
                    snap.dmg_x = dmg[0];
                    snap.dmg_y = dmg[1];
                    snap.dmg_w = dmg[2];
                    snap.dmg_h = dmg[3];
                }
            }
            self.draw.spatial.update_range_transform(
                entry.hit_start as usize,
                entry.hit_end as usize,
                entry.tracked_start as usize,
                entry.tracked_end as usize,
                entry.anchor_idx,
                m,
            );
        }
    }

    /// Try an O(dirty) in-place patch instead of a full walk. Handles fill colors, pinned sticky
    /// offsets, simple leaf geometry, and leaf or container transforms; returns `None` when a full
    /// walk is required.
    pub(super) fn try_emit_inplace_paint_fast_path(&mut self, root: u32) -> Option<DrawSummary> {
        if self.draw.needs_full_walk || !self.draw.has_prev_frame || self.draw.last_root != root {
            return None;
        }
        // Flush deferred container anchor transforms before any paint/sticky/geo preflight reads `prev_painted`.
        if self.draw.has_pending_container_sync
            && (!self.draw.dirty_paint_handles.is_empty()
                || !self.draw.dirty_sticky_handles.is_empty()
                || !self.draw.dirty_geo_handles.is_empty())
        {
            self.flush_pending_container_transforms();
        }
        // Validate every dirty paint handle before mutating GPU tables.
        for i in 0..self.draw.dirty_paint_handles.len() {
            let h = self.draw.dirty_paint_handles[i];
            let (cid, slot) = self.resolve_live(h)?;
            let prev = &self.draw.prev_painted[self.draw.painted_index(h)?];
            if prev.fill_quad_idx == u32::MAX || prev.composition_id != 0 {
                return None;
            }
            let chunk = &self.chunks[cid];
            let raw_flags = chunk.paint_u32(slot, HP_PAINT_FLAGS);
            let border_color = chunk.paint_u32(slot, HP_BORDER_COLOR);
            let border_w_bits = chunk.paint_u32(slot, HP_BORDER_WIDTH);
            let radius_bits = chunk.paint_u32(slot, HP_RADIUS);
            if raw_flags != prev.raw_paint_flags
                || border_color != prev.border_color
                || border_w_bits != prev.border_w_bits
                || radius_bits != prev.radius_bits
            {
                return None;
            }
        }

        // Preflight and commit use exactly the same coordinates and clip test.
        for &h in &self.draw.dirty_sticky_handles {
            self.draw.sticky(h)?.project(self.node_presentations.get(&h)?.sticky_offset)?;
        }

        // Preflight dirty leaf geometry handles (simple solid-fill leaves whose parent clip does not flip).
        for &h in &self.draw.dirty_geo_handles {
            let (cid, slot) = self.resolve_live(h)?;
            let prev = &self.draw.prev_painted[self.draw.painted_index(h)?];
            if prev.fill_quad_idx == u32::MAX
                || prev.composition_id != 0
                || (prev.paint_flags >> 16) != 0
                || (prev.raw_paint_flags
                    & (SOA_PAINT_HAS_BORDER | SOA_PAINT_HAS_COLD | SOA_PAINT_IS_TEXT | SOA_PAINT_HAS_EXTERNAL))
                    != 0
            {
                return None;
            }
            let chunk = &self.chunks[cid];
            let topo = chunk.topo();
            let t_base = slot * SOA_TOPO_STRIDE;
            if topo[t_base + TOPO_FIRST_CHILD] != NULL_HANDLE {
                return None;
            }
            if (prev.raw_paint_flags & SOA_PAINT_HAS_PRESENTATION) != 0 {
                let p = self.node_presentations.get(&h)?;
                if (p.flags
                    & (PRES_FLAG_TRANSFORM
                        | PRES_FLAG_STICKY_TOP
                        | PRES_FLAG_STICKY_BOTTOM
                        | PRES_FLAG_COMPOSITION
                        | PRES_FLAG_BACKFACE_CULLED
                        | PRES_FLAG_HIDDEN
                        | PRES_FLAG_ZERO_OPACITY))
                    != 0
                {
                    return None;
                }
            }
            let x = chunk.geo_f32(slot, HG_BOUNDS_X);
            let y = chunk.geo_f32(slot, HG_BOUNDS_Y);
            let w = chunk.geo_f32(slot, HG_BOUNDS_W);
            let h_dim = chunk.geo_f32(slot, HG_BOUNDS_H);
            if !(w > 0.0 && h_dim > 0.0) {
                return None;
            }
            let parent = topo[t_base + TOPO_PARENT];
            if parent != NULL_HANDLE {
                let (pc, ps) = self.resolve_live(parent)?;
                let p_chunk = &self.chunks[pc];
                let p_kf = p_chunk.topo()[ps * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS];
                if (p_kf & SOA_FLAG_CONTAINER) != 0 {
                    let p_pres = self.node_presentations.get(&parent).map_or(0, |p| p.flags);
                    if (p_pres & (PRES_FLAG_CLIP | PRES_FLAG_NO_IMPLICIT_CLIP)) == 0 {
                        let px = p_chunk.geo_f32(ps, HG_BOUNDS_X);
                        let py = p_chunk.geo_f32(ps, HG_BOUNDS_Y);
                        let pw = p_chunk.geo_f32(ps, HG_BOUNDS_W);
                        let ph = p_chunk.geo_f32(ps, HG_BOUNDS_H);
                        let old_x = prev.base_x + prev.x;
                        let old_y = prev.base_y + prev.y;
                        let old_out = old_x < px || old_y < py || old_x + prev.w > px + pw || old_y + prev.h > py + ph;
                        let new_out = x < px || y < py || x + w > px + pw || y + h_dim > py + ph;
                        if old_out || new_out {
                            return None;
                        }
                    }
                }
            }
            let matrix = prev.matrix_bits.map(|b| f32::from_bits(b) as f64);
            let lx = x - prev.base_x;
            let ly = y - prev.base_y;
            let world = aabb_to_f32(transform_aabb_f64(matrix, lx as f64, ly as f64, w as f64, h_dim as f64));
            let clipped = if prev.scissor_bits[0] != 0 {
                let sc = [
                    f32::from_bits(prev.scissor_bits[1]),
                    f32::from_bits(prev.scissor_bits[2]),
                    f32::from_bits(prev.scissor_bits[3]),
                    f32::from_bits(prev.scissor_bits[4]),
                ];
                intersect_rect(world, sc)
            } else {
                world
            };
            if !(clipped[2] > 0.0 && clipped[3] > 0.0) {
                return None;
            }
        }

        // Preflight dirty leaf or container transform handles.
        let has_dirty_geo = !self.draw.dirty_geo_handles.is_empty();
        for &h in &self.draw.dirty_transform_handles {
            let p = self.node_presentations.get(&h)?;
            if let Some(entry) = self.draw.transform_entry(h) {
                entry.project(p)?;
            } else if let Some(cidx) = self.draw.container_transform_idx(h) {
                if has_dirty_geo {
                    return None;
                }
                let centry = self.draw.container_transform_inplace[cidx];
                let new_parent_m = centry.project_matrix(p)?;
                for nidx in centry.nested_transform_start as usize..centry.nested_transform_end as usize {
                    let mut nentry = self.draw.transform_inplace[nidx];
                    nentry.parent_matrix = new_parent_m;
                    let np = self.node_presentations.get(&nentry.handle)?;
                    nentry.project(np)?;
                }
            } else {
                return None;
            }
        }

        // Every dirty handle passed its preflight (fill, sticky, leaf geometry, transform) -> patch tables in O(dirty).
        let (vp_w, vp_h) = self
            .resolve_live(root)
            .map(|(rc, rs)| {
                (
                    self.chunks[rc].geo_f32(rs, HG_BOUNDS_W),
                    self.chunks[rc].geo_f32(rs, HG_BOUNDS_H),
                )
            })
            .unwrap_or((0.0, 0.0));
        self.draw.damage.reset(vp_w, vp_h, false);
        self.draw.overlay_damage.reset(vp_w, vp_h, false);
        self.draw.comp_dirty.clear();
        self.draw.order.begin_frame();
        self.draw.instances.begin_frame();
        self.draw.rects.begin_frame();
        self.draw.anchors.begin_frame();
        self.draw.batches.begin_frame();
        if !self.draw.stable_slots_active {
            let has_scroll_offset = self
                .node_presentations
                .values()
                .any(|p| (p.flags & PRES_FLAG_SCROLL) != 0 && (p.scroll_x != 0.0 || p.scroll_y != 0.0));
            if has_scroll_offset {
                self.draw.gpu_slots.clear();
                self.draw.stable_slots_active = true;
            }
        }
        if self.draw.stable_slots_active {
            self.draw.gpu_slots.begin_frame();
        }

        let mut dmg_min_x = f32::INFINITY;
        let mut dmg_min_y = f32::INFINITY;
        let mut dmg_max_x = f32::NEG_INFINITY;
        let mut dmg_max_y = f32::NEG_INFINITY;
        let mut content_dirty = false;
        let mut overlay_dirty = false;
        let content_rect_limit = self.draw.last_content_rect_count as usize;

        for i in 0..self.draw.dirty_paint_handles.len() {
            let h = self.draw.dirty_paint_handles[i];
            let (cid, slot) = self.resolve_live(h)?;
            let fill_rgba = self.chunks[cid].paint_u32(slot, HP_FILL_COLOR);
            let rect_idx = self.draw.painted_index(h)?;
            let prev = &mut self.draw.prev_painted[rect_idx];
            if prev.fill != fill_rgba {
                prev.fill = fill_rgba;
                if rect_idx < content_rect_limit {
                    content_dirty = true;
                } else {
                    overlay_dirty = true;
                }
                let c = unpack_rgba(fill_rgba);
                let inst: [u32; 12] = [
                    0,
                    0,
                    prev.w.to_bits(),
                    prev.h.to_bits(),
                    c[0].to_bits(),
                    c[1].to_bits(),
                    c[2].to_bits(),
                    c[3].to_bits(),
                    0,
                    prev.fill_rot_or_bop,
                    prev.rect_slot,
                    prev.fill_kind,
                ];
                self.draw.instances.write_record_12(prev.fill_quad_idx as usize, &inst);
                if prev.dmg_w > 0.0 && prev.dmg_h > 0.0 {
                    if rect_idx < content_rect_limit {
                        if prev.dmg_x < dmg_min_x { dmg_min_x = prev.dmg_x; }
                        if prev.dmg_y < dmg_min_y { dmg_min_y = prev.dmg_y; }
                        if prev.dmg_x + prev.dmg_w > dmg_max_x { dmg_max_x = prev.dmg_x + prev.dmg_w; }
                        if prev.dmg_y + prev.dmg_h > dmg_max_y { dmg_max_y = prev.dmg_y + prev.dmg_h; }
                        self.draw.damage.add_rect(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                    } else {
                        self.draw.overlay_damage.add_rect(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                    }
                }
            }
        }
        self.draw.dirty_paint_handles.clear();

        for i in 0..self.draw.dirty_sticky_handles.len() {
            let h = self.draw.dirty_sticky_handles[i];
            let entry = self.draw.sticky(h)?;
            let (world_m, clipped_f64) = entry.project(self.node_presentations.get(&h)?.sticky_offset)?;
            let clipped = aabb_to_f32(clipped_f64);
            let new_bits = matrix_f32_bits(world_m);
            let rect_idx = entry.rect_idx as usize;
            let prev = &mut self.draw.prev_painted[rect_idx];
            if prev.matrix_bits != new_bits {
                let rec = encode_anchor_record(
                    world_m,
                    [0.0; 4],
                    entry.parent_clip_index,
                    entry.parent_clip_index,
                    [0.0; 4],
                );
                self.draw.anchors.write_record_16(entry.anchor_idx as usize, &rec);
                if rect_idx < content_rect_limit {
                    content_dirty = true;
                    if prev.dmg_w > 0.0 && prev.dmg_h > 0.0 {
                        if prev.dmg_x < dmg_min_x { dmg_min_x = prev.dmg_x; }
                        if prev.dmg_y < dmg_min_y { dmg_min_y = prev.dmg_y; }
                        if prev.dmg_x + prev.dmg_w > dmg_max_x { dmg_max_x = prev.dmg_x + prev.dmg_w; }
                        if prev.dmg_y + prev.dmg_h > dmg_max_y { dmg_max_y = prev.dmg_y + prev.dmg_h; }
                        self.draw.damage.add_rect(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                    }
                    if clipped[2] > 0.0 && clipped[3] > 0.0 {
                        if clipped[0] < dmg_min_x { dmg_min_x = clipped[0]; }
                        if clipped[1] < dmg_min_y { dmg_min_y = clipped[1]; }
                        if clipped[0] + clipped[2] > dmg_max_x { dmg_max_x = clipped[0] + clipped[2]; }
                        if clipped[1] + clipped[3] > dmg_max_y { dmg_max_y = clipped[1] + clipped[3]; }
                        self.draw.damage.add_rect(clipped[0], clipped[1], clipped[2], clipped[3]);
                    }
                } else {
                    overlay_dirty = true;
                    if prev.dmg_w > 0.0 && prev.dmg_h > 0.0 {
                        self.draw.overlay_damage.add_rect(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                    }
                    if clipped[2] > 0.0 && clipped[3] > 0.0 {
                        self.draw.overlay_damage.add_rect(clipped[0], clipped[1], clipped[2], clipped[3]);
                    }
                }
                prev.matrix_bits = new_bits;
                prev.dmg_x = clipped[0];
                prev.dmg_y = clipped[1];
                prev.dmg_w = clipped[2];
                prev.dmg_h = clipped[3];
            }
            self.draw.spatial.update_item_transform(h, clipped_f64, world_m);
        }
        self.draw.dirty_sticky_handles.clear();

        for i in 0..self.draw.dirty_geo_handles.len() {
            let h = self.draw.dirty_geo_handles[i];
            let (cid, slot) = self.resolve_live(h)?;
            let rect_idx = self.draw.painted_index(h)?;
            let chunk = &self.chunks[cid];
            let x = chunk.geo_f32(slot, HG_BOUNDS_X);
            let y = chunk.geo_f32(slot, HG_BOUNDS_Y);
            let w = chunk.geo_f32(slot, HG_BOUNDS_W);
            let h_dim = chunk.geo_f32(slot, HG_BOUNDS_H);
            let prev = &mut self.draw.prev_painted[rect_idx];
            let lx = x - prev.base_x;
            let ly = y - prev.base_y;
            if prev.x.to_bits() != lx.to_bits()
                || prev.y.to_bits() != ly.to_bits()
                || prev.w.to_bits() != w.to_bits()
                || prev.h.to_bits() != h_dim.to_bits()
            {
                let radius = clean_non_neg(f32::from_bits(prev.radius_bits)).min(0.5 * w.min(h_dim));
                let placement: [u32; 12] = [
                    lx.to_bits(),
                    ly.to_bits(),
                    w.to_bits(),
                    h_dim.to_bits(),
                    radius.to_bits(),
                    0,
                    prev.anchor_idx,
                    0,
                    0,
                    0,
                    0,
                    0,
                ];
                self.draw.rects.write_record_12(prev.rect_slot as usize, &placement);
                let c = unpack_rgba(prev.fill);
                let inst: [u32; 12] = [
                    0,
                    0,
                    w.to_bits(),
                    h_dim.to_bits(),
                    c[0].to_bits(),
                    c[1].to_bits(),
                    c[2].to_bits(),
                    c[3].to_bits(),
                    0,
                    prev.fill_rot_or_bop,
                    prev.rect_slot,
                    prev.fill_kind,
                ];
                self.draw.instances.write_record_12(prev.fill_quad_idx as usize, &inst);
                let matrix = prev.matrix_bits.map(|b| f32::from_bits(b) as f64);
                let world_f64 = transform_aabb_f64(matrix, lx as f64, ly as f64, w as f64, h_dim as f64);
                let clipped_f64 = if prev.scissor_bits[0] != 0 {
                    let sc = [
                        f32::from_bits(prev.scissor_bits[1]) as f64,
                        f32::from_bits(prev.scissor_bits[2]) as f64,
                        f32::from_bits(prev.scissor_bits[3]) as f64,
                        f32::from_bits(prev.scissor_bits[4]) as f64,
                    ];
                    intersect_rect_f64(world_f64, sc)
                } else {
                    world_f64
                };
                let clipped = aabb_to_f32(clipped_f64);
                if rect_idx < content_rect_limit {
                    content_dirty = true;
                    if prev.dmg_w > 0.0 && prev.dmg_h > 0.0 {
                        if prev.dmg_x < dmg_min_x { dmg_min_x = prev.dmg_x; }
                        if prev.dmg_y < dmg_min_y { dmg_min_y = prev.dmg_y; }
                        if prev.dmg_x + prev.dmg_w > dmg_max_x { dmg_max_x = prev.dmg_x + prev.dmg_w; }
                        if prev.dmg_y + prev.dmg_h > dmg_max_y { dmg_max_y = prev.dmg_y + prev.dmg_h; }
                        self.draw.damage.add_rect(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                    }
                    if clipped[2] > 0.0 && clipped[3] > 0.0 {
                        if clipped[0] < dmg_min_x { dmg_min_x = clipped[0]; }
                        if clipped[1] < dmg_min_y { dmg_min_y = clipped[1]; }
                        if clipped[0] + clipped[2] > dmg_max_x { dmg_max_x = clipped[0] + clipped[2]; }
                        if clipped[1] + clipped[3] > dmg_max_y { dmg_max_y = clipped[1] + clipped[3]; }
                        self.draw.damage.add_rect(clipped[0], clipped[1], clipped[2], clipped[3]);
                    }
                } else {
                    overlay_dirty = true;
                    if prev.dmg_w > 0.0 && prev.dmg_h > 0.0 {
                        self.draw.overlay_damage.add_rect(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                    }
                    if clipped[2] > 0.0 && clipped[3] > 0.0 {
                        self.draw.overlay_damage.add_rect(clipped[0], clipped[1], clipped[2], clipped[3]);
                    }
                }
                prev.x = lx;
                prev.y = ly;
                prev.w = w;
                prev.h = h_dim;
                prev.ink_ox = 0.0;
                prev.ink_oy = 0.0;
                prev.ink_w = w;
                prev.ink_h = h_dim;
                prev.dmg_x = clipped[0];
                prev.dmg_y = clipped[1];
                prev.dmg_w = clipped[2];
                prev.dmg_h = clipped[3];
                self.draw.spatial.update_item_geometry(h, [lx, ly], [w, h_dim], clipped_f64, [radius; 4]);
                for centry in &mut self.draw.container_transform_inplace {
                    if rect_idx >= centry.rect_start as usize && rect_idx < centry.rect_end as usize {
                        if lx < centry.local_ink_min_x { centry.local_ink_min_x = lx; }
                        if ly < centry.local_ink_min_y { centry.local_ink_min_y = ly; }
                        if lx + w > centry.local_ink_max_x { centry.local_ink_max_x = lx + w; }
                        if ly + h_dim > centry.local_ink_max_y { centry.local_ink_max_y = ly + h_dim; }
                        centry.prev_world_dmg = centry.world_damage(centry.current_matrix);
                    }
                }
            }
        }
        self.draw.dirty_geo_handles.clear();

        for i in 0..self.draw.dirty_transform_handles.len() {
            let h = self.draw.dirty_transform_handles[i];
            if let Some(entry) = self.draw.transform_entry(h) {
                let (world_m, clipped_f64) = entry.project(self.node_presentations.get(&h)?)?;
                let clipped = aabb_to_f32(clipped_f64);
                let new_bits = matrix_f32_bits(world_m);
                let rect_idx = entry.rect_idx as usize;
                let prev = &mut self.draw.prev_painted[rect_idx];
                if prev.matrix_bits != new_bits {
                    let rec = encode_anchor_record(
                        world_m,
                        [0.0; 4],
                        entry.parent_clip_index,
                        entry.parent_clip_index,
                        [0.0; 4],
                    );
                    self.draw.anchors.write_record_16(entry.anchor_idx as usize, &rec);
                    if rect_idx < content_rect_limit {
                        content_dirty = true;
                        if prev.dmg_w > 0.0 && prev.dmg_h > 0.0 {
                            if prev.dmg_x < dmg_min_x { dmg_min_x = prev.dmg_x; }
                            if prev.dmg_y < dmg_min_y { dmg_min_y = prev.dmg_y; }
                            if prev.dmg_x + prev.dmg_w > dmg_max_x { dmg_max_x = prev.dmg_x + prev.dmg_w; }
                            if prev.dmg_y + prev.dmg_h > dmg_max_y { dmg_max_y = prev.dmg_y + prev.dmg_h; }
                            self.draw.damage.add_rect(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                        }
                        if clipped[2] > 0.0 && clipped[3] > 0.0 {
                            if clipped[0] < dmg_min_x { dmg_min_x = clipped[0]; }
                            if clipped[1] < dmg_min_y { dmg_min_y = clipped[1]; }
                            if clipped[0] + clipped[2] > dmg_max_x { dmg_max_x = clipped[0] + clipped[2]; }
                            if clipped[1] + clipped[3] > dmg_max_y { dmg_max_y = clipped[1] + clipped[3]; }
                            self.draw.damage.add_rect(clipped[0], clipped[1], clipped[2], clipped[3]);
                        }
                    } else {
                        overlay_dirty = true;
                        if prev.dmg_w > 0.0 && prev.dmg_h > 0.0 {
                            self.draw.overlay_damage.add_rect(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                        }
                        if clipped[2] > 0.0 && clipped[3] > 0.0 {
                            self.draw.overlay_damage.add_rect(clipped[0], clipped[1], clipped[2], clipped[3]);
                        }
                    }
                    prev.matrix_bits = new_bits;
                    prev.dmg_x = clipped[0];
                    prev.dmg_y = clipped[1];
                    prev.dmg_w = clipped[2];
                    prev.dmg_h = clipped[3];
                }
                self.draw.spatial.update_item_transform(h, clipped_f64, world_m);
            } else if let Some(cidx) = self.draw.container_transform_idx(h) {
                let p = self.node_presentations.get(&h)?;
                let world_m = self.draw.container_transform_inplace[cidx].project_matrix(p)?;
                let entry = &mut self.draw.container_transform_inplace[cidx];
                let f64_changed = entry.current_matrix.map(f64::to_bits) != world_m.map(f64::to_bits);
                if f64_changed {
                    let f32_changed = matrix_f32_bits(entry.current_matrix) != matrix_f32_bits(world_m);
                    if f32_changed {
                        let rec = encode_anchor_record(
                            world_m,
                            [0.0; 4],
                            entry.parent_clip_index,
                            entry.parent_clip_index,
                            [0.0; 4],
                        );
                        self.draw.anchors.write_record_16(entry.anchor_idx as usize, &rec);
                        let old_dmg = entry.prev_world_dmg;
                        let new_dmg = entry.world_damage(world_m);
                        if !entry.is_overlay {
                            content_dirty = true;
                            if old_dmg[2] > 0.0 && old_dmg[3] > 0.0 {
                                if old_dmg[0] < dmg_min_x { dmg_min_x = old_dmg[0]; }
                                if old_dmg[1] < dmg_min_y { dmg_min_y = old_dmg[1]; }
                                if old_dmg[0] + old_dmg[2] > dmg_max_x { dmg_max_x = old_dmg[0] + old_dmg[2]; }
                                if old_dmg[1] + old_dmg[3] > dmg_max_y { dmg_max_y = old_dmg[1] + old_dmg[3]; }
                                self.draw.damage.add_rect(old_dmg[0], old_dmg[1], old_dmg[2], old_dmg[3]);
                            }
                            if new_dmg[2] > 0.0 && new_dmg[3] > 0.0 {
                                if new_dmg[0] < dmg_min_x { dmg_min_x = new_dmg[0]; }
                                if new_dmg[1] < dmg_min_y { dmg_min_y = new_dmg[1]; }
                                if new_dmg[0] + new_dmg[2] > dmg_max_x { dmg_max_x = new_dmg[0] + new_dmg[2]; }
                                if new_dmg[1] + new_dmg[3] > dmg_max_y { dmg_max_y = new_dmg[1] + new_dmg[3]; }
                                self.draw.damage.add_rect(new_dmg[0], new_dmg[1], new_dmg[2], new_dmg[3]);
                            }
                        } else {
                            overlay_dirty = true;
                            if old_dmg[2] > 0.0 && old_dmg[3] > 0.0 {
                                self.draw.overlay_damage.add_rect(old_dmg[0], old_dmg[1], old_dmg[2], old_dmg[3]);
                            }
                            if new_dmg[2] > 0.0 && new_dmg[3] > 0.0 {
                                self.draw.overlay_damage.add_rect(new_dmg[0], new_dmg[1], new_dmg[2], new_dmg[3]);
                            }
                        }
                        entry.prev_world_dmg = new_dmg;
                    }
                    entry.current_matrix = world_m;
                    entry.pending_sync = true;
                    let n_start = entry.nested_transform_start as usize;
                    let n_end = entry.nested_transform_end as usize;
                    let is_ov = entry.is_overlay;
                    self.draw.has_pending_container_sync = true;
                    for nidx in n_start..n_end {
                        self.draw.transform_inplace[nidx].parent_matrix = world_m;
                        let nentry = self.draw.transform_inplace[nidx];
                        let (child_m, child_clipped_f64) = nentry.project(self.node_presentations.get(&nentry.handle)?)?;
                        let child_clipped = aabb_to_f32(child_clipped_f64);
                        let child_bits = matrix_f32_bits(child_m);
                        let c_rect_idx = nentry.rect_idx as usize;
                        let c_prev = &mut self.draw.prev_painted[c_rect_idx];
                        if c_prev.matrix_bits != child_bits {
                            let crec = encode_anchor_record(
                                child_m,
                                [0.0; 4],
                                nentry.parent_clip_index,
                                nentry.parent_clip_index,
                                [0.0; 4],
                            );
                            self.draw.anchors.write_record_16(nentry.anchor_idx as usize, &crec);
                            if !is_ov {
                                if c_prev.dmg_w > 0.0 && c_prev.dmg_h > 0.0 {
                                    if c_prev.dmg_x < dmg_min_x { dmg_min_x = c_prev.dmg_x; }
                                    if c_prev.dmg_y < dmg_min_y { dmg_min_y = c_prev.dmg_y; }
                                    if c_prev.dmg_x + c_prev.dmg_w > dmg_max_x { dmg_max_x = c_prev.dmg_x + c_prev.dmg_w; }
                                    if c_prev.dmg_y + c_prev.dmg_h > dmg_max_y { dmg_max_y = c_prev.dmg_y + c_prev.dmg_h; }
                                    self.draw.damage.add_rect(c_prev.dmg_x, c_prev.dmg_y, c_prev.dmg_w, c_prev.dmg_h);
                                }
                                if child_clipped[2] > 0.0 && child_clipped[3] > 0.0 {
                                    if child_clipped[0] < dmg_min_x { dmg_min_x = child_clipped[0]; }
                                    if child_clipped[1] < dmg_min_y { dmg_min_y = child_clipped[1]; }
                                    if child_clipped[0] + child_clipped[2] > dmg_max_x { dmg_max_x = child_clipped[0] + child_clipped[2]; }
                                    if child_clipped[1] + child_clipped[3] > dmg_max_y { dmg_max_y = child_clipped[1] + child_clipped[3]; }
                                    self.draw.damage.add_rect(child_clipped[0], child_clipped[1], child_clipped[2], child_clipped[3]);
                                }
                            } else {
                                if c_prev.dmg_w > 0.0 && c_prev.dmg_h > 0.0 {
                                    self.draw.overlay_damage.add_rect(c_prev.dmg_x, c_prev.dmg_y, c_prev.dmg_w, c_prev.dmg_h);
                                }
                                if child_clipped[2] > 0.0 && child_clipped[3] > 0.0 {
                                    self.draw.overlay_damage.add_rect(child_clipped[0], child_clipped[1], child_clipped[2], child_clipped[3]);
                                }
                            }
                            c_prev.matrix_bits = child_bits;
                            c_prev.dmg_x = child_clipped[0];
                            c_prev.dmg_y = child_clipped[1];
                            c_prev.dmg_w = child_clipped[2];
                            c_prev.dmg_h = child_clipped[3];
                        }
                        self.draw.spatial.update_item_transform(nentry.handle, child_clipped_f64, child_m);
                    }
                }
            }
        }
        self.draw.dirty_transform_handles.clear();

        let qc = self.draw.last_quad_count as usize;
        let ic = self.draw.last_instance_count as usize;
        let rc = self.draw.last_rect_count as usize;
        let rsc = self.draw.last_rect_slot_count as usize;
        let ac = self.draw.last_anchor_count as usize;
        let bc = self.draw.last_batch_count as usize;
        let (inst_ds, inst_de) = self.draw.instances.finish_frame(ic, false);
        let (rect_ds, rect_de) = self.draw.rects.finish_frame(rsc, false);
        let (anc_ds, anc_de) = self.draw.anchors.finish_frame(ac, false);
        let mut summary = DrawSummary {
            quad_count: qc as u32,
            instance_count: ic as u32,
            rect_count: rc as u32,
            rect_slot_count: rsc as u32,
            anchor_count: ac as u32,
            order_gen: self.draw.order.generation(),
            instances_gen: self.draw.instances.generation(),
            rects_gen: self.draw.rects.generation(),
            anchors_gen: self.draw.anchors.generation(),
            order_dirty_start: 0,
            order_dirty_end: 0,
            instances_dirty_start: inst_ds,
            instances_dirty_end: inst_de,
            rects_dirty_start: rect_ds,
            rects_dirty_end: rect_de,
            anchors_dirty_start: anc_ds,
            anchors_dirty_end: anc_de,
            full_damage: false,
            has_damage: false,
            damage_x: 0.0,
            damage_y: 0.0,
            damage_w: 0.0,
            damage_h: 0.0,
            batch_count: bc as u32,
            batches_gen: self.draw.batches.generation(),
            batches_dirty_start: 0,
            batches_dirty_end: 0,
            content_batch_count: self.draw.last_content_batch_count,
            has_overlay: self.draw.last_has_overlay,
            overlay_dirty,
            content_dirty,
        };
        if dmg_max_x > dmg_min_x && dmg_max_y > dmg_min_y {
            summary.has_damage = true;
            summary.damage_x = dmg_min_x;
            summary.damage_y = dmg_min_y;
            summary.damage_w = dmg_max_x - dmg_min_x;
            summary.damage_h = dmg_max_y - dmg_min_y;
        }
        Some(summary)
    }
}
