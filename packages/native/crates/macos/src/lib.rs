#![cfg(target_os = "macos")]

mod accessibility;
mod app;
mod audio;
mod bitmap;
mod bridge;
mod clipboard;
mod controls;
mod dialogs;
mod events;
mod images;
mod input;
mod menu;
mod microphone;
mod notifications;
mod overlay;
mod text;
mod tray;
mod video;
mod view;
mod window;
mod window_api;
mod zoom;

pub(crate) use sunglint_host_common::{
    accessibility as accessibility_model, app_events, audio_bridge, audio_input, desktop,
    drag_regions, frame_pacing, input_coalesce, notification, scene_core_napi, shaped_lines,
    still_image, text_api, text_measurement, video_bridge, window_metrics,
};
pub(crate) use sunglint_napi_common::{js, node_api, surface_handle};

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
    const TAG: napi_type_tag = napi_type_tag { lower: 0x434c_5d63_8e8b_42cc, upper: 0xb4c5_88e2_2d34_3947 };
    fn new(spec: text_api::FontSpec) -> node_api::Result<Self> { Self::new(spec) }
    fn scoped<T>(run: impl FnOnce() -> T) -> T { autoreleasepool(|_| run()) }
    fn id(&self) -> u64 { Self::id(self) }
    fn measure(&self, text: &[u16], rtl: bool, kerning: bool, bounds: bool) -> node_api::Result<text_measurement::Metrics> {
        Self::measure(self, text, rtl, kerning, bounds)
    }
    fn measurements(&self, texts: Vec<Vec<u16>>, rtl: bool, kerning: bool, bounds: bool) -> node_api::Result<Vec<text_measurement::Metrics>> {
        Self::measurements(self, texts, rtl, kerning, bounds)
    }
    fn caret_advances(&self, text: &[u16], rtl: bool) -> node_api::Result<Vec<f64>> {
        Self::caret_advances(self, text, rtl)
    }
    fn clear_line_cache() -> usize { text::clear_line_cache() }
    fn shrink_line_cache(level: u32) -> usize { text::shrink_line_cache(level) }
}

use napi_sys::*;
use objc2::rc::autoreleasepool;

use node_api::{Call, Result, method, register};
use text_api::{glyph_methods, text_methods};

/// # Safety
/// Invoked by the Node-API loader with the current environment and exports object.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(env: napi_env, exports: napi_value) -> napi_value {
    register(
        env,
        exports,
        &[scene_core_napi::methods().as_slice(), &text_methods::<text::Font>(), &glyph_methods::<text::Font>(), &[
            method(c"decodeBitmap", images::decode_bitmap),
            method(c"createAudioPlayer", audio_bridge::create_player::<audio::Player>),
            method(c"createAudioPlayerFromWave", audio_bridge::create_player_from_wave::<audio::Player>),
            method(c"createAudioInput", audio_bridge::create_audio_input::<microphone::Microphone>),
            method(c"createVideoPlayer", video_bridge::create_player::<video::VideoPlayer>),
            method(c"initApp", window_api::init_app),
            method(c"runApp", window_api::run_app),
            method(c"stopApp", window_api::stop_app),
            method(c"subscribeApp", window_api::subscribe_app),
            method(c"unsubscribeApp", window_api::unsubscribe_app),
            method(c"showNotification", notifications::show_notification),
            method(c"createWindow", window_api::create_window::<false>),
            method(c"createFramelessWindow", window_api::create_window::<true>),
            method(c"createSidebarMaterialWindow", window_api::create_sidebar_material_window),
            method(c"createTrayWindow", window_api::create_tray_window),
            method(c"closeWindow", window_api::close_window),
            method(c"finishWindowClose", window_api::finish_window_close),
            method(c"setWindowVisibility", window_api::set_window_visibility),
            method(c"setWindowState", window_api::set_window_state),
            method(c"requestWindowFrame", window_api::request_window_frame),
            method(c"setWindowCursor", window_api::set_window_cursor),
            method(c"openWindowURL", window_api::open_window_url),
            method(c"writeWindowClipboard", window_api::write_window_clipboard),
            method(c"readClipboardText", clipboard::read_clipboard_text),
            method(c"writeClipboardText", clipboard::write_clipboard_text),
            method(c"readClipboardImage", clipboard::read_clipboard_image),
            method(c"writeClipboardImage", clipboard::write_clipboard_image),
            method(c"setWindowTextInput", window_api::set_window_text_input),
            method(c"setWindowAccessibility", window_api::set_window_accessibility),
            method(c"announceWindowAccessibility", window_api::announce_window_accessibility),
            method(c"setWindowDragRegions", window_api::set_window_drag_regions),
            method(c"setWindowDarkMode", window_api::set_window_dark_mode),
            method(c"setWindowControlsPosition", window_api::set_window_controls_position),
            method(c"setWindowControlsVisible", window_api::set_window_controls_visible),
            method(c"setWindowMenu", window_api::set_window_menu),
            method(c"setAppMenu", window_api::set_app_menu),
            method(c"showFileDialog", window_api::show_file_dialog),
            method(c"getMetalSurface", window_api::get_metal_surface),
            method(c"getOverlayMetalSurface", window_api::get_overlay_metal_surface),
            method(c"getWindowOverlayBounds", window_api::get_window_overlay_bounds),
            method(c"setWindowOverlaySurface", window_api::set_window_overlay_surface),
        ]].concat(),
    )
}

fn dispatch<const N: usize>(
    env: napi_env,
    info: napi_callback_info,
    callback: impl FnOnce(Call<N>) -> Result<napi_value>,
) -> napi_value {
    autoreleasepool(|_| Call::dispatch(env, info, callback))
}
