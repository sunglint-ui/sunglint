use std::ptr::null_mut;

use napi_sys::{TypedarrayType, ValueType, napi_callback_info, napi_env, napi_value};

use crate::{
    bindings::{CallExt, dispatch, read_utf8, uint32},
    node_api::{Result, byte_array, check, define_methods, method, typed_array, value},
    surface::WindowSurface,
};

pub(crate) fn register_compute_methods(env: napi_env, object: napi_value) -> Result<()> {
    define_methods(
        env,
        object,
        &[
            method(c"createComputePipeline", create_pipeline),
            method(c"releaseComputePipeline", release_pipeline),
            method(c"dispatchCompute", dispatch_compute),
            method(c"isComputeComplete", is_compute_complete),
            method(c"createStorageTexture", create_texture),
            method(c"releaseStorageTexture", release_texture),
            method(c"beginBufferReadback", begin_buffer_readback),
            method(c"beginTextureReadback", begin_texture_readback),
            method(c"takeReadback", take_readback),
            method(c"getGpuMemoryStats", memory_stats),
            method(c"setOverlaySurface", set_overlay_surface),
            method(c"renderLayered", render_layered),
            method(c"readOverlayPixels", read_overlay_pixels),
        ],
    )
}

unsafe extern "C" fn create_pipeline(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let wgsl = read_utf8(env, call.args[0])?;
        let entry = read_utf8(env, call.args[1])?;
        let id = call.with_renderer(|renderer| renderer.create_compute_pipeline(&wgsl, &entry))?;
        uint32(env, id)
    })
}

unsafe extern "C" fn release_pipeline(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = call.unsigned(0)?;
        call.with_renderer(|renderer| {
            renderer.release_compute_pipeline(id);
            Ok(null_mut())
        })
    })
}

unsafe extern "C" fn dispatch_compute(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<5>(env, info, |call| {
        let id = call.unsigned(0)?;
        let bindings = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        let groups = [call.unsigned(2)?, call.unsigned(3)?, call.unsigned(4)?];
        let serial =
            call.with_renderer(|renderer| renderer.dispatch_compute(id, bindings, groups))?;
        value("create GPU submission serial", |out| unsafe {
            napi_sys::napi_create_bigint_uint64(env, serial, out)
        })
    })
}

unsafe extern "C" fn is_compute_complete(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let mut serial = 0;
        let mut lossless = false;
        crate::node_api::check(
            unsafe {
                napi_sys::napi_get_value_bigint_uint64(
                    env,
                    call.args[0],
                    &mut serial,
                    &mut lossless,
                )
            },
            "read GPU submission serial",
        )?;
        if !lossless {
            return Err("Invalid GPU submission serial.".into());
        }
        let complete = call.with_renderer(|renderer| renderer.is_compute_complete(serial))?;
        value("create GPU submission status", |out| unsafe {
            napi_sys::napi_get_boolean(env, complete, out)
        })
    })
}

unsafe extern "C" fn create_texture(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<3>(env, info, |call| {
        let size = [call.unsigned(0)?, call.unsigned(1)?];
        let format = call.unsigned(2)?;
        let id = call.with_renderer(|renderer| renderer.create_storage_texture(size, format))?;
        uint32(env, id)
    })
}

unsafe extern "C" fn release_texture(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = call.unsigned(0)?;
        call.with_renderer(|renderer| {
            renderer.release_storage_texture(id);
            Ok(null_mut())
        })
    })
}

unsafe extern "C" fn begin_buffer_readback(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<3>(env, info, |call| {
        let (id, offset, len) = (call.unsigned(0)?, call.unsigned(1)?, call.unsigned(2)?);
        let ticket =
            call.with_renderer(|renderer| renderer.begin_buffer_readback(id, offset, len))?;
        uint32(env, ticket)
    })
}

unsafe extern "C" fn begin_texture_readback(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = call.unsigned(0)?;
        let ticket = call.with_renderer(|renderer| renderer.begin_texture_readback(id))?;
        uint32(env, ticket)
    })
}

unsafe extern "C" fn take_readback(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let ticket = call.unsigned(0)?;
        let Some(readback) = call.with_renderer(|renderer| renderer.take_readback(ticket))? else {
            return value("create pending readback result", |out| unsafe {
                napi_sys::napi_get_undefined(env, out)
            });
        };
        byte_array(env, readback.len(), |data| {
            readback.copy_into(data);
            Ok(())
        })
    })
}

unsafe extern "C" fn memory_stats(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |call| {
        let stats = call.with_renderer(|renderer| renderer.memory_stats())?;
        let values = [
            stats.buffer_bytes,
            stats.texture_bytes,
            stats.buffer_count,
            stats.texture_count,
        ];
        typed_array(
            env,
            TypedarrayType::float64_array,
            values.len(),
            values.len() * 8,
            |data| {
                for (output, value) in data.chunks_exact_mut(8).zip(values) {
                    output.copy_from_slice(&(value as f64).to_ne_bytes());
                }
                Ok(())
            },
        )
    })
}

fn read_bool(env: napi_env, input: napi_value) -> Result<bool> {
    let mut flag = false;
    check(
        unsafe { napi_sys::napi_get_value_bool(env, input, &mut flag) },
        "read boolean argument",
    )?;
    Ok(flag)
}

unsafe extern "C" fn set_overlay_surface(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let mut kind = ValueType::napi_undefined;
        check(
            unsafe { napi_sys::napi_typeof(env, call.args[0], &mut kind) },
            "read overlay surface type",
        )?;
        let surface = if kind == ValueType::napi_null || kind == ValueType::napi_undefined {
            None
        } else {
            Some(WindowSurface::from_js(env, call.args[0])?)
        };
        call.with_renderer(|renderer| renderer.set_overlay_window(surface))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn render_layered(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<10>(env, info, |call| {
        let content_dirty = read_bool(env, call.args[0])?;
        let view = unsafe { call.array::<f32>(1, TypedarrayType::float32_array)? };
        let buffers = unsafe { call.array::<u32>(2, TypedarrayType::uint32_array)? };
        let ranges = unsafe { call.array::<u32>(3, TypedarrayType::uint32_array)? };
        let bytes = unsafe { call.array::<u8>(4, TypedarrayType::uint8_array)? };
        let draws = unsafe { call.array::<u32>(5, TypedarrayType::uint32_array)? };
        let overlay_dirty = read_bool(env, call.args[6])?;
        let overlay_view = unsafe { call.array::<f32>(7, TypedarrayType::float32_array)? };
        let overlay_buffers = unsafe { call.array::<u32>(8, TypedarrayType::uint32_array)? };
        let overlay_draws = unsafe { call.array::<u32>(9, TypedarrayType::uint32_array)? };
        let presented = call.with_renderer(|renderer| {
            renderer.render_layered(
                content_dirty,
                view,
                buffers,
                ranges,
                bytes,
                draws,
                overlay_dirty,
                overlay_view,
                overlay_buffers,
                overlay_draws,
            )
        })?;
        value("create native layered render result", |out| unsafe {
            napi_sys::napi_get_boolean(env, presented, out)
        })
    })
}

unsafe extern "C" fn read_overlay_pixels(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |call| {
        call.with_renderer(|renderer| {
            byte_array(env, renderer.read_overlay_size()?, |pixels| {
                renderer.read_overlay_pixels(pixels)
            })
        })
    })
}
