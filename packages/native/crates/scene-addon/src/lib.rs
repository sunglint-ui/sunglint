//! `scene.node`: the scene engine without a window system or GPU, so any platform can run it headless.

use sunglint_host_common::{node_api::register, scene_core_napi};
use napi_sys::{napi_env, napi_value};

/// # Safety
/// Invoked by the Node-API loader with the current environment and exports object.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(env: napi_env, exports: napi_value) -> napi_value {
    register(env, exports, &scene_core_napi::methods())
}
