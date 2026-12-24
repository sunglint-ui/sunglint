use sunglint_scene_core::*;

fn set(s: &mut SoASceneCore, h: u32, field: usize, value: f32) {
    s.chunks[handle_chunk(h)].set_layout_f32(handle_slot(h), field, value);
    s.mark_dirty(h, SOA_DIRTY_LAYOUT);
}

fn flags(s: &mut SoASceneCore, h: u32, value: u32) {
    s.chunks[handle_chunk(h)].set_layout_u32(handle_slot(h), HL_LAYOUT_FLAGS, value);
    s.mark_dirty(h, SOA_DIRTY_LAYOUT);
}

fn geometry(s: &SoASceneCore, h: u32) -> [u32; 10] {
    let c = &s.chunks[handle_chunk(h)];
    std::array::from_fn(|i| c.geo_f32(handle_slot(h), i).to_bits())
}

#[test]
fn equal_measurements_do_not_certify_placement_after_a_proposal_change() {
    let mut s = SoASceneCore::new();
    let root = s.alloc_node(SOA_KIND_RECT);
    set(&mut s, root, HL_MAX_W, 100.0);
    set(&mut s, root, HL_HEIGHT, 10.0);
    for height in [5.0, 10.0, 50.0] {
        for width in [200.0, 300.0, 150.0] {
            let tick = s.tick_frame(root, width, height, true);
            let g = geometry(&s, root).map(f32::from_bits);
            assert_eq!([g[HG_NATURAL_H], g[HG_BOUNDS_H], g[HG_PAINT_H]], [10.0, height, height]);
            assert_eq!(tick.changed_bounds, u32::from(width == 200.0));
            assert_eq!(s.tick_frame(root, width, height, true).laid_out_nodes, 0);
        }
    }
}

#[test]
fn both_axes_freeze_the_limited_child_and_redistribute_the_residual() {
    for horizontal in [false, true] {
        let mut s = SoASceneCore::new();
        let (kind, lo, hi, extent) = if horizontal {
            (SOA_KIND_ROW, HL_MIN_W, HL_MAX_W, HG_BOUNDS_W)
        } else {
            (SOA_KIND_COL, HL_MIN_H, HL_MAX_H, HG_BOUNDS_H)
        };
        let root = s.alloc_node(kind);
        let children = [2.0, 1.0, 1.0].map(|weight| {
            // Recurse on the same axis while unprocessed siblings still own the scratch prefix.
            let child = s.alloc_node(kind);
            let leaf = s.alloc_node(SOA_KIND_RECT);
            s.append_child(root, child);
            s.append_child(child, leaf);
            set(&mut s, leaf, HL_WIDTH, 20.0);
            set(&mut s, leaf, HL_HEIGHT, 20.0);
            set(&mut s, child, HL_FLEX_GROW, weight);
            set(&mut s, child, HL_FLEX_SHRINK, weight);
            child
        });
        set(&mut s, children[0], lo, 10.0);
        set(&mut s, children[0], hi, 30.0);
        for size in 1..=120 {
            let size = size as f32;
            let (w, h) = if horizontal { (size, 80.0) } else { (80.0, size) };
            s.tick_frame(root, w, h, true);
            // Equal bases and a 2:1:1 weight ratio on either side of 60.
            let first = (20.0 + (size - 60.0) / 2.0).clamp(10.0, 30.0);
            let rest = ((size - first) / 2.0).max(0.0);
            let actual = children.map(|ch| f32::from_bits(geometry(&s, ch)[extent]));
            assert_eq!(actual, [first, rest, rest], "size={size}, horizontal={horizontal}");
        }
    }
}

fn nested_row() -> (SoASceneCore, [u32; 4]) {
    let mut s = SoASceneCore::new();
    let [outer, fill, inner, last] = [SOA_KIND_ROW, SOA_KIND_RECT, SOA_KIND_ROW, SOA_KIND_RECT].map(|k| s.alloc_node(k));
    s.append_child(outer, fill);
    s.append_child(outer, inner);
    s.append_child(inner, last);
    flags(&mut s, outer, LAYOUT_JUSTIFY_BETWEEN << LAYOUT_JUSTIFY_SHIFT);
    flags(&mut s, inner, LAYOUT_JUSTIFY_END << LAYOUT_JUSTIFY_SHIFT);
    set(&mut s, fill, HL_FLEX_GROW, 1.0);
    set(&mut s, outer, HL_PAD_LEFT, 41.0 / 7.0);
    set(&mut s, outer, HL_GAP_MAIN, 48.0 / 7.0);
    set(&mut s, inner, HL_WIDTH, 456.0 / 7.0);
    set(&mut s, last, HL_MIN_W, 313.0 / 7.0);
    (s, [outer, fill, inner, last])
}

#[test]
fn nested_edge_rounding_is_history_independent_including_event_order() {
    // Each level can lose one ULP to the right edge. Reusing that adjusted
    // width as a new measurement changes end justification on the next move.
    let (mut s, ids) = nested_row();
    let mut previous = [[0u32; 10]; 4];
    for width in [180.28572, 108.28571].into_iter().chain((500..1512).map(|n| n as f32 / 7.0)) {
        let (mut cold, fresh) = nested_row();
        cold.tick_frame(fresh[0], width, 50.0, true);
        let expected = fresh.map(|h| geometry(&cold, h));
        s.tick_frame(ids[0], width, 50.0, true);
        assert_eq!(ids.map(|h| geometry(&s, h)), expected, "width={width}");
        let mut events = Vec::new();
        for (i, g) in expected.iter().enumerate() {
            if g[..4] != previous[i][..4] {
                events.extend([EVENT_BOUNDS_CHANGED, ids[i], g[HG_BOUNDS_W], g[HG_BOUNDS_H]]);
            }
        }
        assert_eq!(s.events_slice(), events, "width={width}");
        previous = expected;
    }
}

#[test]
fn intrinsic_memo_respects_axis_metric_changes_and_unacknowledged_edits() {
    let mut s = SoASceneCore::new();
    let [root, row, text, space] = [SOA_KIND_COL, SOA_KIND_ROW, SOA_KIND_TEXT, SOA_KIND_SPACER].map(|k| s.alloc_node(k));
    s.append_child(root, row);
    s.append_child(row, text);
    s.append_child(row, space);
    set(&mut s, space, HL_GAP_MAIN, 7.0);
    let ideal = |s: &mut SoASceneCore, h, axis| {
        let mut params = [f32::NAN; SUBTREE_PARAMS_WORDS];
        params[ST_MODE] = SUBTREE_MODE_IDEAL_WIDTH as f32;
        params[ST_AXIS] = axis as f32;
        let mut out = [0.0; SUBTREE_OUT_WORDS];
        s.layout_subtree(&[], h, &params, &mut out);
        out[ST_OUT_PRIMARY]
    };
    for i in 1..=64 {
        let width = i as f32;
        s.set_island_metrics(text, width, f32::NAN, f32::NAN, f32::NAN, f32::NAN);
        assert_eq!(ideal(&mut s, root, SUBTREE_AXIS_NONE), width + 7.0);
        assert_eq!(ideal(&mut s, space, SUBTREE_AXIS_WIDTH), 7.0);
        assert_eq!(ideal(&mut s, space, SUBTREE_AXIS_HEIGHT), 0.0);
        s.remove_child(row, space);
        assert_eq!(ideal(&mut s, root, SUBTREE_AXIS_WIDTH), width);
        s.append_child(row, space);
        assert_eq!(ideal(&mut s, root, SUBTREE_AXIS_HEIGHT), width + 7.0);
    }
}

#[test]
fn fractional_grid_and_wrapping_share_exactly_the_live_flow_sequence() {
    let mut s = SoASceneCore::new();
    let grid = s.alloc_node(SOA_KIND_GRID);
    s.set_grid_spec(grid, vec![GridTrack::Fraction(1.0); 2], vec![]);
    let mut live = Vec::new();
    // Each row uses one cell. The excluded item must consume neither a
    // column nor a line position. Cross a chunk boundary in the second row.
    for col in 0..2 {
        let row = s.alloc_node(SOA_KIND_ROW);
        flags(&mut s, row, LAYOUT_FLAG_ROW_WRAP);
        s.append_child(grid, row);
        let mut index = 0;
        for i in 0..150 {
            let ch = s.alloc_node(SOA_KIND_RECT);
            set(&mut s, ch, HL_WIDTH, 10.0);
            set(&mut s, ch, HL_HEIGHT, 6.0);
            s.append_child(row, ch);
            if i % 5 == 0 {
                let offset = handle_slot(ch) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS;
                let kind = &mut s.chunks[handle_chunk(ch)].topo_mut()[offset];
                if i % 2 == 0 {
                    *kind |= SOA_FLAG_POP_LAYOUT;
                } else {
                    *kind &= !SOA_FLAG_IN_FLOW;
                }
            } else {
                live.push((ch, col, index));
                index += 1;
            }
        }
    }
    for count in [1, 7, 3, 120, 11, 2] {
        let width = count as f32 * 10.0;
        let summary = s.tick_frame(grid, 2.0 * width, 0.0, true);
        assert_eq!(summary.need_text_measures, 0);
        for &(ch, col, index) in &live {
            let g = geometry(&s, ch).map(f32::from_bits);
            assert_eq!(g[HG_BOUNDS_X], col as f32 * width + (index % count) as f32 * 10.0);
            assert_eq!(g[HG_BOUNDS_Y], (index / count) as f32 * 6.0);
        }
    }
}

#[test]
fn percentage_height_resolves_on_root_stack_and_stretched_row_children() {
    let mut s = SoASceneCore::new();
    // Synthetic FineTree.root (<Col align="stretch">)
    let root = s.alloc_node(SOA_KIND_COL);
    flags(&mut s, root, LAYOUT_ALIGN_STRETCH);

    // Direct root child: <Row width="100%" height="100%" align="stretch">
    let row = s.alloc_node(SOA_KIND_ROW);
    set(&mut s, row, HL_WIDTH, 100.0);
    set(&mut s, row, HL_HEIGHT, 100.0);
    flags(&mut s, row, LAYOUT_ALIGN_STRETCH | LAYOUT_FLAG_WIDTH_PCT | LAYOUT_FLAG_HEIGHT_PCT);
    s.append_child(root, row);

    // Child 1 of Row: <Col grow={1} height="100%"> containing a zero-intrinsic-height <Scroll height="100%"> (LazyList shape)
    let col = s.alloc_node(SOA_KIND_COL);
    set(&mut s, col, HL_FLEX_GROW, 1.0);
    set(&mut s, col, HL_HEIGHT, 100.0);
    flags(&mut s, col, LAYOUT_ALIGN_STRETCH | LAYOUT_FLAG_HEIGHT_PCT);
    s.append_child(row, col);

    let list = s.alloc_node(SOA_KIND_SCROLL);
    set(&mut s, list, HL_HEIGHT, 100.0);
    flags(&mut s, list, LAYOUT_FLAG_HEIGHT_PCT);
    s.append_child(col, list);

    // Child 2 of Row: <Rect width={100} height="50%" />
    let half = s.alloc_node(SOA_KIND_RECT);
    set(&mut s, half, HL_WIDTH, 100.0);
    set(&mut s, half, HL_HEIGHT, 50.0);
    flags(&mut s, half, LAYOUT_FLAG_HEIGHT_PCT);
    s.append_child(row, half);

    s.tick_frame(root, 800.0, 600.0, true);
    let g_row = geometry(&s, row).map(f32::from_bits);
    let g_col = geometry(&s, col).map(f32::from_bits);
    let g_list = geometry(&s, list).map(f32::from_bits);
    let g_half = geometry(&s, half).map(f32::from_bits);
    assert_eq!(g_row[HG_BOUNDS_H], 600.0);
    assert_eq!(g_col[HG_BOUNDS_H], 600.0);
    assert_eq!(g_list[HG_BOUNDS_H], 600.0);
    assert_eq!(g_half[HG_BOUNDS_H], 300.0);

    // Resizing viewport updates all percentage heights cleanly.
    s.tick_frame(root, 800.0, 400.0, true);
    assert_eq!(geometry(&s, row).map(f32::from_bits)[HG_BOUNDS_H], 400.0);
    assert_eq!(geometry(&s, col).map(f32::from_bits)[HG_BOUNDS_H], 400.0);
    assert_eq!(geometry(&s, list).map(f32::from_bits)[HG_BOUNDS_H], 400.0);
    assert_eq!(geometry(&s, half).map(f32::from_bits)[HG_BOUNDS_H], 200.0);
}

/// Independent CSS Flexbox §9.7 reference oracle for property-testing `distribute()`.
fn reference_flex_solve(
    available: f64,
    items: &[(f32, f32, f32, f32, f32, bool)], // (base, min, max, grow, shrink, flexible)
) -> Vec<f32> {
    let clamp = |v: f32, lo: f32, hi: f32| -> f32 {
        let eff_min = if lo.is_finite() { lo.max(0.0) } else { 0.0 };
        let mut out = v;
        if hi.is_finite() {
            let eff_max = hi.max(eff_min);
            if out > eff_max {
                out = eff_max;
            }
        }
        if out < eff_min {
            out = eff_min;
        }
        out.max(0.0)
    };
    let hyps: Vec<f32> = items.iter().map(|&(b, lo, hi, _, _, _)| clamp(b, lo, hi)).collect();
    let hyp_sum: f64 = hyps.iter().map(|&h| h as f64).sum();
    if available == hyp_sum {
        return hyps;
    }
    let growing = available > hyp_sum;
    let mut frozen = vec![false; items.len()];
    let mut sizes = hyps.clone();
    let mut weights = vec![0.0f64; items.len()];
    for (i, &(base, _, _, grow, shrink, flexible)) in items.iter().enumerate() {
        let w = if !flexible {
            0.0
        } else if growing {
            grow.max(0.0) as f64
        } else {
            (base * shrink.max(0.0)) as f64
        };
        if w == 0.0 || (growing && base > hyps[i]) || (!growing && base < hyps[i]) {
            frozen[i] = true;
            sizes[i] = hyps[i];
        } else {
            weights[i] = w;
            sizes[i] = base;
        }
    }
    loop {
        let mut used = 0.0f64;
        let mut total_w = 0.0f64;
        for i in 0..items.len() {
            if frozen[i] {
                used += sizes[i] as f64;
            } else {
                used += items[i].0 as f64;
                total_w += weights[i];
            }
        }
        if total_w <= 0.0 {
            break;
        }
        let free = available - used;
        let mut total_violation = 0.0f64;
        let mut any = false;
        let mut proposed_vec = vec![0.0f32; items.len()];
        for i in 0..items.len() {
            if frozen[i] {
                continue;
            }
            let p = (items[i].0 as f64 + free * (weights[i] / total_w)) as f32;
            proposed_vec[i] = p;
            let c = clamp(p, items[i].1, items[i].2);
            sizes[i] = c;
            if c != p {
                any = true;
                total_violation += c as f64 - p as f64;
            }
        }
        if !any || total_violation == 0.0 {
            break;
        }
        let freeze_min = total_violation > 0.0;
        let mut froze = false;
        for i in 0..items.len() {
            if !frozen[i] && ((freeze_min && sizes[i] > proposed_vec[i]) || (!freeze_min && sizes[i] < proposed_vec[i])) {
                frozen[i] = true;
                froze = true;
            }
        }
        if !froze {
            break;
        }
    }
    sizes
}

#[test]
fn flex_1_row_children_keep_equal_width_independent_of_content() {
    // Regression for CE-1 & CE-7: 4 flex-1 children (both Col-wrapped content and direct Text)
    // must receive identical widths regardless of wildly different intrinsic content widths.
    for direct_text in [false, true] {
        let mut s = SoASceneCore::new();
        let row = s.alloc_node(SOA_KIND_ROW);
        let mut kids = Vec::new();
        let mut leaves = Vec::new();
        for _ in 0..4 {
            if direct_text {
                let t = s.alloc_node(SOA_KIND_TEXT);
                set(&mut s, t, HL_FLEX_GROW, 1.0);
                set(&mut s, t, HL_FLEX_SHRINK, 1.0);
                flags(&mut s, t, LAYOUT_FLAG_BASIS_ZERO);
                s.append_child(row, t);
                kids.push(t);
                leaves.push(t);
            } else {
                let col = s.alloc_node(SOA_KIND_COL);
                let leaf = s.alloc_node(SOA_KIND_RECT);
                set(&mut s, col, HL_FLEX_GROW, 1.0);
                set(&mut s, col, HL_FLEX_SHRINK, 1.0);
                flags(&mut s, col, LAYOUT_ALIGN_STRETCH | LAYOUT_FLAG_BASIS_ZERO);
                set(&mut s, leaf, HL_HEIGHT, 20.0);
                s.append_child(col, leaf);
                s.append_child(row, col);
                kids.push(col);
                leaves.push(leaf);
            }
        }

        let content_sets: [[f32; 4]; 3] = [
            [8.0, 120.0, 45.0, 500.0],
            [600.0, 4.0, 320.0, 12.0],
            [1.0, 1.0, 999.0, 2.0],
        ];
        for gap in [0.0f32, 12.0] {
            set(&mut s, row, HL_GAP_MAIN, gap);
            for width in [200.0f32, 360.0, 400.0, 512.0] {
                let expected_w = (width - 3.0 * gap) / 4.0;
                for widths in content_sets {
                    for (i, &cw) in widths.iter().enumerate() {
                        if direct_text {
                            s.set_island_metrics(leaves[i], cw, f32::NAN, f32::NAN, 0.0, 16.0);
                        } else {
                            set(&mut s, leaves[i], HL_WIDTH, cw);
                        }
                    }
                    s.tick_frame(row, width, 60.0, true);
                    for (i, &ch) in kids.iter().enumerate() {
                        let g = geometry(&s, ch).map(f32::from_bits);
                        assert!(
                            (g[HG_BOUNDS_W] - expected_w).abs() <= 1e-4,
                            "direct_text={direct_text} gap={gap} width={width} content={widths:?} child={i}: got {} expected {}",
                            g[HG_BOUNDS_W],
                            expected_w
                        );
                        let expected_x = i as f32 * (expected_w + gap);
                        assert!(
                            (g[HG_BOUNDS_X] - expected_x).abs() <= 1e-3,
                            "child={i}: x={} expected={expected_x}",
                            g[HG_BOUNDS_X]
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn css_9_7_water_filling_sign_selective_freeze_and_hypothetical_direction() {
    // CE-2: joint min/max violation must freeze ONLY min-violators when total_violation > 0
    // (100px row: [basis=0 grow=1 min=90] + [basis=0 grow=1 max=40] => [90, 10], NOT [90, 40]).
    // CE-3: grow/shrink direction must come from hypothetical bases
    // (120px row: [basis=0 grow=1 min=50 max=80] + [basis=100 grow=0 shrink=1] => [50, 70], NOT [50, 100]).
    let cases: &[(f32, &[(f32, f32, f32, f32, f32)])] = &[
        // (available, &[(basis_px, min, max, grow, shrink)])
        (100.0, &[(0.0, 90.0, f32::NAN, 1.0, 1.0), (0.0, f32::NAN, 40.0, 1.0, 1.0)]),
        (100.0, &[(0.0, f32::NAN, 10.0, 1.0, 1.0), (0.0, 60.0, f32::NAN, 1.0, 1.0), (0.0, f32::NAN, f32::NAN, 1.0, 1.0)]),
        (120.0, &[(0.0, 50.0, 80.0, 1.0, 1.0), (100.0, f32::NAN, f32::NAN, 0.0, 1.0)]),
        (300.0, &[(0.0, 150.0, f32::NAN, 1.0, 1.0), (0.0, f32::NAN, f32::NAN, 1.0, 1.0), (0.0, f32::NAN, f32::NAN, 1.0, 1.0)]),
        (600.0, &[(0.0, 150.0, f32::NAN, 1.0, 1.0), (0.0, f32::NAN, f32::NAN, 1.0, 1.0), (0.0, f32::NAN, f32::NAN, 1.0, 1.0)]),
        (100.0, &[(0.0, 60.0, f32::NAN, 1.0, 1.0), (0.0, f32::NAN, 40.0, 1.0, 1.0)]),
        (80.0, &[(100.0, 30.0, f32::NAN, 0.0, 3.0), (100.0, f32::NAN, 60.0, 0.0, 1.0), (100.0, f32::NAN, f32::NAN, 0.0, 1.0)]),
        (240.0, &[(0.0, f32::NAN, f32::NAN, 1.0, 1.0), (0.0, f32::NAN, f32::NAN, 2.0, 1.0), (0.0, f32::NAN, f32::NAN, 1.0, 1.0)]),
    ];
    for horizontal in [true, false] {
        let (kind, lo_f, hi_f, ext_f) = if horizontal {
            (SOA_KIND_ROW, HL_MIN_W, HL_MAX_W, HG_BOUNDS_W)
        } else {
            (SOA_KIND_COL, HL_MIN_H, HL_MAX_H, HG_BOUNDS_H)
        };
        for &(avail, specs) in cases {
            let mut s = SoASceneCore::new();
            let root = s.alloc_node(kind);
            let mut children = Vec::new();
            let mut oracle_items = Vec::new();
            for &(basis, lo, hi, grow, shrink) in specs {
                let ch = s.alloc_node(SOA_KIND_RECT);
                s.append_child(root, ch);
                set(&mut s, ch, HL_FLEX_GROW, grow);
                set(&mut s, ch, HL_FLEX_SHRINK, shrink);
                if lo.is_finite() {
                    set(&mut s, ch, lo_f, lo);
                }
                if hi.is_finite() {
                    set(&mut s, ch, hi_f, hi);
                }
                s.set_flex_basis(ch, basis, false);
                children.push(ch);
                oracle_items.push((basis, lo, hi, grow, shrink, true));
            }
            let (w, h) = if horizontal { (avail, 50.0) } else { (50.0, avail) };
            s.tick_frame(root, w, h, true);
            let actual: Vec<f32> = children.iter().map(|&ch| f32::from_bits(geometry(&s, ch)[ext_f])).collect();
            let expected = reference_flex_solve(avail as f64, &oracle_items);
            for (i, (&a, &e)) in actual.iter().zip(expected.iter()).enumerate() {
                assert!(
                    (a - e).abs() <= 1e-4,
                    "horizontal={horizontal} avail={avail} specs={specs:?} child={i}: actual={actual:?} expected={expected:?}"
                );
            }
        }
    }
}

#[test]
fn proportional_width_clamps_before_flex_and_grid_honors_percent_width() {
    // CE-4: Row proportional width with max/min clamp must not leak or overflow sibling space.
    let mut s = SoASceneCore::new();
    let row = s.alloc_node(SOA_KIND_ROW);
    let pct_max = s.alloc_node(SOA_KIND_RECT);
    let flex_sib = s.alloc_node(SOA_KIND_RECT);
    set(&mut s, pct_max, HL_WIDTH, 50.0);
    set(&mut s, pct_max, HL_MAX_W, 30.0);
    flags(&mut s, pct_max, LAYOUT_FLAG_WIDTH_PCT);
    set(&mut s, flex_sib, HL_FLEX_GROW, 1.0);
    flags(&mut s, flex_sib, LAYOUT_FLAG_BASIS_ZERO);
    s.append_child(row, pct_max);
    s.append_child(row, flex_sib);
    s.tick_frame(row, 100.0, 40.0, true);
    assert_eq!(f32::from_bits(geometry(&s, pct_max)[HG_BOUNDS_W]), 30.0);
    assert_eq!(f32::from_bits(geometry(&s, flex_sib)[HG_BOUNDS_W]), 70.0);

    // minWidth > percentage width must clamp up to minWidth so total stays 100 (no overflow).
    set(&mut s, pct_max, HL_WIDTH, 10.0);
    set(&mut s, pct_max, HL_MIN_W, 40.0);
    set(&mut s, pct_max, HL_MAX_W, f32::NAN);
    s.tick_frame(row, 100.0, 40.0, true);
    assert_eq!(f32::from_bits(geometry(&s, pct_max)[HG_BOUNDS_W]), 40.0);
    assert_eq!(f32::from_bits(geometry(&s, flex_sib)[HG_BOUNDS_W]), 60.0);

    // Grid child with percentage width resolves against its track span extent.
    let grid = s.alloc_node(SOA_KIND_GRID);
    s.set_grid_spec(grid, vec![GridTrack::Fraction(1.0); 2], vec![]);
    let cell = s.alloc_node(SOA_KIND_RECT);
    set(&mut s, cell, HL_WIDTH, 50.0);
    set(&mut s, cell, HL_HEIGHT, 20.0);
    flags(&mut s, cell, LAYOUT_FLAG_WIDTH_PCT);
    s.append_child(grid, cell);
    s.tick_frame(grid, 200.0, 40.0, true);
    assert_eq!(f32::from_bits(geometry(&s, cell)[HG_BOUNDS_W]), 50.0);
}

#[test]
fn wide_stack_plan_does_not_bypass_basis_or_percent_heights() {
    // CE-5: 70-child Col activates StackPlan (`MIN_INDEXED = 64`).
    // Even with remaining <= 0 and shrink = 0, basis and percentage heights must still solve identically to cold.
    let build = || {
        let mut s = SoASceneCore::new();
        let root = s.alloc_node(SOA_KIND_COL);
        flags(&mut s, root, LAYOUT_ALIGN_STRETCH);
        let mut kids = Vec::new();
        for i in 0..70 {
            let ch = s.alloc_node(SOA_KIND_RECT);
            if i < 4 {
                set(&mut s, ch, HL_FLEX_GROW, 1.0);
                set(&mut s, ch, HL_FLEX_SHRINK, 0.0);
                flags(&mut s, ch, LAYOUT_FLAG_BASIS_ZERO);
            } else if i == 4 {
                set(&mut s, ch, HL_HEIGHT, 10.0);
                set(&mut s, ch, HL_FLEX_SHRINK, 0.0);
                flags(&mut s, ch, LAYOUT_FLAG_HEIGHT_PCT);
            } else {
                set(&mut s, ch, HL_HEIGHT, 10.0);
                set(&mut s, ch, HL_FLEX_SHRINK, 0.0);
            }
            s.append_child(root, ch);
            kids.push(ch);
        }
        (s, root, kids)
    };
    let (mut inc, root, kids) = build();
    // First two ticks warm up StackPlan on a descendant edit.
    inc.tick_frame(root, 200.0, 1000.0, true);
    set(&mut inc, kids[10], HL_HEIGHT, 12.0);
    inc.tick_frame(root, 200.0, 1000.0, false);
    set(&mut inc, kids[10], HL_HEIGHT, 10.0);
    inc.tick_frame(root, 200.0, 1000.0, false);

    // Compare against cold scene across both overflowing (500 < 650) and spacious (1000) heights.
    for h in [500.0f32, 1000.0] {
        inc.tick_frame(root, 200.0, h, true);
        let (mut cold, croot, ckids) = build();
        cold.tick_frame(croot, 200.0, h, true);
        for i in 0..kids.len() {
            assert_eq!(geometry(&inc, kids[i]), geometry(&cold, ckids[i]), "h={h} child={i}");
        }
        // Verify child 4 got 10% of h and first 4 flex-1 children got equal shares.
        assert_eq!(f32::from_bits(geometry(&inc, kids[4])[HG_BOUNDS_H]), h * 0.1);
        let expected_flex = ((h - h * 0.1 - 650.0).max(0.0)) / 4.0;
        for i in 0..4 {
            assert!((f32::from_bits(geometry(&inc, kids[i])[HG_BOUNDS_H]) - expected_flex).abs() <= 1e-4);
        }
    }
}

#[test]
fn wrap_row_hypothetical_basis_and_flex_basis_sidecar_lifecycle() {
    let mut s = SoASceneCore::new();
    let row = s.alloc_node(SOA_KIND_ROW);
    flags(&mut s, row, LAYOUT_FLAG_ROW_WRAP);
    let mut kids = Vec::new();
    for _ in 0..4 {
        let ch = s.alloc_node(SOA_KIND_RECT);
        set(&mut s, ch, HL_FLEX_GROW, 1.0);
        set(&mut s, ch, HL_MIN_W, 120.0);
        set(&mut s, ch, HL_HEIGHT, 20.0);
        s.set_flex_basis(ch, 0.0, false);
        s.append_child(row, ch);
        kids.push(ch);
    }
    // 300px wrap row: each item has hypothetical=120 -> 2 per line, each grows to 150px!
    s.tick_frame(row, 300.0, 0.0, true);
    assert_eq!(s.flex_basis.len(), 0); // basis=0 uses zero-sidecar LAYOUT_FLAG_BASIS_ZERO
    for (i, &ch) in kids.iter().enumerate() {
        let g = geometry(&s, ch).map(f32::from_bits);
        assert_eq!(g[HG_BOUNDS_W], 150.0);
        assert_eq!(g[HG_BOUNDS_X], (i % 2) as f32 * 150.0);
        assert_eq!(g[HG_BOUNDS_Y], (i / 2) as f32 * 20.0);
    }

    // Exercise CMD_SET_FLEX_BASIS px -> pct -> zero -> NaN -> free_node zero leak.
    let cmd = [
        encode_cmd_header(CMD_SET_FLEX_BASIS, 4), kids[0], 140.0f32.to_bits(), 0,
        encode_cmd_header(CMD_SET_FLEX_BASIS, 4), kids[1], 50.0f32.to_bits(), 1,
    ];
    let stats = s.commit_commands(&cmd);
    assert_eq!(stats.executed, 2);
    assert_eq!(s.flex_basis.len(), 2);

    let clear_cmd = [
        encode_cmd_header(CMD_SET_FLEX_BASIS, 4), kids[0], 0.0f32.to_bits(), 0,
    ];
    s.commit_commands(&clear_cmd);
    assert_eq!(s.flex_basis.len(), 1);

    s.free_subtree(row);
    assert_eq!(s.flex_basis.len(), 0);
}

/// Counterexample: clearing a height factor also dropped the node's basis, so a
/// 100px item collapsed to 0 when its resize transition was removed. Every history
/// of the two side tables must equal a fresh scene that holds only the final values.
#[test]
fn basis_and_height_factor_histories_match_a_fresh_scene() {
    const BASIS: [f32; 4] = [100.0, 40.0, 0.0, f32::NAN];
    const FACTOR: [f32; 3] = [0.5, 1.0, f32::NAN];
    const OPS: usize = BASIS.len() + FACTOR.len();

    fn build(kind: u32) -> (SoASceneCore, [u32; 3]) {
        let mut s = SoASceneCore::new();
        let nodes = [s.alloc_node(kind), s.alloc_node(SOA_KIND_RECT), s.alloc_node(SOA_KIND_RECT)];
        s.append_child(nodes[0], nodes[1]);
        s.append_child(nodes[0], nodes[2]);
        for h in [nodes[1], nodes[2]] {
            set(&mut s, h, HL_WIDTH, 30.0);
            set(&mut s, h, HL_HEIGHT, 20.0);
        }
        (s, nodes)
    }
    fn tick(s: &mut SoASceneCore, nodes: [u32; 3]) -> [[u32; 10]; 3] {
        s.tick_frame(nodes[0], 300.0, 200.0, false);
        nodes.map(|h| geometry(s, h))
    }
    fn tables(s: &SoASceneCore) -> [u32; HEAP_SNAPSHOT_WORDS] {
        let mut out = [0; HEAP_SNAPSHOT_WORDS];
        s.inspect_heap_snapshot(&mut out);
        out
    }

    for kind in [SOA_KIND_ROW, SOA_KIND_COL] {
        for code in 0..OPS.pow(4) {
            let (mut live, nodes) = build(kind);
            let (mut basis, mut factor) = (f32::NAN, f32::NAN);
            tick(&mut live, nodes);
            let mut rest = code;
            for _ in 0..4 {
                let op = rest % OPS;
                rest /= OPS;
                if op < BASIS.len() {
                    basis = BASIS[op];
                    live.set_flex_basis(nodes[1], basis, false);
                } else {
                    factor = FACTOR[op - BASIS.len()];
                    live.set_height_factor(nodes[1], factor);
                }
                let (mut fresh, fresh_nodes) = build(kind);
                if !basis.is_nan() {
                    fresh.set_flex_basis(fresh_nodes[1], basis, false);
                }
                if !factor.is_nan() {
                    fresh.set_height_factor(fresh_nodes[1], factor);
                }
                assert_eq!(
                    tick(&mut live, nodes), tick(&mut fresh, fresh_nodes),
                    "kind {kind} history {code} basis {basis} factor {factor}",
                );
                assert_eq!(live.flex_basis.len(), usize::from(basis > 0.0));
                assert_eq!(live.height_factors.len(), usize::from(factor.is_finite()));
                // The leak check must report both tables.
                let snap = tables(&live);
                assert_eq!(snap[9], u32::from(factor.is_finite()));
                assert_eq!(snap[15], u32::from(basis > 0.0));
            }
            live.free_subtree(nodes[0]);
            assert!(tables(&live)[4..].iter().all(|&n| n == 0));
        }
    }
}
