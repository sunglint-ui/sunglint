use std::mem::size_of;

use windows::Win32::Foundation::{E_FAIL, HINSTANCE, HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromRect,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{
    NIF_ICON, NIF_MESSAGE, NIF_SHOWTIP, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_SETVERSION, NIN_SELECT,
    NOTIFYICON_VERSION_4, NOTIFYICONDATAW, NOTIFYICONDATAW_0, NOTIFYICONIDENTIFIER,
    Shell_NotifyIconGetRect, Shell_NotifyIconW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, RegisterWindowMessageW, WM_APP, WM_CONTEXTMENU,
};
use windows::core::{Error, PCWSTR, Result, w};

pub(crate) const ICON_MESSAGE: u32 = WM_APP + 2;
const ICON_ID: u32 = 1;
const NIN_KEYSELECT: u32 = NIN_SELECT | 1;

pub(crate) fn activated(event: LPARAM) -> bool {
    matches!(u32::from(event.0 as u16), WM_CONTEXTMENU | NIN_KEYSELECT)
}

pub(crate) struct Tray {
    data: NOTIFYICONDATAW,
    pub(crate) taskbar_created: u32,
}

impl Tray {
    pub(crate) fn new(hwnd: HWND, tooltip: &[u16]) -> Result<Self> {
        let mut tip = [0; 128];
        let mut len = tooltip.len().min(tip.len() - 1);
        if let Some(0xD800..=0xDBFF) = tooltip[..len].last().copied() {
            len -= 1;
        }
        tip[..len].copy_from_slice(&tooltip[..len]);
        let instance = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null())? }.0);
        let h_icon = crate::window::load_app_icon(instance)?;
        let tray = Self {
            data: NOTIFYICONDATAW {
                cbSize: size_of::<NOTIFYICONDATAW>() as u32,
                hWnd: hwnd,
                uID: ICON_ID,
                uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP,
                uCallbackMessage: ICON_MESSAGE,
                hIcon: h_icon,
                szTip: tip,
                Anonymous: NOTIFYICONDATAW_0 {
                    uVersion: NOTIFYICON_VERSION_4,
                },
                ..Default::default()
            },
            taskbar_created: unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) },
        };
        tray.register()?;
        Ok(tray)
    }

    pub(crate) fn register(&self) -> Result<()> {
        if unsafe { Shell_NotifyIconW(NIM_ADD, &self.data).as_bool() } {
            // Version 4 must be selected on every registration, including after Explorer restarts.
            if unsafe { Shell_NotifyIconW(NIM_SETVERSION, &self.data).as_bool() } {
                return Ok(());
            }
            let _ = unsafe { Shell_NotifyIconW(NIM_DELETE, &self.data) };
        }
        Err(Error::new(
            E_FAIL,
            "Could not register the notification area icon.",
        ))
    }

    pub(crate) fn position(&self, width: i32, height: i32) -> Option<POINT> {
        let id = NOTIFYICONIDENTIFIER {
            cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32,
            hWnd: self.data.hWnd,
            uID: ICON_ID,
            ..Default::default()
        };
        let anchor = unsafe { Shell_NotifyIconGetRect(&id) }.ok().or_else(|| {
            let mut cursor = POINT::default();
            unsafe { GetCursorPos(&mut cursor) }.ok()?;
            Some(RECT {
                left: cursor.x,
                top: cursor.y,
                right: cursor.x,
                bottom: cursor.y,
            })
        })?;
        let monitor = unsafe { MonitorFromRect(&anchor, MONITOR_DEFAULTTONEAREST) };
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !unsafe { GetMonitorInfoW(monitor, &mut info).as_bool() } {
            return None;
        }
        let work = info.rcWork;
        let gap = 6;
        let above = anchor.top - height - gap;
        let below = anchor.bottom + gap;
        let y = if above >= work.top && below + height > work.bottom {
            above
        } else {
            below
        };
        let x = (anchor.left + anchor.right - width) / 2;
        Some(POINT {
            x: x.clamp(work.left, work.left.max(work.right - width)),
            y: y.clamp(work.top, work.top.max(work.bottom - height)),
        })
    }
}

impl Drop for Tray {
    fn drop(&mut self) {
        let _ = unsafe { Shell_NotifyIconW(NIM_DELETE, &self.data) };
    }
}
