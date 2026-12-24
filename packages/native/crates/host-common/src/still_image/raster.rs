use super::{Error, Result};

pub(super) type Rgba = [u8; 4];

/// Largest image read into memory. Decoding needs about eight bytes per source pixel.
pub const MAX_SOURCE_PIXELS: u64 = 1 << 27;
/// Largest image handed to a host, the same bound the system decoders use.
const MAX_OUTPUT_PIXELS: f64 = (16 * 1024 * 1024) as f64;

/// A decoded image as straight RGBA, top row first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<Rgba>,
}

impl Bitmap {
    /// Write the pixels as premultiplied RGBA. `out` holds four bytes per pixel.
    pub fn write_premultiplied(&self, out: &mut [u8]) {
        for (out, &[r, g, b, a]) in out.chunks_exact_mut(4).zip(&self.pixels) {
            out.copy_from_slice(&[scale(r, a), scale(g, a), scale(b, a), a]);
        }
    }
}

/// `value * by / 255`, rounded.
fn scale(value: u8, by: u8) -> u8 {
    ((u32::from(value) * u32::from(by) + 127) / 255) as u8
}

/// `value` out of `max`, as a byte.
pub(super) fn normalize(value: u32, max: u32) -> u8 {
    ((u64::from(value.min(max)) * 255 + u64::from(max) / 2) / u64::from(max)) as u8
}

/// Reject empty and oversized images, and return the pixel count.
pub(super) fn area(width: u32, height: u32) -> Result<usize> {
    if width == 0 || height == 0 {
        return Err(Error::Malformed("the image has no pixels"));
    }
    let pixels = u64::from(width) * u64::from(height);
    if pixels > MAX_SOURCE_PIXELS {
        return Err(Error::TooLarge);
    }
    Ok(pixels as usize)
}

/// The source pixels one output pixel covers, with the covered share of each.
struct Span {
    first: usize,
    weights: Vec<f32>,
}

fn spans(source: u32, target: u32) -> Vec<Span> {
    let ratio = f64::from(source) / f64::from(target);
    (0..target)
        .map(|index| {
            let from = f64::from(index) * ratio;
            let to = (from + ratio).min(f64::from(source));
            let first = (from as usize).min(source as usize - 1);
            let end = (to.ceil() as usize).clamp(first + 1, source as usize);
            let weights = (first..end)
                .map(|pixel| (to.min(pixel as f64 + 1.0) - from.max(pixel as f64)).max(0.0) as f32)
                .collect();
            Span { first, weights }
        })
        .collect()
}

impl Bitmap {
    /// Shrink by area averaging. Colour is weighted by alpha, so transparent pixels add none.
    pub fn fitted(self, limit: u32) -> Self {
        let (width, height) = (f64::from(self.width), f64::from(self.height));
        let factor = 1.0_f64
            .min(f64::from(limit) / width)
            .min(f64::from(limit) / height)
            .min((MAX_OUTPUT_PIXELS / width / height).sqrt());
        let target = |side: f64| ((side * factor) as u32).max(1);
        let (columns, rows) = (target(width), target(height));
        if (columns, rows) == (self.width, self.height) {
            return self;
        }
        let across = spans(self.width, columns);
        let mut pixels = Vec::with_capacity(columns as usize * rows as usize);
        // Red, green and blue times alpha, alpha, and the covered area.
        let mut line = vec![[0.0_f32; 5]; columns as usize];
        for down in spans(self.height, rows) {
            line.fill([0.0; 5]);
            for (row, &share) in down.weights.iter().enumerate() {
                let source = &self.pixels[(down.first + row) * self.width as usize..][..self.width as usize];
                for (sum, span) in line.iter_mut().zip(&across) {
                    for (&[r, g, b, a], &weight) in source[span.first..].iter().zip(&span.weights) {
                        let weight = weight * share;
                        let alpha = f32::from(a) * weight;
                        sum[0] += f32::from(r) * alpha;
                        sum[1] += f32::from(g) * alpha;
                        sum[2] += f32::from(b) * alpha;
                        sum[3] += alpha;
                        sum[4] += weight;
                    }
                }
            }
            pixels.extend(line.iter().map(|&[r, g, b, alpha, area]| {
                if alpha <= 0.0 {
                    return [0; 4];
                }
                let round = |value: f32| (value + 0.5) as u8;
                [round(r / alpha), round(g / alpha), round(b / alpha), round(alpha / area)]
            }));
        }
        Self { width: columns, height: rows, pixels }
    }
}
