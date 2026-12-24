use std::mem::{size_of, size_of_val};
use std::ptr::{from_mut, from_ref};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CAPTION_BUTTON_BOUNDS, DWMWA_CAPTION_COLOR, DWMWA_COLOR_DEFAULT, DWMWA_TEXT_COLOR,
    DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMSBT_NONE, DWMSBT_TRANSIENTWINDOW,
    DWMWINDOWATTRIBUTE, DwmDefWindowProc, DwmExtendFrameIntoClientArea, DwmGetWindowAttribute,
    DwmSetWindowAttribute,
};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromRect, ScreenToClient,
};
use windows::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows::Win32::UI::Controls::MARGINS;
use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, Result};

use crate::drag_regions::DragRegions;
use crate::window_metrics::TitleBar;

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum CaptionButton {
    Minimize,
    Maximize,
    Close,
}

impl CaptionButton {
    pub(crate) fn from_hit_test(hit: u32) -> Option<Self> {
        match hit {
            HTMINBUTTON => Some(Self::Minimize),
            HTMAXBUTTON => Some(Self::Maximize),
            HTCLOSE => Some(Self::Close),
            _ => None,
        }
    }

    pub(crate) fn command(self, maximized: bool) -> u32 {
        match self {
            Self::Minimize => SC_MINIMIZE,
            Self::Maximize if maximized => SC_RESTORE,
            Self::Maximize => SC_MAXIMIZE,
            Self::Close => SC_CLOSE,
        }
    }

    pub(crate) fn name(self) -> &'static std::ffi::CStr {
        match self {
            Self::Minimize => c"minimize",
            Self::Maximize => c"maximize",
            Self::Close => c"close",
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) struct CaptionState {
    pub(crate) hovered: Option<CaptionButton>,
    pub(crate) maximized: bool,
}

fn dpi(hwnd: HWND) -> u32 {
    unsafe { GetDpiForWindow(hwnd) }.max(96)
}

fn resize_border(dpi: u32) -> [i32; 2] {
    unsafe {
        let padding = GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
        [
            GetSystemMetricsForDpi(SM_CXSIZEFRAME, dpi) + padding,
            GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi) + padding,
        ]
    }
}

pub(crate) fn extend(hwnd: HWND, frameless: bool, sidebar_material: bool) -> Result<()> {
    let margins = if sidebar_material {
        // Extend the system backdrop across the client area under DirectComposition content.
        MARGINS {
            cxLeftWidth: -1,
            ..MARGINS::default()
        }
    } else if frameless {
        let dpi = dpi(hwnd);
        MARGINS {
            cyTopHeight: unsafe { GetSystemMetricsForDpi(SM_CYCAPTION, dpi) } + resize_border(dpi)[1],
            ..MARGINS::default()
        }
    } else {
        MARGINS::default()
    };
    unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) }
}

pub(crate) fn set_sidebar_material(hwnd: HWND, enabled: bool) -> Result<()> {
    let material = if enabled { DWMSBT_TRANSIENTWINDOW } else { DWMSBT_NONE };
    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            from_ref(&material).cast(),
            size_of_val(&material) as u32,
        )
    }
}

pub(crate) fn configure(hwnd: HWND) -> Result<()> {
    extend(hwnd, true, false)?;
    unsafe {
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        )
    }
}

pub(crate) fn set_appearance(hwnd: HWND, dark: bool, override_caption_colors: bool) {
    let enabled = BOOL::from(dark);
    unsafe {
        if DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            from_ref(&enabled).cast(),
            4,
        )
        .is_err()
        {
            // Older Windows 10 builds expose immersive dark mode at attribute 19.
            let _ =
                DwmSetWindowAttribute(hwnd, DWMWINDOWATTRIBUTE(19), from_ref(&enabled).cast(), 4);
        }
        // Windows 11's explicit caption colors also cover dark app themes on a light desktop.
        let mut explicit_colors = true;
        for (attribute, dark_color) in [
            (DWMWA_CAPTION_COLOR, 0x0020_2020),
            (DWMWA_TEXT_COLOR, 0x00ff_ffff),
        ] {
            let color = if override_caption_colors {
                dark_color
            } else {
                DWMWA_COLOR_DEFAULT
            };
            explicit_colors &=
                DwmSetWindowAttribute(hwnd, attribute, from_ref(&color).cast(), 4).is_ok();
        }
        if !explicit_colors && IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() {
            // Windows 10 caches the caption until its non-client activation changes.
            let active = GetForegroundWindow() == hwnd;
            for painting_active in [!active, active] {
                SendMessageW(
                    hwnd,
                    WM_NCACTIVATE,
                    Some(WPARAM(usize::from(painting_active))),
                    Some(LPARAM(0)),
                );
            }
        }
    }
}

pub(crate) fn high_contrast() -> bool {
    let mut settings = HIGHCONTRASTW {
        cbSize: size_of::<HIGHCONTRASTW>() as u32,
        ..Default::default()
    };
    unsafe {
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            settings.cbSize,
            Some(from_mut(&mut settings).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .is_ok()
        && settings.dwFlags.0 & HCF_HIGHCONTRASTON.0 != 0
}

fn fit_maximized_client(hwnd: HWND, rect: &mut RECT) {
    if !unsafe { IsZoomed(hwnd) }.as_bool() {
        return;
    }
    let monitor = unsafe { MonitorFromRect(rect, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..MONITORINFO::default()
    };
    if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        rect.left = rect.left.max(info.rcWork.left);
        rect.top = rect.top.max(info.rcWork.top);
        rect.right = rect.right.min(info.rcWork.right);
        rect.bottom = rect.bottom.min(info.rcWork.bottom);
    }
}

pub(crate) fn nonclient_message(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> Option<LRESULT> {
    if message == WM_NCCALCSIZE {
        // Win32 supplies a mutable rectangle or NCCALCSIZE_PARAMS for this message.
        let rect = unsafe {
            if wparam.0 == 0 {
                (lparam.0 as *mut RECT).as_mut()
            } else {
                (lparam.0 as *mut NCCALCSIZE_PARAMS)
                    .as_mut()
                    .map(|params| &mut params.rgrc[0])
            }
        };
        if let Some(rect) = rect {
            fit_maximized_client(hwnd, rect);
            return Some(LRESULT(0));
        }
    }
    if matches!(
        message,
        WM_NCHITTEST
            | WM_NCACTIVATE
            | WM_NCMOUSEMOVE
            | WM_NCMOUSELEAVE
            | WM_NCLBUTTONDOWN
            | WM_NCLBUTTONUP
            | WM_NCLBUTTONDBLCLK
    ) {
        let mut result = LRESULT(0);
        if unsafe { DwmDefWindowProc(hwnd, message, wparam, lparam, &mut result) }.as_bool() {
            return Some(result);
        }
    }
    None
}

fn resize_hit(point: POINT, outer: RECT, [horizontal, vertical]: [i32; 2]) -> Option<u32> {
    let x = if point.x < outer.left + horizontal {
        -1
    } else if point.x >= outer.right - horizontal {
        1
    } else {
        0
    };
    let y = if point.y < outer.top + vertical {
        -1
    } else if point.y >= outer.bottom - vertical {
        1
    } else {
        0
    };
    match (x, y) {
        (-1, -1) => Some(HTTOPLEFT),
        (0, -1) => Some(HTTOP),
        (1, -1) => Some(HTTOPRIGHT),
        (-1, 0) => Some(HTLEFT),
        (1, 0) => Some(HTRIGHT),
        (-1, 1) => Some(HTBOTTOMLEFT),
        (0, 1) => Some(HTBOTTOM),
        (1, 1) => Some(HTBOTTOMRIGHT),
        _ => None,
    }
}

pub(crate) fn hit_test(hwnd: HWND, mut point: POINT, title_bar: TitleBar, regions: &DragRegions) -> LRESULT {
    let dpi = dpi(hwnd);
    let mut outer = RECT::default();
    if !unsafe { IsZoomed(hwnd) }.as_bool()
        && unsafe { GetWindowRect(hwnd, &mut outer) }.is_ok()
        && let Some(edge) = resize_hit(point, outer, resize_border(dpi))
    {
        return LRESULT(edge as isize);
    }
    let mut client = RECT::default();
    if unsafe { GetClientRect(hwnd, &mut client) }.is_ok()
        && unsafe { ScreenToClient(hwnd, &mut point) }.as_bool()
    {
        let scale = f64::from(dpi) / 96.0;
        let position = [point.x, point.y].map(|value| f64::from(value) / scale);
        if let Some(hit) = caption_hit_test(title_bar, position) {
            return LRESULT(hit as isize);
        }
        let viewport = [client.right - client.left, client.bottom - client.top]
            .map(|value| f64::from(value) / scale);
        if regions.contains(position, viewport, scale) {
            return LRESULT(HTCAPTION as isize);
        }
    }
    LRESULT(HTCLIENT as isize)
}

fn caption_hit_test(title_bar: TitleBar, [x, y]: [f64; 2]) -> Option<u32> {
    let [left, top, width, height] = title_bar.controls;
    if x < left || x >= left + width || y < top || y >= top + height {
        return None;
    }
    let buttons = [HTMINBUTTON, HTMAXBUTTON, HTCLOSE];
    let slot = (((x - left) / width * buttons.len() as f64) as usize).min(buttons.len() - 1);
    let index = if title_bar.left > 0.0 { buttons.len() - 1 - slot } else { slot };
    Some(buttons[index])
}

pub(crate) fn title_bar(hwnd: HWND, width: i32, scale: f64) -> TitleBar {
    let dpi = dpi(hwnd);
    let logical_width = f64::from(width) / scale;
    let band = f64::from(
        unsafe { GetSystemMetricsForDpi(SM_CYCAPTION, dpi) } + resize_border(dpi)[1],
    ) / scale;
    // Before DWM reports the caption buttons, assume three standard buttons at the top right.
    let fallback = f64::from(unsafe { GetSystemMetricsForDpi(SM_CXSIZE, dpi) } * 3) / scale;
    let fallback_controls = [(logical_width - fallback).max(0.0), 0.0, fallback.min(logical_width), band];
    let mut caption = RECT::default();
    let mut outer = RECT::default();
    if unsafe {
        IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
            && DwmGetWindowAttribute(
                hwnd,
                DWMWA_CAPTION_BUTTON_BOUNDS,
                from_mut(&mut caption).cast(),
                size_of::<RECT>() as u32,
            )
            .is_ok()
            && GetWindowRect(hwnd, &mut outer).is_ok()
    } && caption.right > caption.left
        && caption.bottom > caption.top
    {
        // DWM reports the buttons relative to the window frame. Convert both corners to client coordinates.
        let mut corners = [
            POINT { x: outer.left + caption.left, y: outer.top + caption.top },
            POINT { x: outer.left + caption.right, y: outer.top + caption.bottom },
        ];
        if corners.iter_mut().all(|point| unsafe { ScreenToClient(hwnd, point) }.as_bool()) {
            let [top_left, bottom_right] = corners.map(|point| {
                [f64::from(point.x.clamp(0, width)) / scale, f64::from(point.y.max(0)) / scale]
            });
            let controls = [top_left[0], top_left[1], bottom_right[0] - top_left[0], bottom_right[1] - top_left[1]];
            if controls[2] > 0.0 && controls[3] > 0.0 {
                return TitleBar::from_controls(logical_width, 0.0, &[controls]);
            }
        }
    }
    TitleBar::from_controls(logical_width, band, &[fallback_controls])
}
