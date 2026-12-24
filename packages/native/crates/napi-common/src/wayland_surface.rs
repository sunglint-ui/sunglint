use std::ffi::c_void;

use napi_sys::napi_type_tag;

// The tag also identifies the ABI of the callbacks provided by linux.node.
pub const WAYLAND_SURFACE_TAG: napi_type_tag = napi_type_tag {
    lower: 0x5b1c_90e7_42da_f613,
    upper: 0xa84e_17d2_6c03_9bf5,
};

/// Layout of the tagged Node-API object shared by linux.node and vulkan.node.
///
/// The window keeps `surface` alive from `retain` until `release`, which must follow the destruction
/// of the Vulkan surface. Presenting commits the `wl_surface`, which the window addon also commits:
/// call `begin` before acquiring a swapchain image, and `end` once it was presented or lost.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct WaylandSurface {
    pub id: u32,
    pub display: *mut c_void,
    pub surface: *mut c_void,
    /// Returns false when the window is closing or already has a renderer.
    pub retain: unsafe extern "C" fn(id: u32) -> bool,
    /// Takes the size in pixels. Returns false when nothing may be committed now.
    pub begin: unsafe extern "C" fn(id: u32, width: u32, height: u32) -> bool,
    pub end: unsafe extern "C" fn(id: u32, presented: bool),
    pub release: unsafe extern "C" fn(id: u32),
}
