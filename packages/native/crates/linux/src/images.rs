//! Decodes still images. Linux has no decoder that every desktop shares, so these are built in.

use std::io::Cursor;

use image::{DynamicImage, ImageDecoder, ImageReader};
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};
use sunglint_host_common::still_image::{Bitmap, MAX_SOURCE_PIXELS};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// The first frame, upright, in sRGB and no larger than `limit`.
pub(crate) fn decode(bytes: &[u8], limit: u32) -> Result<Bitmap> {
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut decoder = reader.into_decoder()?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > MAX_SOURCE_PIXELS {
        return Err("The image has too many pixels.".into());
    }
    // A damaged tag should not hide the image.
    let orientation = decoder.orientation().ok();
    let profile = decoder.icc_profile().ok().flatten();
    let mut image = DynamicImage::from_decoder(decoder)?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    let image = image.into_rgba8();
    let mut bitmap = Bitmap {
        width: image.width(),
        height: image.height(),
        pixels: image.as_raw().chunks_exact(4).map(|pixel| [pixel[0], pixel[1], pixel[2], pixel[3]]).collect(),
    }
    .fitted(limit);
    if let Some(profile) = profile {
        convert_to_srgb(&mut bitmap, &profile);
    }
    Ok(bitmap)
}

/// Leaves the colours alone if the profile is damaged or not for RGB.
fn convert_to_srgb(bitmap: &mut Bitmap, profile: &[u8]) {
    let Ok(profile) = ColorProfile::new_from_slice(profile) else { return };
    if profile.color_space != DataColorSpace::Rgb {
        return;
    }
    let options = TransformOptions::default();
    let Ok(transform) = profile.create_transform_8bit(Layout::Rgba, &ColorProfile::new_srgb(), Layout::Rgba, options)
    else {
        return;
    };
    let source = bitmap.pixels.clone();
    if transform.transform(source.as_flattened(), bitmap.pixels.as_flattened_mut()).is_err() {
        bitmap.pixels = source;
    }
}

#[cfg(test)]
mod tests {
    use image::codecs::png::PngEncoder;
    use image::{ExtendedColorType, ImageEncoder, ImageFormat, RgbImage, RgbaImage};

    use super::*;

    const NO_LIMIT: u32 = 16384;

    fn picture() -> RgbaImage {
        RgbaImage::from_fn(5, 3, |x, y| image::Rgba([x as u8 * 50, y as u8 * 90, 7, if x == 4 { 0 } else { 255 }]))
    }

    #[test]
    fn lossless_formats_keep_their_pixels() {
        let picture = picture();
        for format in [ImageFormat::Png, ImageFormat::Tiff, ImageFormat::WebP, ImageFormat::Ico, ImageFormat::Bmp] {
            let mut bytes = Cursor::new(Vec::new());
            picture.write_to(&mut bytes, format).unwrap();
            let bitmap = decode(bytes.get_ref(), NO_LIMIT).unwrap();
            assert_eq!((bitmap.width, bitmap.height), (5, 3), "{format:?}");
            assert_eq!(bitmap.pixels.as_flattened(), picture.as_raw().as_slice(), "{format:?}");
        }
    }

    #[test]
    fn a_colour_profile_changes_colours_and_a_damaged_one_does_not() {
        let red = RgbImage::from_pixel(1, 1, image::Rgb([200, 40, 40]));
        let encode = |profile: Vec<u8>| {
            let mut bytes = Vec::new();
            let mut encoder = PngEncoder::new(&mut bytes);
            encoder.set_icc_profile(profile).unwrap();
            encoder.write_image(&red, 1, 1, ExtendedColorType::Rgb8).unwrap();
            decode(&bytes, NO_LIMIT).unwrap().pixels[0]
        };
        let wide = encode(ColorProfile::new_display_p3().encode().unwrap());
        assert!(wide[0] > 205 && wide[1] < 35, "Display P3 red is stronger than sRGB red: {wide:?}");
        assert_eq!(encode(ColorProfile::new_srgb().encode().unwrap()), [200, 40, 40, 255]);
        assert_eq!(encode(vec![1, 2, 3]), [200, 40, 40, 255]);
        // A JPEG in CMYK is decoded to RGB, but keeps its CMYK profile.
        if let Ok(profile) = std::fs::read("/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc") {
            assert_eq!(encode(profile), [200, 40, 40, 255]);
        }
    }

    #[test]
    fn unknown_bytes_and_short_files_are_errors() {
        assert!(decode(b"not an image", NO_LIMIT).is_err());
        let mut bytes = Cursor::new(Vec::new());
        picture().write_to(&mut bytes, ImageFormat::Png).unwrap();
        for length in 0..bytes.get_ref().len() - 12 {
            assert!(decode(&bytes.get_ref()[..length], NO_LIMIT).is_err(), "{length} bytes");
        }
    }
}
