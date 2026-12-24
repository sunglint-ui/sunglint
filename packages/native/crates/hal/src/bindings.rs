use crate::{BACKEND_TAG, node_api, renderer::Renderer, surface::WindowSurface, vector_addon};
use std::cell::RefCell;
use std::ffi::c_void;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr::null_mut;

use napi_sys::*;

use node_api::{
    Call, Result, byte_array, check, define_methods, method, register, typed_array, value,
};
fn autoreleasepool<T>(run: impl FnOnce(&()) -> T) -> T {
    #[cfg(target_os = "macos")]
    return objc2::rc::autoreleasepool(|_| run(&()));
    #[cfg(not(target_os = "macos"))]
    return run(&());
}

type Backend = RefCell<Option<Renderer>>;

/// # Safety
/// Invoked by the Node-API loader with the current environment and exports object.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(env: napi_env, exports: napi_value) -> napi_value {
    register(
        env,
        exports,
        &[
            method(c"createOffscreen", create_offscreen),
            method(c"createOnscreen", create_onscreen),
            #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
            method(
                c"createSidebarMaterialOnscreen",
                create_sidebar_material_onscreen,
            ),
            #[cfg(all(target_os = "windows", not(feature = "vulkan")))]
            method(c"createCompositionOnscreen", create_composition_onscreen),
            method(c"tessellateContours", vector_addon::tessellate_contours),
        ],
    )
}

pub(crate) fn dispatch<const N: usize>(
    env: napi_env,
    info: napi_callback_info,
    callback: impl FnOnce(Call<N>) -> Result<napi_value>,
) -> napi_value {
    autoreleasepool(|_| Call::dispatch(env, info, callback))
}

unsafe extern "C" fn create_offscreen(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |_| create_backend(env, None))
}

unsafe extern "C" fn create_onscreen(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        create_backend(env, Some(WindowSurface::from_js(env, call.args[0])?))
    })
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
unsafe extern "C" fn create_sidebar_material_onscreen(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let window = WindowSurface::from_js(env, call.args[0])?.with_composition();
        let mut renderer = Renderer::new(Some(window))?;
        renderer.prepare_composition()?;
        wrap_backend(env, renderer)
    })
}

#[cfg(all(target_os = "windows", not(feature = "vulkan")))]
unsafe extern "C" fn create_composition_onscreen(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let window = WindowSurface::from_js(env, call.args[0])?.with_composition_overlay();
        let mut renderer = Renderer::new(Some(window))?;
        renderer.prepare_composition()?;
        wrap_backend(env, renderer)
    })
}

fn create_backend(env: napi_env, surface: Option<WindowSurface>) -> Result<napi_value> {
    wrap_backend(env, Renderer::new(surface)?)
}

fn wrap_backend(env: napi_env, renderer: Renderer) -> Result<napi_value> {
    let object = value("create native renderer object", |out| unsafe {
        napi_create_object(env, out)
    })?;
    let name = renderer.device_name();
    let name = value("create GPU device name", |out| unsafe {
        napi_create_string_utf8(env, name.as_ptr().cast(), name.len() as isize, out)
    })?;
    let limit = uint32(env, renderer.max_texture_dimension())?;
    let array_layers = uint32(env, renderer.max_texture_array_layers())?;
    unsafe {
        check(
            napi_set_named_property(env, object, c"deviceName".as_ptr(), name),
            "set GPU device name",
        )?;
        check(
            napi_set_named_property(env, object, c"maxTextureDimension2D".as_ptr(), limit),
            "set GPU texture limit",
        )?;
        check(
            napi_set_named_property(env, object, c"maxTextureArrayLayers".as_ptr(), array_layers),
            "set GPU texture array layer limit",
        )?;
        let limit = renderer.max_damage_rects();
        if limit > 0 {
            check(
                napi_set_named_property(
                    env,
                    object,
                    c"maxDamageRects".as_ptr(),
                    uint32(env, limit)?,
                ),
                "set maxDamageRects",
            )?;
            let enabled = value("create partial redraw flag", |out| {
                napi_get_boolean(env, true, out)
            })?;
            check(
                napi_set_named_property(env, object, c"partialRedraw".as_ptr(), enabled),
                "set partialRedraw",
            )?;
            check(
                napi_set_named_property(env, object, c"paintDamage".as_ptr(), enabled),
                "set paintDamage",
            )?;
        }
        check(
            napi_type_tag_object(env, object, &BACKEND_TAG),
            "tag native renderer",
        )?;
    }
    define_methods(
        env,
        object,
        &[
            method(c"render", render),
            method(c"uploadTexture", upload_texture),
            method(c"createTexture", create_texture),
            method(c"growTextureArray", grow_texture_array),
            method(c"writeTexture", write_texture),
            method(c"writeTextureRegions", write_texture_regions),
            method(c"renderVectorTexture", render_vector_texture),
            method(c"renderVectorRegion", render_vector_region),
            method(c"releaseTexture", release_texture),
            method(c"createStorageBuffer", create_storage_buffer),
            method(c"writeStorageBuffer", write_storage_buffer),
            method(c"releaseStorageBuffer", release_storage_buffer),
            method(c"registerPaintShader", register_paint_shader),
            method(c"registerBackdropShader", register_backdrop_shader),
            method(c"loadShaderPack", load_shader_pack),
            method(c"registerCustomPassShader", register_custom_pass_shader),
            method(c"createCustomPass", create_custom_pass),
            method(c"updateCustomPass", update_custom_pass),
            method(c"releaseCustomPass", release_custom_pass),
            method(c"readPixels", read_pixels),
            method(c"takeGpuFrameTimes", take_gpu_frame_times),
            method(c"takePresentedTimes", take_presented_times),
            method(c"dispose", dispose),
        ],
    )?;
    crate::register_compute_methods(env, object)?;
    let backend = Box::into_raw(Box::new(Backend::new(Some(renderer))));
    let status = unsafe {
        napi_wrap(
            env,
            object,
            backend.cast(),
            Some(finalize),
            null_mut(),
            null_mut(),
        )
    };
    if let Err(error) = check(status, "wrap native renderer") {
        unsafe { drop(Box::from_raw(backend)) };
        return Err(error);
    }
    Ok(object)
}

unsafe extern "C" fn finalize(_: napi_env, data: *mut c_void, _: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        autoreleasepool(|_| unsafe { drop(Box::from_raw(data.cast::<Backend>())) });
    }));
}

unsafe extern "C" fn render(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<5>(env, info, |call| {
        let view = unsafe { call.array::<f32>(0, TypedarrayType::float32_array)? };
        let buffers = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        let ranges = unsafe { call.array::<u32>(2, TypedarrayType::uint32_array)? };
        let bytes = unsafe { call.array::<u8>(3, TypedarrayType::uint8_array)? };
        let draws = unsafe { call.array::<u32>(4, TypedarrayType::uint32_array)? };
        let presented =
            call.with_renderer(|renderer| renderer.render(view, buffers, ranges, bytes, draws))?;
        value("create native render result", |out| unsafe {
            napi_get_boolean(env, presented, out)
        })
    })
}

unsafe extern "C" fn upload_texture(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<3>(env, info, |call| {
        let width = call.unsigned(0)?;
        let height = call.unsigned(1)?;
        let pixels = unsafe { call.array::<u8>(2, TypedarrayType::uint8_array)? };
        let id = call.with_renderer(|renderer| renderer.upload_texture(width, height, pixels))?;
        uint32(env, id)
    })
}

unsafe extern "C" fn create_texture(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<3>(env, info, |call| {
        let width = call.unsigned(0)?;
        let height = call.unsigned(1)?;
        let layers = call.unsigned(2)?;
        let id = call.with_renderer(|renderer| renderer.create_texture(width, height, layers))?;
        uint32(env, id)
    })
}

unsafe extern "C" fn grow_texture_array(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = call.unsigned(0)?;
        let layers = call.unsigned(1)?;
        call.with_renderer(|renderer| renderer.grow_texture_array(id, layers))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn write_texture(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<7>(env, info, |call| {
        let id = call.unsigned(0)?;
        let origin = [call.unsigned(1)?, call.unsigned(2)?];
        let size = [call.unsigned(3)?, call.unsigned(4)?];
        let pixels = unsafe { call.array::<u8>(5, TypedarrayType::uint8_array)? };
        let layer = call.unsigned(6)?;
        let rect = [origin[0], origin[1], size[0], size[1]];
        call.with_renderer(|renderer| renderer.write_texture_regions(id, &[rect], pixels, layer))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn write_texture_regions(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<4>(env, info, |call| {
        let id = call.unsigned(0)?;
        let layer = call.unsigned(1)?;
        let rects = unsafe { call.array::<u32>(2, TypedarrayType::uint32_array)? };
        let pixels = unsafe { call.array::<u8>(3, TypedarrayType::uint8_array)? };
        let (regions, tail) = rects.as_chunks::<4>();
        if regions.is_empty() || !tail.is_empty() {
            return Err("Expected one or more texture rectangles.".into());
        }
        call.with_renderer(|renderer| renderer.write_texture_regions(id, regions, pixels, layer))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn render_vector_texture(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<4>(env, info, |call| {
        let width = call.unsigned(0)?;
        let height = call.unsigned(1)?;
        let vertices = unsafe { call.array::<f32>(2, TypedarrayType::float32_array)? };
        let indices = unsafe { call.array::<u32>(3, TypedarrayType::uint32_array)? };
        let id = call.with_renderer(|renderer| {
            renderer.render_vector_texture(width, height, vertices, indices)
        })?;
        uint32(env, id)
    })
}

unsafe extern "C" fn render_vector_region(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<8>(env, info, |call| {
        let id = call.unsigned(0)?;
        let origin = [call.unsigned(1)?, call.unsigned(2)?];
        let size = [call.unsigned(3)?, call.unsigned(4)?];
        let vertices = unsafe { call.array::<f32>(5, TypedarrayType::float32_array)? };
        let indices = unsafe { call.array::<u32>(6, TypedarrayType::uint32_array)? };
        let layer = call.unsigned(7)?;
        call.with_renderer(|renderer| {
            renderer.render_vector_region(id, origin, size, vertices, indices, layer)
        })?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn release_texture(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = call.unsigned(0)?;
        call.with_renderer(|renderer| {
            renderer.release_texture(id);
            Ok(())
        })?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn create_storage_buffer(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let byte_length = call.unsigned(0)?;
        let id = call.with_renderer(|renderer| renderer.create_storage_buffer(byte_length))?;
        uint32(env, id)
    })
}

unsafe extern "C" fn write_storage_buffer(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<3>(env, info, |call| {
        let id = call.unsigned(0)?;
        let offset = call.unsigned(1)?;
        let bytes = unsafe { call.array::<u8>(2, TypedarrayType::uint8_array)? };
        call.with_renderer(|renderer| renderer.write_storage_buffer(id, offset, bytes))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn release_storage_buffer(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = call.unsigned(0)?;
        call.with_renderer(|renderer| {
            renderer.release_storage_buffer(id);
            Ok(())
        })?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn register_paint_shader(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = call.unsigned(0)?;
        let wgsl = read_utf8(env, call.args[1])?;
        call.with_renderer(|renderer| renderer.register_paint_shader(id, &wgsl))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn register_backdrop_shader(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = call.unsigned(0)?;
        let wgsl = read_utf8(env, call.args[1])?;
        call.with_renderer(|renderer| renderer.register_backdrop_shader(id, &wgsl))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn load_shader_pack(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let path = read_utf8(env, call.args[0])?;
        call.with_renderer(|renderer| renderer.load_shader_pack(&path))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn register_custom_pass_shader(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<3>(env, info, |call| {
        let id = call.unsigned(0)?;
        let wgsl = read_utf8(env, call.args[1])?;
        let topology = call.unsigned(2)?;
        call.with_renderer(|renderer| renderer.register_custom_pass_shader(id, &wgsl, topology))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn create_custom_pass(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let config = unsafe { call.array::<u32>(0, TypedarrayType::uint32_array)? };
        let id = call.with_renderer(|renderer| renderer.create_custom_pass(config))?;
        uint32(env, id)
    })
}

unsafe extern "C" fn update_custom_pass(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = call.unsigned(0)?;
        let config = unsafe { call.array::<u32>(1, TypedarrayType::uint32_array)? };
        call.with_renderer(|renderer| renderer.update_custom_pass(id, config))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn release_custom_pass(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = call.unsigned(0)?;
        call.with_renderer(|renderer| {
            renderer.release_custom_pass(id);
            Ok(())
        })?;
        Ok(null_mut())
    })
}

pub(crate) fn read_utf8(env: napi_env, input: napi_value) -> Result<String> {
    let mut len = 0usize;
    check(
        unsafe { napi_get_value_string_utf8(env, input, null_mut(), 0, &mut len) },
        "read UTF-8 string length",
    )?;
    let mut buf = vec![0u8; len + 1];
    check(
        unsafe {
            napi_get_value_string_utf8(env, input, buf.as_mut_ptr().cast(), buf.len(), &mut len)
        },
        "read UTF-8 string",
    )?;
    buf.truncate(len);
    Ok(String::from_utf8(buf)?)
}

unsafe extern "C" fn read_pixels(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |call| {
        call.with_renderer(|renderer| {
            byte_array(env, renderer.read_size()?, |pixels| {
                renderer.read_pixels(pixels)
            })
        })
    })
}

unsafe extern "C" fn take_gpu_frame_times(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |call| {
        let times = call.with_renderer(|renderer| Ok(renderer.take_gpu_frame_times()))?;
        typed_array(
            env,
            TypedarrayType::float64_array,
            times.len(),
            times.len() * 8,
            |bytes| {
                for (chunk, time) in bytes.chunks_exact_mut(8).zip(&times) {
                    chunk.copy_from_slice(&time.to_ne_bytes());
                }
                Ok(())
            },
        )
    })
}

unsafe extern "C" fn take_presented_times(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |call| {
        let times = call.with_renderer(|renderer| Ok(renderer.take_presented_times()))?;
        typed_array(
            env,
            TypedarrayType::float64_array,
            times.len(),
            times.len() * 8,
            |bytes| {
                for (chunk, time) in bytes.chunks_exact_mut(8).zip(&times) {
                    chunk.copy_from_slice(&time.to_ne_bytes());
                }
                Ok(())
            },
        )
    })
}

unsafe extern "C" fn dispose(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |call| {
        call.backend()?.try_borrow_mut()?.take();
        Ok(null_mut())
    })
}

pub(crate) trait CallExt {
    fn backend(&self) -> Result<&Backend>;
    fn with_renderer<T>(&self, callback: impl FnOnce(&mut Renderer) -> Result<T>) -> Result<T>;
    fn unsigned(&self, index: usize) -> Result<u32>;
}

impl<const N: usize> CallExt for Call<N> {
    fn backend(&self) -> Result<&Backend> {
        let mut tagged = false;
        let mut data = null_mut();
        unsafe {
            check(
                napi_check_object_type_tag(self.env, self.receiver, &BACKEND_TAG, &mut tagged),
                "check native renderer type",
            )?;
            if !tagged {
                return Err("Expected a native renderer.".into());
            }
            check(
                napi_unwrap(self.env, self.receiver, &mut data),
                "unwrap native renderer",
            )?;
            data.cast::<Backend>()
                .as_ref()
                .ok_or_else(|| "native renderer data is missing.".into())
        }
    }

    fn with_renderer<T>(
        &self,
        callback: impl FnOnce(&mut Renderer) -> Result<T>,
    ) -> Result<T> {
        let mut backend = self.backend()?.try_borrow_mut()?;
        callback(
            backend
                .as_mut()
                .ok_or("The native renderer has been disposed.")?,
        )
    }

    fn unsigned(&self, index: usize) -> Result<u32> {
        let mut number = 0.0;
        check(
            unsafe { napi_get_value_double(self.env, self.args[index], &mut number) },
            "read native integer argument",
        )?;
        if number.fract() != 0.0 || !(0.0..=f64::from(u32::MAX)).contains(&number) {
            return Err("Expected an unsigned integer argument.".into());
        }
        Ok(number as u32)
    }
}

pub(crate) fn uint32(env: napi_env, number: u32) -> Result<napi_value> {
    value("create unsigned integer", |out| unsafe {
        napi_create_uint32(env, number, out)
    })
}
