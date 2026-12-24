//! One node's quads in the strict painter order: backdrop, outer shadows, ring, fill, inset
//! shadows, external runs, borders, glyphs. Appends one `PaintedSnapshot` and its damage.

use crate::abi::*;
use crate::store::{NodeRing, NodeShadow, SoASceneCore};
use super::context::{DrawContext, EmitCursor};
use super::math::{
    aabb_to_f32, clean_non_neg, compute_corner_radii, intersect_rect, matrix_f32_bits,
    transform_aabb_f64, union_rect_4, unpack_rgba,
};
use super::retained::PaintedSnapshot;

const QUAD_SOLID_KIND: u32 = 0;
const QUAD_BORDER_KIND: u32 = 2;
const QUAD_SHADER_KIND: u32 = 3;
const QUAD_SIDE_BORDER_KIND: u32 = 7;
const QUAD_SHADOW_KIND: u32 = 8;
const QUAD_BACKDROP_KIND: u32 = 9;
const QUAD_BORDERED_FILL_KIND: u32 = 11;
const QUAD_INSET_SHADOW_KIND: u32 = 12;
const QUAD_LINEAR_GRADIENT_KIND: u32 = 13;
const QUAD_RING_KIND: u32 = 14;
const QUAD_UNIFORM_SHIFT: u32 = 12;

/// Local `[min_x, min_y, max_x, max_y]` a `w × h` box, its outer shadows and its ring can touch.
/// Damage, culling and the overlay surface all size themselves from this one bound.
pub(super) fn box_ink(w: f32, h: f32, shadows: &[NodeShadow], ring: Option<NodeRing>) -> [f32; 4] {
    let mut ink = [0.0, 0.0, w, h];
    let mut cover = |x: f32, y: f32, margin: f32| {
        ink[0] = ink[0].min(x - margin);
        ink[1] = ink[1].min(y - margin);
        ink[2] = ink[2].max(x + w + margin);
        ink[3] = ink[3].max(y + h + margin);
    };
    for s in shadows {
        if s.inset || !s.spread.is_finite() || !s.offset_x.is_finite() || !s.offset_y.is_finite() {
            continue;
        }
        if w + s.spread * 2.0 <= 0.0 || h + s.spread * 2.0 <= 0.0 {
            continue;
        }
        let sigma = clean_non_neg(s.blur) * 0.5;
        cover(s.offset_x, s.offset_y, 3.0 * sigma + 1.0 + s.spread);
    }
    if let Some(r) = ring {
        let spread = clean_non_neg(r.offset_width) + clean_non_neg(r.width);
        if spread > 0.0 {
            cover(0.0, 0.0, spread + 1.0);
        }
    }
    ink
}

impl SoASceneCore {
    #[inline]
    pub(super) fn resolve_box_radii(&self, handle: u32, has_cold: bool, radius_bits: u32, w: f32, h: f32) -> [f32; 4] {
        if has_cold {
            if let Some(cold) = self.node_cold_paint.get(&handle) {
                if (cold.mask & COLD_PAINT_CORNER_RADII) != 0 {
                    return compute_corner_radii(cold.corner_radii, w, h);
                }
            }
        }
        let limit = w.min(h) * 0.5;
        let r = clean_non_neg(f32::from_bits(radius_bits)).min(limit);
        [r, r, r, r]
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn emit_single_node_paint(
        &mut self,
        handle: u32,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        fill_rgba: u32,
        border_rgba: u32,
        border_w_bits: u32,
        radius_bits: u32,
        paint_flags: u32,
        has_cold_flag: bool,
        has_glyphs: bool,
        has_external: bool,
        ctx: DrawContext,
        cursor: &mut EmitCursor,
    ) {
        let limit = w.min(h) * 0.5;
        let raw_border = if (paint_flags & SOA_PAINT_HAS_BORDER) != 0 {
            clean_non_neg(f32::from_bits(border_w_bits))
        } else {
            0.0
        };
        let uniform_border = raw_border.min(limit);

        // Extract cold paint metadata (no side-table lookup when !has_cold_flag).
        let (
            cold_rev,
            cold_mask,
            has_corner_radii,
            corner_radii,
            has_shadows,
            ring_opt,
            grad_opt,
            side_border_opt,
            backdrop_opt,
            shader_fill_opt,
        ) = if has_cold_flag {
            if let Some(c) = self.node_cold_paint.get(&handle) {
                (
                    c.rev,
                    c.mask,
                    (c.mask & COLD_PAINT_CORNER_RADII) != 0,
                    c.corner_radii,
                    (c.mask & COLD_PAINT_SHADOWS) != 0 && !c.shadows.is_empty(),
                    c.ring,
                    c.gradient,
                    c.side_border,
                    c.backdrop,
                    c.shader_fill,
                )
            } else {
                (0, 0, false, [0.0; 4], false, None, None, None, None, None)
            }
        } else {
            (0, 0, false, [0.0; 4], false, None, None, None, None, None)
        };

        let has_fill = (paint_flags & SOA_PAINT_HAS_FILL) != 0;
        let has_gradient = grad_opt.is_some();
        let has_shader_fill = shader_fill_opt.is_some();
        let has_backdrop = backdrop_opt.is_some();
        let has_side_border = side_border_opt.is_some();
        let has_uniform_border = !has_side_border && (paint_flags & SOA_PAINT_HAS_BORDER) != 0 && uniform_border > 0.0;
        let has_ring = ring_opt.map_or(false, |r| clean_non_neg(r.offset_width) + clean_non_neg(r.width) > 0.0);

        if !has_fill
            && !has_gradient
            && !has_shader_fill
            && !has_backdrop
            && !has_uniform_border
            && !has_side_border
            && !has_shadows
            && !has_ring
            && !has_glyphs
            && !has_external
        {
            return;
        }

        // Compute local ink bounds relative to node top-left (0, 0) for culling & exact partial damage.
        let has_box_body = has_fill || has_gradient || has_shader_fill || has_backdrop || has_uniform_border || has_side_border;
        let [mut ink_min_x, mut ink_min_y, mut ink_max_x, mut ink_max_y] =
            if !has_box_body && !has_shadows && !has_ring && (has_glyphs || has_external) {
                [f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY]
            } else {
                let cold = if has_shadows { self.node_cold_paint.get(&handle) } else { None };
                box_ink(w, h, cold.map_or(&[], |c| c.shadows.as_slice()), ring_opt)
            };
        let node_glyphs = if has_glyphs { self.node_glyphs.get(&handle) } else { None };
        if let Some(g) = node_glyphs {
            if g.max_x > g.min_x && g.max_y > g.min_y {
                if g.min_x < ink_min_x { ink_min_x = g.min_x; }
                if g.min_y < ink_min_y { ink_min_y = g.min_y; }
                if g.max_x > ink_max_x { ink_max_x = g.max_x; }
                if g.max_y > ink_max_y { ink_max_y = g.max_y; }
            }
        }
        if has_external {
            if let Some(ext) = self.node_external_draws.get(&handle) {
                if ext.max_x > ext.min_x && ext.max_y > ext.min_y {
                    if ext.min_x < ink_min_x { ink_min_x = ext.min_x; }
                    if ext.min_y < ink_min_y { ink_min_y = ext.min_y; }
                    if ext.max_x > ink_max_x { ink_max_x = ext.max_x; }
                    if ext.max_y > ink_max_y { ink_max_y = ext.max_y; }
                }
            }
        }
        if !(ink_max_x > ink_min_x && ink_max_y > ink_min_y) {
            ink_min_x = 0.0;
            ink_min_y = 0.0;
            ink_max_x = w;
            ink_max_y = h;
        }

        let local_x = x - ctx.base_x;
        let local_y = y - ctx.base_y;
        let world_ink = aabb_to_f32(transform_aabb_f64(
            ctx.matrix,
            (local_x + ink_min_x) as f64,
            (local_y + ink_min_y) as f64,
            (ink_max_x - ink_min_x) as f64,
            (ink_max_y - ink_min_y) as f64,
        ));
        let dmg_rect = if ctx.has_scissor {
            let clipped = intersect_rect(world_ink, ctx.scissor);
            if clipped[2] <= 0.0 || clipped[3] <= 0.0 {
                // Completely outside active scissor clip — skip GPU emission!
                return;
            }
            clipped
        } else {
            world_ink
        };

        // Pre-count exact quads needed for this handle so we can acquire/reuse one stable
        // `(rect_slot, inst_start)` span before writing any GPU records.
        let mut needed_quads = 0u32;
        let mut has_custom_pass = false;
        if backdrop_opt.is_some() {
            needed_quads += 1;
        }
        if has_shadows {
            if let Some(c) = self.node_cold_paint.get(&handle) {
                for s in &c.shadows {
                    if !s.spread.is_finite() || !s.offset_x.is_finite() || !s.offset_y.is_finite() {
                        continue;
                    }
                    if s.inset {
                        needed_quads += 1;
                    } else if w + s.spread * 2.0 > 0.0 && h + s.spread * 2.0 > 0.0 {
                        let sigma = clean_non_neg(s.blur) * 0.5;
                        let margin = 3.0 * sigma + 1.0 + s.spread;
                        let sx = s.offset_x - margin;
                        let sy = s.offset_y - margin;
                        let sw = w + margin * 2.0;
                        let sh = h + margin * 2.0;
                        if sx.is_finite() && sy.is_finite() && sw.is_finite() && sh.is_finite() {
                            needed_quads += 1;
                        }
                    }
                }
            }
        }
        if has_ring {
            needed_quads += 1;
        }
        if grad_opt.is_some() || shader_fill_opt.is_some() || has_fill {
            needed_quads += 1;
        }
        if has_external {
            if let Some(ext) = self.node_external_draws.get(&handle) {
                let mut q_words = 0usize;
                let total_words = ext.words.len();
                for run in &ext.runs {
                    if run.count == 0 {
                        has_custom_pass = true;
                    } else {
                        let avail = total_words.saturating_sub(q_words) / 12;
                        let emit = (run.count as usize).min(avail);
                        needed_quads += emit as u32;
                        q_words += emit * 12;
                    }
                }
            }
        }
        if let Some(sb) = side_border_opt {
            let extents = [h, w, h, w];
            let mut any_edge = false;
            for edge in 0..4 {
                let raw_ew = sb.widths[edge];
                let ew = if raw_ew.is_nan() {
                    uniform_border
                } else {
                    clean_non_neg(raw_ew).min(extents[edge])
                };
                if ew > 0.0 {
                    any_edge = true;
                    break;
                }
            }
            if any_edge {
                needed_quads += 1;
            }
        } else if has_uniform_border {
            needed_quads += 1;
        }
        if let Some(g) = node_glyphs {
            needed_quads += g.glyph_count;
        }
        if needed_quads == 0 && !has_custom_pass {
            return;
        }

        // Write Placement (12 words) into this handle's stable `rect_slot`.
        let (radius, has_corners_u32, resolved_radii) = if has_corner_radii {
            let cr = compute_corner_radii(corner_radii, w, h);
            let max_r = cr[0].max(cr[1]).max(cr[2]).max(cr[3]);
            (max_r, 1u32, cr)
        } else {
            let r = clean_non_neg(f32::from_bits(radius_bits)).min(limit);
            (r, 0u32, [0.0; 4])
        };

        let painted_idx = cursor.rect_idx;
        let (rect_slot, inst_start) = if self.draw.stable_slots_active {
            self.draw.gpu_slots.acquire(handle, needed_quads)
        } else {
            (painted_idx as u32, cursor.quad_idx as u32)
        };
        let mut local_q = 0u32;
        let placement: [u32; 12] = [
            local_x.to_bits(),
            local_y.to_bits(),
            w.to_bits(),
            h.to_bits(),
            radius.to_bits(),
            uniform_border.to_bits(),
            ctx.anchor_idx,
            has_corners_u32,
            resolved_radii[0].to_bits(),
            resolved_radii[1].to_bits(),
            resolved_radii[2].to_bits(),
            resolved_radii[3].to_bits(),
        ];
        self.draw.rects.write_record_12(rect_slot as usize, &placement);

        let clip_bits = ctx.scissor_bits();
        let comp_id = ctx.composition_id;
        let node_start_quad = cursor.quad_idx as u32;
        let mut box_start_quad = node_start_quad;
        let mut box_quads = 0u32;

        // 0. Backdrop effect (BEFORE outer shadows, always isolated in its own 1-quad batch).
        if let Some(bd) = backdrop_opt {
            cursor.complex_subtree_seq = cursor.complex_subtree_seq.wrapping_add(1);
            let kind = QUAD_BACKDROP_KIND.wrapping_add(bd.uniform_offset << QUAD_UNIFORM_SHIFT);
            let inst: [u32; 12] = [
                0,
                0,
                w.to_bits(),
                h.to_bits(),
                0,
                0,
                0,
                0,
                0,
                0,
                rect_slot,
                kind,
            ];
            let q_ord = cursor.quad_idx as u32;
            let inst_slot = inst_start + local_q;
            self.draw.instances.write_record_12(inst_slot as usize, &inst);
            self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
            cursor.quad_idx += 1;
            local_q += 1;
            cursor.push_batch_run(&mut self.draw.batches, q_ord, 1, 0, clip_bits, bd.shader_id, bd.backdrop_id, comp_id);
            box_start_quad = cursor.quad_idx as u32;
        }

        // 1. Outer shadows (reverse order)
        if has_shadows {
            let shadow_count = self.node_cold_paint.get(&handle).map_or(0, |c| c.shadows.len());
            for idx in (0..shadow_count).rev() {
                let s = self.node_cold_paint.get(&handle).unwrap().shadows[idx];
                if s.inset {
                    continue;
                }
                if !s.spread.is_finite() || !s.offset_x.is_finite() || !s.offset_y.is_finite() {
                    continue;
                }
                if w + s.spread * 2.0 <= 0.0 || h + s.spread * 2.0 <= 0.0 {
                    continue;
                }
                let sigma = clean_non_neg(s.blur) * 0.5;
                let margin = 3.0 * sigma + 1.0 + s.spread;
                let sx = s.offset_x - margin;
                let sy = s.offset_y - margin;
                let sw = w + margin * 2.0;
                let sh = h + margin * 2.0;
                if !sx.is_finite() || !sy.is_finite() || !sw.is_finite() || !sh.is_finite() {
                    continue;
                }
                let sc = unpack_rgba(s.color);
                let inst: [u32; 12] = [
                    sx.to_bits(),
                    sy.to_bits(),
                    sw.to_bits(),
                    sh.to_bits(),
                    sc[0].to_bits(),
                    sc[1].to_bits(),
                    sc[2].to_bits(),
                    sc[3].to_bits(),
                    0,
                    if sigma != 0.0 { sigma.to_bits() } else { 0 },
                    rect_slot,
                    QUAD_SHADOW_KIND,
                ];
                let inst_slot = inst_start + local_q;
                self.draw.instances.write_record_12(inst_slot as usize, &inst);
                self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
                cursor.quad_idx += 1;
                local_q += 1;
                box_quads += 1;
            }
        }

        // 2. Ring
        if let Some(r) = ring_opt {
            let offset_w = clean_non_neg(r.offset_width);
            let spread = offset_w + clean_non_neg(r.width);
            if spread > 0.0 {
                let margin = spread + 1.0;
                let inst: [u32; 12] = [
                    (-margin).to_bits(),
                    (-margin).to_bits(),
                    (w + margin * 2.0).to_bits(),
                    (h + margin * 2.0).to_bits(),
                    r.color,
                    r.offset_color,
                    offset_w.to_bits(),
                    spread.to_bits(),
                    0,
                    0,
                    rect_slot,
                    QUAD_RING_KIND,
                ];
                let inst_slot = inst_start + local_q;
                self.draw.instances.write_record_12(inst_slot as usize, &inst);
                self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
                cursor.quad_idx += 1;
                local_q += 1;
                box_quads += 1;
            }
        }

        // 3. Fill (linearGradient, custom ShaderPaint, or solid / borderedFill)
        let mut fill_quad_idx = u32::MAX;
        let mut fill_kind = 0u32;
        let mut fill_rot_or_bop = 0u32;
        let border_alpha = if has_uniform_border {
            (((border_rgba >> 24) & 0xff) as f32) / 255.0
        } else {
            0.0
        };
        if let Some(g) = grad_opt {
            let param = (g.direction as f32) + if border_alpha > 0.0 { border_alpha * 0.5 } else { 0.0 };
            let inst: [u32; 12] = [
                0,
                0,
                w.to_bits(),
                h.to_bits(),
                g.from,
                g.to,
                g.via,
                g.stops,
                0,
                if param != 0.0 { param.to_bits() } else { 0 },
                rect_slot,
                QUAD_LINEAR_GRADIENT_KIND,
            ];
            let inst_slot = inst_start + local_q;
            self.draw.instances.write_record_12(inst_slot as usize, &inst);
            self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
            cursor.quad_idx += 1;
            local_q += 1;
            box_quads += 1;
        } else if let Some(sf) = shader_fill_opt {
            if box_quads > 0 {
                cursor.push_batch_run(&mut self.draw.batches, box_start_quad, box_quads, 0, clip_bits, 0, 0, comp_id);
                box_quads = 0;
            }
            let one_bits = 1.0f32.to_bits();
            let kind = QUAD_SHADER_KIND.wrapping_add(sf.uniform_offset << QUAD_UNIFORM_SHIFT);
            let inst: [u32; 12] = [
                0,
                0,
                w.to_bits(),
                h.to_bits(),
                0,
                0,
                one_bits,
                one_bits,
                0,
                0,
                rect_slot,
                kind,
            ];
            let q_ord = cursor.quad_idx as u32;
            let inst_slot = inst_start + local_q;
            self.draw.instances.write_record_12(inst_slot as usize, &inst);
            self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
            cursor.quad_idx += 1;
            local_q += 1;
            cursor.push_batch_run(&mut self.draw.batches, q_ord, 1, 0, clip_bits, sf.shader_id, 0, comp_id);
            box_start_quad = cursor.quad_idx as u32;
        } else if has_fill {
            let c = unpack_rgba(fill_rgba);
            let (rot_or_bop, kind) = if border_alpha > 0.0 {
                (border_alpha.to_bits(), QUAD_BORDERED_FILL_KIND)
            } else {
                (0u32, QUAD_SOLID_KIND)
            };
            let inst_slot = inst_start + local_q;
            fill_quad_idx = inst_slot;
            fill_kind = kind;
            fill_rot_or_bop = rot_or_bop;
            let inst: [u32; 12] = [
                0,
                0,
                w.to_bits(),
                h.to_bits(),
                c[0].to_bits(),
                c[1].to_bits(),
                c[2].to_bits(),
                c[3].to_bits(),
                0,
                rot_or_bop,
                rect_slot,
                kind,
            ];
            self.draw.instances.write_record_12(inst_slot as usize, &inst);
            self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
            cursor.quad_idx += 1;
            local_q += 1;
            box_quads += 1;
        }

        // 4. Inset shadows (reverse order, directly above fill)
        if has_shadows {
            let shadow_count = self.node_cold_paint.get(&handle).map_or(0, |c| c.shadows.len());
            for idx in (0..shadow_count).rev() {
                let s = self.node_cold_paint.get(&handle).unwrap().shadows[idx];
                if !s.inset {
                    continue;
                }
                if !s.spread.is_finite() || !s.offset_x.is_finite() || !s.offset_y.is_finite() {
                    continue;
                }
                let sigma = clean_non_neg(s.blur) * 0.5;
                let inst: [u32; 12] = [
                    0,
                    0,
                    w.to_bits(),
                    h.to_bits(),
                    s.color,
                    s.offset_x.to_bits(),
                    s.offset_y.to_bits(),
                    s.spread.to_bits(),
                    0,
                    if sigma != 0.0 { sigma.to_bits() } else { 0 },
                    rect_slot,
                    QUAD_INSET_SHADOW_KIND,
                ];
                let inst_slot = inst_start + local_q;
                self.draw.instances.write_record_12(inst_slot as usize, &inst);
                self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
                cursor.quad_idx += 1;
                local_q += 1;
                box_quads += 1;
            }
        }

        // 4b. External custom draw & CustomPass runs (Canvas / Image / Svg / Video / Vector)
        let mut ext_rev = 0u32;
        let mut emitted_custom = false;
        if has_external {
            cursor.complex_subtree_seq = cursor.complex_subtree_seq.wrapping_add(1);
            if let Some(ext) = self.node_external_draws.get(&handle) {
                ext_rev = ext.rev;
                if !ext.runs.is_empty() {
                    if box_quads > 0 {
                        cursor.push_batch_run(&mut self.draw.batches, box_start_quad, box_quads, 0, clip_bits, 0, 0, comp_id);
                        box_quads = 0;
                    }
                    let mut quad_word_offset = 0usize;
                    let total_words = ext.words.len();
                    for run in &ext.runs {
                        if run.count == 0 {
                            cursor.push_custom_batch(
                                &mut self.draw.batches,
                                clip_bits,
                                rect_slot,
                                run.shader_or_custom & 0x7fff_ffff,
                                comp_id,
                            );
                            emitted_custom = true;
                        } else {
                            let run_start_quad = cursor.quad_idx as u32;
                            let run_cnt = run.count as usize;
                            let mut emitted = 0u32;
                            for _ in 0..run_cnt {
                                if quad_word_offset + 12 > total_words {
                                    break;
                                }
                                let mut rec = [0u32; 12];
                                rec.copy_from_slice(&ext.words[quad_word_offset..quad_word_offset + 12]);
                                rec[10] = rect_slot;
                                let inst_slot = inst_start + local_q;
                                self.draw.instances.write_record_12(inst_slot as usize, &rec);
                                self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
                                cursor.quad_idx += 1;
                                local_q += 1;
                                quad_word_offset += 12;
                                emitted += 1;
                            }
                            if emitted > 0 {
                                cursor.push_batch_run(
                                    &mut self.draw.batches,
                                    run_start_quad,
                                    emitted,
                                    run.tex_id,
                                    clip_bits,
                                    run.shader_or_custom,
                                    0,
                                    comp_id,
                                );
                            }
                        }
                    }
                    box_start_quad = cursor.quad_idx as u32;
                }
            }
        }

        // 5. Borders (per-side border OR uniform border)
        if let Some(sb) = side_border_opt {
            let extents = [h, w, h, w];
            let mut widths = [0.0f32; 4];
            let mut any_edge = false;
            for edge in 0..4 {
                let raw_ew = sb.widths[edge];
                let ew = if raw_ew.is_nan() {
                    uniform_border
                } else {
                    clean_non_neg(raw_ew).min(extents[edge])
                };
                widths[edge] = ew;
                if ew > 0.0 {
                    any_edge = true;
                }
            }
            if any_edge {
                let inst: [u32; 12] = [
                    widths[0].to_bits(),
                    widths[1].to_bits(),
                    widths[2].to_bits(),
                    widths[3].to_bits(),
                    if widths[0] > 0.0 { sb.colors[0] } else { 0 },
                    if widths[1] > 0.0 { sb.colors[1] } else { 0 },
                    if widths[2] > 0.0 { sb.colors[2] } else { 0 },
                    if widths[3] > 0.0 { sb.colors[3] } else { 0 },
                    0,
                    0,
                    rect_slot,
                    QUAD_SIDE_BORDER_KIND,
                ];
                let inst_slot = inst_start + local_q;
                self.draw.instances.write_record_12(inst_slot as usize, &inst);
                self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
                cursor.quad_idx += 1;
                local_q += 1;
                box_quads += 1;
            }
        } else if has_uniform_border {
            let bc = unpack_rgba(border_rgba);
            let inst: [u32; 12] = [
                0,
                0,
                w.to_bits(),
                h.to_bits(),
                bc[0].to_bits(),
                bc[1].to_bits(),
                bc[2].to_bits(),
                bc[3].to_bits(),
                0,
                0,
                rect_slot,
                QUAD_BORDER_KIND,
            ];
            let inst_slot = inst_start + local_q;
            self.draw.instances.write_record_12(inst_slot as usize, &inst);
            self.draw.order.write_u32_record(cursor.quad_idx, inst_slot);
            cursor.quad_idx += 1;
            local_q += 1;
            box_quads += 1;
        }

        if box_quads > 0 {
            cursor.push_batch_run(&mut self.draw.batches, box_start_quad, box_quads, 0, clip_bits, 0, 0, comp_id);
        }

        // 6. Text glyph quads (pre-committed `node_glyphs` via CMD_SET_NODE_GLYPHS)
        let mut glyph_rev = 0u32;
        let glyph_ord_start = cursor.quad_idx as u32;
        let glyph_inst_start = inst_start + local_q;
        if let Some(glyphs) = node_glyphs {
            glyph_rev = glyphs.rev;
            let g_count = glyphs.glyph_count as usize;
            // Stable per-handle `rect_slot` and `glyph_inst_start` mean surviving text nodes
            // retain their GPU instance records even across list/scroll painter-order shifts!
            let retained = self.draw.painted_index(handle).is_some_and(|pi| {
                let old = &self.draw.prev_painted[pi];
                old.handle == handle
                    && old.rect_slot == rect_slot
                    && old.glyph_rev == glyph_rev
                    && old.glyph_inst_start == glyph_inst_start
            });
            if retained {
                if self.draw.stable_slots_active {
                    for g in 0..g_count {
                        self.draw.order.write_u32_record(cursor.quad_idx + g, glyph_inst_start + g as u32);
                    }
                }
            } else {
                for (g, src) in glyphs.words.as_chunks::<12>().0.iter().enumerate() {
                    let inst_slot = glyph_inst_start + g as u32;
                    let mut rec = *src;
                    rec[10] = rect_slot;
                    self.draw.instances.write_record_12(inst_slot as usize, &rec);
                    self.draw.order.write_u32_record(cursor.quad_idx + g, inst_slot);
                }
            }
            cursor.quad_idx += g_count;
            local_q += g_count as u32;
            // Batches still depend on this frame's clip and composition.
            let mut run_cursor = glyph_ord_start;
            for &(tex_id, r_cnt) in &glyphs.runs {
                cursor.push_batch_run(&mut self.draw.batches, run_cursor, r_cnt, tex_id, clip_bits, 0, 0, comp_id);
                run_cursor += r_cnt;
            }
        }

        debug_assert_eq!(local_q, needed_quads);

        // If nothing actually emitted quads or custom passes, discard placement.
        if cursor.quad_idx as u32 == node_start_quad && !emitted_custom {
            return;
        }

        // Union emitted clipped world paint bounds into every enclosing Composition scope.
        if !cursor.comp_stack.is_empty() && dmg_rect[2] > 0.0 && dmg_rect[3] > 0.0 {
            for &cid in &cursor.comp_stack {
                self.draw
                    .comp_bounds
                    .entry(cid)
                    .and_modify(|b| *b = union_rect_4(*b, dmg_rect))
                    .or_insert(dmg_rect);
            }
        }

        let snap = PaintedSnapshot {
            handle,
            rect_slot,
            anchor_idx: ctx.anchor_idx,
            matrix_bits: matrix_f32_bits(ctx.matrix),
            clip_index: ctx.clip_index,
            scissor_bits: clip_bits,
            base_x: ctx.base_x,
            base_y: ctx.base_y,
            x: local_x,
            y: local_y,
            w,
            h,
            ink_ox: ink_min_x,
            ink_oy: ink_min_y,
            ink_w: ink_max_x - ink_min_x,
            ink_h: ink_max_y - ink_min_y,
            dmg_x: dmg_rect[0],
            dmg_y: dmg_rect[1],
            dmg_w: dmg_rect[2],
            dmg_h: dmg_rect[3],
            fill: fill_rgba,
            border_color: border_rgba,
            border_w_bits,
            radius_bits,
            paint_flags: paint_flags | (cold_mask << 16),
            raw_paint_flags: paint_flags,
            glyph_rev,
            glyph_inst_start,
            cold_rev,
            ext_rev,
            fill_quad_idx,
            fill_kind,
            fill_rot_or_bop,
            composition_id: comp_id,
        };
        let emit_snap_diff_damage = |cursor: &mut EmitCursor, prev: &PaintedSnapshot, cur: &PaintedSnapshot| {
            let pure_glyph_suffix_diff = has_glyphs
                && !has_fill
                && raw_border <= 0.0
                && cold_mask == 0
                && !has_external
                && prev.glyph_rev != cur.glyph_rev
                && prev.matrix_bits == cur.matrix_bits
                && prev.clip_index == cur.clip_index
                && prev.scissor_bits == cur.scissor_bits
                && prev.x.to_bits() == cur.x.to_bits()
                && prev.y.to_bits() == cur.y.to_bits()
                && prev.fill == cur.fill
                && prev.border_color == cur.border_color
                && prev.border_w_bits == cur.border_w_bits
                && prev.radius_bits == cur.radius_bits
                && prev.paint_flags == cur.paint_flags
                && prev.cold_rev == cur.cold_rev
                && prev.ext_rev == cur.ext_rev
                && prev.composition_id == cur.composition_id;
            if pure_glyph_suffix_diff {
                if let Some([x0, y0, x1, y1]) = node_glyphs
                    .filter(|g| g.prev_rev == prev.glyph_rev)
                    .and_then(|g| g.diff_bounds)
                {
                    if x1 > x0 && y1 > y0 {
                        let mut dbox = aabb_to_f32(transform_aabb_f64(
                            ctx.matrix,
                            (local_x + x0) as f64,
                            (local_y + y0) as f64,
                            (x1 - x0) as f64,
                            (y1 - y0) as f64,
                        ));
                        if ctx.has_scissor {
                            dbox = intersect_rect(dbox, ctx.scissor);
                        }
                        cursor.include_damage(dbox[0], dbox[1], dbox[2], dbox[3]);
                    }
                    return;
                }
            }
            cursor.include_damage(prev.dmg_x, prev.dmg_y, prev.dmg_w, prev.dmg_h);
            cursor.include_damage(cur.dmg_x, cur.dmg_y, cur.dmg_w, cur.dmg_h);
        };
        let mut snap_changed = false;
        if cursor.in_overlay {
            if !cursor.overlay_structure_changed {
                if let Some(prev) = self.draw.prev_painted.get(painted_idx) {
                    if prev.handle != snap.handle {
                        cursor.overlay_structure_changed = true;
                        snap_changed = true;
                    } else if !prev.visually_same(&snap) {
                        emit_snap_diff_damage(cursor, prev, &snap);
                        snap_changed = true;
                    }
                } else {
                    cursor.overlay_structure_changed = true;
                    snap_changed = true;
                }
            } else {
                snap_changed = true;
            }
        } else if !cursor.content_structure_changed {
            if let Some(prev) = self.draw.prev_painted.get(painted_idx) {
                if prev.handle != snap.handle {
                    cursor.content_structure_changed = true;
                    snap_changed = true;
                } else if !prev.visually_same(&snap) {
                    emit_snap_diff_damage(cursor, prev, &snap);
                    snap_changed = true;
                }
            } else {
                cursor.content_structure_changed = true;
                snap_changed = true;
            }
        } else {
            snap_changed = true;
        }
        if snap_changed && !cursor.comp_stack.is_empty() {
            for &cid in &cursor.comp_stack {
                self.draw.comp_dirty.insert(cid);
            }
        }
        self.draw.curr_painted.push(snap);
        cursor.rect_idx += 1;
    }
}
