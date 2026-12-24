//! `DirectDrawState`: everything the emitter keeps between frames.
//!
//! Two modes: `needs_full_walk`, or a set of dirty handles for the in-place path. Entering
//! full-walk mode clears the dirty sets, and nothing is pushed to them until a walk completes.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use crate::abi::*;
use crate::damage::DamageAccumulator;
use crate::slot::SlotIndex;
use crate::spatial::SpatialHitIndex;
use crate::store::SoASceneCore;
use super::context::ChildVisitItem;
use super::retained::{
    ContainerTransformInplaceEntry, PaintedSnapshot, StickyInplaceEntry, TransformInplaceEntry,
};
use super::slots::GpuSlotAllocator;
use super::tables::{
    DRAW_ANCHOR_WORDS, DRAW_BATCH_WORDS, DRAW_INSTANCE_WORDS, DRAW_ORDER_WORDS, DRAW_RECT_WORDS,
    DRAW_TABLE_ANCHORS, DRAW_TABLE_BATCHES, DRAW_TABLE_INSTANCES, DRAW_TABLE_ORDER,
    DRAW_TABLE_RECTS, DrawTable, DrawTableBacking,
};

pub struct DirectDrawState {
    pub order: DrawTable,
    pub instances: DrawTable,
    pub rects: DrawTable,
    pub anchors: DrawTable,
    pub batches: DrawTable,
    pub(super) gpu_slots: GpuSlotAllocator,
    pub(super) stable_slots_active: bool,
    pub(super) anchor_initialized: bool,
    pub(super) has_prev_frame: bool,
    pub(super) needs_full_walk: bool,
    pub(super) last_root: u32,
    pub(super) last_quad_count: u32,
    pub(super) last_instance_count: u32,
    pub(super) last_rect_count: u32,
    pub(super) last_rect_slot_count: u32,
    pub(super) last_anchor_count: u32,
    pub(super) last_batch_count: u32,
    pub(super) last_content_batch_count: u32,
    pub(super) last_content_rect_count: u32,
    pub(super) last_has_overlay: bool,
    pub(super) prev_painted: Vec<PaintedSnapshot>,
    pub(super) curr_painted: Vec<PaintedSnapshot>,
    pub(super) painted_slots: SlotIndex,
    pub(super) sticky_slots: SlotIndex,
    pub(super) transform_slots: SlotIndex,
    pub(super) container_transform_slots: SlotIndex,
    pub(super) dirty_paint_handles: Vec<u32>,
    pub(super) dirty_sticky_handles: Vec<u32>,
    pub(super) dirty_geo_handles: Vec<u32>,
    pub(super) dirty_transform_handles: Vec<u32>,
    pub(super) sticky_inplace: Vec<StickyInplaceEntry>,
    pub(super) transform_inplace: Vec<TransformInplaceEntry>,
    pub(super) container_transform_inplace: Vec<ContainerTransformInplaceEntry>,
    pub(super) has_pending_container_sync: bool,
    pub(super) child_scratch: Vec<ChildVisitItem>,
    /// Active Composition world paint bounds & dirty revision flags.
    pub(super) comp_bounds: HashMap<u32, [f32; 4]>,
    pub(super) prev_comp_bounds: HashMap<u32, [f32; 4]>,
    pub(super) comp_dirty: HashSet<u32>,
    /// Ancestor closure of live uncullable nodes for O(1) container scissor culling.
    pub(super) uncullable_ancestors: HashSet<u32>,
    pub damage: DamageAccumulator,
    pub overlay_damage: DamageAccumulator,
    pub spatial: SpatialHitIndex,
}

impl DirectDrawState {
    pub fn new() -> Self {
        Self {
            order: DrawTable::new(DRAW_ORDER_WORDS, 64),
            instances: DrawTable::new(DRAW_INSTANCE_WORDS, 64),
            rects: DrawTable::new(DRAW_RECT_WORDS, 64),
            anchors: DrawTable::new(DRAW_ANCHOR_WORDS, 16),
            batches: DrawTable::new(DRAW_BATCH_WORDS, 16),
            gpu_slots: GpuSlotAllocator::new(),
            stable_slots_active: false,
            anchor_initialized: false,
            has_prev_frame: false,
            needs_full_walk: true,
            last_root: NULL_HANDLE,
            last_quad_count: 0,
            last_instance_count: 0,
            last_rect_count: 0,
            last_rect_slot_count: 0,
            last_anchor_count: 1,
            last_batch_count: 0,
            last_content_batch_count: 0,
            last_content_rect_count: 0,
            last_has_overlay: false,
            prev_painted: Vec::new(),
            curr_painted: Vec::new(),
            painted_slots: SlotIndex::default(),
            sticky_slots: SlotIndex::default(),
            transform_slots: SlotIndex::default(),
            container_transform_slots: SlotIndex::default(),
            dirty_paint_handles: Vec::new(),
            dirty_sticky_handles: Vec::new(),
            dirty_geo_handles: Vec::new(),
            dirty_transform_handles: Vec::new(),
            sticky_inplace: Vec::new(),
            transform_inplace: Vec::new(),
            container_transform_inplace: Vec::new(),
            has_pending_container_sync: false,
            child_scratch: Vec::new(),
            comp_bounds: HashMap::new(),
            prev_comp_bounds: HashMap::new(),
            comp_dirty: HashSet::new(),
            uncullable_ancestors: HashSet::new(),
            damage: DamageAccumulator::new(),
            overlay_damage: DamageAccumulator::new(),
            spatial: SpatialHitIndex::new(),
        }
    }

    #[inline]
    pub fn mark_full_walk(&mut self) {
        self.needs_full_walk = true;
        if !self.dirty_paint_handles.is_empty() {
            self.dirty_paint_handles.clear();
        }
        if !self.dirty_sticky_handles.is_empty() {
            self.dirty_sticky_handles.clear();
        }
        if !self.dirty_geo_handles.is_empty() {
            self.dirty_geo_handles.clear();
        }
        if !self.dirty_transform_handles.is_empty() {
            self.dirty_transform_handles.clear();
        }
    }

    #[inline]
    pub fn push_dirty_paint(&mut self, handle: u32) {
        if !self.needs_full_walk {
            self.dirty_paint_handles.push(handle);
        }
    }

    #[inline]
    pub fn push_dirty_sticky(&mut self, handle: u32) {
        if !self.needs_full_walk {
            self.dirty_sticky_handles.push(handle);
        }
    }

    #[inline]
    pub fn push_dirty_geo(&mut self, handle: u32) {
        if !self.needs_full_walk {
            self.dirty_geo_handles.push(handle);
        }
    }

    #[inline]
    pub fn push_dirty_transform(&mut self, handle: u32) {
        if !self.needs_full_walk {
            self.dirty_transform_handles.push(handle);
        }
    }

    #[inline]
    pub(super) fn painted_index(&self, handle: u32) -> Option<usize> {
        self.painted_slots.find(handle, &self.prev_painted, |p| p.handle)
    }

    #[inline]
    pub(super) fn sticky(&self, handle: u32) -> Option<StickyInplaceEntry> {
        let i = self.sticky_slots.find(handle, &self.sticky_inplace, |entry| entry.handle)?;
        Some(self.sticky_inplace[i])
    }

    #[inline]
    pub(super) fn transform_entry(&self, handle: u32) -> Option<TransformInplaceEntry> {
        let i = self.transform_slots.find(handle, &self.transform_inplace, |entry| entry.handle)?;
        Some(self.transform_inplace[i])
    }

    #[inline]
    pub(super) fn container_transform_idx(&self, handle: u32) -> Option<usize> {
        self.container_transform_slots
            .find(handle, &self.container_transform_inplace, |entry| entry.handle)
    }

    pub(crate) fn retire(&mut self, handle: u32) {
        self.gpu_slots.retire(handle);
        self.painted_slots.unbind(handle);
        self.sticky_slots.unbind(handle);
        self.transform_slots.unbind(handle);
        self.container_transform_slots.unbind(handle);
        self.spatial.retire(handle);
        self.mark_full_walk();
    }

    pub fn invalidate_history(&mut self) {
        self.has_prev_frame = false;
        self.needs_full_walk = true;
        self.last_root = NULL_HANDLE;
        self.gpu_slots.clear();
        self.stable_slots_active = false;
        self.prev_painted.clear();
        self.spatial.begin_frame();
        self.dirty_paint_handles.clear();
        self.dirty_sticky_handles.clear();
        self.dirty_geo_handles.clear();
        self.dirty_transform_handles.clear();
        self.sticky_inplace.clear();
        self.transform_inplace.clear();
        self.container_transform_inplace.clear();
        self.has_pending_container_sync = false;
    }

    pub fn table(&self, id: u32) -> Option<&DrawTable> {
        match id {
            DRAW_TABLE_ORDER => Some(&self.order),
            DRAW_TABLE_INSTANCES => Some(&self.instances),
            DRAW_TABLE_RECTS => Some(&self.rects),
            DRAW_TABLE_ANCHORS => Some(&self.anchors),
            DRAW_TABLE_BATCHES => Some(&self.batches),
            _ => None,
        }
    }
}

impl Default for DirectDrawState {
    fn default() -> Self {
        Self::new()
    }
}

impl SoASceneCore {
    pub fn draw_table_backing(&self, table_id: u32) -> Option<Arc<DrawTableBacking>> {
        self.draw.table(table_id).map(|t| t.backing())
    }

    pub fn draw_table_ptr_len(&self, table_id: u32) -> Option<(*mut u8, usize)> {
        self.draw.table(table_id).map(|t| (t.byte_ptr(), t.byte_len()))
    }
}
