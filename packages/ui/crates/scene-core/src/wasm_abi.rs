//! Minimal single-threaded C-ABI exports for `wasm32-unknown-unknown`.
//!
//! Zero `SharedArrayBuffer`, zero COOP/COEP headers, zero JS imports/callbacks.
//! JS reads & writes chunk buffers directly through `wasm.memory.buffer` TypedArray views
//! and re-creates them when `wasm.memory.grow()` replaces the buffer.

#![cfg(target_arch = "wasm32")]

use std::cell::RefCell;

use crate::abi::*;
use crate::store::SoASceneCore;

struct WasmSlot {
    scene: SoASceneCore,
    last_summary: [u32; TICK_SUMMARY_WORDS],
    last_draw_summary: [u32; DRAW_SUMMARY_WORDS],
    cmd_buf: Vec<u32>,
    alloc_kinds_buf: Vec<u8>,
    alloc_out_buf: Vec<u32>,
    overlay_params_buf: [f32; OVERLAY_PARAMS_WORDS],
    overlay_out_buf: [f32; OVERLAY_OUT_WORDS],
    subtree_params_buf: [f32; SUBTREE_PARAMS_WORDS],
    subtree_out_buf: [f32; SUBTREE_OUT_WORDS],
    hit_out_buf: Vec<u32>,
    locate_out_buf: [f32; LOCATE_OUT_WORDS],
    world_bounds_out_buf: [f32; WORLD_BOUNDS_OUT_WORDS],
    comp_state_out_buf: [f32; COMP_STATE_OUT_WORDS],
    /// Heap-pinned so `SCENES` `Vec` reallocation never invalidates cached JS `Float64Array` views.
    spatial_out_buf: Box<[f64; SPATIAL_OUT_WORDS]>,
    drag_out_buf: Vec<f32>,
    damage_out_buf: [f32; 128],
    heap_snapshot_buf: [u32; HEAP_SNAPSHOT_WORDS],
}

impl WasmSlot {
    fn new() -> Self {
        Self {
            scene: SoASceneCore::new(),
            last_summary: [0; TICK_SUMMARY_WORDS],
            last_draw_summary: [0; DRAW_SUMMARY_WORDS],
            cmd_buf: vec![0u32; 1024],
            alloc_kinds_buf: vec![0u8; 256],
            alloc_out_buf: vec![0u32; 256],
            overlay_params_buf: [0.0; OVERLAY_PARAMS_WORDS],
            overlay_out_buf: [0.0; OVERLAY_OUT_WORDS],
            subtree_params_buf: [0.0; SUBTREE_PARAMS_WORDS],
            subtree_out_buf: [0.0; SUBTREE_OUT_WORDS],
            hit_out_buf: vec![0u32; 64],
            locate_out_buf: [0.0; LOCATE_OUT_WORDS],
            world_bounds_out_buf: [0.0; WORLD_BOUNDS_OUT_WORDS],
            comp_state_out_buf: [0.0; COMP_STATE_OUT_WORDS],
            spatial_out_buf: Box::new([0.0; SPATIAL_OUT_WORDS]),
            drag_out_buf: vec![0.0; 64],
            damage_out_buf: [0.0; 128],
            heap_snapshot_buf: [0; HEAP_SNAPSHOT_WORDS],
        }
    }
}

thread_local! {
    static SCENES: RefCell<Vec<Option<WasmSlot>>> = const { RefCell::new(Vec::new()) };
}

fn with_scene<R>(scene_id: u32, default: R, f: impl FnOnce(&mut WasmSlot) -> R) -> R {
    if scene_id == 0 {
        return default;
    }
    SCENES.with(|cell| {
        let mut slots = cell.borrow_mut();
        match slots.get_mut((scene_id - 1) as usize).and_then(|s| s.as_mut()) {
            Some(slot) => f(slot),
            None => default,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_chunk_byte_length() -> u32 {
    SOA_CHUNK_BYTE_LENGTH as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_create() -> u32 {
    SCENES.with(|cell| {
        let mut slots = cell.borrow_mut();
        for (i, slot) in slots.iter_mut().enumerate() {
            if slot.is_none() {
                *slot = Some(WasmSlot::new());
                return (i + 1) as u32;
            }
        }
        slots.push(Some(WasmSlot::new()));
        slots.len() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_destroy(scene_id: u32) {
    if scene_id == 0 {
        return;
    }
    SCENES.with(|cell| {
        let mut slots = cell.borrow_mut();
        if let Some(slot) = slots.get_mut((scene_id - 1) as usize) {
            *slot = None;
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_chunk_count(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.scene.chunk_count() as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_node_count(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.scene.node_count() as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_chunk_ptr(scene_id: u32, chunk_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        s.scene
            .chunks
            .get(chunk_id as usize)
            .map(|c| c.backing.as_byte_ptr() as usize as u32)
            .unwrap_or(0)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_alloc_node(scene_id: u32, kind: u32) -> u32 {
    with_scene(scene_id, NULL_HANDLE, |s| s.scene.alloc_node(kind))
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_free_node(scene_id: u32, handle: u32) -> u32 {
    with_scene(scene_id, 0, |s| u32::from(s.scene.free_node(handle)))
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_free_subtree(scene_id: u32, handle: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.scene.free_subtree(handle))
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_register_template(scene_id: u32, word_len: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let len = (word_len as usize).min(s.cmd_buf.len());
        let payload = s.cmd_buf[..len].to_vec();
        s.scene.register_template(&payload)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_instantiate_template(scene_id: u32, template_id: u32, out_cap: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let cap = out_cap as usize;
        if cap == 0 {
            return 0;
        }
        if s.alloc_out_buf.len() < cap {
            s.alloc_out_buf.resize(cap.next_power_of_two().max(64), 0);
        }
        s.scene.instantiate_template(template_id, &mut s.alloc_out_buf[..cap]) as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_is_alive(scene_id: u32, handle: u32) -> u32 {
    with_scene(scene_id, 0, |s| u32::from(s.scene.is_alive(handle)))
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_append_child(scene_id: u32, parent: u32, child: u32) -> u32 {
    with_scene(scene_id, 0, |s| u32::from(s.scene.append_child(parent, child)))
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_insert_before(scene_id: u32, parent: u32, child: u32, before: u32) -> u32 {
    with_scene(scene_id, 0, |s| u32::from(s.scene.insert_before(parent, child, before)))
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_remove_child(scene_id: u32, parent: u32, child: u32) -> u32 {
    with_scene(scene_id, 0, |s| u32::from(s.scene.remove_child(parent, child)))
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_mark_dirty(scene_id: u32, handle: u32, mask: u32) {
    with_scene(scene_id, (), |s| s.scene.mark_dirty(handle, mask));
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_tick_frame(
    scene_id: u32,
    root: u32,
    viewport_w: f32,
    viewport_h: f32,
    force_layout: u32,
) -> u32 {
    with_scene(scene_id, 0, |s| {
        let sum = s.scene.tick_frame(root, viewport_w, viewport_h, force_layout != 0);
        sum.write_words(&mut s.last_summary);
        sum.event_words
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_last_summary_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.last_summary.as_ptr() as usize as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_events_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.scene.events_ptr() as usize as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_events_len(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.scene.events_len as u32)
}

/// Ensure persistent CommandRing buffer has at least `min_words` u32 capacity and return its pointer.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_cmd_buf_ptr(scene_id: u32, min_words: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let need = min_words as usize;
        if s.cmd_buf.len() < need {
            s.cmd_buf.resize(need.next_power_of_two().max(1024), 0);
        }
        s.cmd_buf.as_mut_ptr() as usize as u32
    })
}

/// Commit `cmd_word_len` words from persistent CommandRing without ticking layout.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_commit_commands(scene_id: u32, cmd_word_len: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let len = (cmd_word_len as usize).min(s.cmd_buf.len());
        let stats = s.scene.commit_commands(&s.cmd_buf[..len]);
        s.last_summary[5] = stats.executed;
        s.last_summary[6] = stats.skipped;
        s.last_summary[7] = s.scene.node_count() as u32;
        stats.executed
    })
}

/// Atomically commit `cmd_word_len` words from persistent CommandRing and tick one frame.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_commit_and_tick(
    scene_id: u32,
    cmd_word_len: u32,
    root: u32,
    viewport_w: f32,
    viewport_h: f32,
    force_layout: u32,
) -> u32 {
    with_scene(scene_id, 0, |s| {
        let len = (cmd_word_len as usize).min(s.cmd_buf.len());
        let sum = s.scene.commit_and_tick(&s.cmd_buf[..len], root, viewport_w, viewport_h, force_layout != 0);
        sum.write_words(&mut s.last_summary);
        sum.event_words
    })
}

/// Persistent scratch `Float32Array(16)` pointer for overlay layout params.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_overlay_params_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.overlay_params_buf.as_mut_ptr() as usize as u32)
}

/// Persistent scratch `Float32Array(8)` pointer receiving overlay panel + area bounds.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_overlay_out_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.overlay_out_buf.as_ptr() as usize as u32)
}

/// Atomically commit `cmd_word_len` words and execute Rust fit-content overlay layout + placement.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_layout_overlay(
    scene_id: u32,
    cmd_word_len: u32,
    root: u32,
) -> u32 {
    with_scene(scene_id, 0, |s| {
        let len = (cmd_word_len as usize).min(s.cmd_buf.len());
        let sum = s.scene.layout_overlay(
            &s.cmd_buf[..len],
            root,
            &s.overlay_params_buf,
            &mut s.overlay_out_buf,
        );
        sum.write_words(&mut s.last_summary);
        sum.event_words
    })
}

/// Persistent scratch `Uint8Array` pointer for batch node allocation kinds.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_alloc_kinds_ptr(scene_id: u32, min_len: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let need = min_len as usize;
        if s.alloc_kinds_buf.len() < need {
            s.alloc_kinds_buf.resize(need.next_power_of_two().max(256), 0);
        }
        s.alloc_kinds_buf.as_mut_ptr() as usize as u32
    })
}

/// Persistent scratch `Uint32Array` pointer receiving batch-allocated handles.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_alloc_out_ptr(scene_id: u32, min_len: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let need = min_len as usize;
        if s.alloc_out_buf.len() < need {
            s.alloc_out_buf.resize(need.next_power_of_two().max(256), 0);
        }
        s.alloc_out_buf.as_mut_ptr() as usize as u32
    })
}

/// Batch-allocate `count` nodes from `alloc_kinds_buf` into `alloc_out_buf` in 1 WASM call.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_alloc_nodes_batch(scene_id: u32, count: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let n = (count as usize).min(s.alloc_kinds_buf.len()).min(s.alloc_out_buf.len());
        s.scene.alloc_nodes_batch(&s.alloc_kinds_buf[..n], &mut s.alloc_out_buf[..n]) as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_emit_draw_tables(scene_id: u32, root: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        s.scene.emit_draw_packet(root, &mut s.last_draw_summary)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_draw_summary_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.last_draw_summary.as_ptr() as usize as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_draw_table_ptr(scene_id: u32, table_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        s.scene
            .draw_table_ptr_len(table_id)
            .map(|(ptr, _)| ptr as usize as u32)
            .unwrap_or(0)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_draw_table_byte_len(scene_id: u32, table_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        s.scene
            .draw_table_ptr_len(table_id)
            .map(|(_, len)| len as u32)
            .unwrap_or(0)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_set_island_metrics(
    scene_id: u32,
    handle: u32,
    ideal_width: f32,
    measured_width: f32,
    measured_height: f32,
    fit_min_width: f32,
    fit_height: f32,
) -> u32 {
    with_scene(scene_id, 0, |s| {
        u32::from(s.scene.set_island_metrics(
            handle,
            ideal_width,
            measured_width,
            measured_height,
            fit_min_width,
            fit_height,
        ))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_invalidate_island_metrics(scene_id: u32, handle: u32) -> u32 {
    with_scene(scene_id, 0, |s| u32::from(s.scene.invalidate_island_metrics(handle)))
}

/// Persistent 8-f32 buffer for `layout_subtree` input parameters.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_subtree_params_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.subtree_params_buf.as_mut_ptr() as usize as u32)
}

/// Persistent 4-f32 buffer receiving `layout_subtree` outputs.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_subtree_out_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.subtree_out_buf.as_ptr() as usize as u32)
}

/// Atomic `commit_commands + layout_subtree` (idealWidth / measure / place).
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_layout_subtree(scene_id: u32, cmd_word_len: u32, root: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let n = (cmd_word_len as usize).min(s.cmd_buf.len());
        let sum = s.scene.layout_subtree(
            &s.cmd_buf[..n],
            root,
            &s.subtree_params_buf,
            &mut s.subtree_out_buf,
        );
        sum.write_words(&mut s.last_summary);
        sum.event_words
    })
}

/// Persistent scratch `Uint32Array` pointer receiving front-to-back BVH hit handles.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_hit_out_ptr(scene_id: u32, min_len: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let need = min_len as usize;
        if s.hit_out_buf.len() < need {
            s.hit_out_buf.resize(need.next_power_of_two().max(64), 0);
        }
        s.hit_out_buf.as_ptr() as usize as u32
    })
}

/// 2D BVH hit test writing up to `max_out` matching handles.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_hit_test(
    scene_id: u32,
    x: f32,
    y: f32,
    filter_mask: u32,
    max_out: u32,
) -> u32 {
    with_scene(scene_id, 0, |s| {
        let cap = max_out as usize;
        if cap == 0 {
            return 0;
        }
        if s.hit_out_buf.len() < cap {
            s.hit_out_buf.resize(cap.next_power_of_two().max(64), 0);
        }
        s.scene.hit_test(x, y, filter_mask, &mut s.hit_out_buf[..cap]) as u32
    })
}

/// Persistent 5-f32 buffer receiving `[local_x, local_y, w, h, inside_0_or_1]`.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_locate_out_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.locate_out_buf.as_ptr() as usize as u32)
}

/// O(1) point localization in `handle`'s local space.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_locate_point(scene_id: u32, handle: u32, x: f32, y: f32) -> u32 {
    with_scene(scene_id, 0, |s| {
        u32::from(s.scene.locate_node_point(handle, x, y, &mut s.locate_out_buf))
    })
}

/// Persistent 4-f32 buffer receiving `[world_x, world_y, world_w, world_h]`.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_world_bounds_out_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.world_bounds_out_buf.as_ptr() as usize as u32)
}

/// O(1) world-space bounding box query for any hit-indexed or painted handle.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_node_world_bounds(scene_id: u32, handle: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        u32::from(s.scene.query_node_world_bounds(handle, &mut s.world_bounds_out_buf))
    })
}

/// World rect covering everything the overlay panels paint, written to the world-bounds buffer.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_overlay_painted_bounds(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        u32::from(s.scene.query_overlay_painted_bounds(&mut s.world_bounds_out_buf))
    })
}

/// Persistent 5-f32 buffer receiving `[x, y, w, h, dirty_0_or_1]` for a composition scope.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_comp_state_out_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.comp_state_out_buf.as_ptr() as usize as u32)
}

/// O(1) composition world-space paint bounds & dirty query.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_composition_state(scene_id: u32, comp_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        u32::from(s.scene.query_composition_state(comp_id, &mut s.comp_state_out_buf))
    })
}

/// Pinned 13-f64 buffer receiving `[a, b, c, d, tx, ty, w, h, vis_x, vis_y, vis_w, vis_h, flags]`.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_spatial_out_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.spatial_out_buf.as_ptr() as usize as u32)
}

/// Unified f64 node spatial transform, visible bounds, and flags query: O(1) for recorded nodes,
/// otherwise a parent-chain walk.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_node_spatial(scene_id: u32, handle: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        u32::from(s.scene.query_node_spatial(handle, &mut s.spatial_out_buf))
    })
}

/// Live pure-Rust f64 SoA spatial projection (Frame 0 / pre-emit overlay anchor resolution).
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_compute_node_spatial(
    scene_id: u32,
    handle: u32,
    origin_x: f32,
    origin_y: f32,
) -> u32 {
    with_scene(scene_id, 0, |s| {
        u32::from(s.scene.compute_node_spatial(handle, origin_x, origin_y, &mut s.spatial_out_buf))
    })
}

/// Pure-Rust f64 LCA relative affine matrix (`spatial_out_buf[0..6]`), immune to singular common ancestors.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_relative_matrix(scene_id: u32, node: u32, ref_node: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let mut rel = [0.0f64; 6];
        if s.scene.query_relative_matrix(node, ref_node, &mut rel) {
            s.spatial_out_buf[..6].copy_from_slice(&rel);
            1
        } else {
            0
        }
    })
}

/// Persistent scratch `Float32Array` pointer receiving `[x, y, w, h] * count` drag regions.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_drag_out_ptr(scene_id: u32, min_floats: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let need = min_floats as usize;
        if s.drag_out_buf.len() < need {
            s.drag_out_buf.resize(need.next_power_of_two().max(64), 0.0);
        }
        s.drag_out_buf.as_ptr() as usize as u32
    })
}

/// Query visible non-blocked `windowDragRegion` rects, writing up to `max_regions` (4 f32 each).
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_drag_regions(scene_id: u32, max_regions: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        let cap_floats = (max_regions as usize).saturating_mul(4);
        if cap_floats == 0 {
            return 0;
        }
        if s.drag_out_buf.len() < cap_floats {
            s.drag_out_buf.resize(cap_floats.next_power_of_two().max(64), 0.0);
        }
        s.scene.query_drag_regions(&mut s.drag_out_buf[..cap_floats]) as u32
    })
}

/// Persistent 128-f32 buffer receiving up to 32 sparse multi-rect damage boxes (`[x, y, w, h] * count`).
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_damage_out_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.damage_out_buf.as_ptr() as usize as u32)
}

/// Query the sparse multi-rect damage cover (`<= max_rects`), returning count (`0` = full redraw or no damage).
/// The high bit of `max_rects` selects overlay damage instead of Content damage.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_damage_rects(scene_id: u32, max_rects: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        s.scene.query_damage_rects(max_rects, &mut s.damage_out_buf) as u32
    })
}

/// Persistent 16-u32 read-only heap introspection snapshot buffer.
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_heap_snapshot_ptr(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| s.heap_snapshot_buf.as_ptr() as usize as u32)
}

/// Populate read-only heap snapshot (`HEAP_SNAPSHOT_WORDS` u32s).
#[unsafe(no_mangle)]
pub extern "C" fn sunglint_scene_inspect_heap(scene_id: u32) -> u32 {
    with_scene(scene_id, 0, |s| {
        s.scene.inspect_heap_snapshot(&mut s.heap_snapshot_buf);
        HEAP_SNAPSHOT_WORDS as u32
    })
}
