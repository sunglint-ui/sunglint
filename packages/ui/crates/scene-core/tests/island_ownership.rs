//! Island metrics belong to exactly one live node, whatever the host writes into shared memory.

use sunglint_scene_core::*;

fn height(s: &mut SoASceneCore, h: u32) -> f32 {
    s.tick_frame(h, 100., 100., true);
    s.chunks[handle_chunk(h)].geo_f32(handle_slot(h), HG_MEASURED_H)
}

fn text(s: &mut SoASceneCore, h: f32) -> u32 {
    let node = s.alloc_node(SOA_KIND_TEXT);
    assert!(s.set_island_metrics(node, 10., 10., h, 0., h));
    node
}

#[test]
fn host_writes_to_the_reserved_word_cannot_alias_two_islands() {
    let mut s = SoASceneCore::new();
    let a = text(&mut s, 11.);
    let b = text(&mut s, 22.);
    for word in [1, 2, u32::MAX] {
        for node in [a, b] {
            s.chunks[handle_chunk(node)].set_layout_u32(handle_slot(node), HL_RESERVED, word);
        }
        assert_eq!([height(&mut s, a), height(&mut s, b)], [11., 22.]);
    }
    assert!(s.set_island_metrics(b, 10., 10., 77., 0., 77.));
    assert_eq!([height(&mut s, a), height(&mut s, b)], [11., 77.]);
    assert!(s.free_node(b));
    let c = text(&mut s, 33.);
    assert_eq!([height(&mut s, a), height(&mut s, c)], [11., 33.]);
}

#[test]
fn template_instances_never_inherit_another_nodes_metrics() {
    let mut s = SoASceneCore::new();
    let a = text(&mut s, 11.);
    let mut layout = [f32::NAN.to_bits(); SOA_LAYOUT_STRIDE];
    layout[HL_PAD_TOP..=HL_LAYOUT_FLAGS].fill(0);
    layout[HL_RESERVED] = 1;
    let mut payload = vec![1, 1, SOA_KIND_TEXT | SOA_FLAG_IN_FLOW, 0, 0];
    payload.extend(layout);
    payload.extend([0; SOA_PAINT_STRIDE]);
    let id = s.register_template(&payload);
    let mut out = [0];
    assert_eq!(s.instantiate_template(id, &mut out), 1);
    assert!(s.set_island_metrics(out[0], 10., 10., 77., 0., 77.));
    assert_eq!([height(&mut s, a), height(&mut s, out[0])], [11., 77.]);
}

#[test]
fn every_live_island_keeps_its_own_metrics_through_random_reuse() {
    let mut s = SoASceneCore::new();
    // `None` is an island that was never measured.
    let mut live: Vec<(u32, Option<f32>)> = Vec::new();
    let mut seed = 1u32;
    for step in 0..4000 {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        let pick = (seed >> 16) as usize;
        let h = step as f32 + 1.;
        match pick % 4 {
            0 => {
                let node = s.alloc_node(if pick & 8 == 0 { SOA_KIND_TEXT } else { SOA_KIND_PARAGRAPH });
                live.push((node, None));
            }
            1 if live.len() > 40 => {
                let (node, _) = live.swap_remove(pick % live.len());
                assert!(s.free_node(node));
            }
            _ if !live.is_empty() => {
                let at = pick % live.len();
                assert!(s.set_island_metrics(live[at].0, 10., 10., h, 0., h));
                live[at].1 = Some(h);
                // The host overwrites the shared word with an index that is in use elsewhere.
                let node = live[pick / 7 % live.len()].0;
                s.chunks[handle_chunk(node)].set_layout_u32(handle_slot(node), HL_RESERVED, pick as u32 % 32);
            }
            _ => {}
        }
        if step % 50 == 0 {
            for &(node, expected) in &live {
                assert_eq!(height(&mut s, node), expected.unwrap_or(0.), "step {step}");
            }
            let mut snapshot = [0; HEAP_SNAPSHOT_WORDS];
            s.inspect_heap_snapshot(&mut snapshot);
            assert_eq!(snapshot[14] as usize, live.iter().filter(|n| n.1.is_some()).count());
        }
    }
}
