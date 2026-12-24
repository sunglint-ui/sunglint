use sunglint_scene_core::*;

fn dirty(scene: &SoASceneCore, h: u32) -> u32 {
    scene.chunks[handle_chunk(h)].topo()[handle_slot(h) * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK]
}

#[test]
fn layout_acknowledges_only_placed_nodes_of_a_successful_tick() {
    let mut s = SoASceneCore::new();
    let a = s.alloc_node(SOA_KIND_COL);
    let b = s.alloc_node(SOA_KIND_COL);
    let wait = s.alloc_node(SOA_KIND_TEXT);
    let rect = s.alloc_node(SOA_KIND_RECT);
    s.append_child(a, wait);
    s.append_child(b, rect);
    let before = [a, b, wait, rect].map(|h| dirty(&s, h));
    assert_eq!(s.tick_frame(a, 100., 20., false).need_text_measures, 1);
    assert_eq!([a, b, wait, rect].map(|h| dirty(&s, h)), before);
    assert_eq!(s.tick_frame(b, 100., 20., false).laid_out_nodes, 2);
    assert_eq!([dirty(&s, a), dirty(&s, wait)], [before[0], before[2]]);
    assert_eq!(s.tick_frame(a, 100., 20., false).need_text_measures, 1);
    s.set_island_metrics(wait, 30., f32::NAN, f32::NAN, 0., 10.);
    assert_eq!(s.tick_frame(a, 100., 20., false).need_text_measures, 0);
    for h in [a, b, wait, rect] {
        assert_eq!(dirty(&s, h), SOA_DIRTY_PAINT);
    }
    assert!(s.append_child(a, rect));
    assert!(s.tick_frame(a, 100., 20., false).laid_out_nodes > 0);
    assert_eq!(s.tick_frame(b, 100., 20., false).laid_out_nodes, 1);
    assert_eq!(s.tick_frame(b, 100., 20., false).laid_out_nodes, 0);
}

#[test]
fn sparse_owners_survive_compaction_and_leave_no_membership_on_recycling() {
    let mut s = SoASceneCore::new();
    let mut ids: Vec<_> = (0..769).map(|_| s.alloc_node(SOA_KIND_RECT)).collect();
    for (i, &h) in ids.iter().enumerate() {
        s.set_grid_cell_span(h, i as u16 + 2, 1);
        s.set_node_presentation_words(h, PRES_FLAG_HIT_POINTER, i as i32, &[]);
        if i % 3 == 0 {
            s.set_node_glyphs(h, 1, 0., 0., 8., 4., &[(i as u32, 1)], &[0; 12]);
        }
    }
    // A permutation scatters removals across four chunks, including slot 0.
    for i in (0..ids.len()).map(|i| i * 257 % 769) {
        let h = ids[i];
        assert_eq!(s.grid_cell_spans.get(&h), Some(&(i as u16 + 2, 1)));
        assert_eq!(s.node_presentations.get(&h).unwrap().z_index, i as i32);
        assert_eq!(
            s.node_glyphs.get(&h).map(|g| g.runs[0].0),
            (i % 3 == 0).then_some(i as u32)
        );
        assert!(s.free_node(h));
        let next = s.alloc_node(SOA_KIND_RECT);
        assert_eq!(h >> 8, next >> 8);
        for candidate in [h, next] {
            assert!(!s.grid_cell_spans.contains_key(&candidate));
            assert!(!s.node_presentations.contains_key(&candidate));
            assert!(!s.node_glyphs.contains_key(&candidate));
        }
        assert!(!s.set_grid_cell_span(h, 2, 2));
        ids[i] = next;
    }
    for &h in &ids[1..] {
        assert!(s.append_child(ids[0], h));
    }
    assert!(s.clear_children(ids[0]));
    assert!(
        ids.iter()
            .all(|&h| s.parent_of(h) == NULL_HANDLE && s.children_of(h).is_empty())
    );
}

#[test]
fn retirement_is_observable_before_the_next_draw_and_does_not_hide_live_hits() {
    let mut scene = SoASceneCore::new();
    let root = scene.alloc_node(SOA_KIND_LAYERS);
    let mut boxes = Vec::new();
    for _ in 0..19 {
        let h = scene.alloc_node(SOA_KIND_RECT);
        let chunk = &mut scene.chunks[handle_chunk(h)];
        chunk.set_layout_f32(handle_slot(h), HL_WIDTH, 100.);
        chunk.set_layout_f32(handle_slot(h), HL_HEIGHT, 24.);
        chunk.set_paint_u32(handle_slot(h), HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
        chunk.set_paint_u32(handle_slot(h), HP_FILL_COLOR, u32::MAX);
        scene.set_node_presentation_words(h, PRES_FLAG_HIT_DRAG_REGION, 0, &[]);
        scene.append_child(root, h);
        boxes.push(h);
    }
    scene.tick_frame(root, 100., 24., false);
    scene.emit_draw_tables(root);
    let mut top = [0];
    let mut drags = [0.; 4 * 19];
    while let Some(h) = boxes.pop() {
        assert_eq!(scene.hit_test(1., 1., HIT_FILTER_ANY, &mut top), 1);
        assert_eq!(top[0], h);
        assert!(scene.free_node(h));
        let new = scene.alloc_node(SOA_KIND_RECT);
        assert_eq!(scene.query_drag_regions(&mut drags), boxes.len());
        for gone in [h, new, NULL_HANDLE] {
            assert!(!scene.query_node_spatial(gone, &mut [0.; SPATIAL_OUT_WORDS]));
            assert!(!scene.locate_node_point(gone, 1., 1., &mut [0.; LOCATE_OUT_WORDS]));
            assert!(!scene.query_node_world_bounds(gone, &mut [0.; WORLD_BOUNDS_OUT_WORDS]));
        }
    }
    assert_eq!(scene.hit_test(1., 1., 0, &mut top), 0);
}

#[test]
fn internal_paint_history_cannot_resurrect_after_a_full_generation_cycle() {
    let mut s = SoASceneCore::new();
    let h = s.alloc_node(SOA_KIND_RECT);
    s.chunks[0].set_paint_u32(0, HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
    s.chunks[0].set_paint_u32(0, HP_FILL_COLOR, u32::MAX);
    s.chunks[0].set_layout_f32(0, HL_WIDTH, 40.);
    s.tick_frame(h, 40., 20., false);
    s.emit_draw_tables(h);
    let mut bounds = [0.; WORLD_BOUNDS_OUT_WORDS];
    assert!(s.query_node_world_bounds(h, &mut bounds));
    let mut fresh = h;
    for _ in 0..255 {
        assert!(s.free_node(fresh));
        fresh = s.alloc_node(SOA_KIND_RECT);
    }
    assert_eq!(fresh, h);
    assert!(!s.query_node_world_bounds(fresh, &mut bounds));
}
#[test]
fn rejection_preserves_both_lists() {
    let mut s = SoASceneCore::new();
    let [root, child, dest, anchor] = [(); 4].map(|_| s.alloc_node(SOA_KIND_COL));
    s.append_child(root, child);
    s.append_child(child, dest);
    s.append_child(dest, anchor);
    assert!(!s.insert_before(dest, child, anchor));
    assert_eq!(s.children_of(root), [child]);
    assert_eq!(s.children_of(dest), [anchor]);
}

#[test]
fn sticky_updates_match_a_fresh_draw_and_index_across_clipping_and_reentry() {
    let mut s = SoASceneCore::new();
    let root = s.alloc_node(SOA_KIND_SCROLL);
    s.set_node_presentation_words(root, PRES_FLAG_CLIP | PRES_FLAG_SCROLL, 0, &[0, 50.0f32.to_bits()]);
    let rows: Vec<_> = (0..32)
        .map(|_| {
            let h = s.alloc_node(SOA_KIND_RECT);
            let chunk = &mut s.chunks[handle_chunk(h)];
            chunk.set_layout_f32(handle_slot(h), HL_WIDTH, 100.);
            chunk.set_layout_f32(handle_slot(h), HL_HEIGHT, 10.);
            chunk.set_paint_u32(handle_slot(h), HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
            chunk.set_paint_u32(handle_slot(h), HP_FILL_COLOR, u32::MAX);
            s.append_child(root, h);
            h
        })
        .collect();
    let handles = [rows[2], rows[20]];
    for (h, flag) in handles.into_iter().zip([PRES_FLAG_STICKY_TOP, PRES_FLAG_STICKY_BOTTOM]) {
        s.set_node_presentation_words(h, flag | PRES_FLAG_HIT_POINTER | PRES_FLAG_SPATIAL_TRACK, 0, &[0]);
    }
    s.tick_frame(root, 100., 100., true);
    let snapshot = |scene: &mut SoASceneCore| {
        let summary = scene.emit_draw_tables(root);
        let spatial = handles.map(|h| {
            let mut words = [0.; SPATIAL_OUT_WORDS];
            assert!(scene.query_node_spatial(h, &mut words));
            words
        });
        let hits: Vec<_> = (0..=100)
            .map(|y| {
                let mut out = [0; 4];
                scene.hit_test(2., y as f32, HIT_FILTER_POINTER, &mut out);
                out
            })
            .collect();
        (summary.quad_count, spatial, hits)
    };
    let initial = snapshot(&mut s);
    assert_eq!([initial.2[0][0], initial.2[99][0]], handles);
    for inset in [1., 8., 42.125, 48., 0., -3., 100., 2., -80., 4.] {
        for h in handles {
            assert!(s.set_sticky_offset(h, inset));
        }
        let patched = snapshot(&mut s);
        s.draw = Default::default();
        assert_eq!(patched, snapshot(&mut s), "inset {inset}");
    }
}

#[test]
fn a_moved_overlay_sticky_node_is_covered_by_overlay_damage() {
    let sized = |s: &mut SoASceneCore, kind: u32, w: f32, h: f32, fill: bool| {
        let node = s.alloc_node(kind);
        let chunk = &mut s.chunks[handle_chunk(node)];
        chunk.set_layout_f32(handle_slot(node), HL_WIDTH, w);
        chunk.set_layout_f32(handle_slot(node), HL_HEIGHT, h);
        if fill {
            chunk.set_paint_u32(handle_slot(node), HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL);
            chunk.set_paint_u32(handle_slot(node), HP_FILL_COLOR, u32::MAX);
        }
        node
    };
    // `recolor` changes another overlay node in the same frame, far from the sticky one.
    for recolor in [false, true] {
        let mut s = SoASceneCore::new();
        let root = sized(&mut s, SOA_KIND_LAYERS, 100., 200., false);
        let panel = sized(&mut s, SOA_KIND_SCROLL, 100., 200., false);
        s.set_node_presentation_words(panel, PRES_FLAG_CLIP | PRES_FLAG_SCROLL, 0, &[0, 50f32.to_bits()]);
        let overlay = sized(&mut s, SOA_KIND_LAYERS, 100., 200., false);
        s.append_child(overlay, panel);
        let rows: Vec<_> = (0..32).map(|_| sized(&mut s, SOA_KIND_RECT, 100., 10., true)).collect();
        for &row in &rows {
            s.append_child(panel, row);
        }
        let (sticky, other) = (rows[2], rows[23]);
        s.set_node_presentation_words(sticky, PRES_FLAG_STICKY_TOP, 0, &[0]);
        s.tick_frame(overlay, 100., 200., true);
        s.tick_frame(root, 100., 200., true);
        let mut layer = [0u32; OVERLAY_LAYER_WORDS];
        layer[2] = overlay;
        [layer[5], layer[6], layer[10], layer[11]] = [100f32, 200., 100., 200.].map(f32::to_bits);
        assert!(s.set_overlay_roots_words(1, &layer));
        assert!(s.emit_draw_tables(root).has_overlay);

        let world_y = |s: &mut SoASceneCore, h: u32| {
            let mut b = [0.; WORLD_BOUNDS_OUT_WORDS];
            assert!(s.query_node_world_bounds(h, &mut b));
            b[1]
        };
        let before = world_y(&mut s, sticky);
        assert!(s.set_sticky_offset(sticky, 40.));
        if recolor {
            s.chunks[handle_chunk(other)].set_paint_u32(handle_slot(other), HP_FILL_COLOR, 0xff00_00ff);
            s.mark_dirty(other, SOA_DIRTY_PAINT);
        }
        let summary = s.emit_draw_tables(root);
        let after = world_y(&mut s, sticky);
        assert_eq!((before, after), (0., 40.));
        assert!(summary.overlay_dirty && !summary.full_damage);

        let mut out = [0.; 128];
        let count = s.query_damage_rects(32 | 0x8000_0000, &mut out);
        for y in [before, after] {
            let covered = out[..count * 4].chunks_exact(4).any(|r| r[0] <= 0. && r[2] >= 100. && r[1] <= y && r[1] + r[3] >= y + 10.);
            assert!(covered, "recolor {recolor}: y {y} missing from {:?}", &out[..count * 4]);
        }
    }
}
