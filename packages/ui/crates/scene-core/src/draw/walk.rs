//! Tree walk in painter order: presentation, clipping, culling, anchors, hit records and
//! child ordering. Emits no quads itself; each visible node goes through `paint`.

use crate::abi::*;
use crate::spatial::{HitShape, SpatialRecord, compute_spatial_flags};
use crate::store::SoASceneCore;
use super::context::{ChildVisitItem, DrawContext, EmitCursor, NO_CLIP, ScrollContext};
use super::math::{
    aabb_to_f32, clean_non_neg, compose_pres_transform, encode_anchor_record, intersect_rect,
    intersect_rect_f64, mul_affine, rect_to_f64, transform_aabb_f64,
};
use super::retained::{
    ContainerTransformInplaceEntry, StickyInplaceEntry, StickyPin, TransformInplaceEntry,
};

impl SoASceneCore {
    pub(super) fn emit_node_subtree(
        &mut self,
        handle: u32,
        is_root: bool,
        parent_ctx: DrawContext,
        sticky_limits: Option<(f32, f32)>,
        cursor: &mut EmitCursor,
    ) {
        let comp_depth = cursor.comp_stack.len();
        self.emit_node_subtree_inner(handle, is_root, parent_ctx, sticky_limits, cursor);
        cursor.comp_stack.truncate(comp_depth);
    }

    fn emit_node_subtree_inner(
        &mut self,
        handle: u32,
        is_root: bool,
        parent_ctx: DrawContext,
        sticky_limits: Option<(f32, f32)>,
        cursor: &mut EmitCursor,
    ) {
        let Some((cid, slot)) = self.resolve_live(handle) else {
            return;
        };

        let (
            kind_flags,
            first_child,
            x,
            y,
            w,
            h,
            content_h,
            pad_top,
            pad_bottom,
            fill_rgba,
            border_rgba,
            border_w_bits,
            radius_bits,
            paint_flags,
        ) = {
            let chunk = &self.chunks[cid];
            let topo_base = slot * SOA_TOPO_STRIDE;
            let topo = chunk.topo();
            (
                topo[topo_base + TOPO_KIND_FLAGS],
                topo[topo_base + TOPO_FIRST_CHILD],
                chunk.geo_f32(slot, HG_BOUNDS_X),
                chunk.geo_f32(slot, HG_BOUNDS_Y),
                chunk.geo_f32(slot, HG_BOUNDS_W),
                chunk.geo_f32(slot, HG_BOUNDS_H),
                chunk.geo_f32(slot, HG_CONTENT_H),
                chunk.layout_f32(slot, HL_PAD_TOP),
                chunk.layout_f32(slot, HL_PAD_BOTTOM),
                chunk.paint_u32(slot, HP_FILL_COLOR),
                chunk.paint_u32(slot, HP_BORDER_COLOR),
                chunk.paint_u32(slot, HP_BORDER_WIDTH),
                chunk.paint_u32(slot, HP_RADIUS),
                chunk.paint_u32(slot, HP_PAINT_FLAGS),
            )
        };

        if (kind_flags & SOA_FLAG_IN_FLOW) == 0 && !is_root {
            return;
        }

        let has_pres_flag = (paint_flags & SOA_PAINT_HAS_PRESENTATION) != 0;
        let pres = if has_pres_flag {
            self.node_presentations.get(&handle).copied()
        } else {
            None
        };
        let pres_flags = pres.map_or(0, |p| p.flags);

        // 3D backface-culled subtrees skip both paint AND pointer hit-testing.
        if (pres_flags & PRES_FLAG_BACKFACE_CULLED) != 0 {
            cursor.complex_subtree_seq = cursor.complex_subtree_seq.wrapping_add(1);
            return;
        }

        // Visibility inheritance (`hidden` hides own paint & children unless a child overrides `visible`).
        let own_exiting = parent_ctx.exiting || (kind_flags & SOA_FLAG_EXITING) != 0;
        let mut own_hidden = parent_ctx.hidden;
        if (pres_flags & PRES_FLAG_VISIBLE) != 0 {
            own_hidden = false;
        } else if (pres_flags & PRES_FLAG_HIDDEN) != 0 {
            own_hidden = true;
        }

        // Compute sticky translation if node is sticky inside an enclosing ScrollView.
        let mut sticky_dy = 0.0f32;
        let mut sticky_pin = None;
        if let (Some(p), Some(scroll)) = (pres, parent_ctx.scroll_ctx) {
            let is_top = (p.flags & PRES_FLAG_STICKY_TOP) != 0;
            let is_bottom = (p.flags & PRES_FLAG_STICKY_BOTTOM) != 0;
            if is_top || is_bottom {
                let natural_top = y - scroll.base_y;
                let (limit_top, limit_bottom) = sticky_limits.unwrap_or_else(|| {
                    if parent_ctx.parent_handle != NULL_HANDLE && parent_ctx.parent_handle != scroll.handle {
                        (
                            parent_ctx.parent_inner_top - scroll.base_y,
                            parent_ctx.parent_inner_bottom - scroll.base_y,
                        )
                    } else {
                        (0.0, scroll.content_h)
                    }
                });
                let pin = StickyPin {
                    natural: natural_top,
                    limit: if is_top { limit_bottom } else { limit_top },
                    edge: if is_top { scroll.scroll_y } else { scroll.scroll_y + scroll.viewport_h },
                    is_top,
                };
                sticky_dy = pin.delta(p.sticky_offset, h);
                sticky_pin = Some(pin);
            }
        }

        if (pres_flags & (PRES_FLAG_STICKY_TOP | PRES_FLAG_STICKY_BOTTOM)) != 0 {
            cursor.complex_subtree_seq = cursor.complex_subtree_seq.wrapping_add(1);
        }
        let has_cold_flag = (paint_flags & SOA_PAINT_HAS_COLD) != 0;
        let has_glyphs = (paint_flags & SOA_PAINT_IS_TEXT) != 0;
        let has_external = (paint_flags & SOA_PAINT_HAS_EXTERNAL) != 0;
        let has_transform = (pres_flags & PRES_FLAG_TRANSFORM) != 0;
        // Cull ANY off-screen leaf OR container subtree whose descendants cannot escape
        // `[x, y, w, h]` or require off-screen `SPATIAL_TRACK` recording, so a long scroll
        // list visits its rows and the visible nodes instead of every node.
        if parent_ctx.has_scissor
            && !own_exiting
            && !has_transform
            && (pres_flags & crate::store::UNCULLABLE_PRES_FLAGS) == 0
            && (self.draw.uncullable_ancestors.is_empty()
                || !self.draw.uncullable_ancestors.contains(&handle))
        {
            let world_box = aabb_to_f32(transform_aabb_f64(
                parent_ctx.matrix,
                (x - parent_ctx.base_x) as f64,
                (y + sticky_dy - parent_ctx.base_y) as f64,
                w as f64,
                h as f64,
            ));
            let clipped = intersect_rect(world_box, parent_ctx.scissor);
            if clipped[2] <= 0.0 || clipped[3] <= 0.0 {
                cursor.complex_subtree_seq = cursor.complex_subtree_seq.wrapping_add(1);
                return;
            }
        }
        let needs_own_anchor = has_transform || sticky_dy != 0.0;

        let mut own_ctx = parent_ctx;
        own_ctx.hidden = own_hidden;
        own_ctx.exiting = own_exiting;
        if (pres_flags & PRES_FLAG_ZERO_OPACITY) != 0 {
            own_ctx.zero_opacity = true;
        }
        if (pres_flags & PRES_FLAG_POINTER_NONE) != 0 {
            own_ctx.pointer_none = true;
        } else if (pres_flags & PRES_FLAG_POINTER_AUTO) != 0 {
            own_ctx.pointer_none = false;
        }
        if (pres_flags & PRES_FLAG_COMPOSITION) != 0 {
            cursor.complex_subtree_seq = cursor.complex_subtree_seq.wrapping_add(1);
            if let Some(p) = pres {
                if p.composition_id != 0 {
                    own_ctx.composition_id = p.composition_id;
                    cursor.comp_stack.push(p.composition_id);
                }
            }
        }

        if needs_own_anchor {
            let (tx, ty, sx, sy, rot, ox, oy) = if let Some(p) = pres {
                if has_transform {
                    (p.tx, p.ty, p.sx, p.sy, p.rotation, p.origin_x, p.origin_y)
                } else {
                    (0.0, 0.0, 1.0, 1.0, 0.0, 0.5, 0.5)
                }
            } else {
                (0.0, 0.0, 1.0, 1.0, 0.0, 0.5, 0.5)
            };
            let world_m = compose_pres_transform(
                parent_ctx.matrix,
                tx,
                ty,
                sx,
                sy,
                rot,
                ox,
                oy,
                w as f64,
                h as f64,
                (x - parent_ctx.base_x) as f64,
                (y - parent_ctx.base_y + sticky_dy) as f64,
            );
            let anc_idx = cursor.anchor_idx as u32;
            cursor.anchor_idx += 1;
            let rec = encode_anchor_record(world_m, [0.0; 4], parent_ctx.clip_index, parent_ctx.clip_index, [0.0; 4]);
            self.draw.anchors.write_record_16(anc_idx as usize, &rec);
            own_ctx.anchor_idx = anc_idx;
            own_ctx.matrix = world_m;
            own_ctx.base_x = x;
            own_ctx.base_y = y;
        }

        // Paint own box & glyphs (if visible, non-zero-opacity, and non-empty).
        let rect_idx_before = cursor.rect_idx;
        let hit_idx_before = self.draw.spatial.len();
        let tracked_idx_before = self.draw.spatial.tracked_len();
        let anchor_after_self = cursor.anchor_idx;
        let complex_before_self = cursor.complex_subtree_seq;
        let nested_transform_start = self.draw.transform_inplace.len();
        let container_candidate = has_transform
            && sticky_dy == 0.0
            && own_ctx.composition_id == 0
            && !parent_ctx.has_scissor
            && parent_ctx.scroll_ctx.is_none()
            && first_child != NULL_HANDLE;
        if !own_hidden && !own_ctx.zero_opacity && w > 0.0 && h > 0.0 {
            let has_fill = (paint_flags & SOA_PAINT_HAS_FILL) != 0;
            let has_border_flag = (paint_flags & SOA_PAINT_HAS_BORDER) != 0;
            if has_fill || has_border_flag || has_cold_flag || has_glyphs || has_external {
                self.emit_single_node_paint(
                    handle,
                    x,
                    y,
                    w,
                    h,
                    fill_rgba,
                    border_rgba,
                    border_w_bits,
                    radius_bits,
                    paint_flags,
                    has_cold_flag,
                    has_glyphs,
                    has_external,
                    own_ctx,
                    cursor,
                );
            }
        }
        if cursor.rect_idx > rect_idx_before
            && !has_transform
            && sticky_dy != 0.0
            && own_ctx.composition_id == 0
            && first_child == NULL_HANDLE
            && !has_cold_flag
            && !has_glyphs
            && !has_external
        {
            if let Some(pin) = sticky_pin {
                self.draw.sticky_slots.bind(handle, self.draw.sticky_inplace.len());
                self.draw.sticky_inplace.push(StickyInplaceEntry {
                    handle,
                    rect_idx: rect_idx_before as u32,
                    anchor_idx: own_ctx.anchor_idx,
                    parent_matrix: parent_ctx.matrix,
                    parent_base_x: parent_ctx.base_x,
                    parent_base_y: parent_ctx.base_y,
                    parent_clip_index: parent_ctx.clip_index,
                    has_scissor: parent_ctx.has_scissor,
                    scissor: parent_ctx.scissor,
                    node_x: x,
                    node_y: y,
                    node_w: w,
                    node_h: h,
                    pin,
                });
            }
        } else if cursor.rect_idx > rect_idx_before
            && has_transform
            && sticky_dy == 0.0
            && own_ctx.composition_id == 0
            && first_child == NULL_HANDLE
            && !has_cold_flag
            && !has_glyphs
            && !has_external
        {
            self.draw.transform_slots.bind(handle, self.draw.transform_inplace.len());
            self.draw.transform_inplace.push(TransformInplaceEntry {
                handle,
                rect_idx: rect_idx_before as u32,
                anchor_idx: own_ctx.anchor_idx,
                parent_matrix: parent_ctx.matrix,
                parent_base_x: parent_ctx.base_x,
                parent_base_y: parent_ctx.base_y,
                parent_clip_index: parent_ctx.clip_index,
                has_scissor: parent_ctx.has_scissor,
                scissor: parent_ctx.scissor,
                node_x: x,
                node_y: y,
                node_w: w,
                node_h: h,
            });
        }

        // Record hit-testable entry & unified spatial transform inline in exact painter order.
        let spatial_track = (pres_flags & PRES_FLAG_SPATIAL_TRACK) != 0;
        let visible = !own_hidden && w > 0.0 && h > 0.0;
        let mut hit = None;
        if visible && !own_ctx.pointer_none && (pres_flags & PRES_FLAG_BOX_NONE) == 0 {
            let mut hit_kinds = 0u32;
            if (pres_flags & PRES_FLAG_HIT_POINTER) != 0 {
                hit_kinds |= HIT_FILTER_POINTER;
            }
            if (pres_flags & PRES_FLAG_HIT_CONTEXT_MENU) != 0 {
                hit_kinds |= HIT_FILTER_CONTEXT_MENU;
            }
            if (pres_flags & PRES_FLAG_HIT_SCROLL) != 0
                || ((pres_flags & PRES_FLAG_SCROLL) != 0 && (pres_flags & PRES_FLAG_CLIP) != 0)
            {
                hit_kinds |= HIT_FILTER_SCROLL;
            }
            if (pres_flags & PRES_FLAG_HIT_DRAG_REGION) != 0 {
                hit_kinds |= HIT_FILTER_DRAG_REGION;
            }
            let node_kind = kind_flags & 0xff;
            let is_leaf_chunk = node_kind == SOA_KIND_RECT
                || node_kind == SOA_KIND_TEXT
                || node_kind == SOA_KIND_PARAGRAPH;
            let has_container_paint = (paint_flags
                & (SOA_PAINT_HAS_FILL | SOA_PAINT_HAS_BORDER | SOA_PAINT_HAS_COLD | SOA_PAINT_HAS_EXTERNAL))
                != 0;
            let is_hit_surface = hit_kinds != 0
                || (pres_flags & PRES_FLAG_HIT_SURFACE) != 0
                || is_leaf_chunk
                || has_container_paint;
            if is_hit_surface {
                hit = Some(hit_kinds);
            }
        }
        if spatial_track || hit.is_some() {
            let lx = x - own_ctx.base_x;
            let ly = y - own_ctx.base_y;
            let spatial_hidden = own_hidden || own_exiting;
            let mut vis_aabb = [0.0f64; 4];
            if !spatial_hidden && w > 0.0 && h > 0.0 {
                let world = transform_aabb_f64(own_ctx.matrix, lx as f64, ly as f64, w as f64, h as f64);
                let clipped = if own_ctx.has_scissor {
                    intersect_rect_f64(world, rect_to_f64(own_ctx.scissor))
                } else {
                    world
                };
                if clipped[2] > 0.0 && clipped[3] > 0.0 {
                    vis_aabb = clipped;
                }
            }
            let shape = hit.filter(|_| !own_exiting && vis_aabb[2] > 0.0).map(|kinds| HitShape {
                has_scissor: own_ctx.has_scissor,
                scissor: own_ctx.scissor,
                radii: self.resolve_box_radii(handle, has_cold_flag, radius_bits, w, h),
                clip_anchor_idx: own_ctx.clip_index,
                kinds,
            });
            // Skip recording completely clipped-out non-SPATIAL_TRACK nodes to keep the spatial index small.
            if spatial_track || shape.is_some() {
                let flags = compute_spatial_flags(
                    spatial_hidden,
                    own_ctx.pointer_none || own_exiting,
                    (pres_flags & PRES_FLAG_BOX_NONE) != 0,
                    own_ctx.matrix,
                    vis_aabb,
                );
                self.draw.spatial.record(SpatialRecord {
                    handle, anchor_idx: own_ctx.anchor_idx, matrix: own_ctx.matrix, local_origin: [lx, ly], size: [w, h], vis_aabb, flags,
                }, shape);
            }
        }

        if first_child == NULL_HANDLE {
            return;
        }

        // Establish child coordinate & clip context if this node clips or scrolls.
        let mut child_ctx = own_ctx;
        child_ctx.parent_handle = handle;
        child_ctx.parent_inner_top = y + clean_non_neg(pad_top);
        child_ctx.parent_inner_bottom = y + h - clean_non_neg(pad_bottom);

        let is_scroll = (pres_flags & PRES_FLAG_SCROLL) != 0;
        let mut is_clip = (pres_flags & PRES_FLAG_CLIP) != 0;
        if !is_clip
            && (kind_flags & SOA_FLAG_CONTAINER) != 0
            && (pres_flags & PRES_FLAG_NO_IMPLICIT_CLIP) == 0
        {
            let mut ch = first_child;
            while ch != NULL_HANDLE {
                if let Some((cc, cs)) = self.resolve_live(ch) {
                    let c_chunk = &self.chunks[cc];
                    let c_topo = c_chunk.topo();
                    let c_base = cs * SOA_TOPO_STRIDE;
                    let c_kf = c_topo[c_base + TOPO_KIND_FLAGS];
                    let next = c_topo[c_base + TOPO_NEXT_SIBLING];
                    if (c_kf & SOA_FLAG_IN_FLOW) != 0
                        && (c_kf & SOA_FLAG_POP_LAYOUT) == 0
                        && (c_kf & 0xff) != SOA_KIND_SPACER
                    {
                        let cw = c_chunk.geo_f32(cs, HG_BOUNDS_W);
                        let ch_h = c_chunk.geo_f32(cs, HG_BOUNDS_H);
                        if cw > 0.0 && ch_h > 0.0 {
                            let cx = c_chunk.geo_f32(cs, HG_BOUNDS_X);
                            let cy = c_chunk.geo_f32(cs, HG_BOUNDS_Y);
                            if cx < x || cy < y || cx + cw > x + w || cy + ch_h > y + h {
                                is_clip = true;
                                break;
                            }
                        }
                    }
                    ch = next;
                } else {
                    break;
                }
            }
        }
        if is_clip {
            cursor.complex_subtree_seq = cursor.complex_subtree_seq.wrapping_add(1);
            let (scroll_x, scroll_y) = if let Some(p) = pres {
                if is_scroll {
                    (p.scroll_x, p.scroll_y)
                } else {
                    (0.0, 0.0)
                }
            } else {
                (0.0, 0.0)
            };
            let shift_x = -scroll_x;
            let shift_y = -scroll_y;
            let lx = (x - own_ctx.base_x) + shift_x;
            let ly = (y - own_ctx.base_y) + shift_y;
            let child_m = mul_affine(own_ctx.matrix, [1.0, 0.0, 0.0, 1.0, lx as f64, ly as f64]);
            let clip_local = [scroll_x, scroll_y, w, h];
            let world_clip = aabb_to_f32(transform_aabb_f64(
                child_m,
                clip_local[0] as f64,
                clip_local[1] as f64,
                clip_local[2] as f64,
                clip_local[3] as f64,
            ));
            let next_scissor = if own_ctx.has_scissor {
                intersect_rect(world_clip, own_ctx.scissor)
            } else {
                world_clip
            };
            if next_scissor[2] <= 0.0 || next_scissor[3] <= 0.0 {
                // Entire clipped subtree is outside the visible clip region.
                return;
            }

            // Compute clip corner radii from box style if rounded.
            let radii = self.resolve_box_radii(handle, has_cold_flag, radius_bits, w, h);
            let has_radii = radii[0] > 0.0 || radii[1] > 0.0 || radii[2] > 0.0 || radii[3] > 0.0;
            let is_rotated = child_m[1] != 0.0 || child_m[2] != 0.0;
            let anc_idx = cursor.anchor_idx as u32;
            cursor.anchor_idx += 1;
            let child_clip_idx = if has_radii || is_rotated {
                anc_idx
            } else {
                own_ctx.clip_index
            };
            let rec = encode_anchor_record(
                child_m,
                clip_local,
                child_clip_idx,
                own_ctx.clip_index,
                if has_radii { radii } else { [0.0; 4] },
            );
            self.draw.anchors.write_record_16(anc_idx as usize, &rec);

            child_ctx.anchor_idx = anc_idx;
            child_ctx.matrix = child_m;
            child_ctx.base_x = x;
            child_ctx.base_y = y;
            child_ctx.clip_index = child_clip_idx;
            child_ctx.has_scissor = true;
            child_ctx.scissor = next_scissor;
            if is_scroll {
                child_ctx.scroll_ctx = Some(ScrollContext {
                    handle,
                    scroll_y,
                    viewport_h: h,
                    base_y: y,
                    content_h: if content_h > 0.0 { content_h } else { h },
                });
            }
        } else if is_scroll {
            cursor.complex_subtree_seq = cursor.complex_subtree_seq.wrapping_add(1);
            if let Some(p) = pres {
                if p.scroll_x != 0.0 || p.scroll_y != 0.0 {
                    let child_m = mul_affine(own_ctx.matrix, [1.0, 0.0, 0.0, 1.0, -(p.scroll_x as f64), -(p.scroll_y as f64)]);
                    let anc_idx = cursor.anchor_idx as u32;
                    cursor.anchor_idx += 1;
                    let rec = encode_anchor_record(child_m, [0.0; 4], own_ctx.clip_index, NO_CLIP, [0.0; 4]);
                    self.draw.anchors.write_record_16(anc_idx as usize, &rec);
                    child_ctx.anchor_idx = anc_idx;
                    child_ctx.matrix = child_m;
                }
            }
        }

        // Fast scan: check whether any direct child has non-zero z-index or sticky positioning.
        let mut needs_ordering_or_sticky = false;
        let mut ch = first_child;
        while ch != NULL_HANDLE {
            if let Some((cc, cs)) = self.resolve_live(ch) {
                let pflags = self.chunks[cc].paint_u32(cs, HP_PAINT_FLAGS);
                if (pflags & SOA_PAINT_HAS_PRESENTATION) != 0 {
                    if let Some(cp) = self.node_presentations.get(&ch) {
                        if cp.z_index != 0
                            || (cp.flags & (PRES_FLAG_STICKY_TOP | PRES_FLAG_STICKY_BOTTOM)) != 0
                        {
                            needs_ordering_or_sticky = true;
                            break;
                        }
                    }
                }
                ch = self.chunks[cc].topo()[cs * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING];
            } else {
                break;
            }
        }

        if !needs_ordering_or_sticky {
            // Fast path: zero scratch writes, exact front-to-back layout order!
            let mut cur = first_child;
            while cur != NULL_HANDLE {
                let next = self
                    .resolve_live(cur)
                    .map(|(cc, cs)| self.chunks[cc].topo()[cs * SOA_TOPO_STRIDE + TOPO_NEXT_SIBLING])
                    .unwrap_or(NULL_HANDLE);
                self.emit_node_subtree(cur, false, child_ctx, None, cursor);
                cur = next;
            }
        } else {
        // Slow path: container has sticky children or non-zero z-index children.
        let scratch_start = self.draw.child_scratch.len();
        let scroll_opt = child_ctx.scroll_ctx;
        let (base_limit_top, base_limit_bottom) = if let Some(scroll) = scroll_opt {
            if handle != scroll.handle {
                (
                    child_ctx.parent_inner_top - scroll.base_y,
                    child_ctx.parent_inner_bottom - scroll.base_y,
                )
            } else {
                (0.0, scroll.content_h)
            }
        } else {
            (0.0, 0.0)
        };

        let axis_aligned_scissor = child_ctx.has_scissor
            && child_ctx.matrix[1] == 0.0
            && child_ctx.matrix[2] == 0.0
            && child_ctx.matrix[0] > 0.0
            && child_ctx.matrix[3] > 0.0;
        let (vis_min_x, vis_max_x, vis_min_y, vis_max_y) = if axis_aligned_scissor {
            let inv_sx = 1.0 / child_ctx.matrix[0];
            let inv_sy = 1.0 / child_ctx.matrix[3];
            (
                (((child_ctx.scissor[0] as f64) - child_ctx.matrix[4]) * inv_sx) as f32 + child_ctx.base_x,
                ((((child_ctx.scissor[0] + child_ctx.scissor[2]) as f64) - child_ctx.matrix[4]) * inv_sx) as f32 + child_ctx.base_x,
                (((child_ctx.scissor[1] as f64) - child_ctx.matrix[5]) * inv_sy) as f32 + child_ctx.base_y,
                ((((child_ctx.scissor[1] + child_ctx.scissor[3]) as f64) - child_ctx.matrix[5]) * inv_sy) as f32 + child_ctx.base_y,
            )
        } else {
            (0.0, 0.0, 0.0, 0.0)
        };

        let mut last_top_idx: Option<usize> = None;
        let mut last_bottom_end: Option<f32> = None;
        let mut has_custom_z = false;
        let mut cur = first_child;
        while cur != NULL_HANDLE {
            let Some((cc, cs)) = self.resolve_live(cur) else {
                break;
            };
            let chunk = &self.chunks[cc];
            let topo = chunk.topo();
            let topo_base = cs * SOA_TOPO_STRIDE;
            let next = topo[topo_base + TOPO_NEXT_SIBLING];
            let pflags = chunk.paint_u32(cs, HP_PAINT_FLAGS);
            if (pflags & SOA_PAINT_HAS_PRESENTATION) == 0 {
                // Fast inline cull for offscreen simple non-sticky leaves (z == 0):
                // avoids pushing thousands of offscreen scroll rows into child_scratch.
                if axis_aligned_scissor
                    && topo[topo_base + TOPO_FIRST_CHILD] == NULL_HANDLE
                    && (pflags & (SOA_PAINT_HAS_COLD | SOA_PAINT_IS_TEXT | SOA_PAINT_HAS_EXTERNAL)) == 0
                {
                    let cx = chunk.geo_f32(cs, HG_BOUNDS_X);
                    let cy = chunk.geo_f32(cs, HG_BOUNDS_Y);
                    let cw = chunk.geo_f32(cs, HG_BOUNDS_W);
                    let ch = chunk.geo_f32(cs, HG_BOUNDS_H);
                    if cx + cw <= vis_min_x || cx >= vis_max_x || cy + ch <= vis_min_y || cy >= vis_max_y {
                        cur = next;
                        continue;
                    }
                }
                self.draw.child_scratch.push(ChildVisitItem {
                    handle: cur,
                    z_index: 0,
                    has_sticky_limits: false,
                    limit_top: base_limit_top,
                    limit_bottom: base_limit_bottom,
                });
                cur = next;
                continue;
            }

            let cp = self.node_presentations.get(&cur).copied();
            let is_top = cp.map_or(false, |p| (p.flags & PRES_FLAG_STICKY_TOP) != 0);
            let is_bottom = cp.map_or(false, |p| (p.flags & PRES_FLAG_STICKY_BOTTOM) != 0);
            let z = if let Some(p) = cp {
                if (p.flags & PRES_FLAG_EXPLICIT_Z) != 0 {
                    p.z_index
                } else if is_top || is_bottom {
                    1
                } else {
                    0
                }
            } else {
                0
            };
            if z != 0 && z != 1 {
                has_custom_z = true;
            }

            let mut item = ChildVisitItem {
                handle: cur,
                z_index: z,
                has_sticky_limits: false,
                limit_top: base_limit_top,
                limit_bottom: base_limit_bottom,
            };

            if let Some(scroll) = scroll_opt {
                if is_top {
                    let cy = chunk.geo_f32(cs, HG_BOUNDS_Y);
                    if let Some(prev_idx) = last_top_idx {
                        let prev = &mut self.draw.child_scratch[prev_idx];
                        prev.limit_bottom = prev.limit_bottom.min(cy - scroll.base_y);
                    }
                    item.has_sticky_limits = true;
                    last_top_idx = Some(self.draw.child_scratch.len());
                } else if is_bottom {
                    let cy = chunk.geo_f32(cs, HG_BOUNDS_Y);
                    let ch_h = chunk.geo_f32(cs, HG_BOUNDS_H);
                    if let Some(prev_end) = last_bottom_end {
                        item.limit_top = item.limit_top.max(prev_end - scroll.base_y);
                    }
                    item.has_sticky_limits = true;
                    last_bottom_end = Some(cy + ch_h);
                }
            }

            self.draw.child_scratch.push(item);
            cur = next;
        }

        let scratch_end = self.draw.child_scratch.len();
        if has_custom_z {
            self.draw.child_scratch[scratch_start..scratch_end].sort_by_key(|item| item.z_index);
            for idx in scratch_start..scratch_end {
                let item = self.draw.child_scratch[idx];
                let limits = if item.has_sticky_limits {
                    Some((item.limit_top, item.limit_bottom))
                } else {
                    None
                };
                self.emit_node_subtree(item.handle, false, child_ctx, limits, cursor);
            }
        } else {
            // Fast zero-allocation 2-bucket emit for standard z in {0, 1} (e.g. sticky ScrollView).
            for idx in scratch_start..scratch_end {
                let item = self.draw.child_scratch[idx];
                if item.z_index == 0 {
                    let limits = if item.has_sticky_limits {
                        Some((item.limit_top, item.limit_bottom))
                    } else {
                        None
                    };
                    self.emit_node_subtree(item.handle, false, child_ctx, limits, cursor);
                }
            }
            for idx in scratch_start..scratch_end {
                let item = self.draw.child_scratch[idx];
                if item.z_index == 1 {
                    let limits = if item.has_sticky_limits {
                        Some((item.limit_top, item.limit_bottom))
                    } else {
                        None
                    };
                    self.emit_node_subtree(item.handle, false, child_ctx, limits, cursor);
                }
            }
        }
        self.draw.child_scratch.truncate(scratch_start);
        }

        let sub_anchors = cursor.anchor_idx - anchor_after_self;
        let nested_transform_end = self.draw.transform_inplace.len();
        let sub_leaf_transforms = nested_transform_end - nested_transform_start;
        if container_candidate
            && !is_clip
            && !is_scroll
            && sub_anchors == sub_leaf_transforms
            && sub_leaf_transforms <= 32
            && cursor.complex_subtree_seq == complex_before_self
            && crate::spatial::invert_affine_f64(own_ctx.matrix).is_some()
        {
            let rect_end = cursor.rect_idx;
            let mut min_x = f32::INFINITY;
            let mut min_y = f32::INFINITY;
            let mut max_x = f32::NEG_INFINITY;
            let mut max_y = f32::NEG_INFINITY;
            for snap in &self.draw.curr_painted[rect_idx_before..rect_end] {
                if snap.anchor_idx != own_ctx.anchor_idx {
                    continue;
                }
                let sx0 = snap.x + snap.ink_ox;
                let sy0 = snap.y + snap.ink_oy;
                let sx1 = sx0 + snap.ink_w;
                let sy1 = sy0 + snap.ink_h;
                if sx0 < min_x { min_x = sx0; }
                if sy0 < min_y { min_y = sy0; }
                if sx1 > max_x { max_x = sx1; }
                if sy1 > max_y { max_y = sy1; }
            }
            let prev_world_dmg = if max_x > min_x && max_y > min_y {
                aabb_to_f32(transform_aabb_f64(
                    own_ctx.matrix,
                    min_x as f64,
                    min_y as f64,
                    (max_x - min_x) as f64,
                    (max_y - min_y) as f64,
                ))
            } else {
                [0.0; 4]
            };
            self.draw
                .container_transform_slots
                .bind(handle, self.draw.container_transform_inplace.len());
            self.draw
                .container_transform_inplace
                .push(ContainerTransformInplaceEntry {
                    handle,
                    anchor_idx: own_ctx.anchor_idx,
                    parent_matrix: parent_ctx.matrix,
                    parent_base_x: parent_ctx.base_x,
                    parent_base_y: parent_ctx.base_y,
                    parent_clip_index: parent_ctx.clip_index,
                    node_x: x,
                    node_y: y,
                    node_w: w,
                    node_h: h,
                    rect_start: rect_idx_before as u32,
                    rect_end: rect_end as u32,
                    hit_start: hit_idx_before as u32,
                    hit_end: self.draw.spatial.len() as u32,
                    tracked_start: tracked_idx_before as u32,
                    tracked_end: self.draw.spatial.tracked_len() as u32,
                    nested_transform_start: nested_transform_start as u32,
                    nested_transform_end: nested_transform_end as u32,
                    is_overlay: cursor.in_overlay,
                    local_ink_min_x: min_x,
                    local_ink_min_y: min_y,
                    local_ink_max_x: max_x,
                    local_ink_max_y: max_y,
                    current_matrix: own_ctx.matrix,
                    prev_world_dmg,
                    pending_sync: false,
                });
        }
    }
}
