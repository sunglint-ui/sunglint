use std::ffi::CStr;
use std::sync::Arc;

use napi_sys::{napi_create_array_with_length, napi_create_string_utf8, napi_env, napi_set_element};
use objc2_foundation::NSRange;

use crate::app_events::{PointerState, WindowEvent, WindowId};
use crate::bridge;
use crate::desktop::DesktopEvent;
use crate::frame_pacing::QueuedFrame;
use crate::js::Object;
use crate::node_api::{Result, check, value};
use crate::window_metrics::Metrics;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct TextTag {
    pub(crate) id: u64,
    pub(crate) revision: u64,
}

pub(crate) struct Pointer {
    pub(crate) kind: &'static CStr,
    pub(crate) position: [f64; 2],
    pub(crate) timestamp: f64,
    pub(crate) button: i32,
    pub(crate) pointer_type: &'static CStr,
    pub(crate) pressure: f32,
    pub(crate) tilt: [f32; 2],
    pub(crate) state: PointerState,
    pub(crate) tag: Option<TextTag>,
}

pub(crate) struct Wheel {
    pub(crate) position: [f64; 2],
    pub(crate) delta: [f64; 2],
    pub(crate) timestamp: f64,
    pub(crate) precise: bool,
    pub(crate) inverted: bool,
    pub(crate) phase: Option<&'static CStr>,
    pub(crate) momentum_phase: Option<&'static CStr>,
    pub(crate) state: PointerState,
}

impl Wheel {
    pub(crate) fn sample(&self) -> [f64; 5] {
        let [x, y] = self.position;
        let [delta_x, delta_y] = self.delta;
        [x, y, delta_x, delta_y, self.timestamp]
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WheelStream {
    Direct,
    Momentum,
}

#[derive(Default)]
pub(crate) struct Key {
    pub(crate) key: String,
    pub(crate) shift: bool,
    pub(crate) ctrl: bool,
    pub(crate) alt: bool,
    pub(crate) meta: bool,
    pub(crate) repeat: bool,
    pub(crate) tag: Option<TextTag>,
}

pub(crate) enum Event {
    Resize { id: WindowId, metrics: Metrics },
    Focus(bool),
    AccessibilityRequest,
    Frame {
        id: WindowId,
        now: f64,
        _queued: Option<QueuedFrame>,
        startup: Option<Arc<()>>,
    },
    Desktop(DesktopEvent),
    Pointer(Pointer),
    PointerMove {
        pointer: Pointer,
        earlier: Vec<[f64; 3]>,
    },
    Wheel(Wheel),
    WheelBatch {
        samples: Vec<[f64; 5]>,
        precise: bool,
        inverted: bool,
        phase: Option<&'static CStr>,
        momentum_phase: Option<&'static CStr>,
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
    Key(Key),
    TextEdit {
        tag: TextTag,
        phase: &'static CStr,
        text: Arc<[u16]>,
        selection: NSRange,
        update_start: usize,
        inserted: Vec<u16>,
    },
    TextCommand {
        tag: TextTag,
        command: &'static CStr,
        text: Option<Vec<u16>>,
    },
    TextBounds {
        id: u64,
        range: NSRange,
    },
    FileDrag {
        position: [f64; 2],
        paths: Vec<String>,
    },
    FileDragLeave,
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
                let metrics = bridge::take_resize(*id, *metrics);
                metrics.write(object)?;
                c"resize"
            }
            Self::Focus(focused) => {
                object.boolean(c"focused", *focused)?;
                c"focus"
            }
            Self::AccessibilityRequest => c"accessibilityrequest",
            Self::Frame { id, now, _queued, startup } => {
                if let Some(queued) = _queued {
                    queued.begin_delivery();
                }
                object.number(c"now", *now)?;
                if let Some(metrics) = bridge::pending_resize(*id) {
                    let viewport = Object::new(env)?;
                    metrics.write(viewport)?;
                    object.set(c"metrics", viewport.handle)?;
                }
                if startup.is_some() {
                    object.boolean(c"startup", true)?;
                }
                c"frame"
            }
            Self::Pointer(pointer) | Self::PointerMove { pointer, .. } => {
                object.number(c"x", pointer.position[0])?;
                object.number(c"y", pointer.position[1])?;
                object.number(c"timestamp", pointer.timestamp)?;
                object.number(c"button", f64::from(pointer.button))?;
                object.label(c"pointerType", pointer.pointer_type)?;
                object.number(c"pressure", f64::from(pointer.pressure))?;
                object.number(c"tiltX", f64::from(pointer.tilt[0]))?;
                object.number(c"tiltY", f64::from(pointer.tilt[1]))?;
                pointer.state.write(object)?;
                write_forwarded_tag(object, pointer.tag)?;
                if let Self::PointerMove { earlier, .. } = self {
                    object.samples(c"coalescedSamples", earlier)?;
                }
                pointer.kind
            }
            Self::Wheel(Wheel {
                position: [x, y],
                delta: [delta_x, delta_y],
                timestamp,
                precise,
                inverted,
                phase,
                momentum_phase,
                state,
            }) => {
                object.number(c"x", *x)?;
                object.number(c"y", *y)?;
                object.number(c"deltaX", *delta_x)?;
                object.number(c"deltaY", *delta_y)?;
                object.number(c"timestamp", *timestamp)?;
                object.boolean(c"precise", *precise)?;
                object.boolean(c"inverted", *inverted)?;
                if let Some(phase) = phase {
                    object.label(c"phase", phase)?;
                }
                if let Some(momentum_phase) = momentum_phase {
                    object.label(c"momentumPhase", momentum_phase)?;
                }
                state.write(object)?;
                c"wheel"
            }
            Self::WheelBatch { samples, precise, inverted, phase, momentum_phase, state } => {
                object.samples(c"samples", samples)?;
                object.number(c"sampleStride", 5.0)?;
                object.boolean(c"precise", *precise)?;
                object.boolean(c"inverted", *inverted)?;
                if let Some(phase) = phase {
                    object.label(c"phase", phase)?;
                }
                if let Some(momentum_phase) = momentum_phase {
                    object.label(c"momentumPhase", momentum_phase)?;
                }
                state.write(object)?;
                c"wheelbatch"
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
            Self::Key(key) => {
                object.string(c"key", &key.key)?;
                object.boolean(c"shiftKey", key.shift)?;
                object.boolean(c"ctrlKey", key.ctrl)?;
                object.boolean(c"altKey", key.alt)?;
                object.boolean(c"metaKey", key.meta)?;
                object.boolean(c"repeat", key.repeat)?;
                write_forwarded_tag(object, key.tag)?;
                c"keydown"
            }
            Self::TextEdit {
                tag,
                phase,
                text,
                selection,
                update_start,
                inserted,
            } => {
                object.number(c"id", tag.id as f64)?;
                object.number(c"revision", tag.revision as f64)?;
                object.label(c"phase", phase)?;
                object.utf16(c"text", text)?;
                object.number(c"selectionStart", selection.location as f64)?;
                object.number(
                    c"selectionEnd",
                    (selection.location + selection.length) as f64,
                )?;
                object.number(c"updateRangeStart", *update_start as f64)?;
                object.utf16(c"inserted", inserted)?;
                c"textedit"
            }
            Self::TextCommand { tag, command, text } => {
                object.number(c"id", tag.id as f64)?;
                object.number(c"revision", tag.revision as f64)?;
                object.label(c"command", command)?;
                if let Some(text) = text {
                    object.utf16(c"text", text)?;
                }
                c"textcommand"
            }
            Self::TextBounds { id, range } => {
                object.number(c"id", *id as f64)?;
                object.number(c"start", range.location as f64)?;
                object.number(c"end", (range.location + range.length) as f64)?;
                c"textbounds"
            }
            Self::FileDrag { position: [x, y], paths } => {
                object.number(c"x", *x)?;
                object.number(c"y", *y)?;
                write_string_array(env, object, c"paths", paths)?;
                c"filedrag"
            }
            Self::FileDragLeave => c"filedragleave",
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

fn write_forwarded_tag(object: Object, tag: Option<TextTag>) -> Result<()> {
    if let Some(tag) = tag {
        object.number(c"textInputId", tag.id as f64)?;
        object.number(c"textInputRevision", tag.revision as f64)?;
    }
    Ok(())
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
