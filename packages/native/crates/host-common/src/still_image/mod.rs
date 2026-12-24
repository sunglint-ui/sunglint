//! Decoders for still images that a system decoder may reject: QOI, TGA and Netpbm.
//!
//! One `decodeBitmap` call moves through fixed stages:
//!
//! ```text
//! system decoder --ok-------------------------------------------> Bitmap
//!      | rejected
//!      v
//! Format::of --unknown--> the system decoder's error
//!      | known
//!      v
//! header -> pixels -> upright -> fitted ------------------------> Bitmap
//! ```
//!
//! The system goes first, so these decoders never change an image it can already show.
//! A header is checked against the pixel limit and the input length before pixels are allocated.

mod pnm;
mod qoi;
mod raster;
mod tga;

use napi_sys::{TypedarrayType, napi_env, napi_value};

use crate::js::Object;
use crate::node_api::{Call, Result as NativeResult, byte_array};
use crate::text_api::dimension;

pub use raster::{Bitmap, MAX_SOURCE_PIXELS};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Qoi,
    Pnm,
    Tga,
}

impl Format {
    /// Recognise a format from its first bytes. TGA has no signature, so its header must be plausible.
    pub fn of(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(b"qoif") {
            Some(Self::Qoi)
        } else if matches!(bytes, [b'P', b'1'..=b'7', next, ..] if next.is_ascii_whitespace() || *next == b'#') {
            Some(Self::Pnm)
        } else if tga::plausible(bytes) {
            Some(Self::Tga)
        } else {
            None
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// The bytes do not follow the format, or end early.
    Malformed(&'static str),
    TooLarge,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Malformed(reason) => write!(f, "Malformed image: {reason}."),
            Self::TooLarge => f.write_str("The image has too many pixels."),
        }
    }
}

impl std::error::Error for Error {}

/// Raised before pixels are allocated, so a short file cannot reserve a large buffer.
const OVERSTATED: Error = Error::Malformed("the header claims more pixels than the file holds");

type Result<T> = std::result::Result<T, Error>;

/// Decode one still image and shrink it so neither side exceeds `limit`.
pub fn decode(format: Format, bytes: &[u8], limit: u32) -> Result<Bitmap> {
    let bitmap = match format {
        Format::Qoi => qoi::decode(bytes),
        Format::Pnm => pnm::decode(bytes),
        Format::Tga => tga::decode(bytes),
    }?;
    Ok(bitmap.fitted(limit.max(1)))
}

/// Run the system decoder, then these decoders when it rejects a format they know.
pub fn decode_bitmap(
    call: Call<2>,
    system: impl FnOnce(napi_env, &[u8], u32) -> NativeResult<napi_value>,
) -> NativeResult<napi_value> {
    let env = call.env;
    let bytes = unsafe { call.array::<u8>(0, TypedarrayType::uint8_array)? };
    if bytes.is_empty() || bytes.len() > u32::MAX as usize {
        return Err("Invalid encoded bitmap bytes.".into());
    }
    let limit = dimension(env, call.args[1])?;
    system(env, bytes, limit).or_else(|error| {
        decoded_object(env, &decode(Format::of(bytes).ok_or(error)?, bytes, limit)?)
    })
}

pub fn decoded_object(env: napi_env, bitmap: &Bitmap) -> NativeResult<napi_value> {
    let pixels = byte_array(env, bitmap.pixels.len() * 4, |out| {
        bitmap.write_premultiplied(out);
        Ok(())
    })?;
    bitmap_object(env, bitmap.width, bitmap.height, pixels)
}

/// The `{ width, height, pixels }` object that `decodeBitmap` returns.
pub fn bitmap_object(env: napi_env, width: u32, height: u32, pixels: napi_value) -> NativeResult<napi_value> {
    let result = Object::new(env)?;
    result.number(c"width", f64::from(width))?;
    result.number(c"height", f64::from(height))?;
    result.set(c"pixels", pixels)?;
    Ok(result.handle)
}
