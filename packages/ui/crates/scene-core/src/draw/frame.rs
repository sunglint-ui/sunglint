//! Frame driver: in-place attempt, else content walk, overlay walk, damage diff and commit.
//!
//! The only place that swaps `prev_painted`/`curr_painted` and clears `needs_full_walk`.

use crate::abi::*;
use crate::store::SoASceneCore;
use super::context::{DrawContext, EmitCursor, NO_CLIP};
use super::math::{
    aabb_to_f32, compose_pres_transform, encode_anchor_record, intersect_rect, mul_affine,
    transform_aabb_f64,
};
use super::retained::PaintedSnapshot;
use super::summary::DrawSummary;

impl SoASceneCore {
    pub fn emit_draw_packet(&mut self, root: u32, out: &mut [u32; DRAW_SUMMARY_WORDS]) -> u32 {
        let summary = self.emit_draw_tables(root);
        summary.write_words(&self.draw, out);
        summary.quad_count
    }

    /// Emit all 5 GPU draw tables (`order`, `instances`, `rects`, `anchors`, `batches`) and
    /// unioned world-space partial-damage bounds directly from Block A + C + D + sparse sidecars.
    ///
    /// Never invokes any JS callback.
    pub fn emit_draw_tables(&mut self, root: u32) -> DrawSummary {
        let mut summary = DrawSummary::default();
        if self.resolve_live(root).is_none() {
            return summary;
        }

        if let Some(fast) = self.try_emit_inplace_paint_fast_path(root) {
            return fast;
        }
        // Flush any deferred container transforms into `prev_painted` before full-walk damage diff!
        self.flush_pending_container_transforms();
        self.draw.dirty_paint_handles.clear();
        self.draw.dirty_sticky_handles.clear();
        self.draw.dirty_geo_handles.clear();
        self.draw.dirty_transform_handles.clear();
        self.draw.sticky_inplace.clear();
        self.draw.transform_inplace.clear();
        self.draw.container_transform_inplace.clear();

        let order_gen_before = self.draw.order.generation();
        let inst_gen_before = self.draw.instances.generation();
        let rect_gen_before = self.draw.rects.generation();
        let anchor_gen_before = self.draw.anchors.generation();
        let batch_gen_before = self.draw.batches.generation();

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

        // Anchor 0: canonical identity space, no clip.
        if !self.draw.anchor_initialized {
            let identity_anchor = encode_anchor_record(
                [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                [0.0; 4],
                NO_CLIP,
                NO_CLIP,
                [0.0; 4],
            );
            self.draw.anchors.write_record_16(0, &identity_anchor);
            self.draw.anchor_initialized = true;
        }

        self.draw.curr_painted.clear();
        self.draw.child_scratch.clear();
        std::mem::swap(&mut self.draw.prev_comp_bounds, &mut self.draw.comp_bounds);
        self.draw.comp_bounds.clear();
        self.draw.comp_dirty.clear();
        self.draw.uncullable_ancestors.clear();
        if !self.uncullable_pres.is_empty() || !self.uncullable_cold.is_empty() {
            for &h in self.uncullable_pres.iter().chain(self.uncullable_cold.iter()) {
                let mut cur = h;
                while cur != NULL_HANDLE {
                    if !self.draw.uncullable_ancestors.insert(cur) {
                        break;
                    }
                    cur = match self.resolve_live(cur) {
                        Some((cc, cs)) => self.chunks[cc].topo()[cs * SOA_TOPO_STRIDE + TOPO_PARENT],
                        None => NULL_HANDLE,
                    };
                }
            }
        }
        self.draw.spatial.begin_frame();
        let (vp_w, vp_h) = self
            .resolve_live(root)
            .map(|(rc, rs)| {
                (
                    self.chunks[rc].geo_f32(rs, HG_BOUNDS_W),
                    self.chunks[rc].geo_f32(rs, HG_BOUNDS_H),
                )
            })
            .unwrap_or((0.0, 0.0));
        let prev_damage = std::mem::take(&mut self.draw.damage);
        let prev_overlay_damage = std::mem::take(&mut self.draw.overlay_damage);
        let mut cursor = EmitCursor::new(self.draw.has_prev_frame, prev_damage, prev_overlay_damage, vp_w, vp_h);
        let root_ctx = DrawContext::root();
        self.emit_node_subtree(root, true, root_ctx, None, &mut cursor);
        cursor.flush_current_batch(&mut self.draw.batches);

        let content_batch_count = cursor.batch_idx as u32;
        let content_rect_count = cursor.rect_idx as u32;
        let overlay_count = self.overlay_layers.len();
        let has_overlay = overlay_count > 0;
        if has_overlay {
            cursor.in_overlay = true;
            for i in 0..overlay_count {
                let ov = self.overlay_layers[i];
                // Read overlay root presentation/composition first so backdrop and panel share visibility, opacity, and composition.
                let root_pres = if ov.root_h != NULL_HANDLE {
                    self.node_presentations.get(&ov.root_h).copied()
                } else {
                    None
                };
                let rflags = root_pres.map_or(0, |p| p.flags);
                if (rflags & PRES_FLAG_BACKFACE_CULLED) != 0 {
                    continue;
                }
                let mut base_ctx = DrawContext::root();
                if (rflags & PRES_FLAG_HIDDEN) != 0 {
                    base_ctx.hidden = true;
                }
                if (rflags & PRES_FLAG_ZERO_OPACITY) != 0 {
                    base_ctx.zero_opacity = true;
                }
                if (rflags & PRES_FLAG_POINTER_NONE) != 0 {
                    base_ctx.pointer_none = true;
                } else if (rflags & PRES_FLAG_POINTER_AUTO) != 0 {
                    base_ctx.pointer_none = false;
                }
                let ov_comp_depth = cursor.comp_stack.len();
                if let Some(rp) = root_pres {
                    if (rflags & PRES_FLAG_COMPOSITION) != 0 && rp.composition_id != 0 {
                        base_ctx.composition_id = rp.composition_id;
                        cursor.comp_stack.push(rp.composition_id);
                    }
                }
                // 1. Overlay backdrop (painted at targetBounds in root identity space, sharing root composition & opacity).
                if ov.backdrop_h != NULL_HANDLE {
                    self.emit_node_subtree(ov.backdrop_h, true, base_ctx, None, &mut cursor);
                }
                // 2. Overlay panel + clipped panel content (honoring ov.root_h presentation/transform/composition).
                if (ov.flags & OVERLAY_LAYER_CLIP_TO_CONTENT) != 0 && ov.tw > 0.0 && ov.th > 0.0 {
                    let clip_anc = cursor.anchor_idx as u32;
                    cursor.anchor_idx += 1;
                    let rec = encode_anchor_record(
                        [1.0, 0.0, 0.0, 1.0, ov.tx as f64, ov.ty as f64],
                        [0.0, 0.0, ov.tw, ov.th],
                        NO_CLIP,
                        NO_CLIP,
                        [0.0; 4],
                    );
                    self.draw.anchors.write_record_16(clip_anc as usize, &rec);
                    base_ctx.anchor_idx = clip_anc;
                    base_ctx.clip_index = clip_anc;
                    base_ctx.matrix = [1.0, 0.0, 0.0, 1.0, ov.tx as f64, ov.ty as f64];
                    base_ctx.base_x = ov.tx;
                    base_ctx.base_y = ov.ty;
                    base_ctx.has_scissor = true;
                    base_ctx.scissor = [ov.tx, ov.ty, ov.tw, ov.th];
                }
                let mut panel_m = mul_affine(
                    base_ctx.matrix,
                    [1.0, 0.0, 0.0, 1.0, (ov.px - base_ctx.base_x) as f64, (ov.py - base_ctx.base_y) as f64],
                );
                if let Some(rp) = root_pres {
                    if (rflags & PRES_FLAG_TRANSFORM) != 0 {
                        panel_m = compose_pres_transform(
                            panel_m,
                            rp.tx,
                            rp.ty,
                            rp.sx,
                            rp.sy,
                            rp.rotation,
                            rp.origin_x,
                            rp.origin_y,
                            ov.pw as f64,
                            ov.ph as f64,
                            0.0,
                            0.0,
                        );
                    }
                }
                let panel_anc = cursor.anchor_idx as u32;
                cursor.anchor_idx += 1;
                let panel_rec = encode_anchor_record(panel_m, [0.0; 4], base_ctx.clip_index, base_ctx.clip_index, [0.0; 4]);
                self.draw.anchors.write_record_16(panel_anc as usize, &panel_rec);
                let mut panel_ctx = base_ctx;
                panel_ctx.anchor_idx = panel_anc;
                panel_ctx.matrix = panel_m;
                panel_ctx.base_x = 0.0;
                panel_ctx.base_y = 0.0;

                let panel_world = aabb_to_f32(transform_aabb_f64(panel_m, 0.0, 0.0, ov.pw as f64, ov.ph as f64));
                let content_scissor = if panel_ctx.has_scissor {
                    intersect_rect(panel_world, panel_ctx.scissor)
                } else {
                    panel_world
                };
                let content_anc = cursor.anchor_idx as u32;
                cursor.anchor_idx += 1;
                let content_rec = encode_anchor_record(
                    panel_m,
                    [0.0, 0.0, ov.pw, ov.ph],
                    panel_ctx.clip_index,
                    panel_ctx.clip_index,
                    [0.0; 4],
                );
                self.draw.anchors.write_record_16(content_anc as usize, &content_rec);
                let mut content_ctx = panel_ctx;
                content_ctx.anchor_idx = content_anc;
                content_ctx.has_scissor = true;
                content_ctx.scissor = content_scissor;

                let unclipped_shadow = (ov.flags & OVERLAY_LAYER_UNCLIPPED_SHADOW) != 0;
                if ov.panel_h != NULL_HANDLE {
                    self.emit_node_subtree(
                        ov.panel_h,
                        true,
                        if unclipped_shadow { panel_ctx } else { content_ctx },
                        None,
                        &mut cursor,
                    );
                }
                if ov.root_h != NULL_HANDLE && content_scissor[2] > 0.0 && content_scissor[3] > 0.0 {
                    if let Some((rc, rs)) = self.resolve_live(ov.root_h) {
                        let first_child = self.chunks[rc].topo()[rs * SOA_TOPO_STRIDE + TOPO_FIRST_CHILD];
                        let mut ch = first_child;
                        while ch != NULL_HANDLE {
                            let next = self
                                .resolve_live(ch)
                                .map(|(cc, cs)| self.chunks[cc].topo()[cs * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING])
                                .unwrap_or(NULL_HANDLE);
                            self.emit_node_subtree(ch, false, content_ctx, None, &mut cursor);
                            ch = next;
                        }
                    }
                }
                cursor.comp_stack.truncate(ov_comp_depth);
            }
            cursor.flush_current_batch(&mut self.draw.batches);
        }

        if self.draw.last_content_rect_count != content_rect_count {
            cursor.content_structure_changed = true;
        }
        let old_overlay_len = self.draw.prev_painted.len().saturating_sub(self.draw.last_content_rect_count as usize);
        let new_overlay_len = cursor.rect_idx.saturating_sub(content_rect_count as usize);
        if self.draw.last_has_overlay != has_overlay || (has_overlay && old_overlay_len != new_overlay_len) {
            cursor.overlay_structure_changed = true;
        }
        if cursor.content_structure_changed {
            cursor.content_dirty = true;
        }
        if cursor.overlay_structure_changed {
            cursor.overlay_dirty = true;
        }
        // Mark any Composition whose world paint bounds changed or disappeared as dirty for offscreen re-capture.
        if !self.draw.comp_bounds.is_empty() || !self.draw.prev_comp_bounds.is_empty() {
            for (&cid, &bounds) in &self.draw.comp_bounds {
                match self.draw.prev_comp_bounds.get(&cid) {
                    Some(&prev_b) if prev_b[0].to_bits() == bounds[0].to_bits()
                        && prev_b[1].to_bits() == bounds[1].to_bits()
                        && prev_b[2].to_bits() == bounds[2].to_bits()
                        && prev_b[3].to_bits() == bounds[3].to_bits() => {}
                    _ => {
                        self.draw.comp_dirty.insert(cid);
                    }
                }
            }
            for &cid in self.draw.prev_comp_bounds.keys() {
                if !self.draw.comp_bounds.contains_key(&cid) {
                    self.draw.comp_dirty.insert(cid);
                }
            }
        }

        let had_prev_frame = self.draw.has_prev_frame;
        let old_content_len = (self.draw.last_content_rect_count as usize).min(self.draw.prev_painted.len());
        let new_content_len = (content_rect_count as usize).min(self.draw.curr_painted.len());
        if had_prev_frame && cursor.content_structure_changed {
            cursor.in_overlay = false;
            let old = &self.draw.prev_painted[..old_content_len];
            let current = &self.draw.curr_painted[..new_content_len];
            let previous_index = |curr: &PaintedSnapshot| {
                self.draw.painted_slots.find(curr.handle, old, |p| p.handle)
            };
            // Complete replacement leaves no foreground work for a scissor to skip.
            // Keep sparse replay for retained content and independent overlay layers.
            if !has_overlay && !self.draw.last_has_overlay && !old.is_empty() && !current.is_empty()
                && !current.iter().any(|curr| previous_index(curr).is_some())
            {
                cursor.damage.mark_full();
            } else {
                let mut frontier = 0;
                for curr in current {
                    let Some(index) = previous_index(curr) else {
                        cursor.include_damage(curr.dmg_x, curr.dmg_y, curr.dmg_w, curr.dmg_h);
                        continue;
                    };
                    let prev = &old[index];
                    let changed = !prev.visually_same(curr);
                    if changed {
                        cursor.include_damage(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                    }
                    // Every inversion has a later member below the running maximum.
                    // Its ink covers their overlap even when both records are unchanged.
                    if changed || index < frontier {
                        cursor.include_damage(curr.dmg_x, curr.dmg_y, curr.dmg_w, curr.dmg_h);
                    }
                    frontier = frontier.max(index + 1);
                }
            }
        }

        for (i, curr) in self.draw.curr_painted.iter().enumerate() {
            self.draw.painted_slots.bind(curr.handle, i);
        }
        if had_prev_frame && cursor.content_structure_changed && !cursor.damage.is_full_dirty() {
            cursor.in_overlay = false;
            let current = &self.draw.curr_painted[..new_content_len];
            for prev in &self.draw.prev_painted[..old_content_len] {
                if self.draw.painted_slots.find(prev.handle, current, |p| p.handle).is_none() {
                    cursor.include_damage(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
                }
            }
        }

        let (inst_count, rect_slot_count) = if self.draw.stable_slots_active {
            self.draw.gpu_slots.sweep_unvisited();
            let ic = self.draw.gpu_slots.inst_high_water as usize;
            let rsc = self.draw.gpu_slots.rect_high_water as usize;
            self.draw.instances.ensure_capacity(ic);
            self.draw.rects.ensure_capacity(rsc);
            (ic, rsc)
        } else {
            (cursor.quad_idx, cursor.rect_idx)
        };

        std::mem::swap(&mut self.draw.prev_painted, &mut self.draw.curr_painted);
        self.draw.has_prev_frame = true;
        self.draw.needs_full_walk = false;
        self.draw.last_root = root;
        self.draw.last_quad_count = cursor.quad_idx as u32;
        self.draw.last_instance_count = inst_count as u32;
        self.draw.last_rect_count = cursor.rect_idx as u32;
        self.draw.last_rect_slot_count = rect_slot_count as u32;
        self.draw.last_anchor_count = cursor.anchor_idx as u32;
        self.draw.last_batch_count = cursor.batch_idx as u32;
        self.draw.last_content_batch_count = content_batch_count;
        self.draw.last_content_rect_count = content_rect_count;
        self.draw.last_has_overlay = has_overlay;

        let order_grew = self.draw.order.generation() != order_gen_before;
        let inst_grew = self.draw.instances.generation() != inst_gen_before;
        let rect_grew = self.draw.rects.generation() != rect_gen_before;
        let anchor_grew = self.draw.anchors.generation() != anchor_gen_before;
        let batch_grew = self.draw.batches.generation() != batch_gen_before;

        let (order_ds, order_de) = self.draw.order.finish_frame(cursor.quad_idx, order_grew);
        let (inst_ds, inst_de) = self.draw.instances.finish_frame(inst_count, inst_grew);
        let (rect_ds, rect_de) = self.draw.rects.finish_frame(rect_slot_count, rect_grew);
        let (anc_ds, anc_de) = self.draw.anchors.finish_frame(cursor.anchor_idx, anchor_grew);
        let (batch_ds, batch_de) = self.draw.batches.finish_frame(cursor.batch_idx, batch_grew);

        summary.quad_count = cursor.quad_idx as u32;
        summary.instance_count = inst_count as u32;
        summary.rect_count = cursor.rect_idx as u32;
        summary.rect_slot_count = rect_slot_count as u32;
        summary.anchor_count = cursor.anchor_idx as u32;
        summary.order_gen = self.draw.order.generation();
        summary.instances_gen = self.draw.instances.generation();
        summary.rects_gen = self.draw.rects.generation();
        summary.anchors_gen = self.draw.anchors.generation();
        summary.order_dirty_start = order_ds;
        summary.order_dirty_end = order_de;
        summary.instances_dirty_start = inst_ds;
        summary.instances_dirty_end = inst_de;
        summary.rects_dirty_start = rect_ds;
        summary.rects_dirty_end = rect_de;
        summary.anchors_dirty_start = anc_ds;
        summary.anchors_dirty_end = anc_de;
        summary.batch_count = cursor.batch_idx as u32;
        summary.batches_gen = self.draw.batches.generation();
        summary.batches_dirty_start = batch_ds;
        summary.batches_dirty_end = batch_de;
        summary.content_batch_count = content_batch_count;
        summary.has_overlay = has_overlay;
        summary.overlay_dirty = cursor.overlay_dirty || cursor.overlay_structure_changed;
        summary.content_dirty = cursor.content_dirty || cursor.content_structure_changed;
        summary.full_damage = !had_prev_frame || cursor.damage.is_full_dirty();
        if summary.full_damage {
            cursor.damage.mark_full();
        } else if cursor.dmg_max_x > cursor.dmg_min_x && cursor.dmg_max_y > cursor.dmg_min_y {
            summary.has_damage = true;
            summary.damage_x = cursor.dmg_min_x;
            summary.damage_y = cursor.dmg_min_y;
            summary.damage_w = cursor.dmg_max_x - cursor.dmg_min_x;
            summary.damage_h = cursor.dmg_max_y - cursor.dmg_min_y;
        }
        self.draw.damage = cursor.damage;
        self.draw.overlay_damage = cursor.overlay_damage;
        summary
    }
}
