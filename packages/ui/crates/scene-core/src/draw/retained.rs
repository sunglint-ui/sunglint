//! What one frame remembers for the next.
//!
//! `PaintedSnapshot` is the damage-diff record of a painted node. The in-place entries hold the
//! inputs needed to re-project a sticky or transformed node without another walk.

use crate::abi::*;
use super::math::{
    aabb_to_f32, compose_pres_transform, intersect_rect_f64, rect_to_f64, transform_aabb_f64,
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct PaintedSnapshot {
    pub(super) handle: u32,
    pub(super) rect_slot: u32,
    pub(super) anchor_idx: u32,
    pub(super) matrix_bits: [u32; 6],
    pub(super) clip_index: u32,
    pub(super) scissor_bits: [u32; 5],
    pub(super) base_x: f32,
    pub(super) base_y: f32,
    pub(super) x: f32,
    pub(super) y: f32,
    pub(super) w: f32,
    pub(super) h: f32,
    pub(super) ink_ox: f32,
    pub(super) ink_oy: f32,
    pub(super) ink_w: f32,
    pub(super) ink_h: f32,
    pub(super) dmg_x: f32,
    pub(super) dmg_y: f32,
    pub(super) dmg_w: f32,
    pub(super) dmg_h: f32,
    pub(super) fill: u32,
    pub(super) border_color: u32,
    pub(super) border_w_bits: u32,
    pub(super) radius_bits: u32,
    pub(super) paint_flags: u32,
    pub(super) raw_paint_flags: u32,
    pub(super) glyph_rev: u32,
    // Storage evidence, deliberately excluded from visual equality.
    pub(super) glyph_inst_start: u32,
    pub(super) cold_rev: u32,
    pub(super) ext_rev: u32,
    pub(super) fill_quad_idx: u32,
    pub(super) fill_kind: u32,
    pub(super) fill_rot_or_bop: u32,
    pub(super) composition_id: u32,
}

impl PaintedSnapshot {
    #[inline]
    pub(super) fn visually_same(&self, other: &Self) -> bool {
        if self.handle != other.handle
            || self.matrix_bits != other.matrix_bits
            || self.scissor_bits != other.scissor_bits
            || self.x.to_bits() != other.x.to_bits()
            || self.y.to_bits() != other.y.to_bits()
            || self.dmg_x.to_bits() != other.dmg_x.to_bits()
            || self.dmg_y.to_bits() != other.dmg_y.to_bits()
            || self.dmg_w.to_bits() != other.dmg_w.to_bits()
            || self.dmg_h.to_bits() != other.dmg_h.to_bits()
            || self.fill != other.fill
            || self.border_color != other.border_color
            || self.border_w_bits != other.border_w_bits
            || self.radius_bits != other.radius_bits
            || self.paint_flags != other.paint_flags
            || self.glyph_rev != other.glyph_rev
            || self.cold_rev != other.cold_rev
            || self.ext_rev != other.ext_rev
            || self.composition_id != other.composition_id
        {
            return false;
        }
        if self.w.to_bits() == other.w.to_bits() && self.h.to_bits() == other.h.to_bits() {
            return true;
        }
        // Pure-glyph nodes have no box body/border/cold/external paint; the GPU shader only clips
        // glyphs to `[0..w, 0..h]`, so box resizes that keep all glyph ink strictly unclipped in
        // both frames produce zero changed pixels.
        let is_pure_glyph = (self.paint_flags & SOA_PAINT_IS_TEXT) != 0
            && (self.paint_flags
                & (SOA_PAINT_HAS_FILL | SOA_PAINT_HAS_BORDER | SOA_PAINT_HAS_COLD | SOA_PAINT_HAS_EXTERNAL))
                == 0
            && (self.paint_flags >> 16) == 0;
        is_pure_glyph
            && self.ink_ox >= 0.0
            && self.ink_oy >= 0.0
            && self.ink_ox + self.ink_w <= self.w.min(other.w)
            && self.ink_oy + self.ink_h <= self.h.min(other.h)
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct StickyInplaceEntry {
    pub(super) handle: u32,
    pub(super) rect_idx: u32,
    pub(super) anchor_idx: u32,
    pub(super) parent_matrix: [f64; 6],
    pub(super) parent_base_x: f32,
    pub(super) parent_base_y: f32,
    pub(super) parent_clip_index: u32,
    pub(super) has_scissor: bool,
    pub(super) scissor: [f32; 4],
    pub(super) node_x: f32,
    pub(super) node_y: f32,
    pub(super) node_w: f32,
    pub(super) node_h: f32,
    pub(super) pin: StickyPin,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct StickyPin {
    pub(super) natural: f32,
    pub(super) limit: f32,
    pub(super) edge: f32,
    pub(super) is_top: bool,
}

impl StickyPin {
    #[inline]
    pub(super) fn delta(self, inset: f32, height: f32) -> f32 {
        let pinned = if self.is_top {
            self.natural.max((self.limit - height).min(self.edge + inset))
        } else {
            self.natural.min(self.limit.max(self.edge - inset - height))
        };
        pinned - self.natural
    }
}

impl StickyInplaceEntry {
    pub(super) fn project(&self, inset: f32) -> Option<([f64; 6], [f64; 4])> {
        let dy = self.pin.delta(inset, self.node_h);
        if dy == 0.0 {
            return None;
        }
        let matrix = compose_pres_transform(
            self.parent_matrix, 0.0, 0.0, 1.0, 1.0, 0.0, 0.5, 0.5, self.node_w as f64, self.node_h as f64,
            (self.node_x - self.parent_base_x) as f64, (self.node_y - self.parent_base_y + dy) as f64,
        );
        let world = transform_aabb_f64(matrix, 0.0, 0.0, self.node_w as f64, self.node_h as f64);
        let clipped = if self.has_scissor { intersect_rect_f64(world, rect_to_f64(self.scissor)) } else { world };
        (clipped[2] > 0.0 && clipped[3] > 0.0).then_some((matrix, clipped))
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct TransformInplaceEntry {
    pub(super) handle: u32,
    pub(super) rect_idx: u32,
    pub(super) anchor_idx: u32,
    pub(super) parent_matrix: [f64; 6],
    pub(super) parent_base_x: f32,
    pub(super) parent_base_y: f32,
    pub(super) parent_clip_index: u32,
    pub(super) has_scissor: bool,
    pub(super) scissor: [f32; 4],
    pub(super) node_x: f32,
    pub(super) node_y: f32,
    pub(super) node_w: f32,
    pub(super) node_h: f32,
}

impl TransformInplaceEntry {
    pub(super) fn project(&self, p: &crate::store::NodePresentation) -> Option<([f64; 6], [f64; 4])> {
        let matrix = compose_pres_transform(
            self.parent_matrix, p.tx, p.ty, p.sx, p.sy, p.rotation, p.origin_x, p.origin_y,
            self.node_w as f64, self.node_h as f64,
            (self.node_x - self.parent_base_x) as f64, (self.node_y - self.parent_base_y) as f64,
        );
        crate::spatial::invert_affine_f64(matrix)?;
        let world = transform_aabb_f64(matrix, 0.0, 0.0, self.node_w as f64, self.node_h as f64);
        let clipped = if self.has_scissor { intersect_rect_f64(world, rect_to_f64(self.scissor)) } else { world };
        (clipped[2] > 0.0 && clipped[3] > 0.0).then_some((matrix, clipped))
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct ContainerTransformInplaceEntry {
    pub(super) handle: u32,
    pub(super) anchor_idx: u32,
    pub(super) parent_matrix: [f64; 6],
    pub(super) parent_base_x: f32,
    pub(super) parent_base_y: f32,
    pub(super) parent_clip_index: u32,
    pub(super) node_x: f32,
    pub(super) node_y: f32,
    pub(super) node_w: f32,
    pub(super) node_h: f32,
    pub(super) rect_start: u32,
    pub(super) rect_end: u32,
    pub(super) hit_start: u32,
    pub(super) hit_end: u32,
    pub(super) tracked_start: u32,
    pub(super) tracked_end: u32,
    pub(super) nested_transform_start: u32,
    pub(super) nested_transform_end: u32,
    pub(super) is_overlay: bool,
    pub(super) local_ink_min_x: f32,
    pub(super) local_ink_min_y: f32,
    pub(super) local_ink_max_x: f32,
    pub(super) local_ink_max_y: f32,
    pub(super) current_matrix: [f64; 6],
    pub(super) prev_world_dmg: [f32; 4],
    pub(super) pending_sync: bool,
}

impl ContainerTransformInplaceEntry {
    #[inline]
    pub(super) fn project_matrix(&self, p: &crate::store::NodePresentation) -> Option<[f64; 6]> {
        let matrix = compose_pres_transform(
            self.parent_matrix, p.tx, p.ty, p.sx, p.sy, p.rotation, p.origin_x, p.origin_y,
            self.node_w as f64, self.node_h as f64,
            (self.node_x - self.parent_base_x) as f64, (self.node_y - self.parent_base_y) as f64,
        );
        crate::spatial::invert_affine_f64(matrix)?;
        Some(matrix)
    }

    #[inline]
    pub(super) fn world_damage(&self, matrix: [f64; 6]) -> [f32; 4] {
        let w = self.local_ink_max_x - self.local_ink_min_x;
        let h = self.local_ink_max_y - self.local_ink_min_y;
        if w > 0.0 && h > 0.0 {
            aabb_to_f32(transform_aabb_f64(
                matrix,
                self.local_ink_min_x as f64,
                self.local_ink_min_y as f64,
                w as f64,
                h as f64,
            ))
        } else {
            [0.0; 4]
        }
    }
}
