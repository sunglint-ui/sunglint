//! Where a glyph's ink lies, and how a bitmap glyph is resized to fit there.

use sunglint_host_common::text_api::Extent;

/// The edges of some ink in device pixels, with y pointing down from the baseline.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Placement {
    pub(crate) left: f64,
    pub(crate) right: f64,
    pub(crate) top: f64,
    pub(crate) bottom: f64,
}

impl Placement {
    /// The whole pixels that hold the ink, with one transparent pixel around it for linear sampling.
    /// `None` without ink, and an error if it exceeds `limit`.
    pub(crate) fn padded(self, limit: f64) -> Result<Option<(f64, f64, Extent)>, ()> {
        if self.right <= self.left || self.bottom <= self.top {
            return Ok(None);
        }
        let (left, top) = (self.left.floor() - 1.0, self.top.floor() - 1.0);
        let (width, height) = (self.right.ceil() + 1.0 - left, self.bottom.ceil() + 1.0 - top);
        if !(width <= limit && height <= limit) {
            return Err(());
        }
        Ok(Some((left, top, Extent { width: width as u32, height: height as u32 })))
    }
}

/// How far interpolation reaches past the source, in source pixels.
pub(crate) fn spill(step: f64) -> f64 {
    ((1.0 - step) / 2.0).max(0.0)
}

/// Resizes a premultiplied image. Output pixel (0, 0) starts at `origin` in the source, and each output
/// pixel spans `step` source pixels. Shrinking averages, enlarging interpolates, and outside is transparent.
pub(crate) fn place(
    size: [usize; 2],
    source: impl Fn(usize, usize) -> [u8; 4],
    extent: Extent,
    origin: [f64; 2],
    step: f64,
) -> Vec<u8> {
    let across = spans(size[0], extent.width, origin[0], step);
    let down = spans(size[1], extent.height, origin[1], step);
    let mut out = Vec::with_capacity(extent.bytes());
    for rows in &down {
        for columns in &across {
            let mut sum = [0.0f64; 4];
            for &(y, row_share) in rows {
                for &(x, column_share) in columns {
                    let pixel = source(x, y);
                    for (sum, value) in sum.iter_mut().zip(pixel) {
                        *sum += f64::from(value) * row_share * column_share;
                    }
                }
            }
            out.extend(sum.map(|value| (value + 0.5) as u8));
        }
    }
    out
}

/// The source pixels under each output pixel, with their shares.
fn spans(source: usize, count: u32, origin: f64, step: f64) -> Vec<Vec<(usize, f64)>> {
    let width = step.max(1.0);
    (0..count)
        .map(|index| {
            let from = origin + (f64::from(index) + 0.5) * step - width / 2.0;
            let to = from + width;
            let first = from.max(0.0).floor() as usize;
            let end = (to.max(0.0).ceil() as usize).min(source);
            (first..end)
                .map(|at| (at, (to.min(at as f64 + 1.0) - from.max(at as f64)).max(0.0) / width))
                .collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn padding_leaves_at_least_one_and_less_than_two_clear_pixels_on_every_side() {
        for quarter in -40..40 {
            for width in 1..30 {
                let (left, right) = (f64::from(quarter) / 4.0, f64::from(quarter + width) / 4.0);
                let ink = Placement { left, right, top: left, bottom: right };
                let (x, y, extent) = ink.padded(100.0).unwrap().unwrap();
                assert_eq!((x, extent.width), (y, extent.height));
                for clear in [left - x, x + f64::from(extent.width) - right] {
                    assert!((1.0..2.0).contains(&clear), "{clear}");
                }
                assert!(ink.padded(f64::from(extent.width) - 1.0).is_err());
            }
        }
        assert!(Placement { left: 1.0, right: 1.0, top: 0.0, bottom: 9.0 }.padded(100.0).unwrap().is_none());
    }

    #[test]
    fn resizing_keeps_the_total_ink_and_leaves_the_surroundings_clear() {
        let source = |x: usize, y: usize| [(x * 23 + y * 7) as u8, 200, 0, 255];
        let total: f64 = (0..9 * 9).map(|at| f64::from(source(at % 9, at / 9)[0])).sum();
        for step in [0.5, 1.0, 1.7, 3.0] {
            for shift in [0.0, 0.25, 0.5] {
                let extent = Extent { width: 24, height: 24 };
                let out = place([9, 9], source, extent, [-(1.0 + shift) * step - spill(step); 2], step);
                let sum: f64 = out.chunks_exact(4).map(|pixel| f64::from(pixel[0])).sum();
                assert!((sum * step * step / total - 1.0).abs() < 0.02, "step {step} shift {shift}");
                assert!(out[..24 * 4].iter().all(|&value| value == 0), "the first row is outside the ink");
                assert!(out.chunks_exact(4).all(|pixel| pixel[0] <= pixel[3] && pixel[1] <= pixel[3]));
            }
        }
        // Enlarging blends neighbours, so an edge between two pixels is a ramp.
        let ramp = place([2, 1], |x, _| [x as u8 * 200; 4], Extent { width: 4, height: 1 }, [0.5, 0.0], 0.25);
        assert!(ramp.chunks_exact(4).is_sorted_by(|a, b| a[0] < b[0]), "{ramp:?}");
        // At its own size, a bitmap is copied.
        let copy = place([9, 9], source, Extent { width: 9, height: 9 }, [0.0; 2], 1.0);
        assert!(copy.chunks_exact(4).enumerate().all(|(at, pixel)| pixel == source(at % 9, at / 9)));
    }
}
