//! Queries between frames: hit tests, world bounds, overlay paint bounds, relative matrices, drag
//! and damage rects.
//!
//! Never writes GPU tables. Nodes missing from the hit index are resolved from the live tree.

use crate::abi::*;
use crate::spatial::compute_spatial_flags;
use crate::store::SoASceneCore;
use super::context::ScrollContext;
use super::math::{
    aabb_to_f32, clean_non_neg, compose_pres_transform, intersect_rect_f64, mul_affine,
    transform_aabb_f64,
};
use super::paint::box_ink;
use super::retained::StickyPin;

/// Step by which a transformed panel grows the overlay surface past its resting ink, so that a
/// transition does not resize the surface on every frame.
const OVERLAY_SURFACE_STEP: f64 = 16.0;

impl SoASceneCore {
    /// 2D BVH hit test writing matching handles in front-to-back painter's order.
    pub fn hit_test(&mut self, x: f32, y: f32, filter_mask: u32, out_handles: &mut [u32]) -> usize {
        self.flush_pending_container_transforms();
        let anchors_words = self.draw.anchors.backing.words();
        self.draw.spatial.hit_test(x, y, filter_mask, anchors_words, out_handles)
    }

    /// O(1) point localization in `handle`'s local space (`[local_x, local_y, w, h, inside_0_or_1]`).
    pub fn locate_node_point(&mut self, handle: u32, x: f32, y: f32, out: &mut [f32; LOCATE_OUT_WORDS]) -> bool {
        self.flush_pending_container_transforms();
        let anchors_words = self.draw.anchors.backing.words();
        self.draw.spatial.locate_node_point(handle, x, y, anchors_words, out)
    }

    /// O(1) world-space bounding box query (`[x, y, w, h]`) for any hit-indexed or painted node.
    pub fn query_node_world_bounds(&mut self, handle: u32, out: &mut [f32; WORLD_BOUNDS_OUT_WORDS]) -> bool {
        self.flush_pending_container_transforms();
        if self.draw.spatial.query_world_bounds(handle, out) {
            return true;
        }
        let Some(i) = self.draw.painted_index(handle) else { return false };
        let snap = &self.draw.prev_painted[i];
        let m = snap.matrix_bits.map(|b| f32::from_bits(b) as f64);
        *out = aabb_to_f32(transform_aabb_f64(m, snap.x as f64, snap.y as f64, snap.w as f64, snap.h as f64));
        true
    }

    /// World rect (`[x, y, w, h]`) covering everything the overlay panels paint: box, outer shadows and
    /// ring, at rest and under the current presentation transform, inside a `clipToContent` clip.
    /// Panel content is clipped to the panel box and backdrops cover their target, so neither is walked.
    /// Reads committed state only, so it is valid before the frame's tables are emitted.
    pub fn query_overlay_painted_bounds(&self, out: &mut [f32; WORLD_BOUNDS_OUT_WORDS]) -> bool {
        // [min_x, min_y, max_x, max_y]
        let mut union: Option<[f64; 4]> = None;
        for ov in &self.overlay_layers {
            // Mirrors `emit_draw_tables`: without this flag the panel paints under its own box clip.
            let cold = if (ov.flags & OVERLAY_LAYER_UNCLIPPED_SHADOW) != 0 {
                self.node_cold_paint.get(&ov.panel_h)
            } else {
                None
            };
            let ink = match cold {
                Some(c) if (c.mask & COLD_PAINT_SHADOWS) != 0 => box_ink(ov.pw, ov.ph, &c.shadows, c.ring),
                Some(c) => box_ink(ov.pw, ov.ph, &[], c.ring),
                None => [0.0, 0.0, ov.pw, ov.ph],
            }
            .map(f64::from);
            let edges = |m: [f64; 6]| {
                let [x, y, w, h] = transform_aabb_f64(m, ink[0], ink[1], ink[2] - ink[0], ink[3] - ink[1]);
                [x, y, x + w, y + h]
            };
            let rest_m = [1.0, 0.0, 0.0, 1.0, ov.px as f64, ov.py as f64];
            let mut rect = edges(rest_m);
            if let Some(p) = self.node_presentations.get(&ov.root_h) {
                if (p.flags & PRES_FLAG_TRANSFORM) != 0 {
                    let moved = edges(compose_pres_transform(
                        rest_m, p.tx, p.ty, p.sx, p.sy, p.rotation, p.origin_x, p.origin_y,
                        ov.pw as f64, ov.ph as f64, 0.0, 0.0,
                    ));
                    let grow = |by: f64| (by.max(0.0) / OVERLAY_SURFACE_STEP).ceil() * OVERLAY_SURFACE_STEP;
                    if moved.iter().all(|v| v.is_finite()) {
                        rect = [
                            rect[0] - grow(rect[0] - moved[0]),
                            rect[1] - grow(rect[1] - moved[1]),
                            rect[2] + grow(moved[2] - rect[2]),
                            rect[3] + grow(moved[3] - rect[3]),
                        ];
                    }
                }
            }
            if (ov.flags & OVERLAY_LAYER_CLIP_TO_CONTENT) != 0 {
                let (tx, ty) = (ov.tx as f64, ov.ty as f64);
                rect = [
                    rect[0].max(tx),
                    rect[1].max(ty),
                    rect[2].min(tx + ov.tw as f64),
                    rect[3].min(ty + ov.th as f64),
                ];
            }
            if rect[2] > rect[0] && rect[3] > rect[1] {
                union = Some(union.map_or(rect, |u| {
                    [u[0].min(rect[0]), u[1].min(rect[1]), u[2].max(rect[2]), u[3].max(rect[3])]
                }));
            }
        }
        let Some([x0, y0, x1, y1]) = union else { return false };
        *out = aabb_to_f32([x0, y0, x1 - x0, y1 - y0]);
        true
    }

    /// O(1) query returning `[x, y, w, h, dirty_0_or_1]` for a `Composition` scope ID.
    /// Returns `true` iff the composition produced non-empty painted world bounds in the latest frame.
    pub fn query_composition_state(&self, comp_id: u32, out: &mut [f32; COMP_STATE_OUT_WORDS]) -> bool {
        let dirty = if self.draw.comp_dirty.contains(&comp_id) { 1.0 } else { 0.0 };
        if let Some(&b) = self.draw.comp_bounds.get(&comp_id) {
            out[0] = b[0];
            out[1] = b[1];
            out[2] = b[2];
            out[3] = b[3];
            out[4] = dirty;
            true
        } else {
            out[0] = 0.0;
            out[1] = 0.0;
            out[2] = 0.0;
            out[3] = 0.0;
            out[4] = dirty;
            false
        }
    }

    fn collect_parent_chain(&self, handle: u32, out: &mut Vec<u32>) -> bool {
        out.clear();
        if self.resolve_live(handle).is_none() {
            return false;
        }
        let mut cur = handle;
        let mut guard = 0usize;
        while cur != NULL_HANDLE && guard < 4096 {
            guard += 1;
            let Some((cid, slot)) = self.resolve_live(cur) else { break };
            out.push(cur);
            cur = self.chunks[cid].topo()[slot * SOA_TOPO_STRIDE + TOPO_PARENT];
        }
        !out.is_empty()
    }

    /// On-demand pure-Rust f64 SoA spatial projection walking `TOPO_PARENT` from `handle`
    /// to root using live Block A/C + `node_presentations` + `overlay_layers`.
    /// When `origin_x` and `origin_y` are finite, uses them as the root offset (e.g. Frame 0 overlay
    /// anchor resolution before `CMD_SET_OVERLAY_ROOTS`); when NaN, auto-detects active `overlay_layers`.
    pub fn compute_node_spatial(
        &self,
        handle: u32,
        origin_x: f32,
        origin_y: f32,
        out: &mut [f64; SPATIAL_OUT_WORDS],
    ) -> bool {
        self.compute_node_spatial_inner(handle, origin_x, origin_y, false, out)
    }

    fn compute_node_spatial_inner(
        &self,
        handle: u32,
        origin_x: f32,
        origin_y: f32,
        require_mounted: bool,
        out: &mut [f64; SPATIAL_OUT_WORDS],
    ) -> bool {
        if self.resolve_live(handle).is_none() {
            return false;
        }
        let mut stack_chain = [0u32; 64];
        let mut stack_len = 0usize;
        let mut heap_chain: Option<Vec<u32>> = None;
        let mut cur = handle;
        let mut guard = 0usize;
        while cur != NULL_HANDLE && guard < 4096 {
            guard += 1;
            let Some((cid, slot)) = self.resolve_live(cur) else { break };
            if let Some(v) = heap_chain.as_mut() {
                v.push(cur);
            } else if stack_len < stack_chain.len() {
                stack_chain[stack_len] = cur;
                stack_len += 1;
            } else {
                let mut v = Vec::with_capacity(128);
                v.extend_from_slice(&stack_chain);
                v.push(cur);
                heap_chain = Some(v);
            }
            cur = self.chunks[cid].topo()[slot * SOA_TOPO_STRIDE + TOPO_PARENT];
        }
        let chain: &[u32] = match &heap_chain {
            Some(v) => v.as_slice(),
            None => &stack_chain[..stack_len],
        };
        if chain.is_empty() {
            return false;
        }

        let explicit_origin = origin_x.is_finite() && origin_y.is_finite();
        let root_h = chain[chain.len() - 1];
        if require_mounted {
            let mounted_in_main = (self.draw.has_prev_frame && self.draw.last_root != NULL_HANDLE && root_h == self.draw.last_root)
                || (self.last_tick_root != NULL_HANDLE && root_h == self.last_tick_root);
            let mounted_in_ov = self.overlay_layers.iter().any(|ov| ov.root_h == root_h || ov.panel_h == root_h || ov.backdrop_h == root_h);
            if !mounted_in_main && !mounted_in_ov {
                return false;
            }
        }
        let mut matrix = if explicit_origin {
            [1.0f64, 0.0, 0.0, 1.0, origin_x as f64, origin_y as f64]
        } else {
            [1.0f64, 0.0, 0.0, 1.0, 0.0, 0.0]
        };
        let mut base_x = 0.0f32;
        let mut base_y = 0.0f32;
        let mut has_scissor = false;
        let mut scissor = [0.0f64; 4];
        let mut hidden = false;
        let mut exiting = false;
        let mut pointer_none = false;
        let mut scroll_ctx: Option<ScrollContext> = None;
        let mut parent_handle = NULL_HANDLE;
        let mut parent_inner_top = 0.0f32;
        let mut parent_inner_bottom = 0.0f32;
        let mut start_idx = chain.len();

        // If no explicit origin was passed and root is a registered overlay root/panel, mirror
        // `emit_draw_tables`'s overlay panel matrix, clip scissor, and root presentation flags.
        if !explicit_origin {
            if let Some(ov) = self.overlay_layers.iter().find(|ov| ov.root_h == root_h || ov.panel_h == root_h) {
                let root_pres = if ov.root_h != NULL_HANDLE {
                    self.node_presentations.get(&ov.root_h).copied()
                } else {
                    None
                };
                let rflags = root_pres.map_or(0, |p| p.flags);
                if (rflags & PRES_FLAG_BACKFACE_CULLED) != 0 || (rflags & PRES_FLAG_HIDDEN) != 0 {
                    hidden = true;
                }
                if (rflags & PRES_FLAG_POINTER_NONE) != 0 {
                    pointer_none = true;
                } else if (rflags & PRES_FLAG_POINTER_AUTO) != 0 {
                    pointer_none = false;
                }
                if (ov.flags & OVERLAY_LAYER_CLIP_TO_CONTENT) != 0 && ov.tw > 0.0 && ov.th > 0.0 {
                    has_scissor = true;
                    scissor = [ov.tx as f64, ov.ty as f64, ov.tw as f64, ov.th as f64];
                }
                let mut panel_m = [1.0, 0.0, 0.0, 1.0, ov.px as f64, ov.py as f64];
                if let Some(rp) = root_pres {
                    if (rflags & PRES_FLAG_TRANSFORM) != 0 {
                        panel_m = compose_pres_transform(
                            panel_m, rp.tx, rp.ty, rp.sx, rp.sy, rp.rotation, rp.origin_x, rp.origin_y,
                            ov.pw as f64, ov.ph as f64, 0.0, 0.0,
                        );
                    }
                }
                matrix = panel_m;
                let panel_world = transform_aabb_f64(panel_m, 0.0, 0.0, ov.pw as f64, ov.ph as f64);
                scissor = if has_scissor { intersect_rect_f64(panel_world, scissor) } else { panel_world };
                has_scissor = true;
                if ov.root_h == root_h && chain.len() > 1 {
                    if let Some((rc, rs)) = self.resolve_live(root_h) {
                        if (self.chunks[rc].topo()[rs * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] & SOA_FLAG_EXITING) != 0 {
                            exiting = true;
                        }
                    }
                    start_idx = chain.len() - 1;
                }
            }
        }

        for idx in (0..start_idx).rev() {
            let node_h = chain[idx];
            let Some((cid, slot)) = self.resolve_live(node_h) else { return false };
            let (kind_flags, x, y, w, h, content_h, pad_top, pad_bottom, layout_flags, paint_flags) = {
                let chunk = &self.chunks[cid];
                (
                    chunk.topo()[slot * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS],
                    chunk.geo_f32(slot, HG_BOUNDS_X),
                    chunk.geo_f32(slot, HG_BOUNDS_Y),
                    chunk.geo_f32(slot, HG_BOUNDS_W),
                    chunk.geo_f32(slot, HG_BOUNDS_H),
                    chunk.geo_f32(slot, HG_CONTENT_H),
                    chunk.layout_f32(slot, HL_PAD_TOP),
                    chunk.layout_f32(slot, HL_PAD_BOTTOM),
                    chunk.layout_u32(slot, HL_LAYOUT_FLAGS),
                    chunk.paint_u32(slot, HP_PAINT_FLAGS),
                )
            };
            let pres = if (paint_flags & SOA_PAINT_HAS_PRESENTATION) != 0 {
                self.node_presentations.get(&node_h).copied()
            } else {
                None
            };
            let pres_flags = pres.map_or(0, |p| p.flags);
            if (kind_flags & SOA_FLAG_EXITING) != 0 {
                exiting = true;
            }
            if (pres_flags & PRES_FLAG_BACKFACE_CULLED) != 0 {
                hidden = true;
            } else if (pres_flags & PRES_FLAG_VISIBLE) != 0 {
                hidden = false;
            } else if (pres_flags & PRES_FLAG_HIDDEN) != 0 {
                hidden = true;
            }
            if (pres_flags & PRES_FLAG_POINTER_NONE) != 0 {
                pointer_none = true;
            } else if (pres_flags & PRES_FLAG_POINTER_AUTO) != 0 {
                pointer_none = false;
            }

            let mut sticky_dy = 0.0f32;
            if let (Some(p), Some(scroll)) = (pres, scroll_ctx) {
                let is_top = (p.flags & PRES_FLAG_STICKY_TOP) != 0;
                let is_bottom = (p.flags & PRES_FLAG_STICKY_BOTTOM) != 0;
                if is_top || is_bottom {
                    let natural_top = y - scroll.base_y;
                    let (limit_top, limit_bottom) = if parent_handle != NULL_HANDLE && parent_handle != scroll.handle {
                        (parent_inner_top - scroll.base_y, parent_inner_bottom - scroll.base_y)
                    } else {
                        (0.0, scroll.content_h)
                    };
                    let pin = StickyPin {
                        natural: natural_top,
                        limit: if is_top { limit_bottom } else { limit_top },
                        edge: if is_top { scroll.scroll_y } else { scroll.scroll_y + scroll.viewport_h },
                        is_top,
                    };
                    sticky_dy = pin.delta(p.sticky_offset, h);
                }
            }

            let has_transform = (pres_flags & PRES_FLAG_TRANSFORM) != 0;
            if has_transform || sticky_dy != 0.0 {
                let (tx, ty, sx, sy, rot, ox, oy) = if let Some(p) = pres {
                    if has_transform {
                        (p.tx, p.ty, p.sx, p.sy, p.rotation, p.origin_x, p.origin_y)
                    } else {
                        (0.0, 0.0, 1.0, 1.0, 0.0, 0.5, 0.5)
                    }
                } else {
                    (0.0, 0.0, 1.0, 1.0, 0.0, 0.5, 0.5)
                };
                matrix = compose_pres_transform(
                    matrix, tx, ty, sx, sy, rot, ox, oy, w as f64, h as f64,
                    (x - base_x) as f64, (y - base_y + sticky_dy) as f64,
                );
                base_x = x;
                base_y = y;
            }

            if idx == 0 {
                let lx = (x - base_x) as f64;
                let ly = (y - base_y) as f64;
                let spatial_hidden = hidden || exiting;
                let mut vis_aabb = [0.0f64; 4];
                if !spatial_hidden && w > 0.0 && h > 0.0 {
                    let world = transform_aabb_f64(matrix, lx, ly, w as f64, h as f64);
                    let clipped = if has_scissor { intersect_rect_f64(world, scissor) } else { world };
                    if clipped[2] > 0.0 && clipped[3] > 0.0 {
                        vis_aabb = clipped;
                    }
                }
                let [a, b, c, d, tx, ty] = matrix;
                let flags = compute_spatial_flags(
                    spatial_hidden,
                    pointer_none || exiting,
                    (pres_flags & PRES_FLAG_BOX_NONE) != 0,
                    matrix,
                    vis_aabb,
                );
                out[..6].copy_from_slice(&[a, b, c, d, a * lx + c * ly + tx, b * lx + d * ly + ty]);
                out[6] = w as f64;
                out[7] = h as f64;
                out[8..12].copy_from_slice(&vis_aabb);
                out[12] = flags as f64;
                return true;
            }

            // Advance ancestor context for child descent.
            parent_handle = node_h;
            parent_inner_top = y + clean_non_neg(pad_top);
            parent_inner_bottom = y + h - clean_non_neg(pad_bottom);

            let is_scroll = (pres_flags & PRES_FLAG_SCROLL) != 0;
            let is_clip = (pres_flags & PRES_FLAG_CLIP) != 0
                || (kind_flags & 0xff) == SOA_KIND_SCROLL
                || (layout_flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR) != 0;
            if is_clip {
                let (scroll_x, scroll_y) = if let Some(p) = pres {
                    if is_scroll { (p.scroll_x, p.scroll_y) } else { (0.0, 0.0) }
                } else {
                    (0.0, 0.0)
                };
                let lx = ((x - base_x) - scroll_x) as f64;
                let ly = ((y - base_y) - scroll_y) as f64;
                let child_m = mul_affine(matrix, [1.0, 0.0, 0.0, 1.0, lx, ly]);
                let world_clip = transform_aabb_f64(child_m, scroll_x as f64, scroll_y as f64, w as f64, h as f64);
                scissor = if has_scissor { intersect_rect_f64(world_clip, scissor) } else { world_clip };
                has_scissor = true;
                matrix = child_m;
                base_x = x;
                base_y = y;
                if is_scroll {
                    scroll_ctx = Some(ScrollContext {
                        handle: node_h,
                        scroll_y,
                        viewport_h: h,
                        base_y: y,
                        content_h: if content_h > 0.0 { content_h } else { h },
                    });
                }
            } else if is_scroll {
                let (scroll_x, scroll_y) = pres.map_or((0.0, 0.0), |p| (p.scroll_x, p.scroll_y));
                let lx = ((x - base_x) - scroll_x) as f64;
                let ly = ((y - base_y) - scroll_y) as f64;
                matrix = mul_affine(matrix, [1.0, 0.0, 0.0, 1.0, lx, ly]);
                base_x = x;
                base_y = y;
                scroll_ctx = Some(ScrollContext {
                    handle: node_h,
                    scroll_y,
                    viewport_h: h,
                    base_y: y,
                    content_h: if content_h > 0.0 { content_h } else { h },
                });
            }
        }
        false
    }

    fn descend_relative_matrix(
        &self,
        descendants_from_lca: &[u32],
        apply_lca_scroll: bool,
        lca_h: u32,
        lca_x: f32,
        lca_y: f32,
        lca_h_dim: f32,
        lca_content_h: f32,
        lca_pad_top: f32,
        lca_pad_bottom: f32,
        lca_pres: Option<crate::store::NodePresentation>,
        init_scroll_ctx: Option<ScrollContext>,
    ) -> Option<[f64; 6]> {
        let mut matrix = [1.0f64, 0.0, 0.0, 1.0, 0.0, 0.0];
        let mut base_x = lca_x;
        let mut base_y = lca_y;
        let mut scroll_ctx = init_scroll_ctx;
        let mut parent_handle = lca_h;
        let mut parent_inner_top = lca_y + clean_non_neg(lca_pad_top);
        let mut parent_inner_bottom = lca_y + lca_h_dim - clean_non_neg(lca_pad_bottom);

        if descendants_from_lca.is_empty() {
            return Some(matrix);
        }

        if let Some(p) = lca_pres {
            if (p.flags & PRES_FLAG_SCROLL) != 0 {
                if apply_lca_scroll && (p.scroll_x != 0.0 || p.scroll_y != 0.0) {
                    matrix[4] = -(p.scroll_x as f64);
                    matrix[5] = -(p.scroll_y as f64);
                }
                scroll_ctx = Some(ScrollContext {
                    handle: lca_h,
                    scroll_y: p.scroll_y,
                    viewport_h: lca_h_dim,
                    base_y: lca_y,
                    content_h: if lca_content_h > 0.0 { lca_content_h } else { lca_h_dim },
                });
            }
        }

        for idx in (0..descendants_from_lca.len()).rev() {
            let node_h = descendants_from_lca[idx];
            let (cid, slot) = self.resolve_live(node_h)?;
            let (x, y, w, h, content_h, pad_top, pad_bottom, paint_flags) = {
                let chunk = &self.chunks[cid];
                (
                    chunk.geo_f32(slot, HG_BOUNDS_X),
                    chunk.geo_f32(slot, HG_BOUNDS_Y),
                    chunk.geo_f32(slot, HG_BOUNDS_W),
                    chunk.geo_f32(slot, HG_BOUNDS_H),
                    chunk.geo_f32(slot, HG_CONTENT_H),
                    chunk.layout_f32(slot, HL_PAD_TOP),
                    chunk.layout_f32(slot, HL_PAD_BOTTOM),
                    chunk.paint_u32(slot, HP_PAINT_FLAGS),
                )
            };
            let pres = if (paint_flags & SOA_PAINT_HAS_PRESENTATION) != 0 {
                self.node_presentations.get(&node_h).copied()
            } else {
                None
            };
            let pres_flags = pres.map_or(0, |p| p.flags);

            let mut sticky_dy = 0.0f32;
            if let (Some(p), Some(scroll)) = (pres, scroll_ctx) {
                let is_top = (p.flags & PRES_FLAG_STICKY_TOP) != 0;
                let is_bottom = (p.flags & PRES_FLAG_STICKY_BOTTOM) != 0;
                if is_top || is_bottom {
                    let natural_top = y - scroll.base_y;
                    let (limit_top, limit_bottom) = if parent_handle != NULL_HANDLE && parent_handle != scroll.handle {
                        (parent_inner_top - scroll.base_y, parent_inner_bottom - scroll.base_y)
                    } else {
                        (0.0, scroll.content_h)
                    };
                    let pin = StickyPin {
                        natural: natural_top,
                        limit: if is_top { limit_bottom } else { limit_top },
                        edge: if is_top { scroll.scroll_y } else { scroll.scroll_y + scroll.viewport_h },
                        is_top,
                    };
                    sticky_dy = pin.delta(p.sticky_offset, h);
                }
            }

            let has_transform = (pres_flags & PRES_FLAG_TRANSFORM) != 0;
            if has_transform || sticky_dy != 0.0 {
                let (tx, ty, sx, sy, rot, ox, oy) = if let Some(p) = pres {
                    if has_transform {
                        (p.tx, p.ty, p.sx, p.sy, p.rotation, p.origin_x, p.origin_y)
                    } else {
                        (0.0, 0.0, 1.0, 1.0, 0.0, 0.5, 0.5)
                    }
                } else {
                    (0.0, 0.0, 1.0, 1.0, 0.0, 0.5, 0.5)
                };
                matrix = compose_pres_transform(
                    matrix, tx, ty, sx, sy, rot, ox, oy, w as f64, h as f64,
                    (x - base_x) as f64, (y - base_y + sticky_dy) as f64,
                );
                base_x = x;
                base_y = y;
            }

            if idx == 0 {
                let lx = (x - base_x) as f64;
                let ly = (y - base_y) as f64;
                let [a, b, c, d, tx, ty] = matrix;
                return Some([a, b, c, d, a * lx + c * ly + tx, b * lx + d * ly + ty]);
            }

            parent_handle = node_h;
            parent_inner_top = y + clean_non_neg(pad_top);
            parent_inner_bottom = y + h - clean_non_neg(pad_bottom);
            if (pres_flags & PRES_FLAG_SCROLL) != 0 {
                let (scroll_x, scroll_y) = pres.map_or((0.0, 0.0), |p| (p.scroll_x, p.scroll_y));
                let lx = ((x - base_x) - scroll_x) as f64;
                let ly = ((y - base_y) - scroll_y) as f64;
                matrix = mul_affine(matrix, [1.0, 0.0, 0.0, 1.0, lx, ly]);
                base_x = x;
                base_y = y;
                scroll_ctx = Some(ScrollContext {
                    handle: node_h,
                    scroll_y,
                    viewport_h: h,
                    base_y: y,
                    content_h: if content_h > 0.0 { content_h } else { h },
                });
            }
        }
        Some(matrix)
    }

    /// Pure-Rust f64 LCA relative affine matrix from `node` into `ref_node`'s local space.
    /// Cancels common ancestors (including singular `scale = 0` or large scroll/zoom offsets) with zero float drift.
    pub fn query_relative_matrix(&mut self, node: u32, ref_node: u32, out: &mut [f64; 6]) -> bool {
        if self.resolve_live(node).is_none() || self.resolve_live(ref_node).is_none() {
            return false;
        }
        if node == ref_node {
            *out = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
            return true;
        }
        let mut chain_a = Vec::with_capacity(16);
        let mut chain_b = Vec::with_capacity(16);
        if !self.collect_parent_chain(node, &mut chain_a) || !self.collect_parent_chain(ref_node, &mut chain_b) {
            return false;
        }
        if chain_a.last() != chain_b.last() {
            // Different trees (e.g. overlay vs main root): compose via world spatial matrices.
            let mut sp_a = [0.0f64; SPATIAL_OUT_WORDS];
            let mut sp_b = [0.0f64; SPATIAL_OUT_WORDS];
            if !self.query_node_spatial(node, &mut sp_a) || !self.query_node_spatial(ref_node, &mut sp_b) {
                return false;
            }
            let ref_m = [sp_b[0], sp_b[1], sp_b[2], sp_b[3], sp_b[4], sp_b[5]];
            let Some(inv_ref) = crate::spatial::invert_affine_f64(ref_m) else {
                return false;
            };
            let node_m = [sp_a[0], sp_a[1], sp_a[2], sp_a[3], sp_a[4], sp_a[5]];
            *out = mul_affine(inv_ref, node_m);
            return true;
        }

        // Find deepest common ancestor (LCA) from root down.
        let mut common = 0usize;
        let len_a = chain_a.len();
        let len_b = chain_b.len();
        while common < len_a && common < len_b && chain_a[len_a - 1 - common] == chain_b[len_b - 1 - common] {
            common += 1;
        }
        let lca_idx_a = len_a - common;
        let lca_idx_b = len_b - common;
        let lca_h = chain_a[lca_idx_a];

        // Track enclosing ScrollContext above LCA for sticky descendants.
        let mut init_scroll_ctx: Option<ScrollContext> = None;
        for anc_idx in (lca_idx_a + 1..len_a).rev() {
            let ah = chain_a[anc_idx];
            if let Some((cid, slot)) = self.resolve_live(ah) {
                let pflags = self.chunks[cid].paint_u32(slot, HP_PAINT_FLAGS);
                if (pflags & SOA_PAINT_HAS_PRESENTATION) != 0 {
                    if let Some(p) = self.node_presentations.get(&ah) {
                        if (p.flags & PRES_FLAG_SCROLL) != 0 {
                            let chunk = &self.chunks[cid];
                            let ay = chunk.geo_f32(slot, HG_BOUNDS_Y);
                            let ah_dim = chunk.geo_f32(slot, HG_BOUNDS_H);
                            let ach = chunk.geo_f32(slot, HG_CONTENT_H);
                            init_scroll_ctx = Some(ScrollContext {
                                handle: ah,
                                scroll_y: p.scroll_y,
                                viewport_h: ah_dim,
                                base_y: ay,
                                content_h: if ach > 0.0 { ach } else { ah_dim },
                            });
                        }
                    }
                }
            }
        }

        let Some((lca_c, lca_s)) = self.resolve_live(lca_h) else { return false };
        let (lca_x, lca_y, lca_h_dim, lca_content_h, lca_pad_top, lca_pad_bottom, lca_pflags) = {
            let chunk = &self.chunks[lca_c];
            (
                chunk.geo_f32(lca_s, HG_BOUNDS_X),
                chunk.geo_f32(lca_s, HG_BOUNDS_Y),
                chunk.geo_f32(lca_s, HG_BOUNDS_H),
                chunk.geo_f32(lca_s, HG_CONTENT_H),
                chunk.layout_f32(lca_s, HL_PAD_TOP),
                chunk.layout_f32(lca_s, HL_PAD_BOTTOM),
                chunk.paint_u32(lca_s, HP_PAINT_FLAGS),
            )
        };
        let lca_pres = if (lca_pflags & SOA_PAINT_HAS_PRESENTATION) != 0 {
            self.node_presentations.get(&lca_h).copied()
        } else {
            None
        };
        // Skip LCA's own scroll translation when BOTH nodes are strict descendants of LCA so common
        // scroll offsets cancel identically with zero floating-point drift.
        let apply_lca_scroll = lca_idx_a == 0 || lca_idx_b == 0;
        let Some(m_node) = self.descend_relative_matrix(
            &chain_a[..lca_idx_a],
            apply_lca_scroll,
            lca_h, lca_x, lca_y, lca_h_dim, lca_content_h, lca_pad_top, lca_pad_bottom, lca_pres, init_scroll_ctx,
        ) else {
            return false;
        };
        let Some(m_ref) = self.descend_relative_matrix(
            &chain_b[..lca_idx_b],
            apply_lca_scroll,
            lca_h, lca_x, lca_y, lca_h_dim, lca_content_h, lca_pad_top, lca_pad_bottom, lca_pres, init_scroll_ctx,
        ) else {
            return false;
        };
        let Some(inv_ref) = crate::spatial::invert_affine_f64(m_ref) else {
            return false;
        };
        *out = mul_affine(inv_ref, m_node);
        true
    }

    /// Unified f64 spatial query returning
    /// `[a, b, c, d, tx, ty, width, height, vis_x, vis_y, vis_w, vis_h, flags]`.
    /// Hits the O(1) `SpatialHitIndex` fast path after `emit_draw_tables` and transparently falls back
    /// to live pure-Rust SoA parent-chain resolution for untracked/culled containers.
    pub fn query_node_spatial(&mut self, handle: u32, out: &mut [f64; SPATIAL_OUT_WORDS]) -> bool {
        self.flush_pending_container_transforms();
        if self.draw.spatial.query_node_spatial(handle, out) {
            return true;
        }
        self.compute_node_spatial_inner(handle, f32::NAN, f32::NAN, true, out)
    }

    /// Collect clipped world-space rectangles (`[x, y, w, h] * count`) for all
    /// visible, non-blocked `windowDragRegion` items.
    pub fn query_drag_regions(&mut self, out_rects: &mut [f32]) -> usize {
        self.flush_pending_container_transforms();
        self.draw.spatial.query_drag_regions(out_rects)
    }

    /// Resolve the sparse multi-rect damage cover (`<= max_rects`, max 32), writing
    /// `[x, y, w, h] * count` into `out_rects` and returning rect count (`0` = full redraw or no damage).
    /// The high bit of `max_rects` selects overlay damage instead of Content damage.
    pub fn query_damage_rects(&self, max_rects: u32, out_rects: &mut [f32]) -> usize {
        let limit = (max_rects & 0x7fff_ffff) as usize;
        if (max_rects & 0x8000_0000) != 0 {
            self.draw.overlay_damage.finish(limit, out_rects)
        } else {
            self.draw.damage.finish(limit, out_rects)
        }
    }
}
