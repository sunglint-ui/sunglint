use std::ffi::CStr;

use napi_sys::{napi_create_array_with_length, napi_create_string_utf8, napi_env, napi_set_element};

use crate::app_events::{PointerState, WindowEvent, WindowId};
use crate::bridge;
use crate::chrome::CaptionState;
use crate::desktop::DesktopEvent;
use crate::frame_pacing::QueuedFrame;
use crate::js::Object;
use crate::node_api::{Result, check, value};
pub(crate) use crate::window_metrics::Metrics;

pub(crate) enum Event {
    Resize { id: WindowId, metrics: Metrics },
    Focus(bool),
    Caption(CaptionState),
    AccessibilityRequest,
    Frame {
        id: WindowId,
        now: f64,
        _queued: Option<QueuedFrame>,
    },
    Error(String),
    Desktop(DesktopEvent),
    Pointer {
        kind: &'static CStr,
        position: [f64; 2],
        timestamp: f64,
        pointer_id: u32,
        pointer_type: &'static CStr,
        pressure: f32,
        tilt: [f32; 2],
        button: i8,
        coalesced: Vec<[f64; 3]>,
        state: PointerState,
    },
    Wheel {
        position: [f64; 2],
        delta: [f64; 2],
        timestamp: f64,
        precise: bool,
        state: PointerState,
    },
    TrackpadGesture {
        kind: &'static CStr,
        position: [f64; 2],
        delta: f64,
        phase: &'static CStr,
        timestamp: f64,
        state: PointerState,
    },
    Key {
        key: String,
        shift: bool,
        ctrl: bool,
        alt: bool,
        meta: bool,
        repeat: bool,
    },
    Text {
        phase: &'static CStr,
        composition: u32,
        text: Vec<u16>,
        cursor: f64,
    },
    EditCommand {
        command: &'static CStr,
        text: Vec<u16>,
    },
    FileDrop {
        position: [f64; 2],
        paths: Vec<String>,
    },
}

impl WindowEvent for Event {
    fn write(&self, env: napi_env, object: Object) -> Result<&'static CStr> {
        let kind = match self {
            Self::Desktop(event) => event.write(env, object)?,
            Self::Resize { id, metrics } => {
                let (metrics, repaint) = bridge::take_resize(*id, *metrics);
                metrics.write(object)?;
                object.boolean(c"repaint", repaint)?;
                c"resize"
            }
            Self::Focus(focused) => {
                object.boolean(c"focused", *focused)?;
                c"focus"
            }
            Self::Caption(state) => {
                object.boolean(c"maximized", state.maximized)?;
                if let Some(hovered) = state.hovered {
                    object.label(c"hovered", hovered.name())?;
                }
                c"caption"
            }
            Self::AccessibilityRequest => c"accessibilityrequest",
            Self::Frame { id, now, _queued } => {
                if let Some(queued) = _queued {
                    queued.begin_delivery();
                }
                object.number(c"now", *now)?;
                if let Some(metrics) = bridge::pending_resize(*id) {
                    let viewport = Object::new(env)?;
                    metrics.write(viewport)?;
                    object.set(c"metrics", viewport.handle)?;
                }
                c"frame"
            }
            Self::Error(message) => {
                object.string(c"message", message)?;
                c"error"
            }
            Self::Pointer {
                kind,
                position: [x, y],
                timestamp,
                pointer_id,
                pointer_type,
                pressure,
                tilt: [tilt_x, tilt_y],
                button,
                coalesced,
                state,
            } => {
                object.number(c"x", *x)?;
                object.number(c"y", *y)?;
                object.number(c"timestamp", *timestamp)?;
                object.number(c"pointerId", f64::from(*pointer_id))?;
                object.label(c"pointerType", pointer_type)?;
                object.number(c"pressure", f64::from(*pressure))?;
                object.number(c"tiltX", f64::from(*tilt_x))?;
                object.number(c"tiltY", f64::from(*tilt_y))?;
                object.number(c"button", f64::from(*button))?;
                if !coalesced.is_empty() {
                    object.samples(c"coalescedSamples", coalesced)?;
                }
                state.write(object)?;
                kind
            }
            Self::Wheel { position: [x, y], delta: [delta_x, delta_y], timestamp, precise, state } => {
                object.number(c"x", *x)?;
                object.number(c"y", *y)?;
                object.number(c"deltaX", *delta_x)?;
                object.number(c"deltaY", *delta_y)?;
                object.number(c"timestamp", *timestamp)?;
                object.boolean(c"precise", *precise)?;
                state.write(object)?;
                c"wheel"
            }
            Self::TrackpadGesture {
                kind,
                position: [x, y],
                delta,
                phase,
                timestamp,
                state,
            } => {
                object.label(c"kind", kind)?;
                object.number(c"x", *x)?;
                object.number(c"y", *y)?;
                object.number(c"delta", *delta)?;
                object.label(c"phase", phase)?;
                object.number(c"timestamp", *timestamp)?;
                state.write(object)?;
                c"gesture"
            }
            Self::Key {
                key,
                shift,
                ctrl,
                alt,
                meta,
                repeat,
            } => {
                object.string(c"key", key)?;
                object.boolean(c"shiftKey", *shift)?;
                object.boolean(c"ctrlKey", *ctrl)?;
                object.boolean(c"altKey", *alt)?;
                object.boolean(c"metaKey", *meta)?;
                object.boolean(c"repeat", *repeat)?;
                c"keydown"
            }
            Self::Text {
                phase,
                composition,
                text,
                cursor,
            } => {
                object.label(c"phase", phase)?;
                if *composition != 0 {
                    object.number(c"composition", f64::from(*composition))?;
                }
                object.utf16(c"text", text)?;
                object.number(c"cursor", *cursor)?;
                c"textinput"
            }
            Self::EditCommand { command, text } => {
                object.label(c"command", command)?;
                object.utf16(c"text", text)?;
                c"textcommand"
            }
            Self::FileDrop { position: [x, y], paths } => {
                object.number(c"x", *x)?;
                object.number(c"y", *y)?;
                write_string_array(env, object, c"paths", paths)?;
                c"filedrop"
            }
        };
        Ok(kind)
    }
}

fn write_string_array(
    env: napi_env,
    object: Object,
    property: &'static CStr,
    items: &[String],
) -> Result<()> {
    let array = value("create JS string array", |out| unsafe {
        napi_create_array_with_length(env, items.len(), out)
    })?;
    for (index, item) in items.iter().enumerate() {
        let len = isize::try_from(item.len())?;
        let element = value("create JS string element", |out| unsafe {
            napi_create_string_utf8(env, item.as_ptr().cast(), len, out)
        })?;
        check(
            unsafe { napi_set_element(env, array, u32::try_from(index)?, element) },
            "set JS string array element",
        )?;
    }
    object.set(property, array)
}
