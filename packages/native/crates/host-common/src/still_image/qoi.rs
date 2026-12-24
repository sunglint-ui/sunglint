//! QOI 1.0 (<https://qoiformat.org/qoi-specification.pdf>).

use super::raster::{Bitmap, Rgba, area};
use super::{Error, OVERSTATED, Result};

const TRUNCATED: Error = Error::Malformed("the QOI data ends early");
/// One byte encodes at most this many pixels.
const LONGEST_RUN: usize = 62;

pub(super) fn decode(bytes: &[u8]) -> Result<Bitmap> {
    let (header, mut data) = bytes.split_at_checked(14).ok_or(TRUNCATED)?;
    if !header.starts_with(b"qoif") {
        return Err(Error::Malformed("missing the QOI signature"));
    }
    let size = |at: usize| u32::from_be_bytes([header[at], header[at + 1], header[at + 2], header[at + 3]]);
    let (width, height) = (size(4), size(8));
    let opaque = match header[12] {
        3 => true,
        4 => false,
        _ => return Err(Error::Malformed("QOI images have three or four channels")),
    };
    let count = area(width, height)?;
    if data.len().saturating_mul(LONGEST_RUN) < count {
        return Err(OVERSTATED);
    }

    let mut seen = [[0_u8; 4]; 64];
    let mut pixel: Rgba = [0, 0, 0, 255];
    let mut pixels = Vec::with_capacity(count);
    while pixels.len() < count {
        let (&tag, rest) = data.split_first().ok_or(TRUNCATED)?;
        data = rest;
        let mut run = 1;
        match (tag, tag >> 6) {
            (0xfe, _) => {
                let (&rgb, rest) = data.split_first_chunk::<3>().ok_or(TRUNCATED)?;
                pixel = [rgb[0], rgb[1], rgb[2], pixel[3]];
                data = rest;
            }
            (0xff, _) => {
                let (&rgba, rest) = data.split_first_chunk::<4>().ok_or(TRUNCATED)?;
                pixel = rgba;
                data = rest;
            }
            (_, 0) => pixel = seen[usize::from(tag)],
            (_, 1) => {
                let delta = |shift: u8| ((tag >> shift) & 3).wrapping_sub(2);
                pixel = [
                    pixel[0].wrapping_add(delta(4)),
                    pixel[1].wrapping_add(delta(2)),
                    pixel[2].wrapping_add(delta(0)),
                    pixel[3],
                ];
            }
            (_, 2) => {
                let (&luma, rest) = data.split_first().ok_or(TRUNCATED)?;
                data = rest;
                let green = (tag & 0x3f).wrapping_sub(32);
                pixel = [
                    pixel[0].wrapping_add(green).wrapping_add(luma >> 4).wrapping_sub(8),
                    pixel[1].wrapping_add(green),
                    pixel[2].wrapping_add(green).wrapping_add(luma & 0xf).wrapping_sub(8),
                    pixel[3],
                ];
            }
            _ => run = usize::from(tag & 0x3f) + 1,
        }
        let [r, g, b, a] = pixel.map(usize::from);
        seen[(r * 3 + g * 5 + b * 7 + a * 11) % 64] = pixel;
        let shown = if opaque { [pixel[0], pixel[1], pixel[2], 255] } else { pixel };
        pixels.extend(std::iter::repeat_n(shown, run.min(count - pixels.len())));
    }
    Ok(Bitmap { width, height, pixels })
}
