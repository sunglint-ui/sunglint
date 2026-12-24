//! The Node-API surface of `linux.node`.

use std::ffi::{CStr, c_void};
use std::ptr::null_mut;

use sunglint_host_common::accessibility::Node;
use sunglint_host_common::app_events::{Visibility, WindowId, WindowSpec, WindowState, window_id};
use sunglint_host_common::desktop::{FileDialog, MenuSnapshot};
use sunglint_host_common::drag_regions::DragRegions;
use sunglint_host_common::text_api::{glyph_methods, text_methods};
use sunglint_host_common::notification::Notification;
use sunglint_host_common::{audio_bridge, scene_core_napi, still_image, video_bridge};
use sunglint_napi_common::js::{Object, boolean, count, element, kind, named, number, wide_string};
use sunglint_napi_common::node_api::{Call, Result, byte_array, check, guarded, method, register, value};
use sunglint_napi_common::wayland_surface::{WAYLAND_SURFACE_TAG, WaylandSurface};
use napi_sys::*;

use crate::accessibility::Typed;
use crate::app::{self, AppAction};
use crate::atspi;
use crate::bridge::{self, EVENTS, Identity};
use crate::clipboard;
use crate::cursor::Cursor;
use crate::ime::Field;
use crate::images;
use crate::media::{AudioPlayer, VideoPlayer};
use crate::menu::Shortcuts;
use crate::microphone::Microphone;
use crate::overlay_state::Place;
use crate::portal::Request;
use crate::text::Font;

/// # Safety
/// Called by the Node-API loader with the current environment and exports object.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(env: napi_env, exports: napi_value) -> napi_value {
    let mut methods = scene_core_napi::methods().to_vec();
    methods.extend(text_methods::<Font>());
    methods.extend(glyph_methods::<Font>());
    methods.extend([
        method(c"decodeBitmap", decode_bitmap),
        method(c"initApp", init_app),
        method(c"runApp", run_app),
        method(c"stopApp", stop_app),
        method(c"subscribeApp", subscribe_app),
        method(c"unsubscribeApp", unsubscribe_app),
        method(c"showNotification", show_notification),
        method(c"createWindow", create_window::<false>),
        method(c"createFramelessWindow", create_window::<true>),
        method(c"createTrayWindow", create_tray_window),
        method(c"closeWindow", close_window),
        method(c"finishWindowClose", finish_window_close),
        method(c"setWindowVisibility", set_window_visibility),
        method(c"setWindowState", set_window_state),
        method(c"setWindowCursor", set_window_cursor),
        method(c"setWindowTextInput", set_window_text_input),
        method(c"setWindowAccessibility", set_window_accessibility),
        method(c"announceWindowAccessibility", announce_window_accessibility),
        method(c"setWindowMenu", set_window_menu),
        method(c"setWindowDragRegions", set_window_drag_regions),
        method(c"setWindowControlsVisible", set_window_controls_visible),
        method(c"setWindowTitleBarHeight", set_window_title_bar_height),
        method(c"openWindowURL", open_window_url),
        method(c"showFileDialog", show_file_dialog),
        method(c"writeWindowClipboard", write_window_clipboard),
        method(c"readClipboardText", read_clipboard_text),
        method(c"writeClipboardText", write_clipboard_text),
        method(c"readClipboardImage", read_clipboard_image),
        method(c"writeClipboardImage", write_clipboard_image),
        method(c"getWaylandSurface", get_wayland_surface),
        method(c"getOverlayWaylandSurface", get_overlay_wayland_surface),
        method(c"getWindowOverlayBounds", get_window_overlay_bounds),
        method(c"setWindowOverlaySurface", set_window_overlay_surface),
        method(c"requestWindowFrame", request_window_frame),
        method(c"createAudioPlayer", audio_bridge::create_player::<AudioPlayer>),
        method(c"createAudioPlayerFromWave", audio_bridge::create_player_from_wave::<AudioPlayer>),
        method(c"createAudioInput", audio_bridge::create_audio_input::<Microphone>),
        method(c"createVideoPlayer", video_bridge::create_player::<VideoPlayer>),
    ]);
    register(env, exports, &methods)
}

unsafe extern "C" fn decode_bitmap(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        still_image::decode_bitmap(call, |env, bytes, limit| {
            still_image::decoded_object(env, &images::decode(bytes, limit).map_err(|error| error.to_string())?)
        })
    })
}

unsafe extern "C" fn init_app(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let text = |index| Result::Ok(String::from_utf16_lossy(&wide_string(env, call.args[index])?));
        app::init(Identity { name: text(0)?, id: text(1)?, icon: Some(text(2)?).filter(|path| !path.is_empty()) })?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn run_app(env: napi_env, _: napi_callback_info) -> napi_value {
    guarded(env, || {
        app::run()?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn stop_app(env: napi_env, _: napi_callback_info) -> napi_value {
    guarded(env, || {
        app::stop();
        Ok(null_mut())
    })
}

unsafe extern "C" fn subscribe_app(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        EVENTS.subscribe(env, call.args[0])?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn unsubscribe_app(env: napi_env, _: napi_callback_info) -> napi_value {
    guarded(env, || {
        EVENTS.unsubscribe(env);
        Ok(null_mut())
    })
}

unsafe extern "C" fn show_notification(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<4>::dispatch(env, info, |call| {
        post(AppAction::Notify(Notification::from_js(env, call.args)?))
    })
}

fn checked(spec: WindowSpec) -> Result<WindowSpec> {
    if spec.width > 16384.0 || spec.height > 16384.0 {
        return Err("Invalid window size.".into());
    }
    Ok(spec)
}

unsafe extern "C" fn create_window<const FRAMELESS: bool>(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<4>::dispatch(env, info, |call| {
        post(AppAction::Create(checked(WindowSpec::from_js(env, call.args, FRAMELESS)?)?))
    })
}

unsafe extern "C" fn create_tray_window(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<5>::dispatch(env, info, |call| post(AppAction::Create(checked(WindowSpec::tray_from_js(env, call.args)?)?)))
}

unsafe extern "C" fn close_window(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| post(AppAction::Close(window_id(env, call.args[0])?)))
}

unsafe extern "C" fn finish_window_close(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| post(AppAction::FinishClose(window_id(env, call.args[0])?)))
}

unsafe extern "C" fn set_window_visibility(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        post(AppAction::Visibility(window_id(env, call.args[0])?, Visibility::from_js(env, call.args[1])?))
    })
}

unsafe extern "C" fn set_window_state(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        post(AppAction::State(window_id(env, call.args[0])?, WindowState::from_js(env, call.args[1])?))
    })
}

unsafe extern "C" fn set_window_cursor(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let name = String::from_utf16_lossy(&wide_string(env, call.args[1])?);
        post(AppAction::Cursor(window_id(env, call.args[0])?, Cursor::from_css(&name)))
    })
}

unsafe extern "C" fn set_window_text_input(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let snapshot = call.args[1];
        let editing = kind(env, snapshot)? != ValueType::napi_null;
        if atspi::linked() {
            let typed = editing.then(|| {
                let unit = |name| Result::Ok(number(env, named(env, snapshot, name)?)? as usize);
                let selection = [unit(c"selectionStart")?, unit(c"selectionEnd")?];
                Result::Ok(Typed { text: wide_string(env, named(env, snapshot, c"text")?)?, selection })
            }).transpose()?;
            atspi::typed(id, typed);
        }
        let editor = if !editing {
            None
        } else {
            let present = |name| {
                let value = named(env, snapshot, name)?;
                Result::Ok((kind(env, value)? != ValueType::napi_undefined).then_some(value))
            };
            let stream = present(c"stream")?.map(|stream| boolean(env, stream)).transpose()?.unwrap_or(false);
            // A control that has not measured its caret still has a place of its own.
            let bounds = present(c"selectionBounds")?.map_or_else(|| present(c"controlBounds"), |bounds| Ok(Some(bounds)))?;
            let caret = bounds.map(|bounds| {
                let side = |name| Result::Ok(number(env, named(env, bounds, name)?)?.round() as i32);
                Result::Ok([side(c"x")?, side(c"y")?, side(c"width")?.max(1), side(c"height")?.max(1)])
            }).transpose()?;
            Some(Field { id: number(env, named(env, snapshot, c"id")?)? as u32, stream, caret })
        };
        post(AppAction::Editor(id, editor))
    })
}

unsafe extern "C" fn set_window_accessibility(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        atspi::elements(window_id(env, call.args[0])?, &Node::read_list(env, call.args[1])?);
        Ok(null_mut())
    })
}

unsafe extern "C" fn announce_window_accessibility(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let text = |value| Result::Ok(String::from_utf16_lossy(&wide_string(env, value)?));
        let [id, message, politeness] = call.args;
        atspi::announce(window_id(env, id)?, text(message)?, text(politeness)? == "assertive");
        Ok(null_mut())
    })
}

unsafe extern "C" fn set_window_menu(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let [id, menus] = call.args;
        let shortcuts = match kind(env, menus)? {
            ValueType::napi_null => Shortcuts::default(),
            _ => Shortcuts::new(&MenuSnapshot::from_js(env, menus)?),
        };
        post(AppAction::Menu(window_id(env, id)?, shortcuts))
    })
}

unsafe extern "C" fn set_window_drag_regions(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<5>::dispatch(env, info, |call| {
        let [id, width, height, scale, regions] = call.args;
        post(AppAction::DragRegions(window_id(env, id)?, DragRegions::from_js(env, [width, height, scale, regions])?))
    })
}

unsafe extern "C" fn set_window_controls_visible(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        post(AppAction::ControlsVisible(window_id(env, call.args[0])?, boolean(env, call.args[1])?))
    })
}

unsafe extern "C" fn set_window_title_bar_height(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let [id, height] = call.args;
        let height = if kind(env, height)? == ValueType::napi_null { 0.0 } else { number(env, height)? };
        post(AppAction::TitleBarHeight(window_id(env, id)?, height))
    })
}

unsafe extern "C" fn open_window_url(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let url = String::from_utf16(&wide_string(env, call.args[1])?)?;
        if matches!(url.split_once(':'), Some(("http" | "https" | "mailto" | "tel", _))) {
            post(AppAction::Portal(id, Request::Url(url)))?;
        }
        Ok(null_mut())
    })
}

unsafe extern "C" fn show_file_dialog(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let dialog = FileDialog::from_js(env, call.args[1], call.args[2])?;
        post(AppAction::Portal(window_id(env, call.args[0])?, Request::Dialog(dialog)))
    })
}

fn js_boolean(env: napi_env, flag: bool) -> Result<napi_value> {
    value("create JS boolean", |out| unsafe { napi_get_boolean(env, flag, out) })
}

/// False tells the UI that nothing was copied, so a cut keeps its text.
unsafe extern "C" fn write_window_clipboard(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        js_boolean(env, clipboard::write_text(&String::from_utf16_lossy(&wide_string(env, call.args[1])?)))
    })
}

unsafe extern "C" fn write_clipboard_text(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        js_boolean(env, clipboard::write_text(&String::from_utf16_lossy(&wide_string(env, call.args[0])?)))
    })
}

unsafe extern "C" fn read_clipboard_text(env: napi_env, _: napi_callback_info) -> napi_value {
    guarded(env, || {
        let text = clipboard::read_text()?.unwrap_or_default();
        value("create clipboard text", |out| unsafe {
            napi_create_string_utf8(env, text.as_ptr().cast(), text.len() as isize, out)
        })
    })
}

unsafe extern "C" fn write_clipboard_image(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let bytes = unsafe { call.array::<u8>(0, TypedarrayType::uint8_array)? };
        js_boolean(env, clipboard::write_image(bytes, &String::from_utf16_lossy(&wide_string(env, call.args[1])?)))
    })
}

unsafe extern "C" fn read_clipboard_image(env: napi_env, _: napi_callback_info) -> napi_value {
    guarded(env, || {
        let Some((image, kind)) = clipboard::read_image()? else {
            return value("get null clipboard image", |out| unsafe { napi_get_null(env, out) });
        };
        let bytes = byte_array(env, image.len(), |target| {
            target.copy_from_slice(&image);
            Ok(())
        })?;
        let object = Object::new(env)?;
        object.set(c"bytes", bytes)?;
        object.string(c"mimeType", &kind)?;
        Ok(object.handle)
    })
}

unsafe extern "C" fn request_window_frame(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        bridge::request_frame(window_id(env, call.args[0])?)?;
        Ok(null_mut())
    })
}

fn post(action: AppAction) -> Result<napi_value> {
    bridge::post(action)?;
    Ok(null_mut())
}

unsafe extern "C" fn get_wayland_surface(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let id: Option<WindowId> = if kind(env, call.args[0])? == ValueType::napi_undefined {
            None
        } else {
            Some(window_id(env, call.args[0])?)
        };
        wrap_surface(env, bridge::lend_surface(id)?)
    })
}

unsafe extern "C" fn get_overlay_wayland_surface(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| wrap_surface(env, bridge::lend_overlay(window_id(env, call.args[0])?)?))
}

fn wrap_surface(env: napi_env, surface: WaylandSurface) -> Result<napi_value> {
    let object = Object::new(env)?.handle;
    let surface = Box::into_raw(Box::new(surface));
    let wrapped = check(
        unsafe { napi_wrap(env, object, surface.cast(), Some(drop_surface), null_mut(), null_mut()) },
        "wrap the Wayland surface",
    );
    if let Err(error) = wrapped {
        unsafe { drop(Box::from_raw(surface)) };
        return Err(error);
    }
    check(unsafe { napi_type_tag_object(env, object, &WAYLAND_SURFACE_TAG) }, "tag the Wayland surface")?;
    Ok(object)
}

const SIDES: [&CStr; 4] = [c"x", c"y", c"width", c"height"];

unsafe extern "C" fn get_window_overlay_bounds(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let Some(place) = bridge::overlay_screen(window_id(env, call.args[0])?) else { return Ok(null_mut()) };
        let object = Object::new(env)?;
        for (name, side) in SIDES.into_iter().zip(place) {
            object.number(name, side.into())?;
        }
        Ok(object.handle)
    })
}

unsafe extern "C" fn set_window_overlay_surface(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let [id, state] = call.args;
        let place = |bounds| {
            let mut place = Place::default();
            for (name, side) in SIDES.into_iter().zip(&mut place) {
                *side = number(env, named(env, bounds, name)?)?.round() as i32;
            }
            Result::Ok(place)
        };
        let open = kind(env, state)? != ValueType::napi_null && boolean(env, named(env, state, c"active")?)?;
        let (wanted, input) = if open {
            let regions = named(env, state, c"hitRegions")?;
            let input: Result<Vec<Place>> = (0..count(env, regions)?).map(|index| place(element(env, regions, index)?)).collect();
            (Some(place(named(env, state, c"bounds")?)?), input?)
        } else {
            (None, Vec::new())
        };
        bridge::place_overlay(window_id(env, id)?, wanted, &input);
        Ok(null_mut())
    })
}

unsafe extern "C" fn drop_surface(_: napi_env, data: *mut c_void, _: *mut c_void) {
    unsafe { drop(Box::from_raw(data.cast::<WaylandSurface>())) };
}
