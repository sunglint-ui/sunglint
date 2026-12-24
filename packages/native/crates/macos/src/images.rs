use std::ptr;

use napi_sys::*;
use objc2_core_foundation::{
    CFBoolean, CFData, CFDictionary, CFNumber, CFString, CFType, kCFAllocatorNull,
};
use objc2_core_graphics::{CGBlendMode, CGContext, CGImage};
use objc2_image_io::{
    CGImageSource, kCGImagePropertyPixelHeight, kCGImagePropertyPixelWidth,
    kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform,
    kCGImageSourceThumbnailMaxPixelSize,
};

use crate::bitmap::{draw_rgba, rect};
use crate::dispatch;
use crate::node_api::{Result, byte_array};
use crate::still_image;
use crate::text_api::Extent;

const MAX_PIXELS: f64 = 16.0 * 1024.0 * 1024.0;

pub(crate) unsafe extern "C" fn decode_bitmap(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| still_image::decode_bitmap(call, decode_with_image_io))
}

fn decode_with_image_io(env: napi_env, bytes: &[u8], limit: u32) -> Result<napi_value> {
    // The ImageIO source and its image are dropped within this callback, so
    // the CFData can borrow the JS input for the entire decode and draw.
    let data = unsafe {
        CFData::with_bytes_no_copy(None, bytes.as_ptr(), bytes.len() as isize, kCFAllocatorNull)
    }
    .ok_or("Could not read the encoded bitmap.")?;
    let source = unsafe { CGImageSource::with_data(&data, None) }
        .ok_or("ImageIO could not open the bitmap.")?;
    if unsafe { source.count() } == 0 {
        return Err("ImageIO could not open the bitmap.".into());
    }
    let index = unsafe { source.primary_image_index() };
    let metadata = unsafe { source.properties_at_index(index, None) }
        .ok_or("ImageIO could not read the bitmap dimensions.")?;
    let width = metadata_dimension(&metadata, unsafe { kCGImagePropertyPixelWidth })?;
    let height = metadata_dimension(&metadata, unsafe { kCGImagePropertyPixelHeight })?;
    let size = CFNumber::new_i64(i64::from(thumbnail_size(width, height, limit)));
    let enabled = CFBoolean::new(true);
    let options = CFDictionary::<CFString, CFType>::from_slices(
        &unsafe {
            [
                kCGImageSourceCreateThumbnailFromImageAlways,
                kCGImageSourceCreateThumbnailWithTransform,
                kCGImageSourceThumbnailMaxPixelSize,
            ]
        },
        &[enabled.as_ref(), enabled.as_ref(), size.as_ref()],
    );
    let image = unsafe { source.thumbnail_at_index(index, Some(options.as_opaque())) }
        .ok_or("ImageIO could not decode the bitmap.")?;
    let extent = Extent {
        width: u32::try_from(CGImage::width(Some(&image)))?,
        height: u32::try_from(CGImage::height(Some(&image)))?,
    };
    if !(1..=limit).contains(&extent.width) || !(1..=limit).contains(&extent.height) {
        return Err("ImageIO returned an invalid bitmap size.".into());
    }
    let pixels = byte_array(env, extent.bytes(), |pixels| {
        draw_rgba(pixels, extent, |context| {
            CGContext::set_blend_mode(Some(context), CGBlendMode::Copy);
            CGContext::draw_image(Some(context), rect(extent), Some(&image));
            Ok(())
        })
    })?;
    still_image::bitmap_object(env, extent.width, extent.height, pixels)
}

fn metadata_dimension(properties: &CFDictionary, key: &CFString) -> Result<u32> {
    // ImageIO metadata contains retained CF objects. Check the value's runtime
    // type before reading it as a number.
    let value = unsafe {
        properties
            .value(ptr::from_ref(key).cast())
            .cast::<CFType>()
            .as_ref()
    };
    value
        .and_then(CFType::downcast_ref::<CFNumber>)
        .and_then(CFNumber::as_i64)
        .and_then(|value| u32::try_from(value).ok())
        .filter(|&value| value != 0)
        .ok_or_else(|| "Invalid bitmap metadata.".into())
}

fn thumbnail_size(width: u32, height: u32, limit: u32) -> u32 {
    let width = f64::from(width);
    let height = f64::from(height);
    let limit = f64::from(limit);
    let scale = 1.0_f64
        .min(limit / width)
        .min(limit / height)
        .min((MAX_PIXELS / width / height).sqrt());
    ((width.max(height) * scale) as u32).max(1)
}
