use std::ptr::null_mut;

use napi_sys::{napi_check_object_type_tag, napi_env, napi_unwrap, napi_value};
use objc2::rc::Retained;
use objc2_quartz_core::CAMetalLayer;

use crate::node_api::{Result, check};
use crate::surface_handle::{DrawableExtent, GetDrawableExtent, SURFACE_TAG, SurfaceHandle};

pub(crate) struct WindowSurface {
    id: u32,
    pub(crate) layer: Retained<CAMetalLayer>,
    drawable_extent: GetDrawableExtent,
}

impl WindowSurface {
    pub(crate) fn from_js(env: napi_env, object: napi_value) -> Result<Self> {
        let mut tagged = false;
        check(
            unsafe { napi_check_object_type_tag(env, object, &SURFACE_TAG, &mut tagged) },
            "check AppKit surface type",
        )?;
        if !tagged {
            return Err("Expected an AppKit Metal surface.".into());
        }
        let mut data = null_mut();
        check(
            unsafe { napi_unwrap(env, object, &mut data) },
            "unwrap AppKit surface",
        )?;
        // The tagged JS object owns this handle throughout the Node-API call.
        // Retain its layer before the Rust renderer outlives the JS object.
        let handle = unsafe { data.cast::<SurfaceHandle>().as_ref() }
            .ok_or("AppKit surface data is missing.")?;
        Ok(Self {
            id: handle.id,
            layer: handle.layer.clone(),
            drawable_extent: handle.drawable_extent,
        })
    }

    pub(crate) fn drawable_extent(&self, width: u32, height: u32) -> Option<[u32; 2]> {
        // AppKit reads the window's drawable snapshot under its bridge mutex.
        let DrawableExtent(extent) = unsafe {
            (self.drawable_extent)(
                self.id,
                Retained::as_ptr(&self.layer).cast_mut(),
                width,
                height,
            )
        };
        (extent != [0, 0]).then_some(extent)
    }
}
