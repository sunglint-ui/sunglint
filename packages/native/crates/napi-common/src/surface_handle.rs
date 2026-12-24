use napi_sys::napi_type_tag;
use objc2::rc::Retained;
use objc2_quartz_core::CAMetalLayer;

// The tag also identifies the ABI of the callback provided by macos.node.
pub const SURFACE_TAG: napi_type_tag = napi_type_tag {
    lower: 0x3302_8874_f855_4a2c,
    upper: 0x99d3_6fb7_9e18_35d0,
};

#[repr(C)]
#[derive(Default)]
pub struct DrawableExtent(pub [u32; 2]);

pub type GetDrawableExtent =
    unsafe extern "C" fn(u32, *mut CAMetalLayer, u32, u32) -> DrawableExtent;

/// Layout of the tagged Node-API object shared by macos.node and metal.node.
#[repr(C)]
pub struct SurfaceHandle {
    pub id: u32,
    pub layer: Retained<CAMetalLayer>,
    pub drawable_extent: GetDrawableExtent,
}
