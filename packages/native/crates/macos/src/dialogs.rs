use std::cell::RefCell;

use block2::RcBlock;
use objc2::rc::{Retained, Weak};
use objc2::{MainThreadOnly, Message};
use objc2_app_kit::{
    NSModalResponse, NSModalResponseCancel, NSModalResponseOK, NSOpenPanel, NSSavePanel,
};
use objc2_foundation::{NSArray, NSString, NSURL};

use crate::app_events::WindowId;
use crate::bridge;
use crate::desktop::{DesktopEvent, FileDialog, FileDialogKind, FileDialogResult};
use crate::events::Event;
use crate::input::utf16;
use crate::window::WindowHost;

enum Panel {
    Open(Retained<NSOpenPanel>),
    Save(Retained<NSSavePanel>),
}

impl Panel {
    fn panel(&self) -> &NSSavePanel {
        match self {
            Self::Open(panel) => panel,
            Self::Save(panel) => panel,
        }
    }

    fn paths(&self) -> FileDialogResult {
        let urls = match self {
            Self::Open(panel) => panel.URLs().to_vec(),
            Self::Save(panel) => panel.URL().into_iter().collect(),
        };
        let paths = urls
            .iter()
            .map(|url| local_path(url))
            .collect::<Result<Vec<_>, _>>()?;
        if paths.is_empty() {
            return Err("AppKit returned no selected file paths.".into());
        }
        Ok(Some(paths))
    }
}

#[derive(Default)]
pub(crate) struct FileDialogs(RefCell<Option<Panel>>);

impl FileDialogs {
    pub(crate) fn show(&self, host: &WindowHost, request: FileDialog) {
        let FileDialog {
            id,
            kind,
            title,
            extensions,
        } = request;
        if self.0.borrow().is_some() || host.window().attachedSheet().is_some() {
            deliver(
                host.id(),
                id,
                Err("A sheet is already open for this window.".into()),
            );
            return;
        }
        let mtm = host.mtm();
        let panel = match kind {
            FileDialogKind::Open {
                multiple,
                directories,
            } => {
                let panel = NSOpenPanel::openPanel(mtm);
                panel.setCanChooseDirectories(directories);
                panel.setCanChooseFiles(!directories);
                panel.setAllowsMultipleSelection(multiple);
                Panel::Open(panel)
            }
            FileDialogKind::Save { default_name } => {
                let panel = NSSavePanel::savePanel(mtm);
                panel.setCanCreateDirectories(true);
                if let Some(name) = default_name {
                    panel.setNameFieldStringValue(&NSString::from_str(&name));
                }
                Panel::Save(panel)
            }
        };
        let message = title.as_deref().map(NSString::from_str);
        panel.panel().setMessage(message.as_deref());
        let types: Vec<_> = extensions
            .iter()
            .map(|name| NSString::from_str(name))
            .collect();
        let types = (!types.is_empty()).then(|| NSArray::from_retained_slice(&types));
        // The extension list also determines the suffix used for a new filename.
        #[allow(deprecated)]
        panel.panel().setAllowedFileTypes(types.as_deref());
        panel.panel().setAllowsOtherFileTypes(false);
        let sheet = panel.panel().retain();
        self.0.replace(Some(panel));
        let weak = Weak::new(host);
        let complete = RcBlock::new(move |response: NSModalResponse| {
            if let Some(host) = weak.load() {
                host.file_dialogs().finish(host.id(), id, response);
            }
        });
        sheet.beginSheetModalForWindow_completionHandler(host.window(), &complete);
    }

    fn finish(&self, window: WindowId, id: u32, response: NSModalResponse) {
        let Some(panel) = self.0.take() else { return };
        let result = if response == NSModalResponseOK {
            panel.paths()
        } else if response == NSModalResponseCancel {
            Ok(None)
        } else {
            Err("AppKit could not display the file panel.".into())
        };
        panel.panel().orderOut(None);
        deliver(window, id, result);
    }

    pub(crate) fn cancel(&self) {
        if let Some(panel) = self.0.take() {
            unsafe { panel.panel().cancel(None) };
        }
    }
}

fn local_path(url: &NSURL) -> Result<Vec<u16>, String> {
    if url.isFileURL()
        && let Some(path) = url.path()
    {
        return Ok(utf16(&path));
    }
    Err("AppKit returned a non-file URL.".into())
}

fn deliver(window: WindowId, id: u32, result: FileDialogResult) {
    bridge::send(
        window,
        Event::Desktop(DesktopEvent::FileDialog { id, result }),
    );
}
