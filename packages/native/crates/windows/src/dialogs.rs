use std::cell::{Cell, RefCell};

use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
    CoTaskMemFree, CoUninitialize,
};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{
    FOS_ALLOWMULTISELECT, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR,
    FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, FOS_STRICTFILETYPES, FileOpenDialog,
    FileSaveDialog, IFileDialog, IFileOpenDialog, IFileSaveDialog, IShellItem, SIGDN_FILESYSPATH,
};
use windows::core::{Error, HSTRING, PCWSTR, Result};

use crate::desktop::{FileDialog, FileDialogKind, FileDialogResult};

struct Apartment;

impl Apartment {
    fn enter() -> Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

enum Dialog {
    Open(IFileOpenDialog),
    Save(IFileSaveDialog),
}

impl Dialog {
    fn interface(&self) -> &IFileDialog {
        match self {
            Self::Open(dialog) => dialog,
            Self::Save(dialog) => dialog,
        }
    }

    fn paths(&self) -> Result<Vec<Vec<u16>>> {
        match self {
            Self::Open(dialog) => unsafe {
                let results = dialog.GetResults()?;
                (0..results.GetCount()?)
                    .map(|index| path(&results.GetItemAt(index)?))
                    .collect()
            },
            Self::Save(dialog) => unsafe { Ok(vec![path(&dialog.GetResult()?)?]) },
        }
    }
}

#[derive(Default)]
pub(crate) struct FileDialogs {
    active: RefCell<Option<IFileDialog>>,
    close_requested: Cell<bool>,
}

impl FileDialogs {
    pub(crate) fn is_active(&self) -> bool {
        self.active.borrow().is_some()
    }

    pub(crate) fn show(&self, hwnd: HWND, request: FileDialog) -> FileDialogResult {
        if self.is_active() {
            return Err("A file dialog is already open.".into());
        }
        match self.show_dialog(hwnd, request) {
            Ok(paths) if paths.is_empty() => Err("Win32 returned no selected file paths.".into()),
            Ok(paths) => Ok(Some(paths)),
            Err(error) if error.code() == ERROR_CANCELLED.to_hresult() => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn show_dialog(&self, hwnd: HWND, request: FileDialog) -> Result<Vec<Vec<u16>>> {
        let _apartment = Apartment::enter()?;
        let mut flags = FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR;
        let save = matches!(request.kind, FileDialogKind::Save { .. });
        let dialog = match &request.kind {
            FileDialogKind::Open {
                multiple,
                directories,
            } => {
                if *directories {
                    flags |= FOS_PICKFOLDERS;
                } else {
                    flags |= FOS_FILEMUSTEXIST;
                }
                if *multiple {
                    flags |= FOS_ALLOWMULTISELECT;
                }
                Dialog::Open(unsafe {
                    CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?
                })
            }
            FileDialogKind::Save { default_name } => {
                flags |= FOS_OVERWRITEPROMPT;
                let dialog: IFileSaveDialog =
                    unsafe { CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)? };
                if let Some(name) = default_name {
                    unsafe { dialog.SetFileName(&HSTRING::from(name))? };
                }
                if !request.extensions.is_empty() {
                    flags |= FOS_STRICTFILETYPES;
                }
                Dialog::Save(dialog)
            }
        };
        let interface = dialog.interface();
        unsafe {
            interface.SetOptions(interface.GetOptions()? | flags)?;
            if let Some(title) = &request.title {
                interface.SetTitle(&HSTRING::from(title))?;
            }
        }
        set_extensions(interface, &request.extensions, save)?;

        self.active.replace(Some(interface.clone()));
        // The shell runs a nested message loop. Keep the owner reachable for WM_CLOSE.
        let status = unsafe { interface.Show(Some(hwnd)) };
        self.active.take();
        status?;
        dialog.paths()
    }

    pub(crate) fn request_close(&self) -> bool {
        let dialog = self.active.borrow().clone();
        if let Some(dialog) = dialog {
            self.close_requested.set(true);
            let _ = unsafe { dialog.Close(ERROR_CANCELLED.to_hresult()) };
            return true;
        }
        false
    }

    pub(crate) fn take_close_request(&self) -> bool {
        self.close_requested.replace(false)
    }
}

fn set_extensions(dialog: &IFileDialog, extensions: &[String], save: bool) -> Result<()> {
    let Some(first) = extensions.first() else {
        return Ok(());
    };
    let specs: Vec<_> = if save {
        extensions
            .iter()
            .map(|extension| {
                let pattern = format!("*.{extension}");
                (
                    HSTRING::from(format!("{} ({pattern})", extension.to_ascii_uppercase())),
                    HSTRING::from(pattern),
                )
            })
            .collect()
    } else {
        let pattern = extensions
            .iter()
            .map(|extension| format!("*.{extension}"))
            .collect::<Vec<_>>()
            .join(";");
        vec![(HSTRING::from("Supported files"), HSTRING::from(pattern))]
    };
    let filters: Vec<_> = specs
        .iter()
        .map(|(name, spec)| COMDLG_FILTERSPEC {
            pszName: PCWSTR(name.as_ptr()),
            pszSpec: PCWSTR(spec.as_ptr()),
        })
        .collect();
    unsafe {
        dialog.SetFileTypes(&filters)?;
        if save {
            dialog.SetDefaultExtension(&HSTRING::from(first))?;
        }
    }
    Ok(())
}

fn path(item: &IShellItem) -> Result<Vec<u16>> {
    let path = unsafe { item.GetDisplayName(SIGDN_FILESYSPATH)? };
    if path.is_null() {
        return Err(Error::from_hresult(windows::Win32::Foundation::E_FAIL));
    }
    let units = unsafe { path.as_wide().to_vec() };
    unsafe { CoTaskMemFree(Some(path.0.cast())) };
    Ok(units)
}
