use super::*;

#[test]
fn scan_visits_exactly_the_dirty_or_divergent_segments() {
    // All old/new binary words of length five and both input-validity states.
    // Prefix popcounts provide an oracle independent of scan's checkpoints.
    for old in 0u32..32 {
        for new in 0u32..32 {
            for reusable in [true, false] {
                let prefix = |word: u32, i: u32| (word & ((1u32 << i) - 1u32)).count_ones() as f64;
                let mut plan = StackPlan::default();
                for i in 0..5 {
                    plan.segments.push(Segment { first: i, extent: prefix(old, i + 1), ..Segment::default() });
                }
                let mut expected = 0;
                for i in (0..5).rev() {
                    let changed = (old ^ new) & (1 << i) != 0;
                    if changed {
                        plan.invalidate(i as u8);
                    }
                    if !reusable || changed || prefix(old, i) != prefix(new, i) {
                        expected |= 1 << i;
                    }
                }
                let mut visited = 0;
                let sum = plan.scan(0.0, reusable, |s| &mut s.extent, |state, flow, _, _| {
                    visited |= 1 << flow.0;
                    *state += ((new >> flow.0) & 1) as f64;
                });
                assert_eq!(visited, expected, "{old} -> {new}, reuse={reusable}");
                assert_eq!(sum, prefix(new, 5));
                for (i, segment) in plan.segments.iter().enumerate() {
                    assert_eq!(segment.extent, prefix(new, i as u32 + 1));
                }
            }
        }
    }
}

fn set(s: &mut SoASceneCore, h: u32, field: usize, value: f32) {
    s.chunks[handle_chunk(h)].set_layout_f32(handle_slot(h), field, value);
    s.mark_dirty(h, SOA_DIRTY_LAYOUT);
}

fn geo(s: &SoASceneCore, h: u32, field: usize) -> f32 {
    s.chunks[handle_chunk(h)].geo_f32(handle_slot(h), field)
}

fn stack(count: usize) -> (SoASceneCore, u32, Vec<u32>) {
    let mut s = SoASceneCore::new();
    let root = s.alloc_node(SOA_KIND_COL);
    let children = (0..count).map(|_| {
        let h = s.alloc_node(SOA_KIND_RECT);
        s.append_child(root, h);
        set(&mut s, h, HL_WIDTH, 20.0);
        set(&mut s, h, HL_HEIGHT, 1.0);
        h
    }).collect();
    (s, root, children)
}

#[test]
fn rounded_prefixes_keep_order_across_segments_and_slot_reuse() {
    for n in [64, 128, 4097] {
        let (mut s, root, children) = stack(n);
        let big = (1u32 << 24) as f32;
        set(&mut s, children[0], HL_HEIGHT, big);
        s.tick_frame(root, 100., 10., true);
        assert!(!s.stacks.contains_key(&root));
        let last = children[n - 1];
        set(&mut s, last, HL_HEIGHT, 2.);
        s.tick_frame(root, 100., 10., false);
        let p = s.stacks.get(&root).unwrap();
        assert!(p.pending.is_empty() && p.segments.len() <= 256);
        // Every +1 rounds back down in f32. Placement accumulates in f64.
        assert_eq!(geo(&s, root, HG_CONTENT_H), big + 2.);
        assert_eq!(geo(&s, last, HG_BOUNDS_Y), (big as f64 + (n - 2) as f64) as f32);
        s.insert_before(root, last, children[0]);
        assert!(!s.stacks.contains_key(&root));
        assert!(!s.chunks[handle_chunk(root)].layout_memo[handle_slot(root)].wide());
        s.tick_frame(root, 100., 10., false);
        assert_eq!(geo(&s, last, HG_BOUNDS_Y), 0.);
        assert_eq!(geo(&s, children[0], HG_BOUNDS_Y), 2.);
        s.mark_dirty(last, SOA_DIRTY_LAYOUT);
        s.tick_frame(root, 100., 10., false);
        assert!(s.stacks.contains_key(&root));
        assert!(s.free_node(root));
        let replacement = s.alloc_node(SOA_KIND_COL);
        assert_eq!(replacement >> 8, root >> 8);
        assert!(!s.stacks.contains_key(&root) && !s.stacks.contains_key(&replacement));
        assert!(!s.chunks[handle_chunk(replacement)].layout_memo[handle_slot(replacement)].wide());
    }
}

#[test]
fn cached_widths_survive_skipped_queries_and_failed_layout_retries() {
    let (mut s, root, ch) = stack(128);
    s.tick_frame(root, 100., 200., true);
    set(&mut s, ch[2], HL_WIDTH, 64.);
    s.tick_frame(root, 100., 200., false);
    assert_eq!(s.ideal_width(root, Axis::Height), 64.);
    for (i, w) in [(2, 19.), (37, 51.), (127, 42.)] {
        set(&mut s, ch[i], HL_WIDTH, w);
        s.tick_frame(root, 100., 200., false);
    }
    assert_eq!(s.ideal_width(root, Axis::Height), 51.);
    set(&mut s, ch[37], HL_HEIGHT, f32::NAN);
    s.set_island_metrics(ch[37], 51., f32::NAN, f32::NAN, f32::NAN, f32::NAN);
    // A detached measurement may have no matching placement. Discard a
    // provisional plan immediately, even when no frame ever commits it.
    let mut params = [f32::NAN; SUBTREE_PARAMS_WORDS];
    params[ST_MODE] = SUBTREE_MODE_MEASURE as f32;
    params[ST_P0] = 100.;
    let probe = s.layout_subtree(&[], root, &params, &mut [0.; SUBTREE_OUT_WORDS]);
    assert_eq!(probe.need_text_measures, 1);
    assert!(!s.stacks.contains_key(&root));

    for _ in 0..2 {
        assert_eq!(s.tick_frame(root, 100., 200., false).need_text_measures, 1);
        assert!(!s.stacks.contains_key(&root));
    }
    s.set_island_metrics(ch[37], 51., 51., 5., f32::NAN, f32::NAN);
    assert_eq!(s.tick_frame(root, 100., 200., false).need_text_measures, 0);
    assert_eq!(geo(&s, ch[127], HG_BOUNDS_Y), 131.);
    assert_eq!(s.tick_frame(root, 100., 200., false).laid_out_nodes, 0);
}

#[test]
fn flex_bypass_and_flow_changes_preserve_the_full_solve() {
    // In the second scene every frame retires the plan before measurement.
    // An edit in a different segment during flex must survive the return
    // to natural sizing even if the gap and the first prefix agree again.
    let mut scenes = [stack(128), stack(128)];
    for frame in 0..10 {
        for (side, (s, root, ch)) in scenes.iter_mut().enumerate() {
            let first = ch[0];
            let last = ch[127];
            match frame {
                0 => s.chunks[0].set_layout_u32(handle_slot(*root), HL_LAYOUT_FLAGS, LAYOUT_JUSTIFY_END << LAYOUT_JUSTIFY_SHIFT),
                1 => set(s, first, HL_HEIGHT, 2.),
                2 => {
                    set(s, first, HL_HEIGHT, f32::NAN);
                    set(s, first, HL_FLEX_GROW, 1.);
                }
                3 => set(s, last, HL_HEIGHT, 13.),
                4 => set(s, first, HL_HEIGHT, 2.),
                5 | 7 => {
                    let h = ch[15];
                    s.chunks[0].topo_mut()[handle_slot(h) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] ^= SOA_FLAG_POP_LAYOUT;
                    s.mark_dirty(h, SOA_DIRTY_LAYOUT);
                }
                6 => set(s, ch[15], HL_HEIGHT, 7.),
                8 => { s.set_height_factor(ch[16], 0.25); }
                _ => { s.set_height_factor(ch[16], f32::NAN); }
            }
            if side == 1 {
                s.mark_dirty(*root, SOA_DIRTY_LAYOUT);
            }
            s.tick_frame(*root, 100., 200., true);
            if side == 0 && frame > 0 {
                assert_eq!(s.stacks.get(root).unwrap().line.is_none(), matches!(frame, 2 | 3));
            }
        }
        let [(a, root, ch), (b, _, _)] = &scenes;
        assert_eq!(a.events_slice(), b.events_slice(), "frame {frame}");
        for &h in std::iter::once(root).chain(ch) {
            let start = SOA_GEO_WORD_OFFSET + handle_slot(h) * SOA_GEO_STRIDE;
            let range = start..start + SOA_GEO_STRIDE;
            assert_eq!(a.chunks[0].backing.words()[range.clone()], b.chunks[0].backing.words()[range], "frame {frame}, node {h}");
        }
    }
}
