//! Packed GPU tables shared zero-copy with the presenter.
//!
//! Owns record strides, backing growth and per-frame dirty tracking. A write that leaves the
//! words unchanged is not dirty; growth replaces the backing and bumps its generation.

use crate::store::words_equal;
use std::cell::UnsafeCell;
use std::sync::Arc;
use crate::abi::*;

pub const DRAW_TABLE_ORDER: u32 = 0;
pub const DRAW_TABLE_INSTANCES: u32 = 1;
pub const DRAW_TABLE_RECTS: u32 = 2;
pub const DRAW_TABLE_ANCHORS: u32 = 3;
pub const DRAW_TABLE_BATCHES: u32 = 4;

pub const DRAW_ORDER_WORDS: usize = 1;
pub const DRAW_INSTANCE_WORDS: usize = 12;
pub const DRAW_RECT_WORDS: usize = 12;
pub const DRAW_ANCHOR_WORDS: usize = 16;
/// `[start, count, texture_id, has_clip, clip_x, clip_y, clip_w, clip_h, shader_id_or_rect_idx, backdrop_or_custom, composition_id, 0]`
pub const DRAW_BATCH_WORDS: usize = 12;

/// Pinned heap-allocated contiguous GPU table buffer safe to share zero-copy via
/// `napi_create_external_arraybuffer` (Native) or `wasm.memory.buffer` (Web).
pub struct DrawTableBacking {
    words: UnsafeCell<Box<[u32]>>,
}

// SAFETY: `SoASceneCore` is single-threaded (thread-local on Native UI worker / single-threaded WASM).
// `Arc<DrawTableBacking>` only allows immutable finalization on GC threads after JS drops its view.
unsafe impl Send for DrawTableBacking {}
unsafe impl Sync for DrawTableBacking {}

impl DrawTableBacking {
    fn new_zeroed(word_count: usize) -> Arc<Self> {
        Arc::new(Self {
            words: UnsafeCell::new(vec![0u32; word_count].into_boxed_slice()),
        })
    }

    #[inline]
    pub fn as_byte_ptr(&self) -> *mut u8 {
        self.words_mut().as_mut_ptr().cast::<u8>()
    }

    #[inline]
    pub fn byte_len(&self) -> usize {
        self.words().len() * 4
    }

    #[inline]
    pub(super) fn words(&self) -> &[u32] {
        unsafe { &*self.words.get() }
    }

    #[inline]
    #[allow(clippy::mut_from_ref)]
    fn words_mut(&self) -> &mut [u32] {
        unsafe { &mut *self.words.get() }
    }
}

pub struct DrawTable {
    stride: usize,
    capacity: usize,
    length: usize,
    generation: u32,
    pub(super) backing: Arc<DrawTableBacking>,
    dirty_start: u32,
    dirty_end: u32,
    pub(super) clean_gaps: Vec<[u32; 2]>,
}

impl DrawTable {
    pub(super) fn new(stride: usize, initial_records: usize) -> Self {
        let cap = initial_records.max(16);
        Self {
            stride,
            capacity: cap,
            length: 0,
            generation: 1,
            backing: DrawTableBacking::new_zeroed(cap * stride),
            dirty_start: 0,
            dirty_end: 0,
            clean_gaps: Vec::new(),
        }
    }

    #[inline]
    pub fn backing(&self) -> Arc<DrawTableBacking> {
        Arc::clone(&self.backing)
    }

    #[inline]
    pub fn byte_ptr(&self) -> *mut u8 {
        self.backing.as_byte_ptr()
    }

    #[inline]
    pub fn byte_len(&self) -> usize {
        self.backing.byte_len()
    }

    #[inline]
    pub fn generation(&self) -> u32 {
        self.generation
    }

    pub(super) fn begin_frame(&mut self) {
        self.dirty_start = u32::MAX;
        self.dirty_end = 0;
        self.clean_gaps.clear();
    }

    pub(super) fn ensure_capacity(&mut self, needed: usize) -> bool {
        if needed <= self.capacity {
            return false;
        }
        let mut next_cap = self.capacity.max(16);
        while next_cap < needed {
            next_cap *= 2;
        }
        let next_backing = DrawTableBacking::new_zeroed(next_cap * self.stride);
        let copy_words = self.length * self.stride;
        if copy_words > 0 {
            next_backing.words_mut()[..copy_words].copy_from_slice(&self.backing.words()[..copy_words]);
        }
        self.backing = next_backing;
        self.capacity = next_cap;
        self.generation = self.generation.wrapping_add(1).max(1);
        true
    }

    #[inline]
    fn mark_dirty(&mut self, record_idx: usize) {
        let idx = record_idx as u32;
        // Painter order usually visits each index once. A jump proves an
        // untouched interval. Out-of-order edits invalidate that evidence.
        if idx < self.dirty_end {
            self.clean_gaps.clear();
        } else if idx > self.dirty_end && self.dirty_end != 0 && self.clean_gaps.len() < DRAW_GAP_BUDGET {
            self.clean_gaps.push([self.dirty_end, idx]);
        }
        self.dirty_start = self.dirty_start.min(idx);
        self.dirty_end = self.dirty_end.max(idx + 1);
    }

    #[inline]
    pub(super) fn write_u32_record(&mut self, idx: usize, word: u32) -> bool {
        if idx + 1 > self.capacity {
            self.ensure_capacity(idx + 1);
        }
        let extended = idx + 1 > self.length;
        if extended {
            self.length = idx + 1;
        }
        let dst = self.backing.words_mut();
        if !extended && dst[idx] == word {
            return false;
        }
        dst[idx] = word;
        self.mark_dirty(idx);
        true
    }

    #[inline]
    pub(super) fn write_record_12(&mut self, idx: usize, rec: &[u32; 12]) -> bool {
        if idx + 1 > self.capacity {
            self.ensure_capacity(idx + 1);
        }
        let extended = idx + 1 > self.length;
        if extended {
            self.length = idx + 1;
        }
        let base = idx * 12;
        let dst = self.backing.words_mut();
        if !extended && words_equal(&dst[base..base + 12], rec) {
            return false;
        }
        dst[base..base + 12].copy_from_slice(rec);
        self.mark_dirty(idx);
        true
    }

    #[inline]
    pub(super) fn write_record_16(&mut self, idx: usize, rec: &[u32; 16]) -> bool {
        if idx + 1 > self.capacity {
            self.ensure_capacity(idx + 1);
        }
        let extended = idx + 1 > self.length;
        if extended {
            self.length = idx + 1;
        }
        let base = idx * 16;
        let dst = self.backing.words_mut();
        if !extended && words_equal(&dst[base..base + 16], rec) {
            return false;
        }
        dst[base..base + 16].copy_from_slice(rec);
        self.mark_dirty(idx);
        true
    }

    pub(super) fn finish_frame(&mut self, next_length: usize, grew: bool) -> (u32, u32) {
        self.length = next_length;
        if grew {
            self.clean_gaps.clear();
            return (0, next_length as u32);
        }
        if self.dirty_start < self.dirty_end {
            let end = self.dirty_end.min(next_length as u32);
            if self.dirty_start < end {
                return (self.dirty_start, end);
            }
        }
        (0, 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::draw::DrawSummary;
    use crate::draw::state::DirectDrawState;

    // Decode the packet independently as a set of indices, including the case
    // where another table already used the entire interval budget.
    fn covered(draw: &mut DirectDrawState, len: usize, edits: &[usize], grew: bool) -> Vec<usize> {
        let table = &mut draw.instances;
        table.length = len;
        table.begin_frame();
        for &index in edits {
            table.mark_dirty(index);
        }
        let (start, end) = table.finish_frame(len, grew);
        let summary = DrawSummary {
            order_dirty_end: draw.order.dirty_end,
            instances_dirty_start: start,
            instances_dirty_end: end,
            ..DrawSummary::default()
        };
        let mut packet = [0; DRAW_SUMMARY_WORDS];
        summary.write_words(draw, &mut packet);
        let offset = DRAW_HEADER_WORDS + DRAW_TABLE_COUNT + packet[DRAW_HEADER_WORDS] as usize * 2;
        let limit = offset + packet[DRAW_HEADER_WORDS + 1] as usize * 2;
        (packet[9]..packet[10])
            .filter(|i| !packet[offset..limit].chunks_exact(2).any(|g| g[0] <= *i && *i < g[1]))
            .map(|i| i as usize)
            .collect()
    }

    #[test]
    fn sparse_packets_cover_all_edits_and_only_proven_clean_gaps_are_skipped() {
        let mut draw = DirectDrawState::new();
        for mask in 0..1024 {
            let mut edits: Vec<_> = (0..10).filter(|i| mask & (1 << i) != 0).collect();
            assert_eq!(covered(&mut draw, 10, &edits, false), edits);
            assert_eq!(covered(&mut draw, 10, &edits, true), (0..10).collect::<Vec<_>>());
            edits.reverse();
            let actual = covered(&mut draw, 10, &edits, false);
            assert!(edits.iter().all(|i| actual.contains(i)));
        }
        let n = DRAW_GAP_BUDGET * 4;
        let sparse: Vec<_> = (0..n).step_by(2).collect();
        let actual = covered(&mut draw, n, &sparse, false);
        assert!(sparse.iter().all(|i| actual.contains(i)));
        draw.order.begin_frame();
        for &i in &sparse {
            draw.order.mark_dirty(i);
        }
        assert_eq!(covered(&mut draw, 10, &[2, 8, 4], false), (2..9).collect::<Vec<_>>());
        assert_eq!(covered(&mut draw, 10, &[2, 8], false), (2..9).collect::<Vec<_>>());
    }
}
