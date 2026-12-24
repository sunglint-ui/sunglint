//! State that exists only while a frame is being walked.
//!
//! `DrawContext` flows down the tree by value; `EmitCursor` advances once in painter order and
//! owns the open batch and the frame's damage.

use crate::abi::*;
use crate::damage::DamageAccumulator;
use super::tables::DrawTable;

pub(super) const NO_CLIP: u32 = 0xFFFF_FFFF;

#[derive(Clone, Copy, Debug)]
pub(super) struct ChildVisitItem {
    pub(super) handle: u32,
    pub(super) z_index: i32,
    pub(super) has_sticky_limits: bool,
    pub(super) limit_top: f32,
    pub(super) limit_bottom: f32,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct ScrollContext {
    pub(super) handle: u32,
    pub(super) scroll_y: f32,
    pub(super) viewport_h: f32,
    pub(super) base_y: f32,
    pub(super) content_h: f32,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct DrawContext {
    pub(super) anchor_idx: u32,
    pub(super) matrix: [f64; 6],
    pub(super) base_x: f32,
    pub(super) base_y: f32,
    pub(super) clip_index: u32,
    pub(super) has_scissor: bool,
    pub(super) scissor: [f32; 4],
    pub(super) hidden: bool,
    pub(super) exiting: bool,
    pub(super) zero_opacity: bool,
    pub(super) pointer_none: bool,
    pub(super) scroll_ctx: Option<ScrollContext>,
    pub(super) parent_handle: u32,
    pub(super) parent_inner_top: f32,
    pub(super) parent_inner_bottom: f32,
    pub(super) composition_id: u32,
}

impl DrawContext {
    #[inline]
    pub(super) fn root() -> Self {
        Self {
            anchor_idx: 0,
            matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            base_x: 0.0,
            base_y: 0.0,
            clip_index: NO_CLIP,
            has_scissor: false,
            scissor: [0.0; 4],
            hidden: false,
            exiting: false,
            zero_opacity: false,
            pointer_none: false,
            scroll_ctx: None,
            parent_handle: NULL_HANDLE,
            parent_inner_top: 0.0,
            parent_inner_bottom: 0.0,
            composition_id: 0,
        }
    }

    #[inline]
    pub(super) fn scissor_bits(&self) -> [u32; 5] {
        if self.has_scissor {
            [
                1,
                self.scissor[0].to_bits(),
                self.scissor[1].to_bits(),
                self.scissor[2].to_bits(),
                self.scissor[3].to_bits(),
            ]
        } else {
            [0; 5]
        }
    }
}

pub(super) struct EmitCursor {
    pub(super) rect_idx: usize,
    pub(super) quad_idx: usize,
    pub(super) anchor_idx: usize,
    pub(super) batch_idx: usize,
    cur_batch_start: u32,
    cur_batch_count: u32,
    cur_batch_tex: u32,
    cur_batch_clip: [u32; 5],
    cur_batch_shader: u32,
    cur_batch_backdrop: u32,
    cur_batch_comp: u32,
    pub(super) comp_stack: Vec<u32>,
    pub(super) complex_subtree_seq: u32,
    pub(super) content_structure_changed: bool,
    pub(super) overlay_structure_changed: bool,
    pub(super) in_overlay: bool,
    pub(super) content_dirty: bool,
    pub(super) overlay_dirty: bool,
    pub(super) dmg_min_x: f32,
    pub(super) dmg_min_y: f32,
    pub(super) dmg_max_x: f32,
    pub(super) dmg_max_y: f32,
    pub(super) damage: DamageAccumulator,
    pub(super) overlay_damage: DamageAccumulator,
}

impl EmitCursor {
    pub(super) fn new(
        has_prev_frame: bool,
        mut damage: DamageAccumulator,
        mut overlay_damage: DamageAccumulator,
        viewport_w: f32,
        viewport_h: f32,
    ) -> Self {
        damage.reset(viewport_w, viewport_h, !has_prev_frame);
        overlay_damage.reset(viewport_w, viewport_h, !has_prev_frame);
        Self {
            rect_idx: 0,
            quad_idx: 0,
            anchor_idx: 1, // anchor 0 is always the canonical identity space
            batch_idx: 0,
            cur_batch_start: 0,
            cur_batch_count: 0,
            cur_batch_tex: 0,
            cur_batch_clip: [0; 5],
            cur_batch_shader: 0,
            cur_batch_backdrop: 0,
            cur_batch_comp: 0,
            comp_stack: Vec::new(),
            complex_subtree_seq: 0,
            content_structure_changed: !has_prev_frame,
            overlay_structure_changed: !has_prev_frame,
            in_overlay: false,
            content_dirty: !has_prev_frame,
            overlay_dirty: !has_prev_frame,
            dmg_min_x: f32::INFINITY,
            dmg_min_y: f32::INFINITY,
            dmg_max_x: f32::NEG_INFINITY,
            dmg_max_y: f32::NEG_INFINITY,
            damage,
            overlay_damage,
        }
    }

    #[inline]
    pub(super) fn include_damage(&mut self, x: f32, y: f32, w: f32, h: f32) {
        if self.in_overlay {
            self.overlay_dirty = true;
            if w > 0.0 && h > 0.0 {
                self.overlay_damage.add_rect(x, y, w, h);
            }
            return;
        }
        self.content_dirty = true;
        if w > 0.0 && h > 0.0 {
            if x < self.dmg_min_x {
                self.dmg_min_x = x;
            }
            if y < self.dmg_min_y {
                self.dmg_min_y = y;
            }
            if x + w > self.dmg_max_x {
                self.dmg_max_x = x + w;
            }
            if y + h > self.dmg_max_y {
                self.dmg_max_y = y + h;
            }
            self.damage.add_rect(x, y, w, h);
        }
    }

    #[inline]
    pub(super) fn push_batch_run(
        &mut self,
        batches: &mut DrawTable,
        start: u32,
        count: u32,
        tex_id: u32,
        clip: [u32; 5],
        shader_id: u32,
        backdrop_id: u32,
        comp_id: u32,
    ) {
        if count == 0 {
            return;
        }
        let can_join = self.cur_batch_count > 0
            && self.cur_batch_backdrop == 0
            && backdrop_id == 0
            && self.cur_batch_comp == comp_id
            && self.cur_batch_clip == clip
            && self.cur_batch_shader == shader_id
            && (self.cur_batch_tex == tex_id || (shader_id == 0 && (self.cur_batch_tex == 0 || tex_id == 0)));
        if can_join {
            self.cur_batch_count += count;
            if self.cur_batch_tex == 0 {
                self.cur_batch_tex = tex_id;
            }
        } else {
            if self.cur_batch_count > 0 {
                self.flush_current_batch(batches);
            }
            self.cur_batch_start = start;
            self.cur_batch_count = count;
            self.cur_batch_tex = tex_id;
            self.cur_batch_clip = clip;
            self.cur_batch_shader = shader_id;
            self.cur_batch_backdrop = backdrop_id;
            self.cur_batch_comp = comp_id;
            if backdrop_id != 0 {
                self.flush_current_batch(batches);
            }
        }
    }

    #[inline]
    pub(super) fn flush_current_batch(&mut self, batches: &mut DrawTable) {
        if self.cur_batch_count > 0 {
            batches.write_record_12(
                self.batch_idx,
                &[
                    self.cur_batch_start,
                    self.cur_batch_count,
                    self.cur_batch_tex,
                    self.cur_batch_clip[0],
                    self.cur_batch_clip[1],
                    self.cur_batch_clip[2],
                    self.cur_batch_clip[3],
                    self.cur_batch_clip[4],
                    self.cur_batch_shader,
                    self.cur_batch_backdrop,
                    self.cur_batch_comp,
                    0,
                ],
            );
            self.batch_idx += 1;
            self.cur_batch_count = 0;
            self.cur_batch_backdrop = 0;
            self.cur_batch_shader = 0;
            self.cur_batch_tex = 0;
            self.cur_batch_comp = 0;
        }
    }

    #[inline]
    pub(super) fn push_custom_batch(&mut self, batches: &mut DrawTable, clip: [u32; 5], rect_idx: u32, custom_pass_id: u32, comp_id: u32) {
        if self.cur_batch_count > 0 {
            self.flush_current_batch(batches);
        }
        batches.write_record_12(
            self.batch_idx,
            &[
                self.quad_idx as u32,
                0,
                0,
                clip[0],
                clip[1],
                clip[2],
                clip[3],
                clip[4],
                rect_idx,
                BATCH_CUSTOM_PASS_BIT | (custom_pass_id & 0x7fff_ffff),
                comp_id,
                0,
            ],
        );
        self.batch_idx += 1;
    }
}
