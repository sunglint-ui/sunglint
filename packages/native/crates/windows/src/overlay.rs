use std::cell::{Cell, RefCell};
use std::ffi::CStr;
use std::mem::size_of;
use std::ptr::with_exposed_provenance;
use std::rc::Rc;

use windows::Win32::Foundation::{
    ERROR_CLASS_ALREADY_EXISTS, ERROR_SUCCESS, GetLastError, HINSTANCE, HWND, LPARAM, LRESULT,
    POINT, RECT, SetLastError, WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, ClientToScreen, EndPaint, GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO,
    MonitorFromWindow, PAINTSTRUCT, PtInRect, ScreenToClient,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::SystemServices::{
    MK_CONTROL, MK_LBUTTON, MK_MBUTTON, MK_RBUTTON, MK_SHIFT, MK_XBUTTON1, MK_XBUTTON2,
};
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Input::Pointer::{
    GetPointerInfo, GetPointerInfoHistory, GetPointerPenInfo, GetPointerTouchInfo, GetPointerType,
    POINTER_FLAG_FIRSTBUTTON, POINTER_FLAG_SECONDBUTTON, POINTER_FLAG_THIRDBUTTON,
    POINTER_INFO, POINTER_PEN_INFO, POINTER_TOUCH_INFO,
};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::Win32::UI::WindowsAndMessaging::{PT_MOUSE, PT_PEN, PT_TOUCH, PT_TOUCHPAD};
use windows::core::{Error, PCWSTR, Result as WinResult, w};

use crate::app_events::{PointerState, WindowId};
use crate::bridge;
use crate::events::Event;
use crate::input::held;
use crate::node_api::Result;

const OVERLAY_CLASS: PCWSTR = w!("Sunglint.Win32.Overlay");
const MAX_DRAWABLE_DIMENSION: f64 = 16384.0;

pub(crate) struct OverlaySurfaceUpdate {
    pub active: bool,
    pub bounds: [f64; 4],
    pub hit_regions: Vec<[f64; 4]>,
}

pub(crate) struct OverlayHost {
    id: WindowId,
    hwnd: Cell<HWND>,
    visible: Cell<bool>,
    scale: Cell<f64>,
    bounds: Cell<[f64; 4]>,
    extent: Cell<[i32; 2]>,
    hit_regions: RefCell<Vec<[f64; 4]>>,
    cursor: Cell<HCURSOR>,
    tracking: Cell<bool>,
    capturing: Cell<bool>,
}

impl OverlayHost {
    pub(crate) fn create(
        id: WindowId,
        parent: HWND,
        cursor: HCURSOR,
        topmost: bool,
    ) -> Result<Rc<Self>> {
        let host = Rc::new(Self {
            id,
            hwnd: Cell::default(),
            visible: Cell::new(false),
            scale: Cell::new(1.0),
            bounds: Cell::new([0.0; 4]),
            extent: Cell::new([0, 0]),
            hit_regions: RefCell::new(Vec::new()),
            cursor: Cell::new(cursor),
            tracking: Cell::new(false),
            capturing: Cell::new(false),
        });
        let instance = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null())? }.0);
        let class = WNDCLASSW {
            lpfnWndProc: Some(overlay_wnd_proc),
            hInstance: instance,
            hCursor: cursor,
            lpszClassName: OVERLAY_CLASS,
            ..Default::default()
        };
        if unsafe { RegisterClassW(&class) } == 0
            && unsafe { GetLastError() } != ERROR_CLASS_ALREADY_EXISTS
        {
            return Err(Error::from_thread().into());
        }
        let mut ex_style = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_NOREDIRECTIONBITMAP;
        if topmost {
            ex_style |= WS_EX_TOPMOST;
        }
        let hwnd = unsafe {
            let raw = Rc::into_raw(host.clone());
            let result = CreateWindowExW(
                ex_style,
                OVERLAY_CLASS,
                PCWSTR::null(),
                WS_POPUP,
                0,
                0,
                1,
                1,
                Some(parent),
                None,
                Some(instance),
                Some(raw.cast()),
            );
            drop(Rc::from_raw(raw));
            result?
        };
        host.hwnd.set(hwnd);
        Ok(host)
    }

    pub(crate) fn hwnd(&self) -> HWND {
        self.hwnd.get()
    }

    pub(crate) fn set_cursor(&self, cursor: HCURSOR) {
        self.cursor.set(cursor);
        let hwnd = self.hwnd.get();
        if hwnd.0.is_null() || !self.visible.get() {
            return;
        }
        let mut pt = POINT::default();
        let mut rect = RECT::default();
        unsafe {
            if GetCursorPos(&mut pt).is_ok()
                && WindowFromPoint(pt) == hwnd
                && ScreenToClient(hwnd, &mut pt).as_bool()
                && GetClientRect(hwnd, &mut rect).is_ok()
                && PtInRect(&rect, pt).as_bool()
            {
                SetCursor(Some(cursor));
            }
        }
    }

    /// Apply a new overlay surface state. Returns true if visibility or pixel extent changed
    /// so the parent window should request a frame to paint into the updated swapchain.
    pub(crate) fn apply(
        &self,
        parent: HWND,
        scale: f64,
        update: OverlaySurfaceUpdate,
    ) -> bool {
        let hwnd = self.hwnd.get();
        if hwnd.0.is_null() {
            return false;
        }
        let [x, y, width, height] = update.bounds;
        if !update.active || width <= 0.0 || height <= 0.0 || !parent_visible(parent) {
            return self.hide();
        }
        let scale = scale.max(0.25);
        self.scale.set(scale);
        self.bounds.set(update.bounds);
        self.hit_regions.replace(update.hit_regions);

        let (screen_x, screen_y, pixel_w, pixel_h) = screen_rect_for_bounds(parent, scale, [x, y, width, height]);
        let was_visible = self.visible.get();
        let prev_extent = self.extent.get();
        let next_extent = [pixel_w, pixel_h];
        let mut flags = SWP_NOACTIVATE;
        let insert_after = if !was_visible {
            flags |= SWP_SHOWWINDOW;
            Some(HWND_TOP)
        } else {
            flags |= SWP_NOZORDER;
            None
        };
        unsafe {
            let _ = SetWindowPos(hwnd, insert_after, screen_x, screen_y, pixel_w, pixel_h, flags);
        }
        self.visible.set(true);
        self.extent.set(next_extent);
        !was_visible || prev_extent != next_extent
    }

    pub(crate) fn reposition(&self, parent: HWND, scale: f64) -> bool {
        if !self.visible.get() {
            return false;
        }
        if !parent_visible(parent) {
            return self.hide();
        }
        let hwnd = self.hwnd.get();
        if hwnd.0.is_null() {
            return false;
        }
        let scale = scale.max(0.25);
        self.scale.set(scale);
        let bounds = self.bounds.get();
        let (screen_x, screen_y, pixel_w, pixel_h) = screen_rect_for_bounds(parent, scale, bounds);
        let prev_extent = self.extent.get();
        let next_extent = [pixel_w, pixel_h];
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                None,
                screen_x,
                screen_y,
                pixel_w,
                pixel_h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
        self.extent.set(next_extent);
        prev_extent != next_extent
    }

    pub(crate) fn hide(&self) -> bool {
        let was_visible = self.visible.replace(false);
        self.extent.set([0, 0]);
        self.tracking.set(false);
        let hwnd = self.hwnd.get();
        if self.capturing.replace(false) && !hwnd.0.is_null() && unsafe { GetCapture() } == hwnd {
            let _ = unsafe { ReleaseCapture() };
        }
        if was_visible && !hwnd.0.is_null() {
            let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
        }
        was_visible
    }

    pub(crate) fn destroy(&self) {
        self.hide();
        let hwnd = self.hwnd.get();
        if !hwnd.0.is_null() {
            unsafe {
                if DestroyWindow(hwnd).is_err() {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                    self.hwnd.set(HWND::default());
                }
            }
        }
    }

    fn content_position(&self, x_px: i32, y_px: i32) -> [f64; 2] {
        let [ox, oy, ..] = self.bounds.get();
        let scale = self.scale.get().max(0.25);
        [ox + f64::from(x_px) / scale, oy + f64::from(y_px) / scale]
    }

    fn hit_test_screen(&self, hwnd: HWND, lparam: LPARAM) -> bool {
        let mut pt = point(lparam);
        if !unsafe { ScreenToClient(hwnd, &mut pt) }.as_bool() {
            return false;
        }
        let [cx, cy] = self.content_position(pt.x, pt.y);
        self.hit_regions.borrow().iter().any(|&[x, y, w, h]| {
            w > 0.0 && h > 0.0 && cx >= x && cy >= y && cx < x + w && cy < y + h
        })
    }

    fn send_pointer(&self, kind: &'static CStr, position: LPARAM, button: i8, keys: WPARAM) {
        let POINT { x, y } = point(position);
        let state = pointer_state(keys);
        bridge::send(
            self.id,
            Event::Pointer {
                kind,
                position: self.content_position(x, y),
                timestamp: crate::window::monotonic_ms(),
                pointer_id: 1,
                pointer_type: c"mouse",
                pressure: if state.buttons != 0 { 0.5 } else { 0.0 },
                tilt: [0.0, 0.0],
                button,
                coalesced: Vec::new(),
                state,
            },
        );
    }

    fn wm_pointer(&self, hwnd: HWND, message: u32, wparam: WPARAM) -> bool {
        let raw_id = (wparam.0 & 0xFFFF) as u32;
        let mut ptype = PT_MOUSE;
        if unsafe { GetPointerType(raw_id, &mut ptype) }.is_err() || ptype == PT_MOUSE {
            return false;
        }
        let pointer_type = match ptype {
            PT_PEN => c"pen",
            PT_TOUCH | PT_TOUCHPAD => c"touch",
            _ => return false,
        };
        let mut info = POINTER_INFO::default();
        if unsafe { GetPointerInfo(raw_id, &mut info) }.is_err() {
            return false;
        }
        let mut pt = info.ptPixelLocation;
        let _ = unsafe { ScreenToClient(hwnd, &mut pt) };
        let position = self.content_position(pt.x, pt.y);
        let now = crate::window::monotonic_ms();

        let (kind, button) = match message {
            WM_POINTERDOWN => (c"pointerdown", 0i8),
            WM_POINTERUPDATE => (c"pointermove", -1i8),
            WM_POINTERUP => (c"pointerup", 0i8),
            WM_POINTERCAPTURECHANGED => (c"pointercancel", -1i8),
            WM_POINTERLEAVE => (c"pointerleave", -1i8),
            _ => return false,
        };

        let flags = info.pointerFlags;
        let mut buttons = 0u32;
        if (flags & POINTER_FLAG_FIRSTBUTTON).0 != 0 {
            buttons |= 1;
        }
        if (flags & POINTER_FLAG_SECONDBUTTON).0 != 0 {
            buttons |= 2;
        }
        if (flags & POINTER_FLAG_THIRDBUTTON).0 != 0 {
            buttons |= 4;
        }
        if message == WM_POINTERUP || message == WM_POINTERCAPTURECHANGED {
            buttons = 0;
        }
        let state = PointerState {
            buttons,
            shift: held(VK_SHIFT),
            ctrl: held(VK_CONTROL),
            alt: held(VK_MENU),
            meta: held(VK_LWIN) || held(VK_RWIN),
        };

        let mut pressure = if buttons != 0 { 0.5 } else { 0.0 };
        let mut tilt = [0.0f32, 0.0f32];
        if ptype == PT_PEN {
            let mut pen = POINTER_PEN_INFO::default();
            if unsafe { GetPointerPenInfo(raw_id, &mut pen) }.is_ok() {
                if pen.pressure > 0 {
                    pressure = (pen.pressure as f32 / 1024.0).clamp(0.0, 1.0);
                }
                tilt = [pen.tiltX as f32, pen.tiltY as f32];
            }
        } else if ptype == PT_TOUCH {
            let mut touch = POINTER_TOUCH_INFO::default();
            if unsafe { GetPointerTouchInfo(raw_id, &mut touch) }.is_ok() && touch.pressure > 0 {
                pressure = (touch.pressure as f32 / 1024.0).clamp(0.0, 1.0);
            }
        }

        let mut coalesced = Vec::new();
        if message == WM_POINTERUPDATE && info.historyCount > 1 {
            let mut count = info.historyCount.min(32);
            let mut history = vec![POINTER_INFO::default(); count as usize];
            if unsafe { GetPointerInfoHistory(raw_id, &mut count, Some(history.as_mut_ptr())) }.is_ok()
                && count > 1
            {
                let latest_dw_time = info.dwTime;
                for entry in history[1..count as usize].iter().rev() {
                    let mut hpt = entry.ptPixelLocation;
                    let _ = unsafe { ScreenToClient(hwnd, &mut hpt) };
                    let [cx, cy] = self.content_position(hpt.x, hpt.y);
                    let age_ms = f64::from(latest_dw_time.wrapping_sub(entry.dwTime));
                    let ts = (now - age_ms).max(0.0);
                    crate::input_coalesce::push_bounded_pointer_sample(&mut coalesced, [cx, cy, ts]);
                }
            }
        }

        bridge::send(
            self.id,
            Event::Pointer {
                kind,
                position,
                timestamp: now,
                pointer_id: raw_id.saturating_add(100),
                pointer_type,
                pressure,
                tilt,
                button,
                coalesced,
                state,
            },
        );
        true
    }

    fn wheel(&self, hwnd: HWND, keys: WPARAM, position: LPARAM, horizontal: bool) {
        let mut pt = point(position);
        let mut steps = 3u32;
        let setting = if horizontal { SPI_GETWHEELSCROLLCHARS } else { SPI_GETWHEELSCROLLLINES };
        unsafe {
            let _ = ScreenToClient(hwnd, &mut pt);
            let _ = SystemParametersInfoW(
                setting,
                0,
                Some((&mut steps as *mut u32).cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            );
        }
        let axis = usize::from(!horizontal);
        let [_, _, bw, bh] = self.bounds.get();
        let distance = if steps == u32::MAX {
            if horizontal { bw } else { bh }
        } else {
            f64::from(steps) * 16.0
        };
        let raw_ticks = (keys.0 >> 16) as i16;
        let precise = raw_ticks % (WHEEL_DELTA as i16) != 0;
        let ticks = f64::from(raw_ticks);
        let mut delta = [0.0, 0.0];
        let direction = if horizontal { 1.0 } else { -1.0 };
        delta[axis] = direction * ticks * distance / f64::from(WHEEL_DELTA);
        bridge::send(
            self.id,
            Event::Wheel {
                position: self.content_position(pt.x, pt.y),
                delta,
                timestamp: crate::window::monotonic_ms(),
                precise,
                state: pointer_state(keys),
            },
        );
    }

    fn message(
        &self,
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> WinResult<LRESULT> {
        match message {
            WM_NCHITTEST => {
                if self.hit_test_screen(hwnd, lparam) {
                    return Ok(LRESULT(HTCLIENT as isize));
                }
                return Ok(LRESULT(HTTRANSPARENT as isize));
            }
            WM_MOUSEACTIVATE => return Ok(LRESULT(MA_NOACTIVATE as isize)),
            WM_ERASEBKGND => return Ok(LRESULT(1)),
            WM_PAINT => {
                let mut paint = PAINTSTRUCT::default();
                unsafe {
                    let _ = BeginPaint(hwnd, &mut paint);
                    let _ = EndPaint(hwnd, &paint);
                }
            }
            WM_SETCURSOR if lparam.0 as u16 == HTCLIENT as u16 => {
                unsafe { SetCursor(Some(self.cursor.get())) };
                return Ok(LRESULT(1));
            }
            WM_POINTERDOWN | WM_POINTERUPDATE | WM_POINTERUP | WM_POINTERCAPTURECHANGED | WM_POINTERLEAVE => {
                if !self.wm_pointer(hwnd, message, wparam) {
                    return Ok(unsafe { DefWindowProcW(hwnd, message, wparam, lparam) });
                }
            }
            WM_MOUSEMOVE => {
                if is_touch_or_pen_synthesized() {
                    return Ok(LRESULT(0));
                }
                if !self.tracking.get() {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    self.tracking.set(unsafe { TrackMouseEvent(&mut track) }.is_ok());
                }
                self.send_pointer(c"pointermove", lparam, -1, wparam);
            }
            WM_MOUSELEAVE => {
                self.tracking.set(false);
                self.send_pointer(c"pointerleave", LPARAM(0), -1, WPARAM(0));
            }
            WM_LBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN => {
                if is_touch_or_pen_synthesized() {
                    return Ok(LRESULT(0));
                }
                let button = match message {
                    WM_MBUTTONDOWN => 1,
                    WM_XBUTTONDOWN => if ((wparam.0 >> 16) as u16) == XBUTTON2 { 4 } else { 3 },
                    _ => 0,
                };
                if !self.capturing.get() {
                    unsafe { SetCapture(hwnd) };
                    self.capturing.set(unsafe { GetCapture() } == hwnd);
                }
                self.send_pointer(c"pointerdown", lparam, button, wparam);
                if message == WM_XBUTTONDOWN {
                    return Ok(LRESULT(1));
                }
            }
            WM_LBUTTONUP | WM_MBUTTONUP | WM_XBUTTONUP => {
                if is_touch_or_pen_synthesized() {
                    return Ok(LRESULT(0));
                }
                let button = match message {
                    WM_MBUTTONUP => 1,
                    WM_XBUTTONUP => if ((wparam.0 >> 16) as u16) == XBUTTON2 { 4 } else { 3 },
                    _ => 0,
                };
                self.send_pointer(c"pointerup", lparam, button, wparam);
                let held_mask = (MK_LBUTTON.0 | MK_MBUTTON.0 | MK_XBUTTON1.0 | MK_XBUTTON2.0) as usize;
                if wparam.0 & held_mask == 0 && self.capturing.replace(false) {
                    let _ = unsafe { ReleaseCapture() };
                }
                if message == WM_XBUTTONUP {
                    return Ok(LRESULT(1));
                }
            }
            WM_CAPTURECHANGED => {
                if self.capturing.replace(false) {
                    self.send_pointer(c"pointercancel", LPARAM(0), -1, WPARAM(0));
                }
                return Ok(unsafe { DefWindowProcW(hwnd, message, wparam, lparam) });
            }
            WM_RBUTTONDOWN => self.send_pointer(c"pointerdown", lparam, 2, wparam),
            WM_RBUTTONUP => self.send_pointer(c"pointerup", lparam, 2, wparam),
            WM_MOUSEWHEEL => self.wheel(hwnd, wparam, lparam, false),
            WM_MOUSEHWHEEL => self.wheel(hwnd, wparam, lparam, true),
            _ => return Ok(unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }),
        }
        Ok(LRESULT(0))
    }
}

pub(crate) fn screen_overlay_bounds(parent: HWND, scale: f64) -> Option<[f64; 4]> {
    if parent.0.is_null() {
        return None;
    }
    let monitor = unsafe { MonitorFromWindow(parent, MONITOR_DEFAULTTONEAREST) };
    if monitor.0.is_null() {
        return None;
    }
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return None;
    }
    let mut origin = POINT { x: 0, y: 0 };
    if !unsafe { ClientToScreen(parent, &mut origin) }.as_bool() {
        return None;
    }
    let scale = scale.max(0.25);
    let work = info.rcWork;
    let width = f64::from((work.right - work.left).max(0)) / scale;
    let height = f64::from((work.bottom - work.top).max(0)) / scale;
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    Some([
        f64::from(work.left - origin.x) / scale,
        f64::from(work.top - origin.y) / scale,
        width,
        height,
    ])
}

fn screen_rect_for_bounds(parent: HWND, scale: f64, [x, y, width, height]: [f64; 4]) -> (i32, i32, i32, i32) {
    let mut origin = POINT { x: 0, y: 0 };
    let _ = unsafe { ClientToScreen(parent, &mut origin) };
    let screen_x = origin.x + (x * scale).round() as i32;
    let screen_y = origin.y + (y * scale).round() as i32;
    let pixel_w = (width * scale).round().clamp(1.0, MAX_DRAWABLE_DIMENSION) as i32;
    let pixel_h = (height * scale).round().clamp(1.0, MAX_DRAWABLE_DIMENSION) as i32;
    (screen_x, screen_y, pixel_w, pixel_h)
}

fn parent_visible(hwnd: HWND) -> bool {
    !hwnd.0.is_null() && unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() }
}

unsafe extern "system" fn overlay_wnd_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let host_ptr = if message == WM_NCCREATE {
        let Some(params) = (unsafe { (lparam.0 as *const CREATESTRUCTW).as_ref() }) else {
            return LRESULT(0);
        };
        let host = params.lpCreateParams.cast::<OverlayHost>();
        let Some(overlay) = (unsafe { host.as_ref() }) else {
            return LRESULT(0);
        };
        unsafe {
            SetLastError(ERROR_SUCCESS);
            let previous = SetWindowLongPtrW(hwnd, GWLP_USERDATA, host.expose_provenance() as isize);
            if previous == 0 && GetLastError() != ERROR_SUCCESS {
                return LRESULT(0);
            }
        }
        overlay.hwnd.set(hwnd);
        host.cast_const()
    } else {
        let address = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as usize;
        with_exposed_provenance::<OverlayHost>(address)
    };
    if host_ptr.is_null() {
        return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
    }
    let host = unsafe {
        Rc::increment_strong_count(host_ptr);
        Rc::from_raw(host_ptr)
    };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        host.message(hwnd, message, wparam, lparam)
    }));
    if message == WM_NCDESTROY {
        unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0) };
        host.hwnd.set(HWND::default());
        host.visible.set(false);
    }
    match result {
        Ok(Ok(lresult)) => lresult,
        _ => LRESULT(0),
    }
}

fn pointer_state(keys: WPARAM) -> PointerState {
    let keys = keys.0 as u32;
    PointerState {
        buttons: (keys & (MK_LBUTTON.0 | MK_RBUTTON.0))
            | ((keys & (MK_MBUTTON.0 | MK_XBUTTON1.0 | MK_XBUTTON2.0)) >> 2),
        shift: keys & MK_SHIFT.0 != 0,
        ctrl: keys & MK_CONTROL.0 != 0,
        alt: held(VK_MENU),
        meta: held(VK_LWIN) || held(VK_RWIN),
    }
}

fn point(position: LPARAM) -> POINT {
    POINT {
        x: i32::from(position.0 as i16),
        y: i32::from((position.0 >> 16) as i16),
    }
}

fn is_touch_or_pen_synthesized() -> bool {
    let extra = unsafe { GetMessageExtraInfo().0 as usize };
    (extra & 0xFF51_5700) == 0xFF51_5700
}
