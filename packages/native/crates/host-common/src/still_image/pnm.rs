//! Netpbm: PBM, PGM and PPM (`P1` to `P6`) and PAM (`P7`).

use super::raster::{Bitmap, area, normalize};
use super::{Error, OVERSTATED, Result};

const TRUNCATED: Error = Error::Malformed("the Netpbm data ends early");
const BAD_HEADER: Error = Error::Malformed("invalid Netpbm header");

struct Reader<'a> {
    bytes: &'a [u8],
}

impl<'a> Reader<'a> {
    fn skip_space(&mut self) {
        loop {
            self.bytes = self.bytes.trim_ascii_start();
            if !self.bytes.starts_with(b"#") {
                return;
            }
            self.line();
        }
    }

    fn line(&mut self) -> &'a [u8] {
        let end = self.bytes.iter().position(|&byte| byte == b'\n').unwrap_or(self.bytes.len());
        let line = &self.bytes[..end];
        self.bytes = self.bytes.get(end + 1..).unwrap_or_default();
        line
    }

    fn number(&mut self) -> Result<u32> {
        self.skip_space();
        let end = self.bytes.iter().position(|byte| !byte.is_ascii_digit()).unwrap_or(self.bytes.len());
        let (digits, rest) = self.bytes.split_at(end);
        self.bytes = rest;
        if digits.is_empty() && rest.is_empty() {
            return Err(TRUNCATED);
        }
        parse(digits)
    }

    /// Plain PBM digits need no space between them.
    fn bit(&mut self) -> Result<u32> {
        self.skip_space();
        let (&bit, rest) = self.bytes.split_first().ok_or(TRUNCATED)?;
        self.bytes = rest;
        match bit {
            b'0' => Ok(0),
            b'1' => Ok(1),
            _ => Err(Error::Malformed("invalid Netpbm digit")),
        }
    }
}

fn parse(digits: &[u8]) -> Result<u32> {
    std::str::from_utf8(digits).ok().and_then(|digits| digits.parse().ok()).ok_or(BAD_HEADER)
}

struct Header {
    width: u32,
    height: u32,
    channels: usize,
    max: u32,
}

fn pam_header(reader: &mut Reader) -> Result<Header> {
    let mut header = Header { width: 0, height: 0, channels: 0, max: 0 };
    loop {
        if reader.bytes.is_empty() {
            return Err(TRUNCATED);
        }
        let mut words = reader.line().split(u8::is_ascii_whitespace).filter(|word| !word.is_empty());
        let name = words.next().unwrap_or_default();
        let mut value = || parse(words.next().unwrap_or_default());
        match name {
            b"WIDTH" => header.width = value()?,
            b"HEIGHT" => header.height = value()?,
            b"DEPTH" => header.channels = value()? as usize,
            b"MAXVAL" => header.max = value()?,
            b"ENDHDR" => return Ok(header),
            // Blank lines, comments and TUPLTYPE, whose meaning follows from the depth.
            _ => {}
        }
    }
}

pub(super) fn decode(bytes: &[u8]) -> Result<Bitmap> {
    let (&[b'P', kind @ b'1'..=b'7'], rest) = bytes.split_first_chunk::<2>().ok_or(TRUNCATED)? else {
        return Err(Error::Malformed("missing the Netpbm signature"));
    };
    let mut reader = Reader { bytes: rest };
    let bitmap = matches!(kind, b'1' | b'4');
    let header = if kind == b'7' {
        reader.line();
        pam_header(&mut reader)?
    } else {
        Header {
            width: reader.number()?,
            height: reader.number()?,
            channels: if matches!(kind, b'3' | b'6') { 3 } else { 1 },
            max: if bitmap { 1 } else { reader.number()? },
        }
    };
    let Header { width, height, channels, max } = header;
    let count = area(width, height)?;
    if !(1..=65535).contains(&max) || !(1..=4).contains(&channels) {
        return Err(BAD_HEADER);
    }

    let total = count * channels;
    let mut samples = Vec::new();
    if kind <= b'3' {
        // Every plain sample takes at least one byte.
        if reader.bytes.len() < total {
            return Err(OVERSTATED);
        }
        samples.reserve_exact(total);
        for _ in 0..total {
            samples.push(if bitmap { reader.bit()? ^ 1 } else { reader.number()? });
        }
        let samples: Vec<u8> = samples.into_iter().map(|value| normalize(value, max)).collect();
        return Ok(paint(width, height, channels, &samples));
    }
    // One whitespace byte separates the header of the binary forms from their data.
    let data = if kind == b'7' { reader.bytes } else { reader.bytes.get(1..).ok_or(TRUNCATED)? };
    let samples: Vec<u8> = if bitmap {
        let stride = (width as usize).div_ceil(8);
        let rows = data.get(..stride * height as usize).ok_or(TRUNCATED)?;
        rows.chunks_exact(stride)
            .flat_map(|row| (0..width as usize).map(|x| if row[x / 8] & (0x80 >> (x % 8)) != 0 { 0 } else { 255 }))
            .collect()
    } else if max < 256 {
        data.get(..total).ok_or(TRUNCATED)?.iter().map(|&value| normalize(u32::from(value), max)).collect()
    } else {
        data.get(..total * 2)
            .ok_or(TRUNCATED)?
            .chunks_exact(2)
            .map(|pair| normalize(u32::from(u16::from_be_bytes([pair[0], pair[1]])), max))
            .collect()
    };
    Ok(paint(width, height, channels, &samples))
}

fn paint(width: u32, height: u32, channels: usize, samples: &[u8]) -> Bitmap {
    let pixels = samples
        .chunks_exact(channels)
        .map(|pixel| match *pixel {
            [v] => [v, v, v, 255],
            [v, a] => [v, v, v, a],
            [r, g, b] => [r, g, b, 255],
            [r, g, b, a] => [r, g, b, a],
            _ => unreachable!("the header allows one to four channels"),
        })
        .collect();
    Bitmap { width, height, pixels }
}
