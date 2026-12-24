use super::*;

fn project(index: &mut SpatialHitIndex, n: usize, mode: usize) -> Vec<(u32, f32, u32)> {
    index.begin_frame();
    (0..n)
        .map(|i| {
            let slot = if mode == 1 { n - 1 - i } else { i };
            let handle = encode_handle(0, slot, 1 + (mode == 1) as u8);
            let x = if mode == 2 && i == n / 2 {
                32.0
            } else {
                (i % 3) as f32 * 4.0
            };
            let kinds = if mode == 3 {
                HIT_FILTER_DRAG_REGION
            } else {
                i as u32 % 3
            };
            index.record(
                SpatialRecord {
                    handle,
                    anchor_idx: 0,
                    matrix: [1., 0., 0., 1., x as f64, 0.],
                    local_origin: [0.; 2],
                    size: [8., 4.],
                    vis_aabb: [x as f64, 0., 8., 4.],
                    flags: compute_spatial_flags(false, false, false, [1., 0., 0., 1., x as f64, 0.], [x as f64, 0., 8., 4.]),
                },
                Some(HitShape {
                    scissor: [0.; 4],
                    has_scissor: false,
                    radii: [0.; 4],
                    clip_anchor_idx: NO_CLIP,
                    kinds,
                }),
            );
            (handle, x, kinds)
        })
        .collect()
}

#[test]
fn every_boundary_pair_matches_a_reverse_linear_scan() {
    // Each pair starts with a warm BVH. Alternate transitions have an
    // unqueried intermediate projection, including an empty stream.
    let states: Vec<_> = [0, 1, 7, 8, 9, 15, 16, 17, 23, 24, 25, 31, 32, 33]
        .into_iter()
        .flat_map(|n| (0..4).map(move |mode| (n, mode)))
        .collect();
    let mut index = SpatialHitIndex::new();
    let mut out = [0; 40];
    for &(n, mode) in &states {
        for &(next, op) in &states {
            let old = project(&mut index, n, mode);
            index.hit_test(1., 1., HIT_FILTER_ANY, &[], &mut out);
            if (mode + op) % 2 == 0 {
                project(&mut index, (n + next) % 34, 2);
            }
            let rows = project(&mut index, next, op);
            for &(h, _, _) in &old {
                let mut bounds = [0.; 4];
                let live = rows.iter().find(|r| r.0 == h);
                assert_eq!(index.query_world_bounds(h, &mut bounds), live.is_some());
                if let Some(&(_, x, _)) = live {
                    assert_eq!(bounds, [x, 0., 8., 4.]);
                }
            }
            for x in [0., 4., 8., 12., 16., 32., 40.] {
                for filter in [0, 1, 2, 3, HIT_FILTER_DRAG_REGION] {
                    let cap = if filter == 3 { 1 } else { out.len() };
                    let expected: Vec<_> = rows
                        .iter()
                        .rev()
                        .filter(|&&(_, left, mask)| x >= left && x < left + 8. && (filter == 0 || mask & filter != 0))
                        .map(|r| r.0)
                        .take(cap)
                        .collect();
                    let count = index.hit_test(x, 1., filter, &[], &mut out[..cap]);
                    assert_eq!(
                        &out[..count],
                        expected,
                        "{n}/{mode} -> {next}/{op}, x={x}, mask={filter}"
                    );
                }
            }
        }
    }
}

#[test]
fn refit_is_the_union_of_changed_leaf_paths_and_never_caches_narrow_phase_inputs() {
    let mut index = SpatialHitIndex::new();
    let mut out = [0; 64];
    project(&mut index, 64, 0);
    index.hit_test(0., 0., 0, &[], &mut out);
    let rows = project(&mut index, 64, 1); // same bounds and kinds, new identities
    let dirty = |index: &SpatialHitIndex| {
        index
            .bvh
            .nodes
            .iter()
            .enumerate()
            .skip(1)
            .filter_map(|(i, b)| b.dirty.then_some(i))
            .collect::<Vec<_>>()
    };
    assert!(dirty(&index).is_empty());
    for &i in &[9, 10, 9, 53] {
        let x = (100 + i) as f64;
        assert!(index.update_item_transform(rows[i].0, [x, 0., 8., 4.], [1., 0., 0., 1., x, 0.]));
    }
    assert_eq!(dirty(&index), [1, 2, 3, 4, 7, 9, 14]);
    assert_eq!(index.hit_test(110., 0., 0, &[], &mut out), 2);
    assert_eq!(out[..2], [rows[10].0, rows[9].0]);
    assert!(dirty(&index).is_empty());
    let h = rows[9].0;
    assert!(!index.update_item_transform(h, [0., 0., 8., 4.], [0.; 6]));
    let mut sp = [0.0f64; SPATIAL_OUT_WORDS];
    assert!(index.query_node_spatial(h, &mut sp));
    assert_eq!((sp[4], sp[8]), (109., 109.));
    // Keep the same AABB, reverse the local x axis. Half-open edges swap.
    assert!(index.update_item_transform(h, [109., 0., 8., 4.], [-1., 0., 0., 1., 117., 0.]));
    assert!(dirty(&index).is_empty());
    assert_eq!(index.hit_test(109., 1., 0, &[], &mut out), 0);
    assert_eq!(index.hit_test(117., 1., 0, &[], &mut out), 2);
}
