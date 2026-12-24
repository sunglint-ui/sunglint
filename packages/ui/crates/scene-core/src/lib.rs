pub mod abi;
pub mod damage;
pub mod draw;
pub mod grid;
pub mod layout;
pub mod overlay;
mod slot;
pub mod spatial;
pub mod store;
#[cfg(target_arch = "wasm32")]
pub mod wasm_abi;

pub use abi::*;
pub use draw::{
    DRAW_ANCHOR_WORDS, DRAW_INSTANCE_WORDS, DRAW_ORDER_WORDS, DRAW_RECT_WORDS,
    DRAW_TABLE_ANCHORS, DRAW_TABLE_INSTANCES, DRAW_TABLE_ORDER, DRAW_TABLE_RECTS,
    DrawSummary, DrawTableBacking,
};
pub use grid::{GridSpec, GridTrack};
pub use overlay::{
    overlay_viewport, plan_overlay, position_overlay, OverlayPlan, OverlayRect, OverlaySide, OverlaySpec,
};
pub use store::{
    ChunkBacking, CommandCommitStats, EventRingBacking, IslandMetricEntry, SoAChunk, SoASceneCore,
    TickSummary, WrapLine,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunk_abi_constants_match_ts_specification() {
        assert_eq!(SOA_CHUNK_SIZE, 256);
        assert_eq!(SOA_TOPO_WORD_OFFSET * 4, 0);
        assert_eq!(SOA_LAYOUT_WORD_OFFSET * 4, 8_192);
        assert_eq!(SOA_GEO_WORD_OFFSET * 4, 24_576);
        assert_eq!(SOA_PAINT_WORD_OFFSET * 4, 40_960);
        assert_eq!(SOA_CHUNK_BYTE_LENGTH, 49_152);
    }

    #[test]
    fn multi_chunk_allocation_and_nonzero_generation_wrap() {
        let mut scene = SoASceneCore::new();
        let mut handles = Vec::new();
        for i in 0..700 {
            let h = scene.alloc_node(if i % 2 == 0 { SOA_KIND_RECT } else { SOA_KIND_TEXT });
            assert_ne!(h, NULL_HANDLE);
            assert!(scene.is_alive(h));
            handles.push(h);
        }
        assert_eq!(scene.node_count(), 700);
        assert_eq!(scene.chunk_count(), 3);
        assert_eq!(handle_chunk(handles[0]), 0);
        assert_eq!(handle_chunk(handles[256]), 1);
        assert_eq!(handle_chunk(handles[512]), 2);

        let mut h0 = handles[0];
        for _ in 0..300 {
            let prev_gen = handle_gen(h0);
            assert!(scene.free_node(h0));
            assert!(!scene.free_node(h0));
            assert!(!scene.is_alive(h0));
            let next = scene.alloc_node(SOA_KIND_RECT);
            assert_eq!(handle_chunk(next), 0);
            assert_eq!(handle_slot(next), 0);
            let expected = if prev_gen == 255 { 1 } else { prev_gen + 1 };
            assert_eq!(handle_gen(next), expected);
            assert_ne!(handle_gen(next), 0);
            h0 = next;
        }
        assert_eq!(scene.node_count(), 700);
    }

    #[test]
    fn zero_callback_layout_and_web_text_metric_wrapping() {
        let mut scene = SoASceneCore::new();
        let root = scene.alloc_node(SOA_KIND_COL);
        let row = scene.alloc_node(SOA_KIND_ROW);
        let rect = scene.alloc_node(SOA_KIND_RECT);
        let text = scene.alloc_node(SOA_KIND_TEXT);

        // Configure root: width=200, padding=12, gap=8
        {
            let c = &mut scene.chunks[handle_chunk(root)];
            let s = handle_slot(root);
            c.set_layout_f32(s, HL_WIDTH, 200.0);
            c.set_layout_f32(s, HL_PAD_TOP, 12.0);
            c.set_layout_f32(s, HL_PAD_RIGHT, 12.0);
            c.set_layout_f32(s, HL_PAD_BOTTOM, 12.0);
            c.set_layout_f32(s, HL_PAD_LEFT, 12.0);
            c.set_layout_f32(s, HL_GAP_MAIN, 8.0);
        }
        // Row: gap=4
        {
            let c = &mut scene.chunks[handle_chunk(row)];
            let s = handle_slot(row);
            c.set_layout_f32(s, HL_GAP_MAIN, 4.0);
        }
        // Rect: 24x24
        {
            let c = &mut scene.chunks[handle_chunk(rect)];
            let s = handle_slot(rect);
            c.set_layout_f32(s, HL_WIDTH, 24.0);
            c.set_layout_f32(s, HL_HEIGHT, 24.0);
        }

        assert!(scene.append_child(root, row));
        assert!(scene.append_child(row, rect));
        assert!(scene.append_child(row, text));

        // Before the host pushes metrics, tick_frame must NOT callback — it emits EVENT_NEED_ISLAND_MEASURE.
        let s1 = scene.tick_frame(root, 400.0, 0.0, true);
        assert_eq!(s1.need_text_measures, 1);
        assert!(scene.events_slice().chunks_exact(EVENT_STRIDE_WORDS).any(|e| e[0] == EVENT_NEED_ISLAND_MEASURE && e[1] == text));

        // Commit a one-line host measurement that holds for any width >= 136.
        assert!(scene.set_island_metrics(text, 136.0, 136.0, 16.0, 136.0, 16.0));
        let s2 = scene.tick_frame(root, 400.0, 0.0, false);
        assert_eq!(s2.need_text_measures, 0);

        let (tc, ts) = (handle_chunk(text), handle_slot(text));
        assert_eq!(scene.chunks[tc].geo_f32(ts, HG_BOUNDS_X), 12.0 + 24.0 + 4.0);
        assert_eq!(scene.chunks[tc].geo_f32(ts, HG_BOUNDS_Y), 12.0);
        assert_eq!(scene.chunks[tc].geo_f32(ts, HG_BOUNDS_W), 136.0);
        assert_eq!(scene.chunks[tc].geo_f32(ts, HG_BOUNDS_H), 16.0);

        // Shrink text width to 90 -> the one-line proof no longer holds, so Rust asks again.
        {
            let c = &mut scene.chunks[tc];
            c.set_layout_f32(ts, HL_WIDTH, 90.0);
        }
        scene.mark_dirty(text, SOA_DIRTY_LAYOUT);
        let s3 = scene.tick_frame(root, 400.0, 0.0, false);
        assert_eq!(s3.need_text_measures, 1);
        assert!(scene.set_island_metrics(text, 136.0, 90.0, 32.0, f32::NAN, f32::NAN));
        let s4 = scene.tick_frame(root, 400.0, 0.0, false);
        assert_eq!(s4.need_text_measures, 0);
        assert_eq!(scene.chunks[tc].geo_f32(ts, HG_BOUNDS_W), 90.0);
        assert_eq!(scene.chunks[tc].geo_f32(ts, HG_BOUNDS_H), 32.0);
    }

    #[test]
    fn command_ring_linearizability_and_event_ring_growth() {
        let mut batched = SoASceneCore::new();
        let mut scalar = SoASceneCore::new();

        let kinds = [SOA_KIND_COL as u8, SOA_KIND_RECT as u8, SOA_KIND_TEXT as u8];
        let mut bh = [0u32; 3];
        assert_eq!(batched.alloc_nodes_batch(&kinds, &mut bh), 3);
        let sh = [
            scalar.alloc_node(SOA_KIND_COL),
            scalar.alloc_node(SOA_KIND_RECT),
            scalar.alloc_node(SOA_KIND_TEXT),
        ];
        assert_eq!(bh, sh);

        let cmd = [
            encode_cmd_header(CMD_APPEND_CHILD, 3), bh[0], bh[1],
            encode_cmd_header(CMD_APPEND_CHILD, 3), bh[0], bh[2],
            encode_cmd_header(CMD_SET_ISLAND_METRICS, 6), bh[2], 80.0f32.to_bits(), 80.0f32.to_bits(), 20.0f32.to_bits(), 20.0f32.to_bits(),
            encode_cmd_header(CMD_MARK_DIRTY, 3), bh[1], SOA_DIRTY_LAYOUT,
            // Stale / invalid handle & unknown opcode must be safely skipped (Invariant S8-0.2)
            encode_cmd_header(CMD_FREE_NODE, 2), 0xdead_beef,
            encode_cmd_header(99, 2), 0,
            // Truncated tail (header claims len=6, only 2 words remain)
            encode_cmd_header(CMD_SET_ISLAND_METRICS, 6), bh[2],
        ];
        let sum_b = batched.commit_and_tick(&cmd, bh[0], 300.0, 200.0, true);
        assert_eq!(sum_b.commands_executed, 4);
        assert_eq!(sum_b.commands_skipped, 3);

        scalar.append_child(sh[0], sh[1]);
        scalar.append_child(sh[0], sh[2]);
        scalar.set_island_metrics(sh[2], 80.0, 80.0, 20.0, 80.0, 20.0);
        scalar.mark_dirty(sh[1], SOA_DIRTY_LAYOUT);
        let sum_s = scalar.tick_frame(sh[0], 300.0, 200.0, true);
        assert_eq!(sum_b.laid_out_nodes, sum_s.laid_out_nodes);
        assert_eq!(sum_b.changed_bounds, sum_s.changed_bounds);
        assert_eq!(batched.events_slice(), scalar.events_slice());

        // Force EventRingBacking growth > 1024 words and confirm generation bumps (Invariant S8-0.4)
        let gen0 = batched.events_generation;
        for i in 0..400u32 {
            batched.push_event(EVENT_BOUNDS_CHANGED, i, 0, 0);
        }
        assert!(batched.events_generation > gen0);
        assert!(batched.events_len >= 1600);

        // Deferred free via CommandRing leaves live_node_count == 0 (Invariant S8-0.3)
        let free_cmd = [
            encode_cmd_header(CMD_FREE_NODE, 2), bh[1],
            encode_cmd_header(CMD_FREE_NODE, 2), bh[2],
            encode_cmd_header(CMD_FREE_NODE, 2), bh[0],
        ];
        let free_stats = batched.commit_commands(&free_cmd);
        assert_eq!(free_stats.executed, 3);
        assert_eq!(free_stats.skipped, 0);
        assert_eq!(batched.node_count(), 0);
    }

    #[test]
    fn detached_layout_subtree_isolates_outer_dirty_channels() {
        let mut scene = SoASceneCore::new();
        let outer = scene.alloc_node(SOA_KIND_COL);
        let island = scene.alloc_node(SOA_KIND_LAYOUT);
        scene.append_child(outer, island);

        // Detached row subtree owned by the opaque island (TOPO_PARENT == 0).
        let row = scene.alloc_node(SOA_KIND_ROW);
        let a = scene.alloc_node(SOA_KIND_RECT);
        let b = scene.alloc_node(SOA_KIND_RECT);
        scene.append_child(row, a);
        scene.append_child(row, b);

        let write_box = |s: &mut SoASceneCore, h: u32, w: f32, h_val: f32, gap: f32| {
            let (c, sl) = s.resolve_live(h).unwrap();
            s.chunks[c].set_layout_f32(sl, HL_WIDTH, w);
            s.chunks[c].set_layout_f32(sl, HL_HEIGHT, h_val);
            s.chunks[c].set_layout_f32(sl, HL_GAP_MAIN, gap);
        };
        write_box(&mut scene, row, f32::NAN, f32::NAN, 10.0);
        write_box(&mut scene, a, 40.0, 24.0, 0.0);
        write_box(&mut scene, b, 60.0, 36.0, 0.0);

        scene.mark_dirty(outer, SOA_DIRTY_LAYOUT);
        let mut out = [0.0f32; SUBTREE_OUT_WORDS];
        let mut params = [f32::NAN; SUBTREE_PARAMS_WORDS];

        params[ST_MODE] = SUBTREE_MODE_IDEAL_WIDTH as f32;
        params[ST_AXIS] = SUBTREE_AXIS_NONE as f32;
        scene.layout_subtree(&[], row, &params, &mut out);
        assert!((out[ST_OUT_PRIMARY] - 110.0).abs() < 1e-4);

        params[ST_MODE] = SUBTREE_MODE_MEASURE as f32;
        params[ST_P0] = 200.0;
        params[ST_P1] = f32::NAN;
        scene.layout_subtree(&[], row, &params, &mut out);
        assert!((out[ST_OUT_PRIMARY] - 36.0).abs() < 1e-4);
        assert!((out[ST_OUT_SECONDARY] - 200.0).abs() < 1e-4);

        params[ST_MODE] = SUBTREE_MODE_PLACE as f32;
        params[ST_P0] = 12.0;
        params[ST_P1] = 28.0;
        params[ST_P2] = 36.0;
        scene.layout_subtree(&[], row, &params, &mut out);
        let (bc, bs) = scene.resolve_live(b).unwrap();
        assert!((scene.chunks[bc].geo_f32(bs, HG_BOUNDS_X) - 62.0).abs() < 1e-4);
        assert!((scene.chunks[bc].geo_f32(bs, HG_BOUNDS_Y) - 28.0).abs() < 1e-4);

        // Outer dirty flag must remain intact after detached layout_subtree calls (Invariant S8-3.2).
        let (oc, os) = scene.resolve_live(outer).unwrap();
        assert_ne!(scene.chunks[oc].topo()[os * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] & SOA_DIRTY_LAYOUT, 0);
    }

    #[test]
    fn clean_subtree_layout_memo_is_o_dirty_and_matches_cold_layout() {
        let build_scene = |row50_h: f32, row50_leaf_w: f32| -> (SoASceneCore, u32, Vec<(u32, u32, u32)>) {
            let mut s = SoASceneCore::new();
            let root = s.alloc_node(SOA_KIND_COL);
            let (rc, rs) = s.resolve_live(root).unwrap();
            s.chunks[rc].set_layout_f32(rs, HL_GAP_MAIN, 4.0);
            let mut rows = Vec::with_capacity(100);
            for i in 0..100usize {
                let row = s.alloc_node(SOA_KIND_ROW);
                let a = s.alloc_node(SOA_KIND_RECT);
                let b = s.alloc_node(SOA_KIND_RECT);
                s.append_child(root, row);
                s.append_child(row, a);
                s.append_child(row, b);
                let h = if i == 50 { row50_h } else { 24.0 };
                let aw = if i == 50 { row50_leaf_w } else { 60.0 };
                let (c0, s0) = s.resolve_live(row).unwrap();
                s.chunks[c0].set_layout_f32(s0, HL_HEIGHT, h);
                s.chunks[c0].set_layout_f32(s0, HL_GAP_MAIN, 6.0);
                let (c1, s1) = s.resolve_live(a).unwrap();
                s.chunks[c1].set_layout_f32(s1, HL_WIDTH, aw);
                s.chunks[c1].set_layout_f32(s1, HL_HEIGHT, 16.0);
                let (c2, s2) = s.resolve_live(b).unwrap();
                s.chunks[c2].set_layout_f32(s2, HL_WIDTH, 80.0);
                s.chunks[c2].set_layout_f32(s2, HL_HEIGHT, 16.0);
                rows.push((row, a, b));
            }
            (s, root, rows)
        };

        let read_all_bounds = |s: &SoASceneCore, root: u32, rows: &[(u32, u32, u32)]| -> Vec<[f32; 4]> {
            let mut out = Vec::with_capacity(1 + rows.len() * 3);
            let mut push = |h: u32| {
                let (c, sl) = s.resolve_live(h).unwrap();
                out.push([
                    s.chunks[c].geo_f32(sl, HG_BOUNDS_X),
                    s.chunks[c].geo_f32(sl, HG_BOUNDS_Y),
                    s.chunks[c].geo_f32(sl, HG_BOUNDS_W),
                    s.chunks[c].geo_f32(sl, HG_BOUNDS_H),
                ]);
            };
            push(root);
            for &(r, a, b) in rows {
                push(r);
                push(a);
                push(b);
            }
            out
        };

        let (mut inc, root, rows) = build_scene(24.0, 60.0);
        let cold0 = inc.tick_frame(root, 400.0, 0.0, true);
        assert_eq!(cold0.laid_out_nodes, 301);

        // Case 1: Same-height leaf edit inside row 50 -> only root + row 50 + leaf a (+ b if width changes) laid out.
        let (r50, a50, _) = rows[50];
        let (ac, asl) = inc.resolve_live(a50).unwrap();
        inc.chunks[ac].set_layout_f32(asl, HL_WIDTH, 95.0);
        inc.mark_dirty(a50, SOA_DIRTY_LAYOUT);
        let inc1 = inc.tick_frame(root, 400.0, 0.0, false);
        assert!(inc1.laid_out_nodes <= 4, "expected O(dirty) laid_out_nodes <= 4, got {}", inc1.laid_out_nodes);
        assert_eq!(inc1.changed_bounds, 3, "only row 50, leaf a50, and shifted sibling b50 should emit bounds changed");

        let (mut ref1, ref_root1, ref_rows1) = build_scene(24.0, 95.0);
        ref1.tick_frame(ref_root1, 400.0, 0.0, true);
        assert_eq!(read_all_bounds(&inc, root, &rows), read_all_bounds(&ref1, ref_root1, &ref_rows1));

        // Case 2: Height change on row 50 -> measure skips all 99 clean rows, place updates shifted rows 51..99!
        let (rc50, rsl50) = inc.resolve_live(r50).unwrap();
        inc.chunks[rc50].set_layout_f32(rsl50, HL_HEIGHT, 40.0);
        inc.mark_dirty(r50, SOA_DIRTY_LAYOUT);
        let inc2 = inc.tick_frame(root, 400.0, 0.0, false);
        assert!(inc2.laid_out_nodes <= 4, "measure should skip all 99 clean rows, got {}", inc2.laid_out_nodes);

        let (mut ref2, ref_root2, ref_rows2) = build_scene(40.0, 95.0);
        ref2.tick_frame(ref_root2, 400.0, 0.0, true);
        assert_eq!(read_all_bounds(&inc, root, &rows), read_all_bounds(&ref2, ref_root2, &ref_rows2));
    }

    #[test]
    fn external_draw_runs_custom_pass_and_partial_damage() {
        let mut s = SoASceneCore::new();
        let root = s.alloc_node(SOA_KIND_COL);
        let canvas = s.alloc_node(SOA_KIND_RECT);
        let custom_only = s.alloc_node(SOA_KIND_RECT);
        s.append_child(root, canvas);
        s.append_child(root, custom_only);
        for (h, w, hh) in [(root, 400.0f32, 300.0f32), (canvas, 200.0, 100.0), (custom_only, 120.0, 80.0)] {
            let (c, sl) = s.resolve_live(h).unwrap();
            s.chunks[c].set_layout_f32(sl, HL_WIDTH, w);
            s.chunks[c].set_layout_f32(sl, HL_HEIGHT, hh);
        }
        s.tick_frame(root, 400.0, 300.0, true);

        // Encode CMD_SET_NODE_EXTERNAL_DRAW for `canvas`: 2 quads (run 1: solid count=1, run 2: textured count=1) + 1 CustomPass (id=7).
        let build_ext_cmd = |handle: u32, runs: &[(u32, u32, u32)], quads: &[[u32; 12]], bounds: [f32; 4]| -> Vec<u32> {
            let total_words = 9 + runs.len() * 3 + quads.len() * 12;
            let mut w = Vec::with_capacity(total_words);
            w.push(CMD_SET_NODE_EXTERNAL_DRAW); // len=0 -> self-framing
            w.push(total_words as u32);
            w.push(handle);
            w.push(quads.len() as u32);
            w.push(runs.len() as u32);
            w.push(bounds[0].to_bits());
            w.push(bounds[1].to_bits());
            w.push(bounds[2].to_bits());
            w.push(bounds[3].to_bits());
            for &(cnt, tex, sh) in runs {
                w.push(cnt);
                w.push(tex);
                w.push(sh);
            }
            for q in quads {
                w.extend_from_slice(q);
            }
            w
        };

        let q0 = [
            10.0f32.to_bits(), 12.0f32.to_bits(), 20.0f32.to_bits(), 30.0f32.to_bits(),
            1.0f32.to_bits(), 0.0f32.to_bits(), 0.0f32.to_bits(), 1.0f32.to_bits(),
            0, 0, 0, 0,
        ];
        let q1 = [
            40.0f32.to_bits(), 12.0f32.to_bits(), 24.0f32.to_bits(), 24.0f32.to_bits(),
            0, 0, 1.0f32.to_bits(), 1.0f32.to_bits(),
            0, 0, 0, 5,
        ];
        let mut cmd = build_ext_cmd(
            canvas,
            &[(1, 0, 0), (0, 0, 7), (1, 42, 0xB625_1EB3)],
            &[q0, q1],
            [10.0, 12.0, 64.0, 42.0],
        );
        // Custom-only node: 0 quads, 1 CustomPass (id=9)
        cmd.extend_from_slice(&build_ext_cmd(
            custom_only,
            &[(0, 0, 9)],
            &[],
            [0.0, 0.0, 120.0, 80.0],
        ));
        s.commit_commands(&cmd);

        let sum0 = s.emit_draw_tables(root);
        assert_eq!(sum0.quad_count, 2);
        assert_eq!(sum0.rect_count, 2, "custom-only node must retain its placement");
        assert_eq!(sum0.batch_count, 4, "solid + custom(7) + tex(42)/shader(0xB6251EB3) + custom(9)");
        let (bptr, blen) = s.draw_table_ptr_len(crate::draw::DRAW_TABLE_BATCHES).unwrap();
        let bwords = unsafe { std::slice::from_raw_parts(bptr.cast::<u32>(), blen / 4) };
        let bs = crate::draw::DRAW_BATCH_WORDS;
        // Batch 1 is custom pass 7 (0 quads)
        assert_eq!(bwords[bs + 1], 0);
        assert_eq!(bwords[bs + 9], BATCH_CUSTOM_PASS_BIT | 7);
        // Batch 2 is texture 42 + full 32-bit bit-31-set shader ID (1 quad)
        assert_eq!(bwords[2 * bs + 1], 1);
        assert_eq!(bwords[2 * bs + 2], 42);
        assert_eq!(bwords[2 * bs + 8], 0xB625_1EB3);
        // Batch 3 is custom pass 9 (0 quads)
        assert_eq!(bwords[3 * bs + 1], 0);
        assert_eq!(bwords[3 * bs + 9], BATCH_CUSTOM_PASS_BIT | 9);

        // Update canvas crosshair bounds from [10..64] to [80..92] -> tight partial damage union [10..92]!
        let cmd2 = build_ext_cmd(
            canvas,
            &[(1, 0, 0), (0, 0, 7), (1, 42, 0xB625_1EB3)],
            &[q0, q1],
            [80.0, 12.0, 92.0, 42.0],
        );
        s.commit_commands(&cmd2);
        let sum1 = s.emit_draw_tables(root);
        assert!(!sum1.full_damage);
        assert!(sum1.has_damage);
        assert!((sum1.damage_x - 10.0).abs() < 1e-3);
        assert!((sum1.damage_w - 82.0).abs() < 1e-3);

        // Free canvas -> cleans up node_external_draws with zero leak.
        s.free_node(canvas);
        assert!(!s.node_external_draws.contains_key(&canvas));
    }

    #[test]
    fn composition_scopes_3d_backface_cull_and_dirty_tracking() {
        let mut s = SoASceneCore::new();
        let root = s.alloc_node(SOA_KIND_COL);
        let group = s.alloc_node(SOA_KIND_COL);
        let child_a = s.alloc_node(SOA_KIND_RECT);
        let child_b = s.alloc_node(SOA_KIND_RECT);
        s.append_child(root, group);
        s.append_child(group, child_a);
        s.append_child(root, child_b);
        for (h, w, hh) in [(root, 200.0f32, 200.0f32), (group, 100.0, 60.0), (child_a, 80.0, 40.0), (child_b, 80.0, 40.0)] {
            let (c, sl) = s.resolve_live(h).unwrap();
            s.chunks[c].set_layout_f32(sl, HL_WIDTH, w);
            s.chunks[c].set_layout_f32(sl, HL_HEIGHT, hh);
        }
        // Paint child_a & child_b with solid fills
        for h in [child_a, child_b] {
            let (c, sl) = s.resolve_live(h).unwrap();
            s.chunks[c].set_paint_u32(sl, HP_FILL_COLOR, 0xFF00_00FF);
            s.chunks[c].set_paint_u32(sl, HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
        }
        // Attach Composition ID 7 to `group`
        assert!(s.set_node_presentation_words(group, PRES_FLAG_COMPOSITION, 0, &[7]));
        s.tick_frame(root, 200.0, 200.0, true);

        let sum0 = s.emit_draw_tables(root);
        assert_eq!(sum0.batch_count, 2, "composition group batch must not merge with sibling outside composition");
        let (bptr, blen) = s.draw_table_ptr_len(crate::draw::DRAW_TABLE_BATCHES).unwrap();
        let bwords = unsafe { std::slice::from_raw_parts(bptr.cast::<u32>(), blen / 4) };
        let bs = crate::draw::DRAW_BATCH_WORDS;
        assert_eq!(bwords[10], 7);
        assert_eq!(bwords[bs + 10], 0);

        let mut st = [0.0f32; COMP_STATE_OUT_WORDS];
        assert!(s.query_composition_state(7, &mut st));
        assert!((st[2] - 80.0).abs() < 1e-3 && (st[3] - 40.0).abs() < 1e-3);
        assert_eq!(st[4], 1.0, "first frame marks composition dirty");

        // Second emit with no changes -> composition is clean (st[4] == 0.0)
        s.draw.mark_full_walk();
        s.emit_draw_tables(root);
        assert!(s.query_composition_state(7, &mut st));
        assert_eq!(st[4], 0.0, "unchanged composition must not invalidate offscreen capture");

        // Edit child_a color -> composition 7 becomes dirty again (and skips inplace fast path)
        let (ac, asl) = s.resolve_live(child_a).unwrap();
        s.chunks[ac].set_paint_u32(asl, HP_FILL_COLOR, 0xFF00_FF00);
        s.mark_dirty(child_a, SOA_DIRTY_PAINT);
        s.emit_draw_tables(root);
        assert!(s.query_composition_state(7, &mut st));
        assert_eq!(st[4], 1.0);

        // Enable 3D backface culling on `group` -> skips paint AND hit-testing of entire subtree!
        assert!(s.set_node_presentation_words(
            group,
            PRES_FLAG_COMPOSITION | PRES_FLAG_BACKFACE_CULLED,
            0,
            &[7],
        ));
        let sum_culled = s.emit_draw_tables(root);
        assert_eq!(sum_culled.quad_count, 1, "backface-culled subtree must emit 0 quads");
        assert!(!s.query_composition_state(7, &mut st), "backface-culled composition has empty bounds");
        let mut hits = [0u32; 8];
        let n_hits = s.hit_test(10.0, 10.0, HIT_FILTER_ANY, &mut hits);
        assert_eq!(n_hits, 0, "backface-culled subtree must block hit-testing");
    }

    #[test]
    fn unified_spatial_transform_and_drag_regions_query() {
        let mut s = SoASceneCore::new();
        let root = s.alloc_node(SOA_KIND_COL);
        let drag = s.alloc_node(SOA_KIND_RECT);
        let anchor_box = s.alloc_node(SOA_KIND_COL);
        s.append_child(root, drag);
        s.append_child(root, anchor_box);
        for (h, w, hh) in [(root, 300.0f32, 200.0f32), (drag, 300.0, 32.0), (anchor_box, 80.0, 40.0)] {
            let (c, sl) = s.resolve_live(h).unwrap();
            s.chunks[c].set_layout_f32(sl, HL_WIDTH, w);
            s.chunks[c].set_layout_f32(sl, HL_HEIGHT, hh);
        }
        fn pack_transform_f64(tx: f64, ty: f64, sx: f64, sy: f64, rot: f64, ox: f64, oy: f64) -> [u32; 14] {
            let vals = [tx, ty, sx, sy, rot, ox, oy];
            let mut out = [0u32; 14];
            for (i, v) in vals.into_iter().enumerate() {
                let b = v.to_bits();
                out[i * 2] = b as u32;
                out[i * 2 + 1] = (b >> 32) as u32;
            }
            out
        }
        // Mark `drag` as windowDragRegion and `anchor_box` as translated + spatially tracked non-painting container
        assert!(s.set_node_presentation_words(drag, PRES_FLAG_HIT_DRAG_REGION | PRES_FLAG_SPATIAL_TRACK, 0, &[]));
        assert!(s.set_node_presentation_words(
            anchor_box,
            PRES_FLAG_TRANSFORM | PRES_FLAG_SPATIAL_TRACK,
            0,
            &pack_transform_f64(15.0, 5.0, 2.0, 1.0, 0.0, 0.0, 0.0),
        ));
        s.tick_frame(root, 300.0, 200.0, true);
        s.emit_draw_tables(root);

        let mut sp = [0.0f64; SPATIAL_OUT_WORDS];
        assert!(s.query_node_spatial(anchor_box, &mut sp));
        assert!((sp[0] - 2.0).abs() < 1e-4 && (sp[3] - 1.0).abs() < 1e-4);
        assert!((sp[4] - 15.0).abs() < 1e-4 && (sp[5] - 37.0).abs() < 1e-4);
        assert!((sp[6] - 80.0).abs() < 1e-4 && (sp[7] - 40.0).abs() < 1e-4);
        assert!((sp[8] - 15.0).abs() < 1e-4 && (sp[9] - 37.0).abs() < 1e-4);
        assert!((sp[10] - 160.0).abs() < 1e-4 && (sp[11] - 40.0).abs() < 1e-4);

        let mut drag_rects = [0.0f32; 16];
        let count = s.query_drag_regions(&mut drag_rects);
        assert_eq!(count, 1);
        assert!((drag_rects[0] - 0.0).abs() < 1e-4 && (drag_rects[1] - 0.0).abs() < 1e-4);
        assert!((drag_rects[2] - 300.0).abs() < 1e-4 && (drag_rects[3] - 32.0).abs() < 1e-4);
    }

    #[test]
    fn retained_order_and_generation_determine_structural_damage() {
        let mut scene = SoASceneCore::new();
        let root = scene.alloc_node(SOA_KIND_LAYERS);
        let add = |s: &mut SoASceneCore, color| {
            let h = s.alloc_node(SOA_KIND_RECT);
            let (c, slot) = s.resolve_live(h).unwrap();
            s.chunks[c].set_layout_f32(slot, HL_WIDTH, 20.0);
            s.chunks[c].set_layout_f32(slot, HL_HEIGHT, 20.0);
            s.chunks[c].set_paint_u32(slot, HP_FILL_COLOR, color);
            s.chunks[c].set_paint_u32(slot, HP_PAINT_FLAGS, 1);
            assert!(s.append_child(root, h));
            h
        };
        let emit = |s: &mut SoASceneCore| {
            s.tick_frame(root, 400.0, 300.0, true);
            s.emit_draw_tables(root)
        };
        let nodes = [0xff00_00ff, 0x00ff_00ff, 0x0000_ffff].map(|color| add(&mut scene, color));
        assert!(emit(&mut scene).full_damage);
        let mut last = 2;
        for order in [[0, 2, 1], [2, 1, 0], [1, 2, 0], [2, 0, 1], [1, 0, 2], [0, 1, 2]] {
            for i in order {
                assert!(scene.append_child(root, nodes[i]));
            }
            let delta = emit(&mut scene);
            assert!(!delta.full_damage);
            if order[2] != last {
                assert!(delta.has_damage && delta.damage_w >= 20.0 && delta.damage_h >= 20.0);
            }
            last = order[2];
        }
        // A partial replacement retains a sparse witness. Full slot reuse with
        // new generations must not be mistaken for retained content.
        assert!(scene.free_node(nodes[0]));
        let first = add(&mut scene, 0xffff_00ff);
        assert!(!emit(&mut scene).full_damage);
        for h in [first, nodes[1], nodes[2]] {
            assert!(scene.free_node(h));
        }
        for _ in 0..3 {
            add(&mut scene, 0xff00_ffff);
        }
        assert!(emit(&mut scene).full_damage);
        let stable = emit(&mut scene);
        assert!(!stable.has_damage && !stable.full_damage);
    }

    #[test]
    fn sparse_multi_rect_damage_and_tile_upgrade() {
        let mut s = SoASceneCore::new();
        let root = s.alloc_node(SOA_KIND_COL);
        let top_left = s.alloc_node(SOA_KIND_RECT);
        let spacer = s.alloc_node(SOA_KIND_RECT);
        let bottom_left = s.alloc_node(SOA_KIND_RECT);
        for h in [top_left, spacer, bottom_left] {
            assert!(s.append_child(root, h));
        }
        for (h, w, hh, fill) in [
            (top_left, 20.0f32, 20.0f32, 0x3b82_f6ffu32),
            (spacer, 20.0f32, 200.0f32, 0u32),
            (bottom_left, 20.0f32, 20.0f32, 0x10b9_81ffu32),
        ] {
            let (c, sl) = s.resolve_live(h).unwrap();
            s.chunks[c].set_layout_f32(sl, HL_WIDTH, w);
            s.chunks[c].set_layout_f32(sl, HL_HEIGHT, hh);
            if fill != 0 {
                s.chunks[c].set_paint_u32(sl, HP_FILL_COLOR, fill);
                s.chunks[c].set_paint_u32(sl, HP_PAINT_FLAGS, 1);
            }
        }
        s.tick_frame(root, 400.0, 300.0, true);
        let sum0 = s.emit_draw_tables(root);
        assert!(sum0.full_damage);

        // Mutate two far-apart solid rects in O(dirty) fast path: should produce 2 disjoint damage rects.
        for (h, next_fill) in [(top_left, 0xef44_44ffu32), (bottom_left, 0xf59e_0bffu32)] {
            let (c, sl) = s.resolve_live(h).unwrap();
            s.chunks[c].set_paint_u32(sl, HP_FILL_COLOR, next_fill);
            s.mark_dirty(h, SOA_DIRTY_PAINT);
        }
        let sum1 = s.emit_draw_tables(root);
        assert!(!sum1.full_damage);
        assert!(sum1.has_damage);
        let mut rects = [0.0f32; 32];
        let count = s.query_damage_rects(8, &mut rects);
        assert_eq!(count, 2);
        // Single-rect limit collapses to the bounding envelope (height = 240).
        let single_count = s.query_damage_rects(1, &mut rects);
        assert_eq!(single_count, 1);
        assert!((rects[3] - 240.0).abs() < 1e-3);

        // Direct unit test of DamageAccumulator 32x32 tile-grid upgrade:
        // 40 disjoint spots along top & bottom edges trigger tile-grid mode and coalesce into 2 strips.
        let mut acc = damage::DamageAccumulator::new();
        acc.reset(640.0, 640.0, false);
        for i in 0..20 {
            let x = (i as f32) * 18.0 + 1.0;
            acc.add_rect(x, 2.0, 4.0, 10.0);
            acc.add_rect(x, 622.0, 4.0, 10.0);
        }
        let mut out = [0.0f32; 128];
        let tile_count = acc.finish(8, &mut out);
        assert_eq!(tile_count, 2);
    }

    #[test]
    fn island_fit_min_width_has_zero_tolerance_hole_and_decouples_ideal_width() {
        let mut s = SoASceneCore::new();
        let root = s.alloc_node(SOA_KIND_COL);
        let para = s.alloc_node(SOA_KIND_PARAGRAPH);
        assert!(s.append_child(root, para));
        let (rc, rsl) = s.resolve_live(root).unwrap();
        s.chunks[rc].set_layout_u32(rsl, HL_LAYOUT_FLAGS, LAYOUT_ALIGN_STRETCH);
        let (pc, psl) = s.resolve_live(para).unwrap();
        s.chunks[pc].set_layout_u32(psl, HL_LAYOUT_FLAGS, LAYOUT_FLAG_ISLAND);

        // Stretched paragraph publishes ideal_width = 0.0, fit_min_width = 100.0, fit_height = 20.0.
        assert!(s.set_island_metrics(para, 0.0, 120.0, 20.0, 100.0, 20.0));

        // 1. At resolved_w = 100.0 (>= fit_min_width) -> hits fit_height in 1 pass (0 measure requests).
        let t_exact = s.tick_frame(root, 100.0, 300.0, true);
        assert_eq!(t_exact.need_text_measures, 0);
        assert_eq!(s.chunks[pc].geo_f32(psl, HG_BOUNDS_H), 20.0);

        // 2. At resolved_w = 150.0 (> fit_min_width) -> hits fit_height in 1 pass, updates bounds.width.
        let t_wide = s.tick_frame(root, 150.0, 300.0, true);
        assert_eq!(t_wide.need_text_measures, 0);
        assert_eq!(s.chunks[pc].geo_f32(psl, HG_BOUNDS_W), 150.0);
        assert_eq!(s.chunks[pc].geo_f32(psl, HG_BOUNDS_H), 20.0);

        // 3. Even 0.00005 px below fit_min_width MUST request JS remeasure!
        let just_below = 100.0f32 - 5e-5;
        assert!(just_below < 100.0);
        let t_below = s.tick_frame(root, just_below, 300.0, true);
        assert_eq!(t_below.need_text_measures, 1);

        // 4. Disarming proof (fit_min_width = NaN, fit_height = NaN) prevents stale reuse when widening back.
        assert!(s.set_island_metrics(para, 0.0, just_below, 40.0, f32::NAN, f32::NAN));
        let t_wrapped = s.tick_frame(root, just_below, 300.0, true);
        assert_eq!(t_wrapped.need_text_measures, 0);
        assert_eq!(s.chunks[pc].geo_f32(psl, HG_BOUNDS_H), 40.0);

        let t_widen = s.tick_frame(root, 120.0, 300.0, true);
        assert_eq!(t_widen.need_text_measures, 1, "disarmed proof must remeasure on widen");

        // 5. Empty text/paragraph (fit_min_width = 0.0, fit_height = 0.0) hits fit_height at any width >= 0.
        assert!(s.set_island_metrics(para, 0.0, 0.0, 0.0, 0.0, 0.0));
        let t_empty = s.tick_frame(root, 80.0, 300.0, true);
        assert_eq!(t_empty.need_text_measures, 0);
        assert_eq!(s.chunks[pc].geo_f32(psl, HG_BOUNDS_H), 0.0);

        // 6. invalidate_island_metrics clears fit_min_width & fit_height so stale proofs cannot survive.
        assert!(s.invalidate_island_metrics(para));
        let t_invalid = s.tick_frame(root, 80.0, 300.0, true);
        assert_eq!(t_invalid.need_text_measures, 1);
    }

    #[test]
    fn track2_observe_bounds_implicit_clip_and_rust_template_atomic_reclaim() {
        let mut s = SoASceneCore::new();

        // Build a 3-node static template: Row (0, exposed) -> [Rect(1, internal, 40x20, fill), Rect(2, internal, 30x20, fill)]
        // Node 1 & 2 have NO SOA_FLAG_OBSERVE_BOUNDS so moving them emits 0 EVENT_BOUNDS_CHANGED.
        let mut payload = Vec::<u32>::new();
        payload.push(3); // node_count
        payload.push(1); // exposed_count (only root!)
        // topo_flags
        payload.push(SOA_KIND_ROW | SOA_FLAG_IN_FLOW | SOA_FLAG_CONTAINER | SOA_FLAG_OBSERVE_BOUNDS);
        payload.push(SOA_KIND_RECT | SOA_FLAG_IN_FLOW); // unobserved internal!
        payload.push(SOA_KIND_RECT | SOA_FLAG_IN_FLOW); // unobserved internal!
        // parent_plus_1
        payload.push(0); // -1
        payload.push(1); // parent = 0
        payload.push(1); // parent = 0
        // exposed_indices
        payload.push(0);
        // layout_words (3 * 16)
        let mut lay = vec![f32::NAN.to_bits(); 3 * SOA_LAYOUT_STRIDE];
        for i in 0..3 {
            let b = i * SOA_LAYOUT_STRIDE;
            for k in HL_PAD_TOP..=HL_GAP_CROSS {
                lay[b + k] = 0.0f32.to_bits();
            }
            lay[b + HL_FLEX_GROW] = 0.0f32.to_bits();
            lay[b + HL_FLEX_SHRINK] = f32::NAN.to_bits();
            lay[b + HL_LAYOUT_FLAGS] = 0;
            lay[b + HL_RESERVED] = 0;
        }
        lay[0 * SOA_LAYOUT_STRIDE + HL_WIDTH] = 50.0f32.to_bits();
        lay[0 * SOA_LAYOUT_STRIDE + HL_HEIGHT] = 20.0f32.to_bits();
        lay[1 * SOA_LAYOUT_STRIDE + HL_WIDTH] = 40.0f32.to_bits();
        lay[1 * SOA_LAYOUT_STRIDE + HL_HEIGHT] = 20.0f32.to_bits();
        lay[2 * SOA_LAYOUT_STRIDE + HL_WIDTH] = 30.0f32.to_bits();
        lay[2 * SOA_LAYOUT_STRIDE + HL_HEIGHT] = 20.0f32.to_bits();
        payload.extend_from_slice(&lay);
        // paint_words (3 * 8)
        let mut pnt = vec![0u32; 3 * SOA_PAINT_STRIDE];
        pnt[1 * SOA_PAINT_STRIDE + HP_FILL_COLOR] = 0xff00_00ff;
        pnt[1 * SOA_PAINT_STRIDE + HP_PAINT_FLAGS] = SOA_PAINT_HAS_FILL;
        pnt[2 * SOA_PAINT_STRIDE + HP_FILL_COLOR] = 0x00ff_00ff;
        pnt[2 * SOA_PAINT_STRIDE + HP_PAINT_FLAGS] = SOA_PAINT_HAS_FILL;
        payload.extend_from_slice(&pnt);

        let tpl_id = s.register_template(&payload);
        assert_eq!(tpl_id, 1);

        let outer = s.alloc_node(SOA_KIND_COL);
        let mut exposed = [0u32; 1];
        assert_eq!(s.instantiate_template(tpl_id, &mut exposed), 1);
        let tpl_root = exposed[0];
        assert_eq!(s.node_count(), 4); // outer + 3 template nodes
        assert!(s.append_child(outer, tpl_root));

        let tick = s.tick_frame(outer, 200.0, 200.0, true);
        assert_eq!(tick.changed_bounds, 4);
        // Only outer + tpl_root have SOA_FLAG_OBSERVE_BOUNDS -> exactly 2 EVENT_BOUNDS_CHANGED (0 for internal rects!)
        let evs = s.events_slice();
        let mut observed_handles = Vec::new();
        for chunk in evs.chunks_exact(EVENT_STRIDE_WORDS) {
            if chunk[0] == EVENT_BOUNDS_CHANGED {
                observed_handles.push(chunk[1]);
            }
        }
        assert_eq!(observed_handles, vec![outer, tpl_root]);

        // Implicit overflow clip: Row is 50px wide with 40+30=70px children -> the walk clips automatically!
        let draw_summary = s.emit_draw_tables(outer);
        assert!(draw_summary.rect_count >= 2);
        // Second rect (40..70) is clipped by Row (0..50) -> anchor count > 1 (root + clip anchor)
        assert!(draw_summary.anchor_count >= 2);

        // Attach a dynamic child to tpl_root, then reparent it to outer BEFORE CMD_FREE_SUBTREE!
        let dyn_child = s.alloc_node(SOA_KIND_RECT);
        assert!(s.append_child(tpl_root, dyn_child));
        assert!(s.append_child(outer, dyn_child)); // reparent out!
        assert_eq!(s.node_count(), 5);

        let cmds = [encode_cmd_header(CMD_FREE_SUBTREE, 2), tpl_root];
        let stats = s.commit_commands(&cmds);
        assert_eq!(stats.executed, 1);
        assert!(!s.is_alive(tpl_root));
        assert!(s.is_alive(outer));
        assert!(s.is_alive(dyn_child), "reparented dynamic child must survive CMD_FREE_SUBTREE");
        // outer + dyn_child = exactly 2 live nodes (all 3 template nodes atomically reclaimed!)
        assert_eq!(s.node_count(), 2);
    }

    #[test]
    fn container_anchor_inplace_and_deferred_flush_matches_cold_walk() {
        let build_scene = |ty: f32, leaf_tx: f32, fill2: u32, w3: f32, extra_child: bool| -> (SoASceneCore, u32, Vec<u32>) {
            let mut s = SoASceneCore::new();
            let root = s.alloc_node(SOA_KIND_COL);
            let mut children = Vec::new();
            for i in 0..8usize {
                let c = s.alloc_node(SOA_KIND_RECT);
                let w = if i == 3 { w3 } else { 8.0 };
                let fill = if i == 2 { fill2 } else { 0xff33_66ff };
                {
                    let ch = &mut s.chunks[handle_chunk(c)];
                    let sl = handle_slot(c);
                    ch.set_layout_f32(sl, HL_WIDTH, w);
                    ch.set_layout_f32(sl, HL_HEIGHT, 8.0);
                    ch.set_paint_u32(sl, HP_FILL_COLOR, fill);
                    ch.set_paint_u32(sl, HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
                }
                s.append_child(root, c);
                children.push(c);
            }
            if extra_child {
                let c = s.alloc_node(SOA_KIND_RECT);
                {
                    let ch = &mut s.chunks[handle_chunk(c)];
                    let sl = handle_slot(c);
                    ch.set_layout_f32(sl, HL_WIDTH, 8.0);
                    ch.set_layout_f32(sl, HL_HEIGHT, 8.0);
                    ch.set_paint_u32(sl, HP_FILL_COLOR, 0xff00_cc88);
                    ch.set_paint_u32(sl, HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
                }
                s.append_child(root, c);
                children.push(c);
            }
            {
                let ch = &mut s.chunks[handle_chunk(root)];
                let sl = handle_slot(root);
                ch.set_layout_f32(sl, HL_WIDTH, 200.0);
                ch.set_layout_f32(sl, HL_HEIGHT, 200.0);
            }
            let pack_t = |tx: f64, ty: f64| -> [u32; 14] {
                let vals = [tx, ty, 1.0, 1.0, 0.0, 0.5, 0.5];
                let mut out = [0u32; 14];
                for (i, v) in vals.into_iter().enumerate() {
                    let b = v.to_bits();
                    out[i * 2] = b as u32;
                    out[i * 2 + 1] = (b >> 32) as u32;
                }
                out
            };
            // Container transform on root (no implicit clip since children fit within 200x200)
            let root_pres = pack_t(0.0, ty as f64);
            assert!(s.set_node_presentation_words(root, PRES_FLAG_TRANSFORM, 0, &root_pres));
            // Nested transformed leaf on child 0
            let leaf_pres = pack_t(leaf_tx as f64, 0.0);
            assert!(s.set_node_presentation_words(children[0], PRES_FLAG_TRANSFORM | PRES_FLAG_HIT_POINTER, 0, &leaf_pres));
            for &c in &children[1..] {
                assert!(s.set_node_presentation_words(c, PRES_FLAG_HIT_POINTER, 0, &[]));
            }
            s.tick_frame(root, 200.0, 200.0, true);
            (s, root, children)
        };

        let pack_t2 = |tx: f64, ty: f64| -> [u32; 14] {
            let vals = [tx, ty, 1.0, 1.0, 0.0, 0.5, 0.5];
            let mut out = [0u32; 14];
            for (i, v) in vals.into_iter().enumerate() {
                let b = v.to_bits();
                out[i * 2] = b as u32;
                out[i * 2 + 1] = (b >> 32) as u32;
            }
            out
        };
        let set_ty = |s: &mut SoASceneCore, h: u32, ty: f32| {
            let words = pack_t2(0.0, ty as f64);
            assert!(s.set_node_presentation_words(h, PRES_FLAG_TRANSFORM, 0, &words));
        };
        let set_tx = |s: &mut SoASceneCore, h: u32, tx: f32| {
            let words = pack_t2(tx as f64, 0.0);
            assert!(s.set_node_presentation_words(h, PRES_FLAG_TRANSFORM | PRES_FLAG_HIT_POINTER, 0, &words));
        };

        // Frame 0: cold emit
        let (mut inc, root, kids) = build_scene(0.0, 0.0, 0xff33_66ff, 8.0, false);
        let d0 = inc.emit_draw_tables(root);
        assert_eq!(d0.quad_count, 8);
        assert_eq!(d0.anchor_count, 3); // 0=identity, 1=root, 2=kids[0]

        // Frame 1: container translate 0 -> 10 (O(1) anchor-only patch!)
        set_ty(&mut inc, root, 10.0);
        let d1 = inc.emit_draw_tables(root);
        assert_eq!(d1.order_dirty_end, 0);
        assert_eq!(d1.instances_dirty_end, 0);
        assert_eq!(d1.rects_dirty_end, 0);
        assert!(d1.anchors_dirty_end > d1.anchors_dirty_start);
        assert!(d1.content_dirty && d1.has_damage);

        // Frame 2: back-to-back container translate 10 -> 25 without reading spatial
        set_ty(&mut inc, root, 25.0);
        let d2 = inc.emit_draw_tables(root);
        assert_eq!(d2.order_dirty_end, 0);
        assert_eq!(d2.instances_dirty_end, 0);
        assert_eq!(d2.rects_dirty_end, 0);
        assert!(d2.content_dirty && d2.has_damage);

        // Spatial queries auto-flush deferred transforms and match cold scene bit-for-bit!
        let (mut cold2, croot2, ckids2) = build_scene(25.0, 0.0, 0xff33_66ff, 8.0, false);
        cold2.emit_draw_tables(croot2);
        for i in 0..8 {
            let mut sp_inc = [0.0f64; SPATIAL_OUT_WORDS];
            let mut sp_cold = [0.0f64; SPATIAL_OUT_WORDS];
            assert!(inc.query_node_spatial(kids[i], &mut sp_inc));
            assert!(cold2.query_node_spatial(ckids2[i], &mut sp_cold));
            assert_eq!(sp_inc, sp_cold, "spatial mismatch on child {i} after deferred flush");
        }
        let mut hit_inc = [0u32; 4];
        let mut hit_cold = [0u32; 4];
        // Child 2 sits at y = 16..24 local -> 41..49 world at ty=25
        assert_eq!(inc.hit_test(4.0, 44.0, HIT_FILTER_POINTER, &mut hit_inc), 1);
        assert_eq!(cold2.hit_test(4.0, 44.0, HIT_FILTER_POINTER, &mut hit_cold), 1);
        assert_eq!(hit_inc[0], kids[2]);
        assert_eq!(hit_cold[0], ckids2[2]);

        // Frame 3: move nested leaf kids[0] AFTER container moved -> uses updated parent_matrix (ty=25)!
        set_tx(&mut inc, kids[0], 6.0);
        let d3 = inc.emit_draw_tables(root);
        assert_eq!(d3.order_dirty_end, 0);
        assert_eq!(d3.rects_dirty_end, 0);
        let (mut cold3, croot3, ckids3) = build_scene(25.0, 6.0, 0xff33_66ff, 8.0, false);
        cold3.emit_draw_tables(croot3);
        let mut sp_inc = [0.0f64; SPATIAL_OUT_WORDS];
        let mut sp_cold = [0.0f64; SPATIAL_OUT_WORDS];
        assert!(inc.query_node_spatial(kids[0], &mut sp_inc));
        assert!(cold3.query_node_spatial(ckids3[0], &mut sp_cold));
        assert_eq!(sp_inc, sp_cold);

        // Frame 4 (deferred container ty=25->40) -> Frame 5 (recolor kids[2] at y=40+16=56)
        set_ty(&mut inc, root, 40.0);
        inc.emit_draw_tables(root);
        {
            let ch = &mut inc.chunks[handle_chunk(kids[2])];
            ch.set_paint_u32(handle_slot(kids[2]), HP_FILL_COLOR, 0xffff_0000);
        }
        inc.mark_dirty(kids[2], SOA_DIRTY_PAINT);
        let d5 = inc.emit_draw_tables(root);
        assert!(d5.has_damage);
        assert!((d5.damage_y - 56.0).abs() < 1e-4, "expected damage at translated y=56, got {}", d5.damage_y);

        // Frame 6 (deferred ty=40->55) -> Frame 7 (resize kids[3] width 8->24) -> Frame 8 (ty=55->70)
        set_ty(&mut inc, root, 55.0);
        inc.emit_draw_tables(root);
        {
            let ch = &mut inc.chunks[handle_chunk(kids[3])];
            ch.set_layout_f32(handle_slot(kids[3]), HL_WIDTH, 24.0);
        }
        inc.mark_dirty(kids[3], SOA_DIRTY_LAYOUT);
        inc.tick_frame(root, 200.0, 200.0, false);
        let d7 = inc.emit_draw_tables(root);
        assert_eq!(d7.order_dirty_end, 0);
        assert!(d7.rects_dirty_end > d7.rects_dirty_start);
        set_ty(&mut inc, root, 70.0);
        let d8 = inc.emit_draw_tables(root);
        assert!(d8.has_damage && d8.damage_w >= 24.0, "container envelope must cover resized child width >= 24, got {}", d8.damage_w);

        // Frame 9 (deferred ty=70->85) -> Frame 10 (topology add child -> full walk)
        set_ty(&mut inc, root, 85.0);
        inc.emit_draw_tables(root);
        let extra = inc.alloc_node(SOA_KIND_RECT);
        {
            let ch = &mut inc.chunks[handle_chunk(extra)];
            let sl = handle_slot(extra);
            ch.set_layout_f32(sl, HL_WIDTH, 8.0);
            ch.set_layout_f32(sl, HL_HEIGHT, 8.0);
            ch.set_paint_u32(sl, HP_FILL_COLOR, 0xff00_cc88);
            ch.set_paint_u32(sl, HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
        }
        inc.append_child(root, extra);
        inc.tick_frame(root, 200.0, 200.0, false);
        let d10 = inc.emit_draw_tables(root);
        assert_eq!(d10.quad_count, 9);
        assert!(d10.has_damage);
    }

    #[test]
    fn r3_compute_node_spatial_matches_emit_draw_and_tracks_flags() {
        let mut s = SoASceneCore::new();
        let root = s.alloc_node(SOA_KIND_COL);
        let scroll = s.alloc_node(SOA_KIND_SCROLL);
        let child = s.alloc_node(SOA_KIND_RECT);
        let hidden_box = s.alloc_node(SOA_KIND_RECT);
        let untracked_col = s.alloc_node(SOA_KIND_COL);
        let exiting_box = s.alloc_node(SOA_KIND_RECT);
        s.append_child(root, scroll);
        s.append_child(scroll, child);
        s.append_child(scroll, hidden_box);
        s.append_child(scroll, untracked_col);
        s.append_child(scroll, exiting_box);

        {
            let ch = &mut s.chunks[0];
            ch.set_layout_f32(handle_slot(scroll), HL_WIDTH, 100.0);
            ch.set_layout_f32(handle_slot(scroll), HL_HEIGHT, 60.0);
            for h in [child, hidden_box, untracked_col, exiting_box] {
                ch.set_layout_f32(handle_slot(h), HL_WIDTH, 80.0);
                ch.set_layout_f32(handle_slot(h), HL_HEIGHT, 40.0);
            }
            ch.set_paint_u32(handle_slot(child), HP_FILL_COLOR, 0xff22_88ff);
            ch.set_paint_u32(handle_slot(child), HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
            ch.set_paint_u32(handle_slot(hidden_box), HP_FILL_COLOR, 0xffff_2288);
            ch.set_paint_u32(handle_slot(hidden_box), HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
            ch.set_paint_u32(handle_slot(exiting_box), HP_FILL_COLOR, 0xff22_ff88);
            ch.set_paint_u32(handle_slot(exiting_box), HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
            let ex_base = handle_slot(exiting_box) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS;
            let ex_kf = ch.topo()[ex_base];
            ch.topo_mut()[ex_base] = ex_kf | SOA_FLAG_EXITING;
        }
        assert!(s.set_node_presentation_words(
            scroll,
            PRES_FLAG_SCROLL | PRES_FLAG_CLIP,
            0,
            &[0.0f32.to_bits(), 10.0f32.to_bits()],
        ));
        let pack_t = |tx: f64, ty: f64, sx: f64, sy: f64| -> [u32; 14] {
            let vals = [tx, ty, sx, sy, 0.0, 0.5, 0.5];
            let mut out = [0u32; 14];
            for (i, v) in vals.into_iter().enumerate() {
                let b = v.to_bits();
                out[i * 2] = b as u32;
                out[i * 2 + 1] = (b >> 32) as u32;
            }
            out
        };
        assert!(s.set_node_presentation_words(
            child,
            PRES_FLAG_TRANSFORM | PRES_FLAG_SPATIAL_TRACK | PRES_FLAG_BOX_NONE,
            0,
            &pack_t(5.0 + 1e-9, 3.0, 1.0, 1.0),
        ));
        assert!(s.set_node_presentation_words(hidden_box, PRES_FLAG_HIDDEN | PRES_FLAG_SPATIAL_TRACK, 0, &[]));
        assert!(s.set_node_presentation_words(exiting_box, PRES_FLAG_SPATIAL_TRACK, 0, &[]));

        s.tick_frame(root, 200.0, 200.0, false);

        // Frame 0 (before emit_draw_tables): compute_node_spatial resolves exact f64 scrolled + transformed child.
        let mut pre_sp = [0.0f64; SPATIAL_OUT_WORDS];
        assert!(s.compute_node_spatial(child, 0.0, 0.0, &mut pre_sp));
        assert_eq!(pre_sp[4], 5.0 + 1e-9);
        assert_eq!(pre_sp[5], -7.0);
        assert_eq!((pre_sp[8], pre_sp[9], pre_sp[10], pre_sp[11]), (5.0 + 1e-9, 0.0, 80.0, 33.0));
        let pre_flags = pre_sp[12] as u32;
        assert_eq!(
            pre_flags,
            SPATIAL_FLAG_INVERTIBLE | SPATIAL_FLAG_HAS_VISIBLE | SPATIAL_FLAG_PURE_TRANSLATE | SPATIAL_FLAG_SELF_BOX_NONE
        );

        // Post emit_draw_tables: O(1) SpatialHitIndex query matches compute_node_spatial bit-for-bit.
        s.emit_draw_tables(root);
        let mut post_sp = [0.0f64; SPATIAL_OUT_WORDS];
        assert!(s.query_node_spatial(child, &mut post_sp));
        assert_eq!(post_sp, pre_sp);

        // Hidden node carries SPATIAL_FLAG_HIDDEN | SPATIAL_FLAG_HIT_BLOCKED and empty vis_aabb.
        let mut hid_sp = [0.0f64; SPATIAL_OUT_WORDS];
        assert!(s.query_node_spatial(hidden_box, &mut hid_sp));
        let hid_flags = hid_sp[12] as u32;
        assert_ne!(hid_flags & SPATIAL_FLAG_HIDDEN, 0);
        assert_ne!(hid_flags & SPATIAL_FLAG_HIT_BLOCKED, 0);
        assert_eq!(hid_flags & SPATIAL_FLAG_HAS_VISIBLE, 0);

        // Exiting node carries SPATIAL_FLAG_HIDDEN | SPATIAL_FLAG_HIT_BLOCKED while still painting.
        let mut ex_sp = [0.0f64; SPATIAL_OUT_WORDS];
        assert!(s.query_node_spatial(exiting_box, &mut ex_sp));
        let ex_flags = ex_sp[12] as u32;
        assert_ne!(ex_flags & SPATIAL_FLAG_HIDDEN, 0);
        assert_ne!(ex_flags & SPATIAL_FLAG_HIT_BLOCKED, 0);

        // Untracked pure layout container resolves cleanly via mounted fallback inside query_node_spatial.
        let mut col_sp = [0.0f64; SPATIAL_OUT_WORDS];
        assert!(s.query_node_spatial(untracked_col, &mut col_sp));
        assert_eq!((col_sp[4], col_sp[5], col_sp[6], col_sp[7]), (0.0, 70.0, 80.0, 40.0));
        assert_eq!((col_sp[12] as u32) & SPATIAL_FLAG_HAS_VISIBLE, 0); // clipped below scroll height 60
        assert_ne!((col_sp[12] as u32) & SPATIAL_FLAG_INVERTIBLE, 0);

        // Pure-Rust LCA query_relative_matrix works even under a singular (scale = 0) common ancestor!
        assert!(s.set_node_presentation_words(root, PRES_FLAG_TRANSFORM, 0, &pack_t(0.0, 0.0, 0.0, 0.0)));
        s.emit_draw_tables(root);
        let mut rel = [0.0f64; 6];
        assert!(s.query_relative_matrix(child, hidden_box, &mut rel));
        assert_eq!(rel[4], 5.0 + 1e-9);
        assert_eq!(rel[5], -37.0);
    }

    #[test]
    fn pure_glyph_box_resize_emits_zero_damage_unless_ink_is_clipped() {
        let mut s = SoASceneCore::new();
        let root = s.alloc_node(SOA_KIND_COL);
        let text = s.alloc_node(SOA_KIND_TEXT);
        s.append_child(root, text);

        let ch = &mut s.chunks[handle_chunk(text)];
        ch.set_layout_f32(handle_slot(text), HL_WIDTH, 200.0);
        ch.set_layout_f32(handle_slot(text), HL_HEIGHT, 20.0);
        // Attach 1 glyph occupying ink [0..80, 0..16] strictly inside [0..200, 0..20].
        let glyph = [0u32, 0, 80.0f32.to_bits(), 16.0f32.to_bits(), 0, 0, 0, 0, 0, 0, u32::MAX, 5];
        assert!(s.set_node_glyphs(text, 1, 0.0, 0.0, 80.0, 16.0, &[(1, 1)], &glyph));

        s.tick_frame(root, 300.0, 100.0, false);
        let d0 = s.emit_draw_tables(root);
        assert!(d0.full_damage);

        // Resize width 200 -> 210 while glyph ink [0..80] remains unclipped in both frames -> zero damage!
        s.chunks[handle_chunk(text)].set_layout_f32(handle_slot(text), HL_WIDTH, 210.0);
        s.mark_dirty(text, SOA_DIRTY_LAYOUT);
        s.tick_frame(root, 300.0, 100.0, false);
        let d1 = s.emit_draw_tables(root);
        assert!(!d1.full_damage);
        assert!(!d1.has_damage, "unclipped pure-glyph width resize must emit zero damage");

        // Shrink width 210 -> 50 (clipping ink [0..80]) -> MUST emit damage!
        s.chunks[handle_chunk(text)].set_layout_f32(handle_slot(text), HL_WIDTH, 50.0);
        s.mark_dirty(text, SOA_DIRTY_LAYOUT);
        s.tick_frame(root, 300.0, 100.0, false);
        let d2 = s.emit_draw_tables(root);
        assert!(d2.has_damage, "clipping pure-glyph width shrink must emit damage");
    }
}
