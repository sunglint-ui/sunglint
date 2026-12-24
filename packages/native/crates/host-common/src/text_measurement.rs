use std::ptr::NonNull;

use crate::js::{Object, boolean, count, element, number, single_line};
use crate::node_api::{Call, Result, typed_array, value};
use crate::text_api::{FontSpec, unwrap_font};
use napi_sys::*;

pub trait PlatformFont: Sized + 'static {
    /// Marks the JS objects that hold this type.
    const TAG: napi_type_tag;
    fn new(spec: FontSpec) -> Result<Self>;
    /// Wraps every call that may touch a font.
    fn scoped<T>(run: impl FnOnce() -> T) -> T {
        run()
    }
    fn unwrap_from_js(env: napi_env, handle: napi_value) -> Result<NonNull<Self>> {
        unwrap_font(env, handle)
    }
    fn id(&self) -> u64;
    fn measure(&self, text: &[u16], rtl: bool, kerning: bool, bounds: bool) -> Result<Metrics>;
    fn measurements(
        &self,
        texts: Vec<Vec<u16>>,
        rtl: bool,
        kerning: bool,
        bounds: bool,
    ) -> Result<Vec<Metrics>>;
    fn caret_advances(&self, text: &[u16], rtl: bool) -> Result<Vec<f64>>;
    fn clear_line_cache() -> usize;
    fn shrink_line_cache(level: u32) -> usize;
}

#[derive(Clone, Copy, Default)]
pub struct Metrics {
    pub width: f64,
    pub left: f64,
    pub right: f64,
    pub ascent: f64,
    pub descent: f64,
    pub font_ascent: f64,
    pub font_descent: f64,
}

pub fn measure<F: PlatformFont, const BOUNDS: bool>(call: Call<4>) -> Result<napi_value> {
    let env = call.env;
    let [handle, text, rtl, kerning] = call.args;
    let text = single_line(env, text)?;
    let rtl = boolean(env, rtl)?;
    let kerning = boolean(env, kerning)?;
    // The argument handle roots the font through the measurement.
    let metrics = unsafe { F::unwrap_from_js(env, handle)?.as_ref() }.measure(&text, rtl, kerning, BOUNDS)?;
    if !BOUNDS {
        return value("create text advance", |out| unsafe {
            napi_create_double(env, metrics.width, out)
        });
    }
    let result = Object::new(env)?;
    result.number(c"width", metrics.width)?;
    result.number(c"actualBoundingBoxLeft", metrics.left)?;
    result.number(c"actualBoundingBoxRight", metrics.right)?;
    result.number(c"actualBoundingBoxAscent", metrics.ascent)?;
    result.number(c"actualBoundingBoxDescent", metrics.descent)?;
    result.number(c"fontBoundingBoxAscent", metrics.font_ascent)?;
    result.number(c"fontBoundingBoxDescent", metrics.font_descent)?;
    Ok(result.handle)
}

pub fn measure_many<F: PlatformFont, const BOUNDS: bool>(call: Call<4>) -> Result<napi_value> {
    let env = call.env;
    let [handle, array, rtl, kerning] = call.args;
    let face = F::unwrap_from_js(env, handle)?;
    let rtl = boolean(env, rtl)?;
    let kerning = boolean(env, kerning)?;
    let texts = (0..count(env, array)?)
        .map(|i| single_line(env, element(env, array, i)?))
        .collect::<Result<Vec<_>>>()?;
    let results = unsafe { face.as_ref() }.measurements(texts, rtl, kerning, BOUNDS)?;
    if BOUNDS {
        doubles(
            env,
            results.into_iter().map(|m| {
                [
                    m.width,
                    m.left,
                    m.right,
                    m.ascent,
                    m.descent,
                    m.font_ascent,
                    m.font_descent,
                ]
            }),
        )
    } else {
        doubles(env, results.into_iter().map(|m| [m.width]))
    }
}

pub fn carets<F: PlatformFont>(call: Call<3>) -> Result<napi_value> {
    let env = call.env;
    let [handle, text, rtl] = call.args;
    let text = single_line(env, text)?;
    let rtl = boolean(env, rtl)?;
    let advances = unsafe { F::unwrap_from_js(env, handle)?.as_ref() }.caret_advances(&text, rtl)?;
    doubles(env, advances.into_iter().map(|width| [width]))
}

pub fn clear_caches<F: PlatformFont>(call: Call<0>) -> Result<napi_value> {
    let evicted = F::clear_line_cache() + crate::text_core_napi::clear_core_cache();
    value("create cleared text cache count", |out| unsafe {
        napi_create_double(call.env, evicted as f64, out)
    })
}

pub fn shrink_caches<F: PlatformFont>(call: Call<1>) -> Result<napi_value> {
    let level = number(call.env, call.args[0])?.clamp(0.0, 2.0).round() as u32;
    let evicted = F::shrink_line_cache(level) + crate::text_core_napi::shrink_core_cache(level);
    value("create shrunk text cache count", |out| unsafe {
        napi_create_double(call.env, evicted as f64, out)
    })
}

fn doubles<const N: usize>(
    env: napi_env,
    rows: impl ExactSizeIterator<Item = [f64; N]>,
) -> Result<napi_value> {
    let count = rows.len().checked_mul(N).ok_or("Too many text metrics.")?;
    let bytes = count
        .checked_mul(size_of::<f64>())
        .ok_or("Text metrics exceed buffer size.")?;
    typed_array(env, TypedarrayType::float64_array, count, bytes, |bytes| {
        for (chunk, width) in bytes.chunks_exact_mut(8).zip(rows.flatten()) {
            chunk.copy_from_slice(&width.to_ne_bytes());
        }
        Ok(())
    })
}
