//! Zero-copy Node-API bridge to `sunglint-scene-core` shared by macOS (`sunglint-macos`),
//! Windows (`sunglint-windows`) and the headless `sunglint-scene-addon`.
//!
//! Exposes each 48 KiB SoA chunk directly to JS via `napi_create_external_arraybuffer`
//! backed by an `Arc<ChunkBacking>` finalizer, enforcing strict zero-callback
//! `Commit-before-Tick` execution during `sceneCoreTickFrame`.

use std::cell::RefCell;
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::Arc;

use sunglint_scene_core::{
    COMP_STATE_OUT_WORDS, ChunkBacking, DRAW_SUMMARY_WORDS, DrawTableBacking, EventRingBacking,
    HEAP_SNAPSHOT_WORDS, LOCATE_OUT_WORDS, OVERLAY_OUT_WORDS, OVERLAY_PARAMS_WORDS,
    SOA_CHUNK_BYTE_LENGTH, SPATIAL_OUT_WORDS, SUBTREE_OUT_WORDS, SUBTREE_PARAMS_WORDS,
    SoASceneCore, TICK_SUMMARY_WORDS, WORLD_BOUNDS_OUT_WORDS,
};
use napi_sys::*;

use crate::js;
use crate::node_api::{Call, Result, check, method, typed_array, value};

thread_local! {
    static SCENES: RefCell<Vec<Option<SoASceneCore>>> = const { RefCell::new(Vec::new()) };
}

fn read_u32(env: napi_env, input: napi_value) -> Result<u32> {
    let mut out = 0u32;
    check(
        unsafe { napi_get_value_uint32(env, input, &mut out) },
        "read uint32 argument",
    )?;
    Ok(out)
}

fn make_u32(env: napi_env, val: u32) -> Result<napi_value> {
    value("create uint32", |out| unsafe { napi_create_uint32(env, val, out) })
}

fn make_bool(env: napi_env, val: bool) -> Result<napi_value> {
    value("create boolean", |out| unsafe { napi_get_boolean(env, val, out) })
}

fn with_scene<R>(scene_id: u32, f: impl FnOnce(&mut SoASceneCore) -> Result<R>) -> Result<R> {
    if scene_id == 0 {
        return Err("Invalid scene core handle (0).".into());
    }
    SCENES.with(|cell| {
        let mut slots = cell.borrow_mut();
        let scene = slots
            .get_mut((scene_id - 1) as usize)
            .and_then(|s| s.as_mut())
            .ok_or("Scene core handle is disposed or out of range.")?;
        f(scene)
    })
}

unsafe extern "C" fn release_chunk_backing(
    _env: napi_env,
    _data: *mut c_void,
    hint: *mut c_void,
) {
    if !hint.is_null() {
        unsafe { drop(Arc::from_raw(hint.cast::<ChunkBacking>())) };
    }
}

unsafe extern "C" fn release_draw_backing(
    _env: napi_env,
    _data: *mut c_void,
    hint: *mut c_void,
) {
    if !hint.is_null() {
        unsafe { drop(Arc::from_raw(hint.cast::<DrawTableBacking>())) };
    }
}

unsafe extern "C" fn release_event_backing(
    _env: napi_env,
    _data: *mut c_void,
    hint: *mut c_void,
) {
    if !hint.is_null() {
        unsafe { drop(Arc::from_raw(hint.cast::<EventRingBacking>())) };
    }
}

pub unsafe extern "C" fn create_scene_core(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<0>::dispatch(env, info, |call| {
        let id = SCENES.with(|cell| {
            let mut slots = cell.borrow_mut();
            for (idx, slot) in slots.iter_mut().enumerate() {
                if slot.is_none() {
                    *slot = Some(SoASceneCore::new());
                    return (idx + 1) as u32;
                }
            }
            slots.push(Some(SoASceneCore::new()));
            slots.len() as u32
        });
        make_u32(call.env, id)
    })
}

pub unsafe extern "C" fn destroy_scene_core(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        if id != 0 {
            SCENES.with(|cell| {
                let mut slots = cell.borrow_mut();
                if let Some(slot) = slots.get_mut((id - 1) as usize) {
                    *slot = None;
                }
            });
        }
        value("get undefined", |out| unsafe { napi_get_undefined(call.env, out) })
    })
}

/// Return a zero-copy External `ArrayBuffer` pointing directly at Rust chunk `chunkId`'s
/// 48 KiB contiguous SoA memory (`Arc<ChunkBacking>` keeps storage pinned until GC).
pub unsafe extern "C" fn scene_core_chunk_buffer(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let chunk_id = read_u32(call.env, call.args[1])? as usize;
        let backing = with_scene(id, |scene| {
            scene
                .chunk_backing(chunk_id)
                .ok_or_else(|| format!("Chunk {chunk_id} does not exist.").into())
        })?;
        let data_ptr = backing.as_byte_ptr().cast::<c_void>();
        let hint_ptr = Arc::into_raw(backing).cast_mut().cast::<c_void>();
        let mut out = null_mut();
        let status = unsafe {
            napi_create_external_arraybuffer(
                call.env,
                data_ptr,
                SOA_CHUNK_BYTE_LENGTH,
                Some(release_chunk_backing),
                hint_ptr,
                &mut out,
            )
        };
        if status != Status::napi_ok {
            unsafe { drop(Arc::from_raw(hint_ptr.cast::<ChunkBacking>())) };
            return Err(format!("Failed to create external chunk ArrayBuffer (status {status}).").into());
        }
        Ok(out)
    })
}

pub unsafe extern "C" fn scene_core_stats(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let (nodes, chunks) = with_scene(id, |s| Ok((s.node_count() as u32, s.chunk_count() as u32)))?;
        let obj = js::Object::new(call.env)?;
        obj.number(c"nodeCount", f64::from(nodes))?;
        obj.number(c"chunkCount", f64::from(chunks))?;
        Ok(obj.handle)
    })
}

pub unsafe extern "C" fn scene_core_alloc_node(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let kind = read_u32(call.env, call.args[1])?;
        let handle = with_scene(id, |s| Ok(s.alloc_node(kind)))?;
        make_u32(call.env, handle)
    })
}

pub unsafe extern "C" fn scene_core_free_node(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;
        let freed = with_scene(id, |s| Ok(s.free_node(handle)))?;
        make_bool(call.env, freed)
    })
}

pub unsafe extern "C" fn scene_core_is_alive(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;
        let alive = with_scene(id, |s| Ok(s.is_alive(handle)))?;
        make_bool(call.env, alive)
    })
}

pub unsafe extern "C" fn scene_core_append_child(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let parent = read_u32(call.env, call.args[1])?;
        let child = read_u32(call.env, call.args[2])?;
        let ok = with_scene(id, |s| Ok(s.append_child(parent, child)))?;
        make_bool(call.env, ok)
    })
}

pub unsafe extern "C" fn scene_core_insert_before(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<4>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let parent = read_u32(call.env, call.args[1])?;
        let child = read_u32(call.env, call.args[2])?;
        let before = read_u32(call.env, call.args[3])?;
        let ok = with_scene(id, |s| Ok(s.insert_before(parent, child, before)))?;
        make_bool(call.env, ok)
    })
}

pub unsafe extern "C" fn scene_core_remove_child(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let parent = read_u32(call.env, call.args[1])?;
        let child = read_u32(call.env, call.args[2])?;
        let ok = with_scene(id, |s| Ok(s.remove_child(parent, child)))?;
        make_bool(call.env, ok)
    })
}

pub unsafe extern "C" fn scene_core_mark_dirty(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;
        let mask = read_u32(call.env, call.args[2])?;
        with_scene(id, |s| {
            s.mark_dirty(handle, mask);
            Ok(())
        })?;
        value("get undefined", |out| unsafe { napi_get_undefined(call.env, out) })
    })
}

/// Pure-compute zero-callback frame tick. Returns `{ laidOutNodes, changedBounds, needTextMeasures, events }`.
pub unsafe extern "C" fn scene_core_tick_frame(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<5>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let root = read_u32(call.env, call.args[1])?;
        let viewport_w = js::number(call.env, call.args[2])? as f32;
        let viewport_h = js::number(call.env, call.args[3])? as f32;
        let force_layout = js::boolean(call.env, call.args[4])?;

        let (summary, events_copy) = with_scene(id, |s| {
            let summary = s.tick_frame(root, viewport_w, viewport_h, force_layout);
            Ok((summary, s.events_slice().to_vec()))
        })?;

        let events_val = typed_array(
            call.env,
            TypedarrayType::uint32_array,
            events_copy.len(),
            events_copy.len() * 4,
            |dst| {
                let src = unsafe {
                    std::slice::from_raw_parts(events_copy.as_ptr().cast::<u8>(), events_copy.len() * 4)
                };
                dst.copy_from_slice(src);
                Ok(())
            },
        )?;

        let obj = js::Object::new(call.env)?;
        obj.number(c"laidOutNodes", f64::from(summary.laid_out_nodes))?;
        obj.number(c"changedBounds", f64::from(summary.changed_bounds))?;
        obj.number(c"needTextMeasures", f64::from(summary.need_text_measures))?;
        obj.set(c"events", events_val)?;
        let _ = null::<u8>();
        Ok(obj.handle)
    })
}

/// Phase S6 zero-bounce direct GPU draw table emitter.
/// Writes the canonical draw summary into caller-reused `outSummary: Uint32Array` (0 JS allocs).
pub unsafe extern "C" fn scene_core_emit_draw_tables(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let root = read_u32(call.env, call.args[1])?;
        let out_ptr: *mut u32 = {
            let mut ty = TypedarrayType::uint32_array;
            let mut len = 0usize;
            let mut data = null_mut();
            let mut buf = null_mut();
            let mut off = 0usize;
            check(
                unsafe { napi_get_typedarray_info(call.env, call.args[2], &mut ty, &mut len, &mut data, &mut buf, &mut off) },
                "read draw summary Uint32Array",
            )?;
            if ty != TypedarrayType::uint32_array || len < DRAW_SUMMARY_WORDS || data.is_null() {
                return Err(format!("Expected at least {DRAW_SUMMARY_WORDS} draw summary words.").into());
            }
            data.cast::<u32>()
        };
        let mut words = [0u32; DRAW_SUMMARY_WORDS];
        let count = with_scene(id, |s| Ok(s.emit_draw_packet(root, &mut words)))?;
        unsafe { std::ptr::copy_nonoverlapping(words.as_ptr(), out_ptr, DRAW_SUMMARY_WORDS) };
        make_u32(call.env, count)
    })
}

/// Return a zero-copy External `ArrayBuffer` pointing directly at Rust draw table `tableId`
/// (`0=order, 1=instances, 2=rects, 3=anchors`) pinned by `Arc<DrawTableBacking>` until GC.
pub unsafe extern "C" fn scene_core_draw_table_buffer(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let table_id = read_u32(call.env, call.args[1])?;
        let backing = with_scene(id, |s| {
            s.draw_table_backing(table_id)
                .ok_or_else(|| format!("Invalid draw table id {table_id}.").into())
        })?;
        let byte_len = backing.byte_len();
        let data_ptr = backing.as_byte_ptr().cast::<c_void>();
        let hint_ptr = Arc::into_raw(backing).cast_mut().cast::<c_void>();
        let mut out = null_mut();
        let status = unsafe {
            napi_create_external_arraybuffer(
                call.env,
                data_ptr,
                byte_len,
                Some(release_draw_backing),
                hint_ptr,
                &mut out,
            )
        };
        if status != Status::napi_ok {
            unsafe { drop(Arc::from_raw(hint_ptr.cast::<DrawTableBacking>())) };
            return Err(format!("Failed to create external draw table ArrayBuffer (status {status}).").into());
        }
        Ok(out)
    })
}

fn read_f32_allow_nan(env: napi_env, val: napi_value) -> Result<f32> {
    let mut out = 0.0f64;
    check(unsafe { napi_get_value_double(env, val, &mut out) }, "read f32 number")?;
    Ok(out as f32)
}

pub unsafe extern "C" fn scene_core_set_island_metrics(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<7>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;
        let ideal_width = read_f32_allow_nan(call.env, call.args[2])?;
        let measured_width = read_f32_allow_nan(call.env, call.args[3])?;
        let measured_height = read_f32_allow_nan(call.env, call.args[4])?;
        let fit_min_width = read_f32_allow_nan(call.env, call.args[5])?;
        let fit_height = read_f32_allow_nan(call.env, call.args[6])?;
        let ok = with_scene(id, |s| {
            Ok(s.set_island_metrics(handle, ideal_width, measured_width, measured_height, fit_min_width, fit_height))
        })?;
        make_bool(call.env, ok)
    })
}

pub unsafe extern "C" fn scene_core_invalidate_island_metrics(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;
        let ok = with_scene(id, |s| Ok(s.invalidate_island_metrics(handle)))?;
        make_bool(call.env, ok)
    })
}

/// Phase S8-0: Batch-allocate `count` nodes from `kinds: Uint8Array` into `outHandles: Uint32Array` in 1 N-API call.
pub unsafe extern "C" fn scene_core_alloc_nodes_batch(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<4>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let kinds: &[u8] = unsafe { call.array::<u8>(1, TypedarrayType::uint8_array)? };
        let count = (read_u32(call.env, call.args[2])? as usize).min(kinds.len());
        let mut ty = TypedarrayType::uint32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[3], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outHandles Uint32Array",
        )?;
        if ty != TypedarrayType::uint32_array || out_len < count || (count > 0 && out_data.is_null()) {
            return Err("outHandles must be a Uint32Array with length >= count.".into());
        }
        let out_slice = if count == 0 {
            &mut []
        } else {
            unsafe { std::slice::from_raw_parts_mut(out_data.cast::<u32>(), count) }
        };
        let allocated = with_scene(id, |s| Ok(s.alloc_nodes_batch(&kinds[..count], out_slice)))?;
        make_u32(call.env, allocated as u32)
    })
}

/// Track 2 Stage 2: Register a binary static subtree template from a packed `Uint32Array`.
pub unsafe extern "C" fn scene_core_register_template(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let words: &[u32] = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        let word_len = (read_u32(call.env, call.args[2])? as usize).min(words.len());
        let tpl_id = with_scene(id, |s| Ok(s.register_template(&words[..word_len])))?;
        make_u32(call.env, tpl_id)
    })
}

/// Track 2 Stage 2: Instantiate a registered template via contiguous Chunk `memcpy`, writing `exposedIndices` handles.
pub unsafe extern "C" fn scene_core_instantiate_template(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let template_id = read_u32(call.env, call.args[1])?;
        let mut ty = TypedarrayType::uint32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[2], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outExposed Uint32Array",
        )?;
        if ty != TypedarrayType::uint32_array || (out_len > 0 && out_data.is_null()) {
            return Err("outExposed must be a Uint32Array.".into());
        }
        let out_slice = if out_len == 0 {
            &mut []
        } else {
            unsafe { std::slice::from_raw_parts_mut(out_data.cast::<u32>(), out_len) }
        };
        let written = with_scene(id, |s| Ok(s.instantiate_template(template_id, out_slice)))?;
        make_u32(call.env, written as u32)
    })
}

/// Track 2 Stage 2: Atomically free `rootHandle` and all currently-linked Block A descendants + side tables.
pub unsafe extern "C" fn scene_core_free_subtree(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;
        let freed = with_scene(id, |s| Ok(s.free_subtree(handle)))?;
        make_u32(call.env, freed)
    })
}

/// Phase S8-0: Commit `wordLen` words from `cmdBuf: Uint32Array` without ticking layout.
/// Writes `[executed, skipped, liveNodeCount]` into `outStats: Uint32Array` (len >= 3).
pub unsafe extern "C" fn scene_core_commit_commands(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<4>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let cmd_words: &[u32] = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        let word_len = (read_u32(call.env, call.args[2])? as usize).min(cmd_words.len());
        let mut ty = TypedarrayType::uint32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[3], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outStats Uint32Array",
        )?;
        if ty != TypedarrayType::uint32_array || out_len < 3 || out_data.is_null() {
            return Err("outStats must be a Uint32Array with length >= 3.".into());
        }
        let (stats, live) = with_scene(id, |s| {
            let st = s.commit_commands(&cmd_words[..word_len]);
            Ok((st, s.node_count() as u32))
        })?;
        let out_slice = unsafe { std::slice::from_raw_parts_mut(out_data.cast::<u32>(), 3) };
        out_slice[0] = stats.executed;
        out_slice[1] = stats.skipped;
        out_slice[2] = live;
        make_u32(call.env, stats.executed)
    })
}

/// Phase S8-0: Zero-alloc atomic `commit_commands + tick_frame`.
/// Writes the canonical 8-word `TickSummary` into caller-reused `outSummary: Uint32Array`
/// (0 JS object allocations, 0 event array copies; read events via `sceneCoreEventsBuffer`).
pub unsafe extern "C" fn scene_core_commit_and_tick(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<8>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let cmd_words: &[u32] = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        let word_len = (read_u32(call.env, call.args[2])? as usize).min(cmd_words.len());
        let root = read_u32(call.env, call.args[3])?;
        let viewport_w = js::number(call.env, call.args[4])? as f32;
        let viewport_h = js::number(call.env, call.args[5])? as f32;
        let force_layout = js::boolean(call.env, call.args[6])?;

        let mut ty = TypedarrayType::uint32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[7], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outSummary Uint32Array",
        )?;
        if ty != TypedarrayType::uint32_array || out_len < TICK_SUMMARY_WORDS || out_data.is_null() {
            return Err("outSummary must be a Uint32Array with length >= 8.".into());
        }

        let summary = with_scene(id, |s| {
            Ok(s.commit_and_tick(&cmd_words[..word_len], root, viewport_w, viewport_h, force_layout))
        })?;
        let mut words = [0u32; TICK_SUMMARY_WORDS];
        summary.write_words(&mut words);
        unsafe { std::ptr::copy_nonoverlapping(words.as_ptr(), out_data.cast::<u32>(), TICK_SUMMARY_WORDS) };
        make_u32(call.env, summary.event_words)
    })
}

/// Phase S8-0: Return a zero-copy External `ArrayBuffer` pointing at Rust's `EventRingBacking`
/// pinned by `Arc<EventRingBacking>` until GC (refresh only when `eventsGeneration` changes).
pub unsafe extern "C" fn scene_core_events_buffer(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let backing = with_scene(id, |s| Ok(s.events_backing()))?;
        let byte_len = backing.byte_len();
        let data_ptr = backing.as_byte_ptr().cast::<c_void>();
        let hint_ptr = Arc::into_raw(backing).cast_mut().cast::<c_void>();
        let mut out = null_mut();
        let status = unsafe {
            napi_create_external_arraybuffer(
                call.env,
                data_ptr,
                byte_len,
                Some(release_event_backing),
                hint_ptr,
                &mut out,
            )
        };
        if status != Status::napi_ok {
            unsafe { drop(Arc::from_raw(hint_ptr.cast::<EventRingBacking>())) };
            return Err(format!("Failed to create external events ArrayBuffer (status {status}).").into());
        }
        Ok(out)
    })
}

/// Phase S8-2: Zero-alloc atomic `commit_commands + layout_overlay`.
/// Args: `(sceneId, cmdWords: Uint32Array, wordLen, root, params: Float32Array(16), outOverlay: Float32Array(8), outSummary: Uint32Array(8))`.
pub unsafe extern "C" fn scene_core_layout_overlay(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<7>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let cmd_words: &[u32] = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        let word_len = (read_u32(call.env, call.args[2])? as usize).min(cmd_words.len());
        let root = read_u32(call.env, call.args[3])?;
        let params: &[f32] = unsafe { call.array::<f32>(4, TypedarrayType::float32_array)? };
        if params.len() < OVERLAY_PARAMS_WORDS {
            return Err("params must be a Float32Array with length >= 16.".into());
        }

        let mut ov_ty = TypedarrayType::float32_array;
        let mut ov_len = 0usize;
        let mut ov_data = null_mut();
        let mut ov_buf = null_mut();
        let mut ov_off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[5], &mut ov_ty, &mut ov_len, &mut ov_data, &mut ov_buf, &mut ov_off) },
            "read outOverlay Float32Array",
        )?;
        if ov_ty != TypedarrayType::float32_array || ov_len < OVERLAY_OUT_WORDS || ov_data.is_null() {
            return Err("outOverlay must be a Float32Array with length >= 8.".into());
        }

        let mut ty = TypedarrayType::uint32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[6], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outSummary Uint32Array",
        )?;
        if ty != TypedarrayType::uint32_array || out_len < TICK_SUMMARY_WORDS || out_data.is_null() {
            return Err("outSummary must be a Uint32Array with length >= 8.".into());
        }

        let mut overlay_out = [0.0f32; OVERLAY_OUT_WORDS];
        let summary = with_scene(id, |s| {
            Ok(s.layout_overlay(&cmd_words[..word_len], root, params, &mut overlay_out))
        })?;
        unsafe {
            std::ptr::copy_nonoverlapping(overlay_out.as_ptr(), ov_data.cast::<f32>(), OVERLAY_OUT_WORDS);
        }
        let mut words = [0u32; TICK_SUMMARY_WORDS];
        summary.write_words(&mut words);
        unsafe { std::ptr::copy_nonoverlapping(words.as_ptr(), out_data.cast::<u32>(), TICK_SUMMARY_WORDS) };
        make_u32(call.env, summary.event_words)
    })
}

/// Phase S8-3: Zero-alloc atomic `commit_commands + layout_subtree`.
/// Args: `(sceneId, cmdWords: Uint32Array, wordLen, root, params: Float32Array(8), outSubtree: Float32Array(4), outSummary: Uint32Array(8))`.
pub unsafe extern "C" fn scene_core_layout_subtree(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<7>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let cmd_words: &[u32] = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        let word_len = (read_u32(call.env, call.args[2])? as usize).min(cmd_words.len());
        let root = read_u32(call.env, call.args[3])?;
        let params: &[f32] = unsafe { call.array::<f32>(4, TypedarrayType::float32_array)? };
        if params.len() < SUBTREE_PARAMS_WORDS {
            return Err("params must be a Float32Array with length >= 8.".into());
        }

        let mut st_ty = TypedarrayType::float32_array;
        let mut st_len = 0usize;
        let mut st_data = null_mut();
        let mut st_buf = null_mut();
        let mut st_off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[5], &mut st_ty, &mut st_len, &mut st_data, &mut st_buf, &mut st_off) },
            "read outSubtree Float32Array",
        )?;
        if st_ty != TypedarrayType::float32_array || st_len < SUBTREE_OUT_WORDS || st_data.is_null() {
            return Err("outSubtree must be a Float32Array with length >= 4.".into());
        }

        let mut ty = TypedarrayType::uint32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[6], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outSummary Uint32Array",
        )?;
        if ty != TypedarrayType::uint32_array || out_len < TICK_SUMMARY_WORDS || out_data.is_null() {
            return Err("outSummary must be a Uint32Array with length >= 8.".into());
        }

        let mut subtree_out = [0.0f32; SUBTREE_OUT_WORDS];
        let summary = with_scene(id, |s| {
            Ok(s.layout_subtree(&cmd_words[..word_len], root, params, &mut subtree_out))
        })?;
        unsafe {
            std::ptr::copy_nonoverlapping(subtree_out.as_ptr(), st_data.cast::<f32>(), SUBTREE_OUT_WORDS);
        }
        let mut words = [0u32; TICK_SUMMARY_WORDS];
        summary.write_words(&mut words);
        unsafe { std::ptr::copy_nonoverlapping(words.as_ptr(), out_data.cast::<u32>(), TICK_SUMMARY_WORDS) };
        make_u32(call.env, summary.event_words)
    })
}

/// Phase S9-4: Zero-allocation Rust 2D BVH hit test writing front-to-back matching handles into `outHandles: Uint32Array`.
/// Args: `(sceneId, x, y, filterMask, outHandles: Uint32Array)`.
pub unsafe extern "C" fn scene_core_hit_test(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<5>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let x = js::number(call.env, call.args[1])? as f32;
        let y = js::number(call.env, call.args[2])? as f32;
        let filter_mask = read_u32(call.env, call.args[3])?;

        let mut ty = TypedarrayType::uint32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[4], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outHandles Uint32Array",
        )?;
        if ty != TypedarrayType::uint32_array || (out_len > 0 && out_data.is_null()) {
            return Err("outHandles must be a Uint32Array.".into());
        }
        let out_slice = if out_len == 0 {
            &mut []
        } else {
            unsafe { std::slice::from_raw_parts_mut(out_data.cast::<u32>(), out_len) }
        };
        let count = with_scene(id, |s| Ok(s.hit_test(x, y, filter_mask, out_slice)))?;
        make_u32(call.env, count as u32)
    })
}

/// Phase S9-4: O(1) point localization in `handle`'s local space (`[localX, localY, width, height, inside]`).
/// Args: `(sceneId, handle, x, y, outLocal: Float32Array(5))`.
pub unsafe extern "C" fn scene_core_locate_point(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<5>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;
        let x = js::number(call.env, call.args[2])? as f32;
        let y = js::number(call.env, call.args[3])? as f32;

        let mut ty = TypedarrayType::float32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[4], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outLocal Float32Array",
        )?;
        if ty != TypedarrayType::float32_array || out_len < LOCATE_OUT_WORDS || out_data.is_null() {
            return Err("outLocal must be a Float32Array with length >= 5.".into());
        }
        let mut loc = [0.0f32; LOCATE_OUT_WORDS];
        let ok = with_scene(id, |s| Ok(s.locate_node_point(handle, x, y, &mut loc)))?;
        if ok {
            unsafe { std::ptr::copy_nonoverlapping(loc.as_ptr(), out_data.cast::<f32>(), LOCATE_OUT_WORDS) };
        }
        make_bool(call.env, ok)
    })
}

/// Phase S9-4: O(1) world-space bounding box query (`[x, y, width, height]`) for any hit-indexed or painted handle.
/// Args: `(sceneId, handle, outBox: Float32Array(4))`.
pub unsafe extern "C" fn scene_core_node_world_bounds(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;

        let mut ty = TypedarrayType::float32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[2], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outBox Float32Array",
        )?;
        if ty != TypedarrayType::float32_array || out_len < WORLD_BOUNDS_OUT_WORDS || out_data.is_null() {
            return Err("outBox must be a Float32Array with length >= 4.".into());
        }
        let mut wb = [0.0f32; WORLD_BOUNDS_OUT_WORDS];
        let ok = with_scene(id, |s| Ok(s.query_node_world_bounds(handle, &mut wb)))?;
        if ok {
            unsafe { std::ptr::copy_nonoverlapping(wb.as_ptr(), out_data.cast::<f32>(), WORLD_BOUNDS_OUT_WORDS) };
        }
        make_bool(call.env, ok)
    })
}

/// World rect (`[x, y, width, height]`) covering everything the overlay panels paint, shadows included.
/// Args: `(sceneId, outBox: Float32Array(4))`.
pub unsafe extern "C" fn scene_core_overlay_painted_bounds(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;

        let mut ty = TypedarrayType::float32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[1], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outBox Float32Array",
        )?;
        if ty != TypedarrayType::float32_array || out_len < WORLD_BOUNDS_OUT_WORDS || out_data.is_null() {
            return Err("outBox must be a Float32Array with length >= 4.".into());
        }
        let mut wb = [0.0f32; WORLD_BOUNDS_OUT_WORDS];
        let ok = with_scene(id, |s| Ok(s.query_overlay_painted_bounds(&mut wb)))?;
        if ok {
            unsafe { std::ptr::copy_nonoverlapping(wb.as_ptr(), out_data.cast::<f32>(), WORLD_BOUNDS_OUT_WORDS) };
        }
        make_bool(call.env, ok)
    })
}

/// Phase S10-2: O(1) composition world paint bounds & dirty query (`[x, y, w, h, dirty_0_or_1]`).
/// Args: `(sceneId, compId, outState: Float32Array(5))`.
pub unsafe extern "C" fn scene_core_composition_state(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let comp_id = read_u32(call.env, call.args[1])?;

        let mut ty = TypedarrayType::float32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[2], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outState Float32Array",
        )?;
        if ty != TypedarrayType::float32_array || out_len < COMP_STATE_OUT_WORDS || out_data.is_null() {
            return Err("outState must be a Float32Array with length >= 5.".into());
        }
        let mut st = [0.0f32; COMP_STATE_OUT_WORDS];
        let has_bounds = with_scene(id, |s| Ok(s.query_composition_state(comp_id, &mut st)))?;
        unsafe { std::ptr::copy_nonoverlapping(st.as_ptr(), out_data.cast::<f32>(), COMP_STATE_OUT_WORDS) };
        make_bool(call.env, has_bounds)
    })
}

/// Phase S10-3 / R3: O(1) unified f64 spatial query (`[a, b, c, d, tx, ty, w, h, vis_x, vis_y, vis_w, vis_h, flags]`).
/// Args: `(sceneId, handle, outSpatial: Float64Array(13))`.
pub unsafe extern "C" fn scene_core_node_spatial(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;

        let mut ty = TypedarrayType::float64_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[2], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outSpatial Float64Array",
        )?;
        if ty != TypedarrayType::float64_array || out_len < SPATIAL_OUT_WORDS || out_data.is_null() {
            return Err("outSpatial must be a Float64Array with length >= 13.".into());
        }
        let mut sp = [0.0f64; SPATIAL_OUT_WORDS];
        let ok = with_scene(id, |s| Ok(s.query_node_spatial(handle, &mut sp)))?;
        if ok {
            unsafe { std::ptr::copy_nonoverlapping(sp.as_ptr(), out_data.cast::<f64>(), SPATIAL_OUT_WORDS) };
        }
        make_bool(call.env, ok)
    })
}

/// Phase R3: Live pure-Rust f64 SoA spatial projection (Frame 0 / pre-emit overlay anchor resolution).
/// Args: `(sceneId, handle, originX, originY, outSpatial: Float64Array(13))`.
pub unsafe extern "C" fn scene_core_compute_node_spatial(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<5>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let handle = read_u32(call.env, call.args[1])?;
        let origin_x = js::number(call.env, call.args[2])? as f32;
        let origin_y = js::number(call.env, call.args[3])? as f32;

        let mut ty = TypedarrayType::float64_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[4], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outSpatial Float64Array",
        )?;
        if ty != TypedarrayType::float64_array || out_len < SPATIAL_OUT_WORDS || out_data.is_null() {
            return Err("outSpatial must be a Float64Array with length >= 13.".into());
        }
        let mut sp = [0.0f64; SPATIAL_OUT_WORDS];
        let ok = with_scene(id, |s| Ok(s.compute_node_spatial(handle, origin_x, origin_y, &mut sp)))?;
        if ok {
            unsafe { std::ptr::copy_nonoverlapping(sp.as_ptr(), out_data.cast::<f64>(), SPATIAL_OUT_WORDS) };
        }
        make_bool(call.env, ok)
    })
}

/// Phase R3: Pure-Rust f64 LCA relative affine matrix (`[a, b, c, d, tx, ty]`).
/// Args: `(sceneId, nodeHandle, refHandle, outMatrix: Float64Array(6))`.
pub unsafe extern "C" fn scene_core_relative_matrix(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<4>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let node = read_u32(call.env, call.args[1])?;
        let ref_node = read_u32(call.env, call.args[2])?;

        let mut ty = TypedarrayType::float64_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[3], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outMatrix Float64Array",
        )?;
        if ty != TypedarrayType::float64_array || out_len < 6 || out_data.is_null() {
            return Err("outMatrix must be a Float64Array with length >= 6.".into());
        }
        let mut rel = [0.0f64; 6];
        let ok = with_scene(id, |s| Ok(s.query_relative_matrix(node, ref_node, &mut rel)))?;
        if ok {
            unsafe { std::ptr::copy_nonoverlapping(rel.as_ptr(), out_data.cast::<f64>(), 6) };
        }
        make_bool(call.env, ok)
    })
}

/// Phase S10-3: Query visible non-blocked `windowDragRegion` rects (`[x, y, w, h] * count`).
/// Args: `(sceneId, outRects: Float32Array)`.
pub unsafe extern "C" fn scene_core_drag_regions(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;

        let mut ty = TypedarrayType::float32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[1], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outRects Float32Array",
        )?;
        if ty != TypedarrayType::float32_array || (out_len > 0 && out_data.is_null()) {
            return Err("outRects must be a Float32Array.".into());
        }
        let out_slice = if out_len == 0 {
            &mut []
        } else {
            unsafe { std::slice::from_raw_parts_mut(out_data.cast::<f32>(), out_len) }
        };
        let count = with_scene(id, |s| Ok(s.query_drag_regions(out_slice)))?;
        make_u32(call.env, count as u32)
    })
}

/// Phase S10-4: Query sparse multi-rect Content damage cover (`[x, y, w, h] * count`).
/// Args: `(sceneId, maxRects, outRects: Float32Array)`.
pub unsafe extern "C" fn scene_core_damage_rects(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let max_rects = read_u32(call.env, call.args[1])?;

        let mut ty = TypedarrayType::float32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[2], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outDamageRects Float32Array",
        )?;
        if ty != TypedarrayType::float32_array || (out_len > 0 && out_data.is_null()) {
            return Err("outDamageRects must be a Float32Array.".into());
        }
        let out_slice = if out_len == 0 {
            &mut []
        } else {
            unsafe { std::slice::from_raw_parts_mut(out_data.cast::<f32>(), out_len) }
        };
        let count = with_scene(id, |s| Ok(s.query_damage_rects(max_rects, out_slice)))?;
        make_u32(call.env, count as u32)
    })
}

/// Track 3 (F8): Populate read-only 16-u32 heap snapshot (`outWords: Uint32Array`).
/// Args: `(sceneId, outWords: Uint32Array)`.
pub unsafe extern "C" fn scene_core_inspect_heap(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = read_u32(call.env, call.args[0])?;
        let mut ty = TypedarrayType::uint32_array;
        let mut out_len = 0usize;
        let mut out_data = null_mut();
        let mut buf = null_mut();
        let mut off = 0usize;
        check(
            unsafe { napi_get_typedarray_info(call.env, call.args[1], &mut ty, &mut out_len, &mut out_data, &mut buf, &mut off) },
            "read outHeapSnapshot Uint32Array",
        )?;
        if ty != TypedarrayType::uint32_array || out_len < HEAP_SNAPSHOT_WORDS || out_data.is_null() {
            return Err(format!("outHeapSnapshot must be a Uint32Array with length >= {HEAP_SNAPSHOT_WORDS}.").into());
        }
        let out_slice = unsafe { std::slice::from_raw_parts_mut(out_data.cast::<u32>(), HEAP_SNAPSHOT_WORDS) };
        let out_arr: &mut [u32; HEAP_SNAPSHOT_WORDS] = out_slice.try_into().unwrap();
        with_scene(id, |s| {
            s.inspect_heap_snapshot(out_arr);
            Ok(())
        })?;
        make_u32(call.env, HEAP_SNAPSHOT_WORDS as u32)
    })
}

/// Every scene engine method. Each addon that hosts the engine registers this one list.
pub fn methods() -> [napi_property_descriptor; 36] {
    [
        method(c"createSceneCore", create_scene_core),
        method(c"destroySceneCore", destroy_scene_core),
        method(c"sceneCoreChunkBuffer", scene_core_chunk_buffer),
        method(c"sceneCoreStats", scene_core_stats),
        method(c"sceneCoreAllocNode", scene_core_alloc_node),
        method(c"sceneCoreFreeNode", scene_core_free_node),
        method(c"sceneCoreIsAlive", scene_core_is_alive),
        method(c"sceneCoreAppendChild", scene_core_append_child),
        method(c"sceneCoreInsertBefore", scene_core_insert_before),
        method(c"sceneCoreRemoveChild", scene_core_remove_child),
        method(c"sceneCoreMarkDirty", scene_core_mark_dirty),
        method(c"sceneCoreTickFrame", scene_core_tick_frame),
        method(c"sceneCoreEmitDrawTables", scene_core_emit_draw_tables),
        method(c"sceneCoreDrawTableBuffer", scene_core_draw_table_buffer),
        method(c"sceneCoreSetIslandMetrics", scene_core_set_island_metrics),
        method(c"sceneCoreInvalidateIslandMetrics", scene_core_invalidate_island_metrics),
        method(c"sceneCoreAllocNodesBatch", scene_core_alloc_nodes_batch),
        method(c"sceneCoreRegisterTemplate", scene_core_register_template),
        method(c"sceneCoreInstantiateTemplate", scene_core_instantiate_template),
        method(c"sceneCoreFreeSubtree", scene_core_free_subtree),
        method(c"sceneCoreCommitCommands", scene_core_commit_commands),
        method(c"sceneCoreCommitAndTick", scene_core_commit_and_tick),
        method(c"sceneCoreLayoutOverlay", scene_core_layout_overlay),
        method(c"sceneCoreLayoutSubtree", scene_core_layout_subtree),
        method(c"sceneCoreEventsBuffer", scene_core_events_buffer),
        method(c"sceneCoreHitTest", scene_core_hit_test),
        method(c"sceneCoreLocatePoint", scene_core_locate_point),
        method(c"sceneCoreNodeWorldBounds", scene_core_node_world_bounds),
        method(c"sceneCoreOverlayPaintedBounds", scene_core_overlay_painted_bounds),
        method(c"sceneCoreCompositionState", scene_core_composition_state),
        method(c"sceneCoreNodeSpatial", scene_core_node_spatial),
        method(c"sceneCoreComputeNodeSpatial", scene_core_compute_node_spatial),
        method(c"sceneCoreRelativeMatrix", scene_core_relative_matrix),
        method(c"sceneCoreDragRegions", scene_core_drag_regions),
        method(c"sceneCoreDamageRects", scene_core_damage_rects),
        method(c"sceneCoreInspectHeap", scene_core_inspect_heap),
    ]
}
