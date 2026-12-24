use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGColorSpace, CGContext, CGImageAlphaInfo, CGImageByteOrderInfo,
    kCGColorSpaceSRGB,
};

use crate::node_api::Result;
use crate::text_api::Extent;

pub(crate) fn rect(extent: Extent) -> CGRect {
    CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(f64::from(extent.width), f64::from(extent.height)),
    )
}

pub(crate) fn draw_rgba(
    pixels: &mut [u8],
    extent: Extent,
    draw: impl FnOnce(&CGContext) -> Result<()>,
) -> Result<()> {
    if pixels.len() != extent.bytes() {
        return Err("Invalid Core Graphics bitmap storage.".into());
    }
    let color = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))
        .ok_or("Could not create the sRGB color space.")?;
    let layout = CGImageByteOrderInfo::Order32Big.0 | CGImageAlphaInfo::PremultipliedLast.0;
    // Core Graphics writes into this slice. The context is released before the
    // caller can access the pixels again.
    let context = unsafe {
        CGBitmapContextCreate(
            pixels.as_mut_ptr().cast(),
            extent.width as usize,
            extent.height as usize,
            8,
            extent.width as usize * 4,
            Some(&color),
            layout,
        )
    }
    .ok_or("Could not create the Core Graphics RGBA bitmap.")?;
    draw(&context)
}
