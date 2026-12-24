//! Stable per-handle GPU slots: one rect slot plus one instance span.
//!
//! Self-contained allocator. A handle keeps its rect slot until it is retired or a frame does not
//! paint it (`sweep_unvisited`). Its instance span moves whenever the quad count stops fitting.

use std::cmp::Reverse;
use std::collections::BinaryHeap;
use crate::slot::NodeTable;

#[derive(Clone, Copy, Debug)]
struct HandleGpuSlot {
    rect_slot: u32,
    inst_start: u32,
    inst_cap: u32,
    last_frame: u32,
}

const INST_SPAN_BUCKETS: usize = 30;

/// Stable per-handle GPU slot allocator (`rects` slot + size-classed `instances` span).
///
/// Size classes are exact for `1..=8`, step-4 for `9..=32`, and power-of-two above `32`: small
/// nodes waste no padding, and larger spans fall into few classes so freed spans are easy to reuse.
pub(super) struct GpuSlotAllocator {
    handles: NodeTable<HandleGpuSlot>,
    free_rects: BinaryHeap<Reverse<u32>>,
    pub(super) rect_high_water: u32,
    free_inst_spans: [BinaryHeap<Reverse<u32>>; INST_SPAN_BUCKETS],
    pub(super) inst_high_water: u32,
    frame_seq: u32,
}

impl GpuSlotAllocator {
    pub(super) fn new() -> Self {
        Self {
            handles: NodeTable::default(),
            free_rects: BinaryHeap::new(),
            rect_high_water: 0,
            free_inst_spans: std::array::from_fn(|_| BinaryHeap::new()),
            inst_high_water: 0,
            frame_seq: 0,
        }
    }

    #[inline]
    pub(super) fn begin_frame(&mut self) {
        self.frame_seq = self.frame_seq.wrapping_add(1).max(1);
    }

    /// Map a quad count to `(bucket_index, bucket_capacity)`.
    /// - `1..=8`: exact (`1, 2, 3, 4, 5, 6, 7, 8` -> buckets `0..8`)
    /// - `9..=32`: step-4 (`12, 16, 20, 24, 28, 32` -> buckets `8..14`)
    /// - `> 32`: power-of-two (`64, 128, ...` -> buckets `14..30`)
    #[inline]
    fn size_class(needed: u32) -> Option<(usize, u32)> {
        if needed == 0 {
            return None;
        }
        if needed <= 8 {
            return Some(((needed - 1) as usize, needed));
        }
        if needed <= 32 {
            let step = ((needed - 9) / 4) as usize;
            let cap = 12 + (step as u32) * 4;
            return Some((8 + step, cap));
        }
        let pow2 = needed.next_power_of_two();
        let shift = pow2.trailing_zeros() as usize; // >= 6 (64)
        let bucket = 14 + (shift - 6);
        (bucket < INST_SPAN_BUCKETS).then_some((bucket, pow2))
    }

    #[inline]
    fn alloc_rect(&mut self) -> u32 {
        if let Some(Reverse(slot)) = self.free_rects.pop() {
            slot
        } else {
            let slot = self.rect_high_water;
            self.rect_high_water += 1;
            slot
        }
    }

    #[inline]
    fn free_rect(&mut self, slot: u32) {
        self.free_rects.push(Reverse(slot));
    }

    #[inline]
    fn alloc_inst_span(&mut self, needed: u32) -> (u32, u32) {
        if needed == 0 {
            return (0, 0);
        }
        if let Some((b, cap)) = Self::size_class(needed) {
            if let Some(Reverse(start)) = self.free_inst_spans[b].pop() {
                return (start, cap);
            }
            let start = self.inst_high_water;
            self.inst_high_water += cap;
            return (start, cap);
        }
        let start = self.inst_high_water;
        self.inst_high_water += needed;
        (start, needed)
    }

    #[inline]
    fn free_inst_span(&mut self, start: u32, cap: u32) {
        if cap == 0 {
            return;
        }
        if let Some((b, class_cap)) = Self::size_class(cap) {
            if class_cap == cap {
                self.free_inst_spans[b].push(Reverse(start));
            }
        }
    }

    /// Obtain or reuse a stable `(rect_slot, inst_start)` for `handle` fitting `needed_quads`.
    #[inline]
    pub(super) fn acquire(&mut self, handle: u32, needed_quads: u32) -> (u32, u32) {
        let frame = self.frame_seq;
        if let Some(&existing) = self.handles.get(&handle) {
            let fits = needed_quads <= existing.inst_cap
                && (needed_quads > 0 || existing.inst_cap == 0)
                && (existing.inst_cap <= 12 || needed_quads * 2 >= existing.inst_cap);
            if fits {
                if let Some(slot) = self.handles.get_mut(&handle) {
                    slot.last_frame = frame;
                }
                return (existing.rect_slot, existing.inst_start);
            }
            self.free_inst_span(existing.inst_start, existing.inst_cap);
            let (new_start, new_cap) = self.alloc_inst_span(needed_quads);
            if let Some(slot) = self.handles.get_mut(&handle) {
                slot.inst_start = new_start;
                slot.inst_cap = new_cap;
                slot.last_frame = frame;
            }
            return (existing.rect_slot, new_start);
        }
        let rect_slot = self.alloc_rect();
        let (inst_start, inst_cap) = self.alloc_inst_span(needed_quads);
        self.handles.insert(
            handle,
            HandleGpuSlot {
                rect_slot,
                inst_start,
                inst_cap,
                last_frame: frame,
            },
        );
        (rect_slot, inst_start)
    }

    pub(super) fn retire(&mut self, handle: u32) {
        if let Some(slot) = self.handles.remove(&handle) {
            self.free_rect(slot.rect_slot);
            self.free_inst_span(slot.inst_start, slot.inst_cap);
        }
    }

    pub(super) fn sweep_unvisited(&mut self) {
        let frame = self.frame_seq;
        let free_rects = &mut self.free_rects;
        let free_inst_spans = &mut self.free_inst_spans;
        self.handles.retain(
            |_, slot| slot.last_frame == frame,
            |_, slot| {
                free_rects.push(Reverse(slot.rect_slot));
                if slot.inst_cap > 0 {
                    if let Some((b, class_cap)) = Self::size_class(slot.inst_cap) {
                        if class_cap == slot.inst_cap {
                            free_inst_spans[b].push(Reverse(slot.inst_start));
                        }
                    }
                }
            },
        );
        if self.handles.is_empty() {
            self.rect_high_water = 0;
            self.inst_high_water = 0;
            self.free_rects.clear();
            for bucket in &mut self.free_inst_spans {
                bucket.clear();
            }
        }
    }

    pub(super) fn clear(&mut self) {
        self.handles.clear();
        self.free_rects.clear();
        self.rect_high_water = 0;
        for bucket in &mut self.free_inst_spans {
            bucket.clear();
        }
        self.inst_high_water = 0;
    }
}
