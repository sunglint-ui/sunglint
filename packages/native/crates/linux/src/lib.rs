//! `linux.node`: Wayland windows, their input, text and images, and the desktop services around them.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

#[cfg(any(target_os = "linux", test))]
mod accessibility;
#[cfg(target_os = "linux")]
mod app;
#[cfg(target_os = "linux")]
mod atspi;
#[cfg(any(target_os = "linux", test))]
mod bitmap;
#[cfg(target_os = "linux")]
mod bridge;
#[cfg(target_os = "linux")]
mod bus;
#[cfg(target_os = "linux")]
mod clipboard;
#[cfg(target_os = "linux")]
mod cursor;
#[cfg(any(target_os = "linux", test))]
mod dialog;
#[cfg(target_os = "linux")]
mod drag;
#[cfg(target_os = "linux")]
mod events;
#[cfg(test)]
mod explore;
#[cfg(target_os = "linux")]
mod face;
#[cfg(any(target_os = "linux", test))]
mod file_drop;
#[cfg(target_os = "linux")]
mod fonts;
#[cfg(any(target_os = "linux", test))]
mod frame;
#[cfg(target_os = "linux")]
mod gst;
#[cfg(any(target_os = "linux", test))]
mod images;
#[cfg(any(target_os = "linux", test))]
mod ime;
#[cfg(any(target_os = "linux", test))]
mod itemize;
#[cfg(any(target_os = "linux", test))]
mod keyboard;
#[cfg(target_os = "linux")]
mod keymap;
#[cfg(target_os = "linux")]
mod media;
#[cfg(any(target_os = "linux", test))]
mod menu;
#[cfg(target_os = "linux")]
mod microphone;
#[cfg(target_os = "linux")]
mod notifications;
#[cfg(target_os = "linux")]
mod overlay;
#[cfg(any(target_os = "linux", test))]
mod overlay_state;
#[cfg(any(target_os = "linux", test))]
mod placement;
#[cfg(any(target_os = "linux", test))]
mod playback;
#[cfg(any(target_os = "linux", test))]
mod pointer;
#[cfg(target_os = "linux")]
mod portal;
#[cfg(target_os = "linux")]
mod seat;
#[cfg(any(target_os = "linux", test))]
mod stream;
#[cfg(any(target_os = "linux", test))]
mod surface_state;
#[cfg(target_os = "linux")]
mod text;
#[cfg(target_os = "linux")]
mod text_input;
#[cfg(target_os = "linux")]
mod tray;
#[cfg(any(target_os = "linux", test))]
mod uri;
#[cfg(target_os = "linux")]
mod window_api;
