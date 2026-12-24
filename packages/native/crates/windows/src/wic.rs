use std::ptr::null;

use windows::Win32::Foundation::{E_INVALIDARG, E_OUTOFMEMORY, RPC_E_CHANGED_MODE};
use windows::Win32::Graphics::Imaging::*;
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PropVariantClear};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
    IStream,
};
use windows::Win32::System::Variant::VT_UI2;
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows::core::{Error, IUnknown, Interface, Result, w};

use crate::text_api::Extent;

const MAX_DECODED_PIXELS: f64 = (16 * 1024 * 1024) as f64;

pub(crate) struct Apartment {
    initialized: bool,
}

impl Apartment {
    pub(crate) fn new() -> Result<Self> {
        let status = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if status == RPC_E_CHANGED_MODE {
            return Ok(Self { initialized: false });
        }
        status.ok()?;
        Ok(Self { initialized: true })
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        if self.initialized {
            unsafe { CoUninitialize() };
        }
    }
}

pub(crate) fn factory() -> Result<IWICImagingFactory> {
    unsafe {
        CoCreateInstance(
            &CLSID_WICImagingFactory,
            None::<&IUnknown>,
            CLSCTX_INPROC_SERVER,
        )
    }
}

fn fit(extent: Extent, limit: u32) -> Result<Extent> {
    if extent.width == 0 || extent.height == 0 {
        return Err(Error::new(E_INVALIDARG, "The bitmap has no pixels."));
    }
    let width = f64::from(extent.width);
    let height = f64::from(extent.height);
    let limit = f64::from(limit);
    let scale = 1.0_f64
        .min(limit / width)
        .min(limit / height)
        .min((MAX_DECODED_PIXELS / width / height).sqrt());
    Ok(Extent {
        width: ((width * scale) as u32).max(1),
        height: ((height * scale) as u32).max(1),
    })
}

pub(crate) struct Bitmap {
    pub(crate) extent: Extent,
    source: IWICBitmapSource,
    _decoder: IWICBitmapDecoder,
    _stream: IStream,
    _apartment: Apartment,
}

impl Bitmap {
    pub(crate) fn decode(bytes: &[u8], limit: u32) -> Result<Self> {
        let apartment = Apartment::new()?;
        let imaging = factory()?;
        // The stream owns its bytes so that lazy WIC decoders can seek safely.
        let stream = unsafe { SHCreateMemStream(Some(bytes)) }
            .ok_or_else(|| Error::new(E_OUTOFMEMORY, "Could not allocate a WIC image stream."))?;
        let decoder = unsafe {
            imaging.CreateDecoderFromStream(&stream, null(), WICDecodeMetadataCacheOnDemand)?
        };
        let frame = unsafe { decoder.GetFrame(0)? };
        let mut source: IWICBitmapSource = frame.cast()?;
        let orientation = orientation(&frame);
        if orientation != WICBitmapTransformRotate0 {
            let rotated = unsafe { imaging.CreateBitmapFlipRotator()? };
            unsafe { rotated.Initialize(&source, orientation)? };
            source = rotated.cast()?;
        }
        let (mut width, mut height) = (0, 0);
        unsafe { source.GetSize(&mut width, &mut height)? };
        let extent = fit(Extent { width, height }, limit)?;
        let converter = unsafe { imaging.CreateFormatConverter()? };
        unsafe {
            converter.Initialize(
                &source,
                &GUID_WICPixelFormat32bppPBGRA,
                WICBitmapDitherTypeNone,
                None::<&IWICPalette>,
                0.0,
                WICBitmapPaletteTypeCustom,
            )?;
        }
        source = converter.cast()?;
        if extent.width != width || extent.height != height {
            let scaled = unsafe { imaging.CreateBitmapScaler()? };
            unsafe {
                scaled.Initialize(
                    &source,
                    extent.width,
                    extent.height,
                    WICBitmapInterpolationModeFant,
                )?;
            }
            source = scaled.cast()?;
        }
        Ok(Self {
            extent,
            source,
            _decoder: decoder,
            _stream: stream,
            _apartment: apartment,
        })
    }

    pub(crate) fn copy_pixels(&self, pixels: &mut [u8]) -> Result<()> {
        copy_rgba(&self.source, self.extent, pixels)
    }
}

pub(crate) fn copy_rgba(
    source: &IWICBitmapSource,
    extent: Extent,
    pixels: &mut [u8],
) -> Result<()> {
    if pixels.len() != extent.bytes() {
        return Err(Error::new(E_INVALIDARG, "Invalid WIC pixel buffer size."));
    }
    unsafe { source.CopyPixels(null(), extent.width * 4, pixels)? };
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Ok(())
}

fn orientation(frame: &IWICBitmapFrameDecode) -> WICBitmapTransformOptions {
    let Ok(metadata) = (unsafe { frame.GetMetadataQueryReader() }) else {
        return WICBitmapTransformRotate0;
    };
    for path in [w!("/app1/ifd/{ushort=274}"), w!("/ifd/{ushort=274}")] {
        let mut property = PROPVARIANT::default();
        let tag = unsafe {
            let found = metadata.GetMetadataByName(path, &mut property).is_ok();
            let tag = if found && property.Anonymous.Anonymous.vt == VT_UI2 {
                property.Anonymous.Anonymous.Anonymous.uiVal
            } else {
                1
            };
            let _ = PropVariantClear(&mut property);
            tag
        };
        match tag {
            2 => return WICBitmapTransformFlipHorizontal,
            3 => return WICBitmapTransformRotate180,
            4 => return WICBitmapTransformFlipVertical,
            5 => {
                return WICBitmapTransformOptions(
                    WICBitmapTransformRotate90.0 | WICBitmapTransformFlipHorizontal.0,
                );
            }
            6 => return WICBitmapTransformRotate90,
            7 => {
                return WICBitmapTransformOptions(
                    WICBitmapTransformRotate90.0 | WICBitmapTransformFlipVertical.0,
                );
            }
            8 => return WICBitmapTransformRotate270,
            _ => {}
        }
    }
    WICBitmapTransformRotate0
}
