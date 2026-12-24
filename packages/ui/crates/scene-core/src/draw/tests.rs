//! End-to-end emitter tests: retained frames must equal fresh walks.

use crate::abi::*;
use crate::store::SoASceneCore;

#[test]
fn retained_glyph_intervals_match_a_fresh_walk_through_shifts_and_growth() {
    let mut scene = SoASceneCore::new();
    let root = scene.alloc_node(SOA_KIND_COL);
    let nodes = [0; 4].map(|_| {
        let h = scene.alloc_node(SOA_KIND_RECT);
        let chunk = &mut scene.chunks[handle_chunk(h)];
        chunk.set_layout_f32(handle_slot(h), HL_WIDTH, 100.);
        chunk.set_layout_f32(handle_slot(h), HL_HEIGHT, 10.);
        assert!(scene.append_child(root, h));
        h
    });
    let snapshot = |s: &mut SoASceneCore| {
        s.draw.mark_full_walk();
        let d = s.emit_draw_tables(root);
        let n = d.quad_count as usize;
        let order = &s.draw.order.backing.words()[..n];
        let instances = s.draw.instances.backing.words();
        let rects = s.draw.rects.backing.words();
        // Resolve each draw ordinal through `order[d] -> instances[inst_slot] -> rects[rect_slot]`
        // to prove exact GPU output equivalence regardless of stable slot placement.
        let mut resolved_quads = Vec::with_capacity(n * 24);
        for &inst_slot in order {
            let ib = inst_slot as usize * 12;
            let mut inst = [0u32; 12];
            inst.copy_from_slice(&instances[ib..ib + 12]);
            let rb = inst[10] as usize * 12;
            inst[10] = 0; // normalize slot indirection; compare actual resolved rect words below
            resolved_quads.extend_from_slice(&inst);
            resolved_quads.extend_from_slice(&rects[rb..rb + 12]);
        }
        let batches = s.draw.batches.backing.words()[..d.batch_count as usize * 12].to_vec();
        (resolved_quads, batches)
    };
    for step in 0..256 {
        let i = step % nodes.len();
        if step % 11 == 7 {
            assert!(scene.remove_child(root, nodes[i]));
            assert!(scene.append_child(root, nodes[i]));
        }
        let n = [1, 2, 1, 0, 5, 17, 3, 2, 4][(step / 4 + i) % 9];
        let mut words = vec![0u32; n * 12];
        for (j, g) in words.chunks_exact_mut(12).enumerate() {
            g[0] = (j as f32).to_bits();
            g[2] = 1.0f32.to_bits();
            g[3] = 6.0f32.to_bits();
            g[9] = (step / 8 * 4 + i) as u32;
            g[10] = u32::MAX;
            g[11] = 5;
        }
        let runs = [(i as u32 % 2 + 1, n as u32)];
        assert!(scene.set_node_glyphs(nodes[i], n as u32, 0., 0., n as f32, 6., &runs, &words));
        scene.tick_frame(root, 100., 100., false);
        let observed = snapshot(&mut scene);
        assert!(!observed.0.is_empty());
        let retained = std::mem::take(&mut scene.draw);
        assert_eq!(observed, snapshot(&mut scene), "step {step}");
        scene.draw = retained;
        assert_eq!(observed, snapshot(&mut scene), "unchanged step {step}");
    }
}

#[test]
fn scrolling_row_shift_retains_surviving_rects_and_instances() {
    let mut scene = SoASceneCore::new();
    let root = scene.alloc_node(SOA_KIND_COL);
    let make_row = |s: &mut SoASceneCore, id: usize| {
        let h = s.alloc_node(SOA_KIND_RECT);
        let chunk = &mut s.chunks[handle_chunk(h)];
        chunk.set_layout_f32(handle_slot(h), HL_WIDTH, 200.);
        chunk.set_layout_f32(handle_slot(h), HL_HEIGHT, 40.);
        chunk.set_geo_f32(handle_slot(h), HG_BOUNDS_X, 0.);
        chunk.set_geo_f32(handle_slot(h), HG_BOUNDS_Y, (id * 40) as f32);
        chunk.set_geo_f32(handle_slot(h), HG_BOUNDS_W, 200.);
        chunk.set_geo_f32(handle_slot(h), HG_BOUNDS_H, 40.);
        chunk.set_paint_u32(handle_slot(h), HP_FILL_COLOR, 0xFFFF_FFFF);
        chunk.set_paint_u32(handle_slot(h), HP_PAINT_FLAGS, SOA_PAINT_HAS_FILL | SOA_PAINT_IS_TEXT);
        let glyphs = 20usize;
        let mut words = vec![0u32; glyphs * 12];
        for (j, g) in words.chunks_exact_mut(12).enumerate() {
            g[0] = (j as f32 * 6.0).to_bits();
            g[2] = 5.0f32.to_bits();
            g[3] = 12.0f32.to_bits();
            g[9] = id as u32;
            g[10] = u32::MAX;
            g[11] = 5;
        }
        assert!(s.set_node_glyphs(h, glyphs as u32, 0., 0., 120., 12., &[(1, glyphs as u32)], &words));
        assert!(s.append_child(root, h));
        h
    };
    let mut rows = std::collections::VecDeque::new();
    for id in 0..24 {
        rows.push_back(make_row(&mut scene, id));
    }
    // Set explicit bounds + scrolling clip on root (like a LazyList ScrollView).
    let rc = &mut scene.chunks[handle_chunk(root)];
    rc.set_geo_f32(handle_slot(root), HG_BOUNDS_W, 200.);
    rc.set_geo_f32(handle_slot(root), HG_BOUNDS_H, 960.);
    rc.set_geo_f32(handle_slot(root), HG_CONTENT_H, 4000.);
    assert!(scene.set_node_presentation_words(
        root,
        PRES_FLAG_CLIP | PRES_FLAG_SCROLL,
        0,
        &[0.0f32.to_bits(), 0.0f32.to_bits()],
    ));
    let _ = scene.emit_draw_tables(root);

    // Steady-state scroll: unmount head row, mount tail row, advance scroll_y by 40px for 60 frames.
    for step in 0..60 {
        let old = rows.pop_front().unwrap();
        assert!(scene.remove_child(root, old));
        assert!(scene.free_node(old));
        let next_id = 24 + step;
        rows.push_back(make_row(&mut scene, next_id));
        let scroll_y = ((step + 1) * 40) as f32;
        assert!(scene.set_node_presentation_words(
            root,
            PRES_FLAG_CLIP | PRES_FLAG_SCROLL,
            0,
            &[0.0f32.to_bits(), scroll_y.to_bits()],
        ));
        let d = scene.emit_draw_tables(root);
        // Only the 1 newly mounted row (1 rect, 21 instances) should be dirty — NOT all 24 rows (504 instances)!
        assert_eq!(d.quad_count, 24 * 21, "step {step}");
        if step >= 2 {
            let rect_dirty = d.rects_dirty_end.saturating_sub(d.rects_dirty_start);
            let inst_dirty = d.instances_dirty_end.saturating_sub(d.instances_dirty_start);
            assert!(rect_dirty <= 1, "step {step}: expected <= 1 dirty rect, got {rect_dirty}");
            assert!(inst_dirty <= 32, "step {step}: expected <= 32 dirty instances, got {inst_dirty}");
            assert_eq!(d.rect_count, 24, "step {step}: semantic painted rect count");
            assert!(d.rect_slot_count <= 25, "step {step}: rect high-water leaked to {}", d.rect_slot_count);
            assert!(d.instance_count <= 25 * 32, "step {step}: instance high-water leaked to {}", d.instance_count);
        }
    }
}
