use std::ffi::{CStr, c_int, c_uint, c_void};
use std::io::{self, Write};
use std::ptr::null_mut;

use dispatch2::DispatchQoS;
use napi_sys::*;
use objc2::MainThreadMarker;
use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSCursor, NSPasteboard, NSPasteboardTypeString, NSWorkspace};
use objc2_core_graphics::CGRectStandardize;
use objc2_foundation::{NSPoint, NSPointInRect, NSRange, NSRect, NSSize, NSString, NSURL};

use crate::app;
use crate::accessibility_model::Node;
use crate::app_events::{Visibility, WindowSpec, WindowState, window_id};
use crate::bridge::{self, EVENTS};
use crate::desktop::{FileDialog, MenuSnapshot};
use crate::dispatch;
use crate::drag_regions::DragRegions;
use crate::events::TextTag;
use crate::input::Snapshot;
use crate::js::{Object, boolean, count, element, kind, named, number, wide_string};
use crate::node_api::{Result, check};
use crate::overlay::OverlaySurfaceUpdate;
use crate::surface_handle::{SURFACE_TAG, SurfaceHandle};
use crate::window::WindowHost;

unsafe extern "C" {
    fn pthread_set_qos_class_self_np(qos: c_uint, relative_priority: c_int) -> c_int;
}

pub(crate) unsafe extern "C" fn init_app(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let mtm = MainThreadMarker::new().ok_or("Initialize AppKit on the main thread.")?;
        let title = NSString::from_str(&argument_string(env, call.args[0])?);
        app::init(mtm, title)?;
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn run_app(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |_| {
        let mtm = MainThreadMarker::new().ok_or("Run AppKit on the main thread.")?;
        app::run(mtm)?;
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn stop_app(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<0>(env, info, |_| {
        app::stop();
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn subscribe_app(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        EVENTS.subscribe(env, call.args[0])?;
        if MainThreadMarker::new().is_none() {
            // The UI worker processes both input and render ticks from this subscription.
            let status =
                unsafe { pthread_set_qos_class_self_np(DispatchQoS::UserInteractive.0, 0) };
            if status != 0 {
                let _ = writeln!(
                    io::stderr().lock(),
                    "Could not set macOS UI worker QoS ({})",
                    io::Error::from_raw_os_error(status)
                );
            }
        }
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn unsubscribe_app(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<0>(env, info, |_| {
        EVENTS.unsubscribe(env);
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_app_menu(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let snapshot = MenuSnapshot::from_js(env, call.args[0])?;
        app::on_app(move |host| host.set_menu_bar(&snapshot));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn create_window<const FRAMELESS: bool>(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<4>(env, info, |call| {
        let spec = WindowSpec::from_js(env, call.args, FRAMELESS)?;
        app::on_app(move |host| host.create(spec, false));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn create_sidebar_material_window(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<5>(env, info, |call| {
        let [id, title, width, height, frameless] = call.args;
        let spec = WindowSpec::from_js(env, [id, title, width, height], boolean(env, frameless)?)?;
        app::on_app(move |host| host.create(spec, true));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn create_tray_window(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<5>(env, info, |call| {
        let spec = WindowSpec::tray_from_js(env, call.args)?;
        app::on_app(move |host| host.create(spec, false));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_dark_mode(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let dark = boolean(env, call.args[1])?;
        app::on_window(id, move |window| window.set_dark_mode(dark));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn close_window(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        app::on_window(window_id(env, call.args[0])?, WindowHost::request_close);
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn finish_window_close(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        app::on_app(move |host| {
            if let Some(window) = host.window(id).filter(|window| window.is_closing()) {
                window.finish_close();
            }
        });
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_visibility(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let visibility = Visibility::from_js(env, call.args[1])?;
        app::on_window(id, move |window| window.set_visibility(visibility));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_state(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let state = WindowState::from_js(env, call.args[1])?;
        app::on_window(id, move |window| window.set_state(state));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn request_window_frame(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        app::request_frame_from_worker(window_id(env, call.args[0])?);
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_cursor(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let cursor = argument_string(env, call.args[1])?;
        app::on_window(id, move |host| {
            #[allow(deprecated)]
            let cursor = match cursor.as_str() {
                "pointer" => NSCursor::pointingHandCursor(),
                "text" => NSCursor::IBeamCursor(),
                "grab" | "move" => NSCursor::openHandCursor(),
                "grabbing" => NSCursor::closedHandCursor(),
                "ew-resize" => NSCursor::resizeLeftRightCursor(),
                "ns-resize" => NSCursor::resizeUpDownCursor(),
                "not-allowed" => NSCursor::operationNotAllowedCursor(),
                _ => NSCursor::arrowCursor(),
            };
            let view = host.view();
            view.set_cursor(cursor);
            let point =
                view.convertPoint_fromView(host.window().mouseLocationOutsideOfEventStream(), None);
            if host.window().isKeyWindow() && NSPointInRect(point, view.visibleRect()) {
                view.apply_cursor();
            }
        });
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_accessibility(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let nodes = Node::read_list(env, call.args[1])?;
        app::on_window(id, move |host| host.view().set_accessibility(nodes));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn announce_window_accessibility(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<3>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let message = argument_string(env, call.args[1])?;
        let politeness = argument_string(env, call.args[2])?;
        let assertive = politeness == "assertive";
        app::on_window(id, move |host| {
            crate::accessibility::Accessibility::announce(host.window(), &message, assertive);
        });
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_drag_regions(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<5>(env, info, |call| {
        let [id, width, height, scale, regions] = call.args;
        let id = window_id(env, id)?;
        let regions = DragRegions::from_js(env, [width, height, scale, regions])?;
        app::on_window(id, move |host| host.view().set_drag_regions(regions));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_controls_position(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let [id, position] = call.args;
        let id = window_id(env, id)?;
        // Null returns the controls to the system position.
        let position = if matches!(kind(env, position)?, ValueType::napi_null | ValueType::napi_undefined) {
            None
        } else {
            let center_y = named(env, position, c"centerY")?;
            if !matches!(kind(env, center_y)?, ValueType::napi_null | ValueType::napi_undefined) {
                let value = number(env, center_y)?;
                if !value.is_finite() || value < 0.0 {
                    return Err("trafficLightPosition centerY must be a finite non-negative number.".into());
                }
                Some(crate::controls::ControlsPosition::CenterY(value))
            } else {
                let x = number(env, named(env, position, c"x")?)?;
                let y = number(env, named(env, position, c"y")?)?;
                if !x.is_finite() || !y.is_finite() || x < 0.0 || y < 0.0 {
                    return Err("trafficLightPosition coordinates must be finite non-negative numbers.".into());
                }
                Some(crate::controls::ControlsPosition::Origin([x, y]))
            }
        };
        app::on_window(id, move |host| host.set_controls_position(position));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_controls_visible(env: napi_env, info: napi_callback_info) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let [id, visible] = call.args;
        let id = window_id(env, id)?;
        let visible = boolean(env, visible)?;
        app::on_window(id, move |host| host.set_controls_visible(visible));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn open_window_url(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let href = argument_string(env, call.args[1])?;
        app::on_window(id, move |_| {
            let Some(url) = NSURL::URLWithString(&NSString::from_str(&href)) else {
                return;
            };
            if url.scheme().is_some_and(|scheme| {
                matches!(
                    scheme.to_string().to_ascii_lowercase().as_str(),
                    "http" | "https" | "mailto" | "tel"
                )
            }) {
                NSWorkspace::sharedWorkspace().openURL(&url);
            }
        });
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn write_window_clipboard(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let text = argument_string(env, call.args[1])?;
        app::on_window(id, move |_| {
            let pasteboard = NSPasteboard::generalPasteboard();
            pasteboard.clearContents();
            pasteboard.setString_forType(&NSString::from_str(&text), unsafe {
                NSPasteboardTypeString
            });
        });
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn set_window_text_input(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let value = call.args[1];
        match kind(env, value)? {
            ValueType::napi_null => {
                app::on_window(id, |host| host.view().apply_text_snapshot(None));
                return Ok(null_mut());
            }
            ValueType::napi_object => {}
            _ => return Err("Expected a text input snapshot or null.".into()),
        }
        let snapshot = parse_snapshot(env, value)?;
        app::on_window(id, move |host| {
            if host.window().isKeyWindow() {
                host.view().apply_text_snapshot(Some(snapshot));
            }
        });
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn get_metal_surface(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = if kind(env, call.args[0])? == ValueType::napi_undefined {
            None
        } else {
            Some(window_id(env, call.args[0])?)
        };
        let (id, layer) =
            bridge::layer(id).ok_or("Pass an open AppKit window to the onscreen renderer.")?;
        wrap_metal_surface(env, id, layer, bridge::drawable_extent)
    })
}

pub(crate) unsafe extern "C" fn get_overlay_metal_surface(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = if kind(env, call.args[0])? == ValueType::napi_undefined {
            None
        } else {
            Some(window_id(env, call.args[0])?)
        };
        let (id, layer) = bridge::overlay_layer(id)
            .ok_or("Pass an open AppKit window to the overlay renderer.")?;
        wrap_metal_surface(env, id, layer, bridge::overlay_drawable_extent)
    })
}

fn wrap_metal_surface(
    env: napi_env,
    id: crate::app_events::WindowId,
    layer: objc2::rc::Retained<objc2_quartz_core::CAMetalLayer>,
    drawable_extent: crate::surface_handle::GetDrawableExtent,
) -> Result<napi_value> {
    let object = Object::new(env)?.handle;
    check(
        unsafe { napi_type_tag_object(env, object, &SURFACE_TAG) },
        "tag AppKit surface",
    )?;
    let handle = Box::into_raw(Box::new(SurfaceHandle {
        id,
        layer,
        drawable_extent,
    }));
    let status = unsafe {
        napi_wrap(
            env,
            object,
            handle.cast(),
            Some(finalize_surface),
            null_mut(),
            null_mut(),
        )
    };
    if let Err(error) = check(status, "wrap AppKit surface") {
        unsafe { drop(Box::from_raw(handle)) };
        return Err(error);
    }
    Ok(object)
}

pub(crate) unsafe extern "C" fn get_window_overlay_bounds(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let Some([x, y, width, height]) = bridge::overlay_screen_bounds(id) else {
            return Ok(null_mut());
        };
        let object = Object::new(env)?;
        object.number(c"x", x)?;
        object.number(c"y", y)?;
        object.number(c"width", width)?;
        object.number(c"height", height)?;
        Ok(object.handle)
    })
}

pub(crate) unsafe extern "C" fn set_window_overlay_surface(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let state = call.args[1];
        let update = if matches!(
            kind(env, state)?,
            ValueType::napi_null | ValueType::napi_undefined
        ) {
            OverlaySurfaceUpdate {
                active: false,
                bounds: [0.0; 4],
                hit_regions: Vec::new(),
            }
        } else {
            let active = boolean(env, named(env, state, c"active")?)?;
            let bounds_val = named(env, state, c"bounds")?;
            let bounds = parse_bounds_array(env, bounds_val)?;
            let regions_val = named(env, state, c"hitRegions")?;
            let region_count = count(env, regions_val)?;
            let mut hit_regions = Vec::with_capacity(region_count as usize);
            for i in 0..region_count {
                hit_regions.push(parse_bounds_array(env, element(env, regions_val, i)?)?);
            }
            OverlaySurfaceUpdate {
                active,
                bounds,
                hit_regions,
            }
        };
        app::on_window(id, move |host| host.set_overlay_surface(update));
        Ok(null_mut())
    })
}

fn parse_bounds_array(env: napi_env, value: napi_value) -> Result<[f64; 4]> {
    let x = number(env, named(env, value, c"x")?)?;
    let y = number(env, named(env, value, c"y")?)?;
    let width = number(env, named(env, value, c"width")?)?;
    let height = number(env, named(env, value, c"height")?)?;
    if ![x, y, width, height].iter().all(|v| v.is_finite()) {
        return Err("Expected finite overlay bounds.".into());
    }
    Ok([x, y, width.max(0.0), height.max(0.0)])
}

pub(crate) unsafe extern "C" fn set_window_menu(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let value = call.args[1];
        let menu = if kind(env, value)? == ValueType::napi_null {
            None
        } else {
            Some(MenuSnapshot::from_js(env, value)?)
        };
        app::on_window(id, move |host| host.set_menu_bar(menu.as_ref()));
        Ok(null_mut())
    })
}

pub(crate) unsafe extern "C" fn show_file_dialog(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<3>(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let request = FileDialog::from_js(env, call.args[1], call.args[2])?;
        app::on_window(id, move |host| host.file_dialogs().show(host, request));
        Ok(null_mut())
    })
}

unsafe extern "C" fn finalize_surface(_: napi_env, data: *mut c_void, _: *mut c_void) {
    autoreleasepool(|_| unsafe { drop(Box::from_raw(data.cast::<SurfaceHandle>())) });
}

fn argument_string(env: napi_env, value: napi_value) -> Result<String> {
    Ok(String::from_utf16_lossy(&wide_string(env, value)?))
}

fn parse_snapshot(env: napi_env, value: napi_value) -> Result<Snapshot> {
    let tag = TextTag {
        id: index(env, value, c"id")?,
        revision: index(env, value, c"revision")?,
    };
    if tag.id == 0 {
        return Err("A text input activation requires a positive ID.".into());
    }
    let stream = named(env, value, c"stream")?;
    let stream = kind(env, stream)? != ValueType::napi_undefined && boolean(env, stream)?;
    let text = wide_string(env, named(env, value, c"text")?)?;
    let length = text.len();
    let start = (index(env, value, c"selectionStart")? as usize).min(length);
    let end = (index(env, value, c"selectionEnd")? as usize).min(length);
    let selection = NSRange::new(start.min(end), start.abs_diff(end));
    let control_bounds = optional_bounds(env, value, c"controlBounds")?;
    let selection_bounds = optional_bounds(env, value, c"selectionBounds")?;
    let character_bounds_start = (index(env, value, c"characterBoundsStart")? as usize).min(length);
    let bounds = named(env, value, c"characterBounds")?;
    let length = (count(env, bounds)? as usize).min(length - character_bounds_start);
    let mut character_bounds = Vec::new();
    character_bounds.try_reserve_exact(length)?;
    for i in 0..length as u32 {
        character_bounds.push(parse_bounds(env, element(env, bounds, i)?)?);
    }
    Ok(Snapshot {
        tag,
        stream,
        text: text.into(),
        selection,
        control_bounds,
        selection_bounds,
        character_bounds_start,
        character_bounds,
    })
}

fn index(env: napi_env, object: napi_value, key: &CStr) -> Result<u64> {
    let number = number(env, named(env, object, key)?)?;
    if !(0.0..=9007199254740991.0).contains(&number) || number.fract() != 0.0 {
        return Err("Expected a safe integer text input index.".into());
    }
    Ok(number as u64)
}

fn optional_bounds(env: napi_env, object: napi_value, key: &CStr) -> Result<Option<NSRect>> {
    let value = named(env, object, key)?;
    match kind(env, value)? {
        ValueType::napi_undefined | ValueType::napi_null => Ok(None),
        _ => Ok(Some(parse_bounds(env, value)?)),
    }
}

fn parse_bounds(env: napi_env, value: napi_value) -> Result<NSRect> {
    let x = number(env, named(env, value, c"x")?)?;
    let y = number(env, named(env, value, c"y")?)?;
    let width = number(env, named(env, value, c"width")?)?;
    let height = number(env, named(env, value, c"height")?)?;
    Ok(CGRectStandardize(NSRect::new(
        NSPoint::new(x, y),
        NSSize::new(width, height),
    )))
}
