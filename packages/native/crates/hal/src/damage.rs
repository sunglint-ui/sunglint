use crate::{
    draw_stream::{BACKDROP, Backdrop, CUSTOM_BOUNDS, CUSTOM_PASS},
    packet::intersect,
};

pub(crate) type Rect = [u32; 4];
pub(crate) const MAX_RECTS: usize = 8;
pub(crate) type Regions = arrayvec::ArrayVec<Rect, MAX_RECTS>;

/// Padding, projection and sampling can all reconnect previously disjoint boxes.
/// A failed insertion requests a full pass. Never truncate a partially built cover.
fn insert(regions: &mut Regions, mut rect: Rect) -> Option<()> {
    if rect[2] == 0 || rect[3] == 0 {
        return Some(());
    }
    let mut i = 0;
    while i < regions.len() {
        let other = regions[i];
        if let Some(overlap) = intersect(other, rect) {
            if overlap == rect {
                return Some(());
            }
            rect = union(rect, regions.swap_remove(i));
            i = 0;
        } else {
            i += 1;
        }
    }
    regions.try_push(rect).ok()
}

fn union(a: Rect, b: Rect) -> Rect {
    let x = a[0].min(b[0]);
    let y = a[1].min(b[1]);
    [
        x,
        y,
        (a[0] + a[2]).max(b[0] + b[2]) - x,
        (a[1] + a[3]).max(b[1] + b[3]) - y,
    ]
}

// The Gaussian has finite support. Five texels cover rounding and bilinear
// footprints on both grids, including odd extents at half resolution.
fn support(sample: Backdrop, scale: f32) -> u32 {
    let radius = 3.0 * sample.sigma + sample.max_displacement as f32 * scale;
    (radius.ceil() as u32).saturating_add(5)
}

struct Filter {
    source: Rect,
    output: Rect,
    radius: u32,
    bounded: bool,
}

impl Filter {
    // Forward damage and backward input demand are opposite directions of the same relation.
    fn transfer(&self, rect: Rect, from: Rect, to: Rect) -> Option<Rect> {
        let [x, y, w, h] = intersect(rect, from)?;
        // Direct hosts may place the draw outside its snapshot. Edge-clamped samples can
        // then influence arbitrarily distant output pixels.
        if !self.bounded {
            return Some(to);
        }
        let left = x.saturating_sub(self.radius).max(to[0]);
        let top = y.saturating_sub(self.radius).max(to[1]);
        let right = (x + w).saturating_add(self.radius).min(to[0] + to[2]);
        let bottom = (y + h).saturating_add(self.radius).min(to[1] + to[3]);
        (left < right && top < bottom).then(|| [left, top, right - left, bottom - top])
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct FilterWork {
    pub source: Regions,
    pub output: Regions,
}

pub(crate) enum ChangedPixels<'a> {
    Paint(&'a [Rect]),
    BackdropInput(&'a [Rect]),
}

pub(crate) struct RootDamage {
    /// The only pixels that may be replaced in the retained final image.
    pub output: Regions,
    /// All earlier draws needed to reconstruct those pixels, including backdrop inputs.
    pub replay: Regions,
    pub filters: Vec<FilterWork>,
}

impl RootDamage {
    pub fn plan(
        draws: &[[u32; 8]],
        size: [u32; 2],
        scale: f32,
        change: ChangedPixels<'_>,
        extra_paint: &[Rect],
    ) -> Option<Self> {
        let mut filters = Vec::new();
        let mut output = Regions::new();
        let (paint, backdrop): (&[Rect], &[Rect]) = match change {
            ChangedPixels::Paint(rects) => (rects, &[]),
            ChangedPixels::BackdropInput(rects) => (&[], rects),
        };
        // A computing custom pass mutates its footprint even without new paint records.
        for &rect in paint.iter().chain(extra_paint) {
            insert(&mut output, rect)?;
        }
        for (i, draw) in draws.iter().enumerate() {
            if draw[1] != 0 || matches!(draw[0], CUSTOM_PASS | CUSTOM_BOUNDS) {
                continue;
            }
            if draw[0] != BACKDROP {
                return None; // Isolated composition surfaces use a complete root pass.
            }
            let sample = Backdrop::decode(&draws[i..]).ok()?;
            let source = sample.area.rect();
            let write = sample.scissor;
            let filter = Filter {
                source,
                output: write,
                radius: support(sample, scale),
                bounded: intersect(write, source) == Some(write),
            };
            // One filter reads one snapshot. It cannot read its own new outputs.
            let before = output.clone();
            for &input in before.iter().chain(backdrop) {
                if let Some(affected) = filter.transfer(input, source, write) {
                    insert(&mut output, affected)?;
                }
            }
            filters.push(filter);
        }
        let pixels: u64 = output
            .iter()
            .map(|r| u64::from(r[2]) * u64::from(r[3]))
            .sum();
        if pixels as f64 >= 0.65 * f64::from(size[0]) * f64::from(size[1]) {
            return None;
        }

        let mut replay = output.clone();
        let mut work = Vec::with_capacity(filters.len());
        for filter in filters.iter().rev() {
            let mut step = FilterWork::default();
            for &rect in &replay {
                if let Some(write) = intersect(rect, filter.output) {
                    // Intersection preserves disjointness. Never expand writes after computing reads.
                    step.output.push(write);
                    insert(
                        &mut step.source,
                        filter.transfer(write, filter.output, filter.source)?,
                    )?;
                }
            }
            for &read in &step.source {
                insert(&mut replay, read)?;
            }
            work.push(step);
        }
        work.reverse();
        Some(Self {
            output,
            replay,
            filters: work,
        })
    }
}

/// Map changed content texels to the overlay's grid, including the linear sampler footprint.
pub(crate) fn overlay_inputs(
    rect: Rect,
    content_pixels: [u32; 2],
    content_size: [f32; 2],
    pixels: [u32; 2],
    size: [f32; 2],
    origin: [f32; 2],
) -> Rect {
    let axis = |i: usize| {
        let project = |n: f64| {
            (n * f64::from(content_size[i]) / f64::from(content_pixels[i]) - f64::from(origin[i]))
                * f64::from(pixels[i])
                / f64::from(size[i])
        };
        let start = (project(f64::from(rect[i]) - 1.0).floor() - 1.0)
            .clamp(0.0, f64::from(pixels[i])) as u32;
        let end = (project(f64::from(rect[i] + rect[i + 2]) + 1.0).ceil() + 1.0)
            .clamp(0.0, f64::from(pixels[i])) as u32;
        [start, end - start]
    };
    let [x, w] = axis(0);
    let [y, h] = axis(1);
    [x, y, w, h]
}

/// Project a source subrectangle onto the original horizontal-filter grid. Keep the full
/// viewport and texture coordinates, especially when an odd extent is reduced by two.
pub(crate) fn filter_scissor(sample: Backdrop, source: Rect) -> Rect {
    let area = sample.area;
    let [fw, fh] = sample.filter_extent();
    let axis = |offset: u32, length: u32, extent: u32, reduced: u32| {
        let project = |n: u32| u64::from(n) * u64::from(reduced);
        let start = (project(offset) / u64::from(extent)) as u32;
        let end = project(offset + length).div_ceil(u64::from(extent)) as u32;
        [start, end - start]
    };
    let [x, w] = axis(source[0] - area.x, source[2], area.width, fw);
    let [y, h] = axis(source[1] - area.y, source[3], area.height, fh);
    [x, y, w, h]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn append(draws: &mut Vec<[u32; 8]>, source: Rect, output: Rect, sigma: f32) {
        let [x, y, w, h] = source;
        draws.push([BACKDROP, 0, x, y, w, h, 1f32.to_bits(), sigma.to_bits()]);
        let [x, y, w, h] = output;
        draws.push([0, 1, 0, 0, x, y, w, h]);
    }

    fn covers(regions: &[Rect], rect: Rect) -> bool {
        regions.iter().any(|&r| intersect(r, rect) == Some(rect))
    }

    fn disjoint(regions: &[Rect]) -> bool {
        regions
            .iter()
            .enumerate()
            .all(|(i, &a)| regions[i + 1..].iter().all(|&b| intersect(a, b).is_none()))
    }

    #[test]
    fn fullscreen_blur_replays_only_the_inputs_of_the_changed_card() {
        let mut draws = Vec::new();
        let screen = [0, 0, 2880, 1800];
        append(&mut draws, screen, screen, 24.0);
        let plan = RootDamage::plan(
            &draws,
            [2880, 1800],
            2.0,
            ChangedPixels::Paint(&[[444, 220, 160, 140]]),
            &[],
        )
        .unwrap();
        assert_eq!(&plan.output[..], &[[287, 63, 474, 454]]);
        assert_eq!(&plan.replay[..], &[[130, 0, 788, 674]]);
        let work = &plan.filters[0];
        assert_eq!(work.source, plan.replay);
        assert_eq!(work.output, plan.output);
        assert_eq!(
            filter_scissor(Backdrop::decode(&draws).unwrap(), work.source[0]),
            [65, 0, 394, 337]
        );
    }

    #[test]
    fn ordered_regions_cover_a_pixel_dependency_oracle_in_both_directions() {
        const WIDTH: usize = 257;
        let mut seed = 17u32;
        let mut pick = |n: u32| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 8) % n
        };
        let pixels = |[x, _, w, _]: Rect| x as usize..(x + w) as usize;
        let mut used_filters = 0;
        for _ in 0..512 {
            let dirty: Regions = (0..1 + pick(5))
                .map(|_| [pick(244), 0, 1 + pick(12), 1])
                .collect();
            let mut draws = Vec::new();
            let mut filters = Vec::new();
            for _ in 0..6 {
                let x = pick(195);
                let source = [x, 0, 24 + pick(38), 1];
                let start = pick(source[2] / 2);
                let output = [x + start, 0, 1 + pick(source[2] - start), 1];
                let sigma = pick(6) as f32 / 2.0;
                append(&mut draws, source, output, sigma);
                let displacement = pick(49);
                let draw = draws.last_mut().unwrap();
                draw[2] = (displacement << 1) | u32::from(sigma > 0.0);
                draw[3] = 42;
                // Independent pixel oracle, including sharp zero-displacement shaders.
                let radius = (3.0 * sigma + displacement as f32 / 4.0).ceil() as usize + 5;
                filters.push((source, output, radius));
            }
            let Some(plan) = RootDamage::plan(
                &draws,
                [WIDTH as u32, 1],
                0.25,
                ChangedPixels::Paint(&dirty),
                &[],
            ) else {
                continue;
            };
            let mut changed = [false; WIDTH];
            assert!(disjoint(&plan.output) && disjoint(&plan.replay));
            for x in dirty.into_iter().flat_map(pixels) {
                changed[x] = true;
            }
            for &(source, output, radius) in &filters {
                let before = changed;
                for x in pixels(output) {
                    changed[x] |= pixels(source).any(|s| before[s] && x.abs_diff(s) <= radius);
                }
            }
            for (x, &changed) in changed.iter().enumerate() {
                assert!(!changed || covers(&plan.output, [x as u32, 0, 1, 1]));
            }
            let mut needed = [false; WIDTH];
            for x in plan.output.iter().copied().flat_map(pixels) {
                needed[x] = true;
            }
            for (&(source, output, radius), work) in filters.iter().zip(&plan.filters).rev() {
                assert!(disjoint(&work.source) && disjoint(&work.output));
                let after = needed;
                for x in pixels(output).filter(|&x| after[x]) {
                    used_filters += 1;
                    assert!(covers(&work.output, [x as u32, 0, 1, 1]));
                    for s in pixels(source).filter(|&s| x.abs_diff(s) <= radius) {
                        assert!(covers(&work.source, [s as u32, 0, 1, 1]));
                        needed[s] = true;
                    }
                }
            }
            for (x, &needed) in needed.iter().enumerate() {
                assert!(!needed || covers(&plan.replay, [x as u32, 0, 1, 1]));
            }
        }
        assert!(used_filters > 100);
    }

    #[test]
    fn split_overlays_only_publish_filtered_content_changes() {
        let changed = overlay_inputs(
            [20, 10, 4, 6],
            [400, 200],
            [200.0, 100.0],
            [200, 100],
            [100.0, 50.0],
            [-5.0, 2.0],
        );
        assert_eq!(changed, [28, 4, 8, 10]);

        let mut draws = Vec::new();
        let output = [12, 12, 56, 56];
        append(&mut draws, [4, 4, 80, 80], output, 2.0);
        let plan = |rect| {
            RootDamage::plan(
                &draws,
                [200, 150],
                1.0,
                ChangedPixels::BackdropInput(&[rect]),
                &[],
            )
            .unwrap()
        };
        let far = plan([150, 120, 4, 4]);
        assert!(far.output.is_empty());
        assert!(far.filters[0].source.is_empty());
        let near = plan(changed);
        assert_eq!(intersect(near.output[0], output), Some(near.output[0]));
        let work = &near.filters[0];
        assert_eq!(work.output, near.output);
        assert!(covers(&work.source, changed));
    }

    #[test]
    fn edge_clamped_host_samples_can_influence_distant_pixels() {
        let mut draws = Vec::new();
        append(&mut draws, [10, 10, 5, 5], [100, 20, 10, 10], 1.0);
        let plan = RootDamage::plan(
            &draws,
            [400, 400],
            1.0,
            ChangedPixels::Paint(&[[14, 10, 1, 1]]),
            &[],
        )
        .unwrap();
        assert_eq!(plan.output.len(), 2);
        assert!(covers(&plan.output, [14, 10, 1, 1]));
        assert!(covers(&plan.output, [100, 20, 10, 10]));
        assert!(covers(&plan.filters[0].source, [10, 10, 5, 5]));
    }

    #[test]
    fn active_compute_custom_pass_expands_damage_and_backdrop_work() {
        let mut draws = Vec::new();
        append(&mut draws, [200, 200, 160, 160], [220, 220, 120, 120], 4.0);
        // Card dirty rect is far from the backdrop, while an active compute pass overlaps it.
        let plan = RootDamage::plan(
            &draws,
            [1200, 900],
            1.0,
            ChangedPixels::Paint(&[[10, 10, 20, 20]]),
            &[[240, 240, 40, 40]],
        )
        .unwrap();
        assert_eq!(plan.output.len(), 2);
        assert!(covers(&plan.output, [240, 240, 40, 40]));
        assert!(covers(&plan.output, [10, 10, 20, 20]));
        assert!(covers(&plan.filters[0].output, [240, 240, 40, 40]));
    }

    #[test]
    fn disjoint_writes_can_need_a_shared_snapshot() {
        let mut draws = Vec::new();
        let screen = [0, 0, 512, 512];
        append(&mut draws, screen, screen, 2.0);
        draws[1][2] = 1;
        draws[1][3] = 1;
        let plan = RootDamage::plan(
            &draws,
            [512, 512],
            1.0,
            ChangedPixels::Paint(&[[30, 40, 2, 2], [60, 40, 2, 2]]),
            &[],
        )
        .unwrap();
        assert_eq!(plan.output.len(), 2);
        assert_eq!(plan.replay.len(), 1);
        assert_eq!(plan.filters[0].source.len(), 1);
        assert_eq!(plan.filters[0].output.len(), 2);
    }

    #[test]
    fn padded_damage_is_closed_before_area_and_budget_checks() {
        let plan = |rects: &[Rect], extra: &[Rect]| {
            RootDamage::plan(&[], [768, 768], 1.0, ChangedPixels::Paint(rects), extra)
        };
        let corners = [[0, 0, 10, 10], [758, 758, 10, 10]];
        let sparse = plan(&corners, &[]).unwrap();
        assert_eq!(&sparse.output[..], &corners);
        assert_eq!(sparse.output, sparse.replay);
        let bridge = [[0, 0, 4, 6], [6, 2, 4, 6], [3, 5, 4, 1]];
        assert_eq!(&plan(&bridge, &[]).unwrap().output[..], &[[0, 0, 10, 8]]);
        assert!(plan(&[[0, 0, 261, 768], [500, 0, 268, 768]], &[]).is_none());
        let full: [Rect; MAX_RECTS] = std::array::from_fn(|i| [i as u32 * 10, 0, 5, 5]);
        assert!(plan(&full, &[[500, 0, 2, 2]]).is_none());
    }
}
