use std::ffi::CStr;

use sunglint_host_common::app_events::{PointerState, WindowEvent, WindowId};
use sunglint_host_common::desktop::DesktopEvent;
use sunglint_host_common::frame_pacing::QueuedFrame;
use sunglint_napi_common::js::Object;
use sunglint_napi_common::node_api::Result;
use napi_sys::napi_env;

use crate::bridge;
use crate::clipboard::Selection;
use crate::file_drop::{FileDrag, Paths};
use crate::frame::CaptionButton;
use crate::ime::Edit;
use crate::keymap::Modifiers;
use crate::pointer::Phase;
use crate::stream::{Queued, Stream};

pub(crate) enum Event {
    /// Reads the latest metrics when the worker handles it, so resizing cannot queue stale sizes.
    Resize(WindowId),
    Focus(bool),
    Frame { id: WindowId, now: f64, queued: QueuedFrame },
    Pointer { kind: &'static CStr, position: [f64; 2], button: i8, timestamp: f64, state: PointerState },
    /// Motion or scrolling, up to the moment the worker reads it.
    Stream(Queued),
    Key { key: String, pressed: bool, modifiers: Modifiers, repeat: bool },
    /// What a key typed or an input method composes.
    Text(Edit),
    EditCommand(&'static CStr),
    /// Read when the worker gets here, because the application that copied it may be slow.
    Paste(Selection),
    Caption(Caption),
    /// Files that another application drags over the window.
    Files(FileDrag),
    /// Somebody wants to know the elements of the window.
    AccessibilityRequest,
    Desktop(DesktopEvent),
}

/// What the title bar that Sunglint draws needs to know.
#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub(crate) struct Caption {
    pub buttons: Vec<CaptionButton>,
    pub hovered: Option<CaptionButton>,
    pub maximized: bool,
}

impl CaptionButton {
    fn name(self) -> &'static str {
        match self {
            Self::Minimize => "minimize",
            Self::Maximize => "maximize",
            Self::Close => "close",
        }
    }
}

fn write_edit(object: Object, edit: &Edit) -> Result<()> {
    let composition = |id: u32| object.number(c"composition", f64::from(id));
    match edit {
        Edit::Start(id) => {
            composition(*id)?;
            object.label(c"phase", c"start")
        }
        Edit::Marked { composition: id, text, caret } => {
            composition(*id)?;
            object.string(c"text", text)?;
            object.number(c"cursor", *caret as f64)?;
            object.label(c"phase", c"marked")
        }
        Edit::Commit { composition: id, text } => {
            if let Some(id) = id {
                composition(*id)?;
            }
            object.string(c"text", text)?;
            object.label(c"phase", c"commit")
        }
        Edit::Cancel(id) => {
            composition(*id)?;
            object.label(c"phase", c"cancel")
        }
    }
}

fn write_files(object: Object, [x, y]: [f64; 2], paths: &Paths) -> Result<()> {
    object.number(c"x", x)?;
    object.number(c"y", y)?;
    object.strings(c"paths", paths)
}

fn write_pointer(object: Object, [x, y]: [f64; 2], button: i8, timestamp: f64, state: PointerState) -> Result<()> {
    object.number(c"x", x)?;
    object.number(c"y", y)?;
    object.number(c"button", f64::from(button))?;
    object.number(c"timestamp", timestamp)?;
    object.number(c"pressure", if state.buttons == 0 { 0.0 } else { 0.5 })?;
    state.write(object)
}

fn write_stream(object: Object, stream: Stream) -> Result<&'static CStr> {
    match stream {
        Stream::Move { position, timestamp, state, earlier } => {
            write_pointer(object, position, -1, timestamp, state)?;
            if !earlier.is_empty() {
                object.samples(c"coalescedSamples", &earlier)?;
            }
            Ok(c"pointermove")
        }
        Stream::Scroll { samples, precise, inverted, phase, state } => {
            object.samples(c"samples", &samples)?;
            object.number(c"sampleStride", 5.0)?;
            object.boolean(c"precise", precise)?;
            object.boolean(c"inverted", inverted)?;
            if let Some(phase) = phase {
                object.label(c"phase", match phase {
                    Phase::Began => c"began",
                    Phase::Changed => c"changed",
                    Phase::Ended => c"ended",
                    Phase::Cancelled => c"cancelled",
                })?;
            }
            state.write(object)?;
            Ok(c"wheelbatch")
        }
    }
}

impl WindowEvent for Event {
    fn write(&self, env: napi_env, object: Object) -> Result<&'static CStr> {
        Ok(match self {
            Self::Resize(id) => {
                let (metrics, repaint) = bridge::take_resize(*id);
                metrics.write(object)?;
                object.boolean(c"repaint", repaint)?;
                c"resize"
            }
            Self::Focus(focused) => {
                object.boolean(c"focused", *focused)?;
                c"focus"
            }
            Self::Frame { id, now, queued } => {
                queued.begin_delivery();
                object.number(c"now", *now)?;
                if let Some(metrics) = bridge::pending_resize(*id) {
                    let viewport = Object::new(env)?;
                    metrics.write(viewport)?;
                    object.set(c"metrics", viewport.handle)?;
                }
                c"frame"
            }
            Self::Pointer { kind, position, button, timestamp, state } => {
                write_pointer(object, *position, *button, *timestamp, *state)?;
                kind
            }
            Self::Stream(queued) => {
                write_stream(object, queued.take().ok_or("This input was already delivered.")?)?
            }
            Self::Key { key, pressed, modifiers, repeat } => {
                object.string(c"key", key)?;
                object.boolean(c"shiftKey", modifiers.shift)?;
                object.boolean(c"ctrlKey", modifiers.ctrl)?;
                object.boolean(c"altKey", modifiers.alt)?;
                object.boolean(c"metaKey", modifiers.meta)?;
                object.boolean(c"repeat", *repeat)?;
                if *pressed { c"keydown" } else { c"keyup" }
            }
            Self::Text(edit) => {
                write_edit(object, edit)?;
                c"textinput"
            }
            Self::EditCommand(command) => {
                object.label(c"command", command)?;
                c"textcommand"
            }
            Self::Paste(selection) => {
                object.label(c"command", c"paste")?;
                // Without text the UI pastes nothing.
                if let Ok(Some(text)) = selection.text() {
                    object.string(c"text", &text)?;
                }
                c"textcommand"
            }
            Self::Caption(Caption { buttons, hovered, maximized }) => {
                object.boolean(c"maximized", *maximized)?;
                object.strings(c"buttons", &buttons.iter().map(|button| button.name().to_owned()).collect::<Vec<_>>())?;
                if let Some(hovered) = hovered {
                    object.string(c"hovered", hovered.name())?;
                }
                c"caption"
            }
            Self::Files(FileDrag::Over { position, paths }) => {
                write_files(object, *position, paths)?;
                c"filedrag"
            }
            Self::Files(FileDrag::Leave) => c"filedragleave",
            Self::Files(FileDrag::Drop { position, paths }) => {
                write_files(object, *position, paths)?;
                c"filedrop"
            }
            Self::AccessibilityRequest => c"accessibilityrequest",
            Self::Desktop(event) => event.write(env, object)?,
        })
    }
}
