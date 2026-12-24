#![cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]

#[allow(dead_code)]
mod custom_pass_shader;
mod draw_stream;
pub(crate) use sunglint_napi_common::node_api;
mod vector_addon;

#[cfg(target_os = "macos")]
mod appkit_surface;
#[cfg(target_os = "macos")]
pub(crate) use sunglint_napi_common::surface_handle;
#[cfg(target_os = "linux")]
pub(crate) use sunglint_napi_common::wayland_surface;

mod bindings;
mod compute;
mod compute_addon;
mod custom;
mod damage;
mod debug;
mod frame;
mod packet;
mod platform;
mod programs;
mod readback;
mod renderer;
mod resources;
mod shader_cache;
mod shader_layout;
mod static_shaders;
mod storage;
mod textures;

use compute_addon::register_compute_methods;

mod surface {
    pub(crate) use crate::platform::Window as WindowSurface;
}

const BACKEND_TAG: napi_sys::napi_type_tag = napi_sys::napi_type_tag {
    lower: 0x3acb_bab1_b65d_442a,
    upper: 0xabdf_a36e_3b0c_2e8f,
};
