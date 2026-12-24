use std::cell::{Cell, OnceCell, RefCell};
use std::slice;
use std::sync::atomic::{AtomicU64, Ordering};

use windows::Win32::Foundation::E_FAIL;
use windows::Win32::Globalization::GetUserDefaultLocaleName;
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_PIXEL_FORMAT,
};
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::DirectWrite::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Imaging::{GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnLoad};
use windows::core::{BOOL, Error, Interface, PCWSTR, Result};
use windows_numerics::{Matrix3x2, Vector2};

use crate::shaped_lines::{FontLines, LineBudget};
use crate::text_api::{Extent, FontSpec, FontStyle};
use crate::text_measurement::Metrics;
use crate::wic::{self, Apartment};
use sunglint_text_core::{PlatformShaper, RunMetrics, ShapedRun};

pub(crate) struct Cluster<'a> {
    pub(crate) font: &'a Font,
    pub(crate) text: Vec<u16>,
    pub(crate) rtl: bool,
    pub(crate) extent: Extent,
    pub(crate) left: f32,
    pub(crate) top: f32,
    pub(crate) scale: f32,
}

struct SystemFonts {
    factory: IDWriteFactory2,
    collection: IDWriteFontCollection,
    fallback: IDWriteFontFallback,
}

impl SystemFonts {
    fn new() -> Result<Self> {
        let factory: IDWriteFactory2 = unsafe { DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)? };
        let mut collection = None;
        unsafe { factory.GetSystemFontCollection(&mut collection, false)? };
        let collection = collection
            .ok_or_else(|| Error::new(E_FAIL, "DirectWrite returned no system fonts."))?;
        let fallback = unsafe { factory.GetSystemFontFallback()? };
        Ok(Self {
            factory,
            collection,
            fallback,
        })
    }

    fn available_families(&self, names: Vec<Vec<u16>>) -> Result<Vec<Vec<u16>>> {
        let mut families = Vec::new();
        for name in names {
            let family = family_name(name);
            let mut exists = BOOL::default();
            let mut index = 0;
            unsafe {
                self.collection
                    .FindFamilyName(PCWSTR(family.as_ptr()), &mut index, &mut exists)?
            };
            if exists.as_bool() {
                families.push(family);
            }
        }
        if families.is_empty() {
            families.push(terminated("Segoe UI"));
        }
        Ok(families)
    }

    fn fallback_for(&self, families: &[Vec<u16>]) -> Result<IDWriteFontFallback> {
        if families.len() == 1 {
            return Ok(self.fallback.clone());
        }
        let remaining: Vec<_> = families[1..].iter().map(|family| family.as_ptr()).collect();
        let builder = unsafe { self.factory.CreateFontFallbackBuilder()? };
        unsafe {
            builder.AddMapping(
                &[DWRITE_UNICODE_RANGE {
                    first: 0,
                    last: 0x10ffff,
                }],
                &remaining,
                &self.collection,
                PCWSTR::null(),
                PCWSTR::null(),
                1.0,
            )?;
            builder.AddMappings(&self.fallback)?;
            builder.CreateFontFallback()
        }
    }
}

thread_local! {
    static SYSTEM_FONTS: OnceCell<SystemFonts> = const { OnceCell::new() };
    static DRAWING_FACTORY: OnceCell<ID2D1Factory> = const { OnceCell::new() };
    static LINES: RefCell<LineBudget<ShapedLine>> = const { RefCell::new(LineBudget::new()) };
}

pub(crate) fn clear_line_cache() -> usize {
    LINES.with_borrow_mut(LineBudget::clear)
}

pub(crate) fn shrink_line_cache(level: u32) -> usize {
    LINES.with_borrow_mut(|budget| budget.shrink(level))
}

#[derive(Clone)]
struct ShapedLine {
    layout: IDWriteTextLayout2,
    width: f32,
}

static NEXT_FONT_ID: AtomicU64 = AtomicU64::new(1);

pub(crate) struct Font {
    id: u64,
    factory: IDWriteFactory2,
    format: IDWriteTextFormat,
    fallback: IDWriteFontFallback,
    typography: Option<IDWriteTypography>,
    empty_size: bool,
    lines: FontLines<ShapedLine>,
    base_metrics: Cell<Option<(f64, f64)>>,
}

impl Font {
    pub(crate) fn new(spec: FontSpec) -> Result<Self> {
        SYSTEM_FONTS.with(|cache| {
            if cache.get().is_none() {
                let _ = cache.set(SystemFonts::new()?);
            }
            Self::create(cache.get().expect("initialized system fonts"), spec)
        })
    }

    fn create(system: &SystemFonts, spec: FontSpec) -> Result<Self> {
        let families = system.available_families(spec.families)?;
        let locale = locale_name(spec.locale);
        let empty_size = spec.size == 0.0;
        let size = if empty_size { 1.0 } else { spec.size as f32 };
        let format = unsafe {
            let format = system.factory.CreateTextFormat(
                PCWSTR(families[0].as_ptr()),
                &system.collection,
                DWRITE_FONT_WEIGHT(spec.weight as i32),
                match spec.style {
                    FontStyle::Normal => DWRITE_FONT_STYLE_NORMAL,
                    FontStyle::Italic => DWRITE_FONT_STYLE_ITALIC,
                    FontStyle::Oblique => DWRITE_FONT_STYLE_OBLIQUE,
                },
                DWRITE_FONT_STRETCH(spec.stretch as i32),
                size,
                PCWSTR(locale.as_ptr()),
            )?;
            format.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
            format
        };
        let fallback = system.fallback_for(&families)?;
        let typography = if spec.small_caps {
            let typography = unsafe { system.factory.CreateTypography()? };
            unsafe {
                typography.AddFontFeature(DWRITE_FONT_FEATURE {
                    nameTag: DWRITE_FONT_FEATURE_TAG_SMALL_CAPITALS,
                    parameter: 1,
                })?;
            }
            Some(typography)
        } else {
            None
        };
        Ok(Self {
            id: NEXT_FONT_ID.fetch_add(1, Ordering::Relaxed),
            factory: system.factory.clone(),
            format,
            fallback,
            typography,
            empty_size,
            lines: FontLines::new(&LINES),
            base_metrics: Cell::new(None),
        })
    }

    pub(crate) fn id(&self) -> u64 {
        self.id
    }

    pub(crate) fn base_extents(&self) -> (f64, f64) {
        if let Some(extents) = self.base_metrics.get() {
            return extents;
        }
        let extents = if self.empty_size {
            (0.0, 0.0)
        } else if let Ok(m) = self.measure(&[u16::from(b'H'), u16::from(b'g')], false, true, true) {
            (m.font_ascent.max(m.ascent), m.font_descent.max(m.descent))
        } else {
            (0.0, 0.0)
        };
        self.base_metrics.set(Some(extents));
        extents
    }

    fn shape(&self, text: &[u16], rtl: bool, kerning: bool) -> Result<ShapedLine> {
        self.lines
            .get_or_shape(text, rtl, kerning, || self.create_line(text, rtl, kerning))
    }

    fn create_line(&self, text: &[u16], rtl: bool, kerning: bool) -> Result<ShapedLine> {
        let layout: IDWriteTextLayout2 = unsafe {
            self.factory
                .CreateTextLayout(text, &self.format, 0.0, 0.0)?
        }
        .cast()?;
        unsafe {
            layout.SetFontFallback(&self.fallback)?;
            if rtl {
                layout.SetReadingDirection(DWRITE_READING_DIRECTION_RIGHT_TO_LEFT)?;
            }
            if !text.is_empty() {
                let range = DWRITE_TEXT_RANGE {
                    startPosition: 0,
                    length: text.len() as u32,
                };
                layout.SetPairKerning(kerning, range)?;
                if let Some(typography) = &self.typography {
                    layout.SetTypography(typography, range)?;
                }
            }
        }
        let mut metrics = DWRITE_TEXT_METRICS1::default();
        unsafe { layout.GetMetrics(&mut metrics)? };
        let width = metrics.Base.widthIncludingTrailingWhitespace;
        if rtl {
            // Fix the RTL leading edge at the advance before any consumer sees this layout.
            unsafe { layout.SetMaxWidth(width)? };
        }
        Ok(ShapedLine { layout, width })
    }

    // Distances from the logical leading edge of the same shaped line used by drawing.
    pub(crate) fn caret_advances(&self, text: &[u16], rtl: bool) -> Result<Vec<f64>> {
        let mut stops = vec![0.0; text.len() + 1];
        if self.empty_size || text.is_empty() {
            return Ok(stops);
        }
        let line = self.shape(text, rtl, true)?;
        let width = f64::from(line.width);
        let mut hit = Default::default();
        let (mut x, mut y) = (0.0, 0.0);
        for (i, stop) in stops.iter_mut().enumerate().take(text.len()).skip(1) {
            unsafe {
                line.layout
                    .HitTestTextPosition(i as u32, false, &mut x, &mut y, &mut hit)?
            };
            let x = f64::from(x);
            *stop = if rtl { width - x } else { x };
        }
        stops[text.len()] = width;
        Ok(stops)
    }

    pub(crate) fn measurements(
        &self,
        texts: Vec<Vec<u16>>,
        rtl: bool,
        kerning: bool,
        bounds: bool,
    ) -> Result<Vec<Metrics>> {
        texts
            .iter()
            .map(|text| self.measure(text, rtl, kerning, bounds))
            .collect()
    }

    pub(crate) fn measure(
        &self,
        text: &[u16],
        rtl: bool,
        kerning: bool,
        bounds: bool,
    ) -> Result<Metrics> {
        if self.empty_size {
            return Ok(Metrics::default());
        }
        let ShapedLine { layout, width } = self.shape(text, rtl, kerning)?;
        let mut metrics = Metrics {
            width: f64::from(width),
            ..Default::default()
        };
        if !bounds {
            return Ok(metrics);
        }
        let line = baseline(&layout)?;
        metrics.font_ascent = f64::from(line.baseline);
        metrics.font_descent = f64::from(line.height - line.baseline);
        let ink = unsafe { layout.GetOverhangMetrics()? };
        let right = f64::from(unsafe { layout.GetMaxWidth() } + ink.right);
        let bottom = f64::from(unsafe { layout.GetMaxHeight() } + ink.bottom);
        if right > -f64::from(ink.left) && bottom > -f64::from(ink.top) {
            metrics.left = f64::from(ink.left);
            metrics.right = right;
            metrics.ascent = f64::from(line.baseline + ink.top);
            metrics.descent = bottom - f64::from(line.baseline);
        }
        Ok(metrics)
    }
}

impl PlatformShaper for &Font {
    type FontKey = ();

    fn font_metrics(&self, (): ()) -> (f64, f64) {
        self.base_extents()
    }

    fn shape_run(
        &self,
        (): (),
        utf16: &[u16],
        rtl: bool,
        kerning: bool,
        need_ink: bool,
        _need_glyphs: bool,
    ) -> std::result::Result<ShapedRun, String> {
        let m = self
            .measure(utf16, rtl, kerning, need_ink)
            .map_err(|err| err.to_string())?;
        Ok(ShapedRun {
            metrics: RunMetrics {
                width: m.width,
                left: m.left,
                right: m.right,
                ascent: m.ascent,
                descent: m.descent,
                font_ascent: m.font_ascent,
                font_descent: m.font_descent,
            },
            has_ink: need_ink,
            glyphs: None,
        })
    }

    fn caret_advances(
        &self,
        (): (),
        utf16: &[u16],
        rtl: bool,
    ) -> std::result::Result<Vec<f64>, String> {
        Font::caret_advances(self, utf16, rtl).map_err(|err| err.to_string())
    }
}

impl Cluster<'_> {
    pub(crate) fn rasterize(&self, pixels: &mut [u8]) -> Result<()> {
        let _apartment = Apartment::new()?;
        let imaging = wic::factory()?;
        let bitmap = unsafe {
            imaging.CreateBitmap(
                self.extent.width,
                self.extent.height,
                &GUID_WICPixelFormat32bppPBGRA,
                WICBitmapCacheOnLoad,
            )?
        };
        let properties = D2D1_RENDER_TARGET_PROPERTIES {
            r#type: D2D1_RENDER_TARGET_TYPE_SOFTWARE,
            pixelFormat: D2D1_PIXEL_FORMAT {
                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
            },
            dpiX: 96.0,
            dpiY: 96.0,
            ..Default::default()
        };
        let drawing = drawing_factory()?;
        let target = unsafe { drawing.CreateWicBitmapRenderTarget(&bitmap, &properties)? };
        let clear = D2D1_COLOR_F {
            r: 0.0,
            g: 0.0,
            b: 0.0,
            a: 0.0,
        };
        let white = D2D1_COLOR_F {
            r: 1.0,
            g: 1.0,
            b: 1.0,
            a: 1.0,
        };
        let brush = unsafe { target.CreateSolidColorBrush(&white, None)? };
        let layout = self.font.shape(&self.text, self.rtl, true)?.layout;
        let origin = Vector2 {
            X: 0.0,
            Y: -baseline(&layout)?.baseline,
        };
        let transform = Matrix3x2 {
            M11: self.scale,
            M12: 0.0,
            M21: 0.0,
            M22: self.scale,
            M31: -self.left,
            M32: -self.top,
        };
        unsafe {
            target.BeginDraw();
            target.Clear(Some(&clear));
            target.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            target.SetTransform(&transform);
            target.DrawTextLayout(
                origin,
                &layout,
                &brush,
                D2D1_DRAW_TEXT_OPTIONS_NO_SNAP | D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT,
            );
            target.EndDraw(None, None)?;
        }
        drop(brush);
        drop(target);
        wic::copy_rgba(&bitmap, self.extent, pixels)
    }
}

fn baseline(layout: &IDWriteTextLayout2) -> Result<DWRITE_LINE_METRICS> {
    let mut line = DWRITE_LINE_METRICS::default();
    let mut count = 0;
    unsafe {
        layout.GetLineMetrics(Some(slice::from_mut(&mut line)), &mut count)?;
    }
    Ok(line)
}

fn drawing_factory() -> Result<ID2D1Factory> {
    DRAWING_FACTORY.with(|cache| {
        if let Some(factory) = cache.get() {
            return Ok(factory.clone());
        }
        let factory = unsafe { D2D1CreateFactory(D2D1_FACTORY_TYPE_MULTI_THREADED, None)? };
        Ok(cache.get_or_init(|| factory).clone())
    })
}

fn family_name(mut name: Vec<u16>) -> Vec<u16> {
    let lower = String::from_utf16_lossy(&name).to_ascii_lowercase();
    let generic = match lower.as_str() {
        "system-ui" | "ui-sans-serif" | "-apple-system" | "blinkmacsystemfont" => "Segoe UI",
        "sans-serif" => "Arial",
        "serif" => "Times New Roman",
        "ui-serif" => "Georgia",
        "monospace" | "ui-monospace" => "Consolas",
        "cursive" => "Segoe Script",
        "fantasy" => "Impact",
        _ => {
            name.push(0);
            return name;
        }
    };
    terminated(generic)
}

fn locale_name(mut locale: Vec<u16>) -> Vec<u16> {
    if !locale.is_empty() {
        locale.push(0);
        return locale;
    }
    // LOCALE_NAME_MAX_LENGTH from winnls.h includes the terminator.
    let mut name = [0u16; 85];
    let length = unsafe { GetUserDefaultLocaleName(&mut name) };
    if length > 0 {
        return name[..length as usize].to_vec();
    }
    terminated("en-US")
}

fn terminated(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}
