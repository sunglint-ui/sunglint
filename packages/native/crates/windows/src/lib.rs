#![cfg(windows)]

mod accessibility;
mod app;
mod audio;
mod bridge;
mod chrome;
mod clipboard;
mod dialogs;
mod events;
mod input;
mod menu;
mod microphone;
mod notifications;
mod overlay;
mod services;
mod tray;
mod text;
mod video;
mod wic;
mod window;

pub(crate) use sunglint_host_common::{
    accessibility as accessibility_model, app_events, audio_bridge, audio_input, caption_press, desktop,
    drag_regions, frame_pacing, input_coalesce, notification, scene_core_napi, shaped_lines,
    still_image, text_api, text_measurement, video_bridge, window_metrics,
};
pub(crate) use sunglint_napi_common::{js, node_api};

impl audio_bridge::AudioPlayerBackend for audio::Player {
    fn new(source: audio_bridge::Source) -> node_api::Result<Self> { Self::new(source) }
    fn play(&mut self) -> node_api::Result<()> { Self::play(self) }
    fn pause(&mut self) -> node_api::Result<()> { Self::pause(self) }
    fn seek(&mut self, time: f64) -> node_api::Result<()> { Self::seek(self, time) }
    fn set_volume(&mut self, volume: f64) -> node_api::Result<()> { Self::set_volume(self, volume) }
    fn set_muted(&mut self, muted: bool) -> node_api::Result<()> { Self::set_muted(self, muted) }
    fn set_playback_rate(&mut self, rate: f64) -> node_api::Result<()> { Self::set_playback_rate(self, rate) }
    fn set_loop(&mut self, looping: bool) -> node_api::Result<()> { Self::set_loop(self, looping) }
    fn snapshot(&mut self) -> node_api::Result<audio_bridge::Snapshot> { Self::snapshot(self) }
}

impl audio_bridge::MicrophoneBackend for microphone::Microphone {
    fn new() -> node_api::Result<Self> { Self::new() }
    fn read(&mut self) -> node_api::Result<(audio_input::CaptureStatus, Vec<u8>)> { Self::read(self) }
    fn set_paused(&mut self, paused: bool) -> node_api::Result<()> { Self::set_paused(self, paused) }
    fn stop(&mut self) -> node_api::Result<()> { Self::stop(self) }
}

impl video_bridge::VideoPlayerBackend for video::VideoPlayer {
    fn new(source: String) -> node_api::Result<Self> { Self::new(source) }
    fn play(&mut self) -> node_api::Result<()> { Self::play(self) }
    fn pause(&mut self) -> node_api::Result<()> { Self::pause(self) }
    fn seek(&mut self, time: f64) -> node_api::Result<()> { Self::seek(self, time) }
    fn set_volume(&mut self, volume: f64) -> node_api::Result<()> { Self::set_volume(self, volume) }
    fn set_muted(&mut self, muted: bool) -> node_api::Result<()> { Self::set_muted(self, muted) }
    fn set_playback_rate(&mut self, rate: f64) -> node_api::Result<()> { Self::set_playback_rate(self, rate) }
    fn set_loop(&mut self, looping: bool) -> node_api::Result<()> { Self::set_loop(self, looping) }
    fn snapshot(&mut self) -> node_api::Result<video_bridge::VideoSnapshot> { Self::snapshot(self) }
    fn copy_frame(&mut self) -> node_api::Result<Option<video_bridge::VideoFrame>> { Self::copy_frame(self) }
}

impl text_measurement::PlatformFont for text::Font {
    const TAG: napi_type_tag = napi_type_tag { lower: 0xd2f2_73bd_7536_421f, upper: 0x9dac_b37d_a735_0970 };
    fn new(spec: text_api::FontSpec) -> node_api::Result<Self> {
        if spec.size > f64::from(f32::MAX) {
            return Err("Invalid DirectWrite font size.".into());
        }
        Ok(Self::new(spec)?)
    }
    fn id(&self) -> u64 { Self::id(self) }
    fn measure(&self, text: &[u16], rtl: bool, kerning: bool, bounds: bool) -> node_api::Result<text_measurement::Metrics> {
        Ok(Self::measure(self, text, rtl, kerning, bounds)?)
    }
    fn measurements(&self, texts: Vec<Vec<u16>>, rtl: bool, kerning: bool, bounds: bool) -> node_api::Result<Vec<text_measurement::Metrics>> {
        Ok(Self::measurements(self, texts, rtl, kerning, bounds)?)
    }
    fn caret_advances(&self, text: &[u16], rtl: bool) -> node_api::Result<Vec<f64>> {
        Ok(Self::caret_advances(self, text, rtl)?)
    }
    fn clear_line_cache() -> usize { text::clear_line_cache() }
    fn shrink_line_cache(level: u32) -> usize { text::shrink_line_cache(level) }
}

use std::ptr::null_mut;

use napi_sys::*;

use app::AppAction;
use app_events::{Visibility, WindowId, WindowSpec, WindowState, window_id};
use bridge::EVENTS;
use desktop::{FileDialog, MenuSnapshot};
use drag_regions::DragRegions;
use input::Bounds;
use js::{Object, boolean, count, element, kind, named, number, wide_string};
use node_api::{Call, Result, byte_array, guarded, method, register, value};
use overlay::OverlaySurfaceUpdate;
use window::{Action, Cursor};

/// # Safety
/// Called by the Node-API loader with the current environment and exports object.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(env: napi_env, exports: napi_value) -> napi_value {
    register(
        env,
        exports,
        &[scene_core_napi::methods().as_slice(), &text_api::text_methods::<text::Font>(), &[
            method(c"initApp", init_app),
            method(c"runApp", run_app),
            method(c"stopApp", stop_app),
            method(c"subscribeApp", subscribe_app),
            method(c"unsubscribeApp", unsubscribe_app),
            method(c"showNotification", show_notification),
            method(c"createWindow", create_window::<false>),
            method(c"createFramelessWindow", create_window::<true>),
            method(c"createSidebarMaterialWindow", create_sidebar_material_window),
            method(c"disableSidebarMaterial", disable_sidebar_material),
            method(c"createTrayWindow", create_tray_window),
            method(c"closeWindow", close_window),
            method(c"finishWindowClose", finish_window_close),
            method(c"setWindowVisibility", set_window_visibility),
            method(c"setWindowState", set_window_state),
            method(c"getWindowHandle", get_window_handle),
            method(c"getOverlayWindowHandle", get_overlay_window_handle),
            method(c"getWindowOverlayBounds", get_window_overlay_bounds),
            method(c"setWindowOverlaySurface", set_window_overlay_surface),
            method(c"requestWindowFrame", request_window_frame),
            method(c"setWindowCursor", set_window_cursor),
            method(c"openWindowURL", open_window_url),
            method(c"writeWindowClipboard", write_window_clipboard),
            method(c"readClipboardText", read_clipboard_text),
            method(c"writeClipboardText", write_clipboard_text),
            method(c"readClipboardImage", read_clipboard_image),
            method(c"writeClipboardImage", write_clipboard_image),
            method(c"setWindowTextInput", set_window_text_input),
            method(c"setWindowAccessibility", set_window_accessibility),
            method(c"announceWindowAccessibility", announce_window_accessibility),
            method(c"setWindowDragRegions", set_window_drag_regions),
            method(c"setWindowDarkMode", set_window_dark_mode),
            method(c"setWindowTitleBarHeight", set_window_title_bar_height),
            method(c"setWindowMenu", set_window_menu),
            method(c"showFileDialog", show_file_dialog),
            method(c"rasterizeCluster", services::rasterize_cluster),
            method(c"decodeBitmap", services::decode_bitmap),
            method(c"createAudioPlayer", audio_bridge::create_player::<audio::Player>),
            method(c"createAudioPlayerFromWave", audio_bridge::create_player_from_wave::<audio::Player>),
            method(c"createAudioInput", audio_bridge::create_audio_input::<microphone::Microphone>),
            method(c"createVideoPlayer", video_bridge::create_player::<video::VideoPlayer>),
        ]].concat(),
    )
}

unsafe extern "C" fn init_app(env: napi_env, _: napi_callback_info) -> napi_value {
    guarded(env, || {
        app::init()?;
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
    Call::<6>::dispatch(env, info, |call| {
        let [id, title, body, silent, app_id, app_name] = call.args;
        let notification = notification::Notification::from_js(env, [id, title, body, silent])?;
        let sender =
            notifications::Sender::new(wide_string(env, app_id)?, wide_string(env, app_name)?)?;
        bridge::post(AppAction::Notify(notification, sender))?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn create_window<const FRAMELESS: bool>(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<4>::dispatch(env, info, |call| {
        post_create(WindowSpec::from_js(env, call.args, FRAMELESS)?, false)
    })
}

unsafe extern "C" fn create_sidebar_material_window(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<5>::dispatch(env, info, |call| {
        let [id, title, width, height, frameless] = call.args;
        let spec = WindowSpec::from_js(env, [id, title, width, height], boolean(env, frameless)?)?;
        post_create(spec, true)
    })
}

unsafe extern "C" fn disable_sidebar_material(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        post_window(window_id(env, call.args[0])?, Action::DisableSidebarMaterial)
    })
}

unsafe extern "C" fn create_tray_window(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<5>::dispatch(env, info, |call| {
        post_create(WindowSpec::tray_from_js(env, call.args)?, false)
    })
}

fn post_create(spec: WindowSpec, sidebar_material: bool) -> Result<napi_value> {
    if spec.width > 16384.0 || spec.height > 16384.0 {
        return Err("Invalid Win32 window size.".into());
    }
    bridge::post(AppAction::Create { spec, sidebar_material })?;
    Ok(null_mut())
}

unsafe extern "C" fn close_window(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        post_window(window_id(env, call.args[0])?, Action::Close)
    })
}

unsafe extern "C" fn finish_window_close(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        post_window(window_id(env, call.args[0])?, Action::FinishClose)
    })
}

unsafe extern "C" fn set_window_visibility(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        post_window(
            id,
            Action::Visibility(Visibility::from_js(env, call.args[1])?),
        )
    })
}

unsafe extern "C" fn set_window_state(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        post_window(
            id,
            Action::State(WindowState::from_js(env, call.args[1])?),
        )
    })
}

unsafe extern "C" fn get_window_handle(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let id = if kind(env, call.args[0])? == ValueType::napi_undefined {
            None
        } else {
            Some(window_id(env, call.args[0])?)
        };
        let hwnd = bridge::hwnd(id).ok_or("Pass an open Win32 window to the onscreen renderer.")?;
        value("create Win32 window handle", |out| unsafe {
            napi_create_bigint_uint64(env, hwnd.0.addr() as u64, out)
        })
    })
}

unsafe extern "C" fn get_overlay_window_handle(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let id = if kind(env, call.args[0])? == ValueType::napi_undefined {
            None
        } else {
            Some(window_id(env, call.args[0])?)
        };
        let hwnd = bridge::overlay_hwnd(id)
            .ok_or("Pass an open Win32 window to the overlay renderer.")?;
        value("create Win32 overlay window handle", |out| unsafe {
            napi_create_bigint_uint64(env, hwnd.0.addr() as u64, out)
        })
    })
}

unsafe extern "C" fn get_window_overlay_bounds(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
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

unsafe extern "C" fn set_window_overlay_surface(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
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
            let bounds = parse_overlay_bounds(env, named(env, state, c"bounds")?)?;
            let regions_val = named(env, state, c"hitRegions")?;
            let region_count = count(env, regions_val)?;
            let mut hit_regions = Vec::with_capacity(region_count as usize);
            for i in 0..region_count {
                hit_regions.push(parse_overlay_bounds(env, element(env, regions_val, i)?)?);
            }
            OverlaySurfaceUpdate {
                active,
                bounds,
                hit_regions,
            }
        };
        post_window(id, Action::OverlaySurface(update))
    })
}

fn parse_overlay_bounds(env: napi_env, value: napi_value) -> Result<[f64; 4]> {
    let x = number(env, named(env, value, c"x")?)?;
    let y = number(env, named(env, value, c"y")?)?;
    let width = number(env, named(env, value, c"width")?)?;
    let height = number(env, named(env, value, c"height")?)?;
    if ![x, y, width, height].iter().all(|v| v.is_finite()) {
        return Err("Expected finite overlay bounds.".into());
    }
    Ok([x, y, width.max(0.0), height.max(0.0)])
}

unsafe extern "C" fn request_window_frame(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        bridge::request_frame_from_worker(window_id(env, call.args[0])?)?;
        Ok(null_mut())
    })
}

fn post_window(id: WindowId, action: Action) -> Result<napi_value> {
    bridge::post(AppAction::Window(id, action))?;
    Ok(null_mut())
}

unsafe extern "C" fn set_window_accessibility(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let nodes = accessibility_model::Node::read_list(env, call.args[1])?;
        post_window(id, Action::Accessibility(nodes))
    })
}

unsafe extern "C" fn announce_window_accessibility(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let message = wide_string(env, call.args[1])?;
        let politeness = wide_string(env, call.args[2])?;
        let assertive = String::from_utf16_lossy(&politeness) == "assertive";
        post_window(id, Action::AccessibilityAnnounce { message, assertive })
    })
}

unsafe extern "C" fn set_window_drag_regions(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<5>::dispatch(env, info, |call| {
        let [id, width, height, scale, regions] = call.args;
        let id = window_id(env, id)?;
        let regions = DragRegions::from_js(env, [width, height, scale, regions])?;
        post_window(id, Action::DragRegions(regions))
    })
}

unsafe extern "C" fn set_window_cursor(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let name = wide_string(env, call.args[1])?;
        let cursor = match String::from_utf16_lossy(&name).as_str() {
            "text" => Cursor::Text,
            "pointer" => Cursor::Pointer,
            "grab" => Cursor::Grab,
            "grabbing" => Cursor::Grabbing,
            "ew-resize" => Cursor::EwResize,
            "ns-resize" => Cursor::NsResize,
            "nesw-resize" => Cursor::NeswResize,
            "nwse-resize" => Cursor::NwseResize,
            "move" => Cursor::Move,
            "not-allowed" => Cursor::NotAllowed,
            _ => Cursor::Default,
        };
        post_window(id, Action::Cursor(cursor))
    })
}

unsafe extern "C" fn open_window_url(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let mut url = wide_string(env, call.args[1])?;
        if let Some(colon) = url.iter().position(|&unit| unit == u16::from(b':'))
            && matches!(
                String::from_utf16_lossy(&url[..colon]).as_str(),
                "http" | "https" | "mailto" | "tel"
            )
        {
            url.push(0);
            post_window(id, Action::OpenUrl(url))?;
        }
        Ok(null_mut())
    })
}

unsafe extern "C" fn write_window_clipboard(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let text = wide_string(env, call.args[1])?;
        let copied = bridge::hwnd(Some(id)).is_some_and(|hwnd| clipboard::write(hwnd, &text));
        value("create clipboard result", |out| unsafe {
            napi_get_boolean(env, copied, out)
        })
    })
}

unsafe extern "C" fn read_clipboard_text(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<0>::dispatch(env, info, |_| {
        let text = clipboard::read_text().unwrap_or_default();
        let len = isize::try_from(text.len())?;
        value("create clipboard text", |out| unsafe {
            napi_create_string_utf16(env, text.as_ptr(), len, out)
        })
    })
}

unsafe extern "C" fn write_clipboard_text(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let text = wide_string(env, call.args[0])?;
        let copied = clipboard::write_text(&text);
        value("create clipboard result", |out| unsafe {
            napi_get_boolean(env, copied, out)
        })
    })
}

unsafe extern "C" fn read_clipboard_image(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<0>::dispatch(env, info, |_| {
        let Some(png) = clipboard::read_png() else {
            return value("create null clipboard image", |out| unsafe {
                napi_get_null(env, out)
            });
        };
        let bytes = byte_array(env, png.len(), |dest| {
            dest.copy_from_slice(&png);
            Ok(())
        })?;
        let mime = value("create clipboard mimeType", |out| unsafe {
            let s = b"image/png";
            napi_create_string_utf8(env, s.as_ptr().cast(), s.len() as isize, out)
        })?;
        let result = Object::new(env)?;
        result.set(c"bytes", bytes)?;
        result.set(c"mimeType", mime)?;
        Ok(result.handle)
    })
}

unsafe extern "C" fn write_clipboard_image(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let bytes = unsafe { call.array::<u8>(0, TypedarrayType::uint8_array)? };
        let mime = String::from_utf16_lossy(&wide_string(env, call.args[1])?);
        if mime != "image/png" {
            return Err(format!("Win32 clipboard image writing currently expects image/png, got {mime}.").into());
        }
        let copied = clipboard::write_png(bytes);
        value("create clipboard image write result", |out| unsafe {
            napi_get_boolean(env, copied, out)
        })
    })
}

unsafe extern "C" fn set_window_text_input(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let snapshot = call.args[1];
        let (editor, caret, stream) = if kind(env, snapshot)? == ValueType::napi_null {
            (0.0, None, false)
        } else {
            let editor = number(env, named(env, snapshot, c"id")?)?;
            let stream = named(env, snapshot, c"stream")?;
            let stream = kind(env, stream)? != ValueType::napi_undefined && boolean(env, stream)?;
            let selection = bounds(env, named(env, snapshot, c"selectionBounds")?)?;
            let caret = if selection.is_some() {
                selection
            } else {
                bounds(env, named(env, snapshot, c"controlBounds")?)?
            };
            (editor, caret, stream)
        };
        post_window(id, Action::TextInput { editor, caret, stream })
    })
}

fn bounds(env: napi_env, input: napi_value) -> Result<Option<Bounds>> {
    if kind(env, input)? == ValueType::napi_undefined {
        return Ok(None);
    }
    Ok(Some(Bounds {
        x: number(env, named(env, input, c"x")?)?,
        y: number(env, named(env, input, c"y")?)?,
        width: number(env, named(env, input, c"width")?)?,
        height: number(env, named(env, input, c"height")?)?,
    }))
}

unsafe extern "C" fn set_window_dark_mode(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        post_window(id, Action::DarkMode(boolean(env, call.args[1])?))
    })
}

unsafe extern "C" fn set_window_title_bar_height(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let [id, height] = call.args;
        let height = if kind(env, height)? == ValueType::napi_null { 0.0 } else { number(env, height)? };
        post_window(window_id(env, id)?, Action::TitleBarHeight(height))
    })
}

unsafe extern "C" fn set_window_menu(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let value = call.args[1];
        let menu = if kind(env, value)? == ValueType::napi_null {
            MenuSnapshot { revision: 0, menus: Vec::new() }
        } else {
            MenuSnapshot::from_js(env, value)?
        };
        post_window(id, Action::Menu(menu))
    })
}

unsafe extern "C" fn show_file_dialog(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<3>::dispatch(env, info, |call| {
        let id = window_id(env, call.args[0])?;
        let request = FileDialog::from_js(env, call.args[1], call.args[2])?;
        post_window(id, Action::FileDialog(request))
    })
}
