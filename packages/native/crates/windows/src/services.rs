use std::ffi::CStr;

use napi_sys::*;

use crate::js::{boolean, named, number, single_line};
use crate::node_api::{Call, Result, byte_array};
use crate::still_image;
use crate::text::{Cluster, Font};
use crate::text_api::{Extent, dimension, unwrap_font};
use crate::wic::Bitmap;

pub(crate) unsafe extern "C" fn rasterize_cluster(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let object = call.args[0];
        let extent = Extent {
            width: dimension(env, named(env, object, c"width")?)?,
            height: dimension(env, named(env, object, c"height")?)?,
        };
        let scale = float_property(env, object, c"scale")?;
        if scale <= 0.0 {
            return Err("Text scale must be positive.".into());
        }
        let handle = named(env, object, c"font")?;
        let cluster = Cluster {
            extent,
            scale,
            left: float_property(env, object, c"left")?,
            top: float_property(env, object, c"top")?,
            // The local handle roots the font until the synchronous draw returns.
            font: unsafe { unwrap_font::<Font>(env, handle)?.as_ref() },
            text: single_line(env, named(env, object, c"text")?)?,
            rtl: boolean(env, named(env, object, c"rtl")?)?,
        };
        byte_array(env, extent.bytes(), |pixels| {
            cluster.rasterize(pixels)?;
            Ok(())
        })
    })
}

pub(crate) unsafe extern "C" fn decode_bitmap(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        still_image::decode_bitmap(call, |env, bytes, limit| {
            let bitmap = Bitmap::decode(bytes, limit)?;
            let pixels = byte_array(env, bitmap.extent.bytes(), |pixels| {
                bitmap.copy_pixels(pixels)?;
                Ok(())
            })?;
            still_image::bitmap_object(env, bitmap.extent.width, bitmap.extent.height, pixels)
        })
    })
}

fn float(env: napi_env, input: napi_value) -> Result<f32> {
    let result = number(env, input)? as f32;
    if !result.is_finite() {
        return Err("DirectWrite arguments must be finite single-precision numbers.".into());
    }
    Ok(result)
}

fn float_property(env: napi_env, input: napi_value, name: &CStr) -> Result<f32> {
    float(env, named(env, input, name)?)
}
