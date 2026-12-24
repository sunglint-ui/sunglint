//! The per-frame result and its packed words, identical for N-API and WASM. Read-only.

use crate::abi::*;
use super::state::DirectDrawState;

#[derive(Clone, Copy, Debug, Default)]
pub struct DrawSummary {
    pub quad_count: u32,
    pub instance_count: u32,
    pub rect_count: u32,
    pub rect_slot_count: u32,
    pub anchor_count: u32,
    pub order_gen: u32,
    pub instances_gen: u32,
    pub rects_gen: u32,
    pub anchors_gen: u32,
    pub order_dirty_start: u32,
    pub order_dirty_end: u32,
    pub instances_dirty_start: u32,
    pub instances_dirty_end: u32,
    pub rects_dirty_start: u32,
    pub rects_dirty_end: u32,
    pub anchors_dirty_start: u32,
    pub anchors_dirty_end: u32,
    pub full_damage: bool,
    pub has_damage: bool,
    pub damage_x: f32,
    pub damage_y: f32,
    pub damage_w: f32,
    pub damage_h: f32,
    pub batch_count: u32,
    pub batches_gen: u32,
    pub batches_dirty_start: u32,
    pub batches_dirty_end: u32,
    pub content_batch_count: u32,
    pub has_overlay: bool,
    pub overlay_dirty: bool,
    pub content_dirty: bool,
}

impl DrawSummary {
    /// Both native and WASM publish exactly the same header and clean intervals.
    pub(super) fn write_words(&self, draw: &DirectDrawState, out: &mut [u32; DRAW_SUMMARY_WORDS]) {
        out[0] = self.quad_count;
        out[1] = self.rect_count;
        out[2] = self.anchor_count;
        out[3] = self.order_gen;
        out[4] = self.instances_gen;
        out[5] = self.rects_gen;
        out[6] = self.anchors_gen;
        out[7] = self.order_dirty_start;
        out[8] = self.order_dirty_end;
        out[9] = self.instances_dirty_start;
        out[10] = self.instances_dirty_end;
        out[11] = self.rects_dirty_start;
        out[12] = self.rects_dirty_end;
        out[13] = self.anchors_dirty_start;
        out[14] = self.anchors_dirty_end;
        out[15] = u32::from(self.full_damage) | (u32::from(self.has_damage) << 1);
        out[16] = self.damage_x.to_bits();
        out[17] = self.damage_y.to_bits();
        out[18] = self.damage_w.to_bits();
        out[19] = self.damage_h.to_bits();
        out[20] = self.batch_count;
        out[21] = self.batches_gen;
        out[22] = self.batches_dirty_start;
        out[23] = self.batches_dirty_end;
        out[24] = self.content_batch_count;
        out[25] = u32::from(self.has_overlay)
            | (u32::from(self.overlay_dirty) << 1)
            | (u32::from(self.content_dirty) << 2);
        out[26] = self.instance_count;
        out[27] = self.rect_slot_count;

        // A fast frame can leave unvisited tables untouched. Ignore their old
        // gaps, and discard any evidence beyond a truncated active prefix.
        let mut offset = DRAW_HEADER_WORDS + DRAW_TABLE_COUNT;
        let ends = [
            self.order_dirty_end, self.instances_dirty_end, self.rects_dirty_end,
            self.anchors_dirty_end, self.batches_dirty_end,
        ];
        for (id, end) in ends.into_iter().enumerate() {
            let start = offset;
            if end != 0 {
                for &[a, b] in &draw.table(id as u32).unwrap().clean_gaps {
                    if b >= end || offset == out.len() {
                        break;
                    }
                    out[offset] = a;
                    out[offset + 1] = b;
                    offset += 2;
                }
            }
            out[DRAW_HEADER_WORDS + id] = ((offset - start) / 2) as u32;
        }
    }
}
