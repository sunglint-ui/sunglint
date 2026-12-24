//! Truevision TGA 2.0: colour-mapped, true-colour and grey images, raw or run-length encoded.

use super::raster::{Bitmap, Rgba, area, normalize};
use super::{Error, OVERSTATED, Result};

const TRUNCATED: Error = Error::Malformed("the TGA data ends early");
const UNKNOWN_DEPTH: Error = Error::Malformed("unknown TGA pixel depth");
const HEADER: usize = 18;
/// One run-length packet covers at most this many pixels.
const LONGEST_RUN: usize = 128;

/// Whether the header describes an image this module reads.
pub(super) fn plausible(bytes: &[u8]) -> bool {
    let Some(header) = bytes.first_chunk::<HEADER>() else { return false };
    let sized = (header[12] | header[13]) != 0 && (header[14] | header[15]) != 0;
    let depth = match header[2] & !8 {
        1 => header[1] == 1 && matches!(header[7], 15 | 16 | 24 | 32) && matches!(header[16], 8 | 16),
        2 => matches!(header[16], 15 | 16 | 24 | 32),
        3 => matches!(header[16], 8 | 16),
        _ => false,
    };
    sized && depth && header[1] <= 1 && header[17] >> 6 == 0
}

pub(super) fn decode(bytes: &[u8]) -> Result<Bitmap> {
    let (header, rest) = bytes.split_at_checked(HEADER).ok_or(TRUNCATED)?;
    let word = |at: usize| u16::from_le_bytes([header[at], header[at + 1]]);
    let kind = header[2] & 7;
    let compressed = header[2] & 8 != 0;
    if !plausible(bytes) {
        return Err(Error::Malformed("unknown TGA image type"));
    }
    let (width, height) = (u32::from(word(12)), u32::from(word(14)));
    let count = area(width, height)?;
    let (depth, descriptor) = (header[16], header[17]);
    let mut data = rest.get(usize::from(header[0])..).ok_or(TRUNCATED)?;

    let mut map = Vec::new();
    if header[1] == 1 {
        let entry = usize::from(header[7]).div_ceil(8);
        let (table, rest) = data.split_at_checked(entry * usize::from(word(5))).ok_or(TRUNCATED)?;
        data = rest;
        if kind == 1 {
            let read = color(header[7], 8)?;
            map = table.chunks_exact(entry).map(read).collect();
        }
    }
    let first = usize::from(word(3));
    let size = usize::from(depth).div_ceil(8);
    let alpha_bits = descriptor & 0xf;
    let read: Box<dyn Fn(&[u8]) -> Rgba> = match (kind, depth) {
        // An index outside the map is black, as other decoders show it.
        (1, 8) => Box::new(|raw| entry(&map, usize::from(raw[0]), first)),
        (1, 16) => Box::new(|raw| entry(&map, usize::from(u16::from_le_bytes([raw[0], raw[1]])), first)),
        (2, _) => Box::new(color(depth, alpha_bits)?),
        (3, 8) => Box::new(|raw| [raw[0], raw[0], raw[0], 255]),
        (3, 16) => Box::new(|raw| [raw[0], raw[0], raw[0], raw[1]]),
        _ => return Err(UNKNOWN_DEPTH),
    };

    let mut pixels: Vec<Rgba> = Vec::new();
    if compressed {
        if data.len().saturating_mul(LONGEST_RUN) < count {
            return Err(OVERSTATED);
        }
        pixels.reserve_exact(count);
        while pixels.len() < count {
            let (&packet, rest) = data.split_first().ok_or(TRUNCATED)?;
            // A packet may cross rows, but not the end of the image.
            let length = (usize::from(packet & 0x7f) + 1).min(count - pixels.len());
            let repeated = packet & 0x80 != 0;
            let (raw, rest) = rest.split_at_checked(if repeated { size } else { size * length }).ok_or(TRUNCATED)?;
            data = rest;
            if repeated {
                pixels.extend(std::iter::repeat_n(read(raw), length));
            } else {
                pixels.extend(raw.chunks_exact(size).map(&read));
            }
        }
    } else {
        let raw = data.get(..size * count).ok_or(TRUNCATED)?;
        pixels.extend(raw.chunks_exact(size).map(&read));
    }
    // Many writers store an unused, all-zero alpha channel.
    if pixels.iter().all(|pixel| pixel[3] == 0) {
        pixels.iter_mut().for_each(|pixel| pixel[3] = 255);
    }
    // Bit 4 stores rows right to left. Without bit 5 the bottom row comes first.
    if descriptor & 0x10 != 0 {
        pixels.chunks_exact_mut(width as usize).for_each(<[Rgba]>::reverse);
    }
    if descriptor & 0x20 == 0 {
        let row = width as usize;
        for top in 0..height as usize / 2 {
            let (above, below) = pixels.split_at_mut((height as usize - 1 - top) * row);
            above[top * row..][..row].swap_with_slice(&mut below[..row]);
        }
    }
    Ok(Bitmap { width, height, pixels })
}

fn entry(map: &[Rgba], index: usize, first: usize) -> Rgba {
    index.checked_sub(first).and_then(|index| map.get(index)).copied().unwrap_or([0, 0, 0, 255])
}

/// Reader for one little-endian BGR(A) value.
fn color(depth: u8, alpha_bits: u8) -> Result<fn(&[u8]) -> Rgba> {
    fn high_color(raw: &[u8]) -> Rgba {
        let value = u32::from(u16::from_le_bytes([raw[0], raw[1]]));
        let channel = |shift: u32| normalize((value >> shift) & 31, 31);
        [channel(10), channel(5), channel(0), 255]
    }
    Ok(match (depth, alpha_bits) {
        (16, 1) => |raw| {
            let [r, g, b, _] = high_color(raw);
            [r, g, b, if raw[1] & 0x80 != 0 { 255 } else { 0 }]
        },
        (15 | 16, _) => high_color,
        (24, _) => |raw| [raw[2], raw[1], raw[0], 255],
        (32, _) => |raw| [raw[2], raw[1], raw[0], raw[3]],
        _ => return Err(UNKNOWN_DEPTH),
    })
}
