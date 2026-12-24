use std::cell::Cell;
use std::mem::size_of;
use std::ptr::from_mut;

use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, POINT, RECT, SIZE};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::Controls::{
    DRAWITEMSTRUCT, MEASUREITEMSTRUCT, ODS_CHECKED, ODS_DISABLED, ODS_GRAYED, ODS_HOTLIGHT,
    ODS_INACTIVE, ODS_SELECTED, ODT_MENU,
};
use windows::Win32::UI::HiDpi::{
    GetDpiForWindow, GetSystemMetricsForDpi, SystemParametersInfoForDpi,
};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, PCWSTR, Result};

use crate::desktop::{MenuGroup, MenuItem, MenuSnapshot};

const BACKGROUND: COLORREF = COLORREF(0x0020_2020);
const HIGHLIGHT: COLORREF = COLORREF(0x003b_3b3b);
const TEXT: COLORREF = COLORREF(0x00f0_f0f0);
const MUTED: COLORREF = COLORREF(0x0099_9999);

struct OwnedMenu(HMENU);

impl Drop for OwnedMenu {
    fn drop(&mut self) {
        let _ = unsafe { DestroyMenu(self.0) };
    }
}

struct Shortcuts(HACCEL);

impl Drop for Shortcuts {
    fn drop(&mut self) {
        let _ = unsafe { DestroyAcceleratorTable(self.0) };
    }
}

pub(crate) struct MenuCommands {
    pub(crate) revision: u32,
    shortcuts: Option<Shortcuts>,
    root: HMENU,
    background: HBRUSH,
    dark: Cell<bool>,
    items: Vec<PaintItem>,
}

impl Drop for MenuCommands {
    fn drop(&mut self) {
        let _ = unsafe { DeleteObject(self.background.into()) };
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Placement {
    Bar,
    Submenu,
    Command,
}

struct PaintItem {
    menu: HMENU,
    position: u32,
    label: Vec<u16>,
    shortcut: Vec<u16>,
    placement: Placement,
}

impl MenuCommands {
    pub(crate) fn install(hwnd: HWND, snapshot: MenuSnapshot) -> Result<Option<Self>> {
        let mut keys = Vec::new();
        let mut items = Vec::new();
        let menu = if snapshot.menus.is_empty() {
            None
        } else {
            let menu = OwnedMenu(unsafe { CreateMenu()? });
            for (position, group) in snapshot.menus.iter().enumerate() {
                append_submenu(
                    &menu,
                    group,
                    position as u32,
                    Placement::Bar,
                    &mut keys,
                    &mut items,
                )?;
            }
            Some(menu)
        };
        let shortcuts = if keys.is_empty() {
            None
        } else {
            Some(Shortcuts(unsafe { CreateAcceleratorTableW(&keys)? }))
        };
        let previous = unsafe { GetMenu(hwnd) };
        unsafe { SetMenu(hwnd, menu.as_ref().map(|menu| menu.0))? };
        let installed = menu.map(|menu| {
            let root = menu.0;
            // The window now owns the menu and destroys it on close.
            std::mem::forget(menu);
            Self {
                revision: snapshot.revision,
                shortcuts,
                root,
                background: unsafe { CreateSolidBrush(BACKGROUND) },
                dark: Cell::new(false),
                items,
            }
        });
        if !previous.is_invalid() {
            let _ = unsafe { DestroyMenu(previous) };
        }
        Ok(installed)
    }

    pub(crate) fn accelerator(&self) -> Option<HACCEL> {
        self.shortcuts.as_ref().map(|shortcuts| shortcuts.0)
    }

    pub(crate) fn set_dark(&self, dark: bool) {
        if self.dark.replace(dark) == dark {
            return;
        }
        let info = MENUINFO {
            cbSize: size_of::<MENUINFO>() as u32,
            fMask: MIM_BACKGROUND | MIM_APPLYTOSUBMENUS,
            hbrBack: if dark {
                self.background
            } else {
                HBRUSH::default()
            },
            ..Default::default()
        };
        let _ = unsafe { SetMenuInfo(self.root, &info) };
        for (index, item) in self.items.iter().enumerate() {
            let info = MENUITEMINFOW {
                cbSize: size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_FTYPE | MIIM_DATA,
                fType: if dark { MFT_OWNERDRAW } else { MFT_STRING },
                dwItemData: index + 1,
                ..Default::default()
            };
            let _ = unsafe { SetMenuItemInfoW(item.menu, item.position, true, &info) };
        }
    }

    pub(crate) fn paint_separator(&self, hwnd: HWND) {
        if !self.dark.get() {
            return;
        }
        let mut menu = MENUBARINFO {
            cbSize: size_of::<MENUBARINFO>() as u32,
            ..Default::default()
        };
        let mut window = RECT::default();
        let mut client = RECT::default();
        let mut origin = POINT::default();
        unsafe {
            if GetMenuBarInfo(hwnd, OBJID_MENU, 0, &mut menu).is_err()
                || GetWindowRect(hwnd, &mut window).is_err()
                || GetClientRect(hwnd, &mut client).is_err()
                || !ClientToScreen(hwnd, &mut origin).as_bool()
                || menu.rcBar.bottom >= origin.y
            {
                return;
            }
            // The system draws the line below the menu independently of MIM_BACKGROUND.
            let separator = RECT {
                left: origin.x - window.left,
                right: origin.x - window.left + client.right,
                top: menu.rcBar.bottom - window.top,
                bottom: origin.y - window.top,
            };
            let dc = GetWindowDC(Some(hwnd));
            if !dc.is_invalid() {
                FillRect(dc, &separator, self.background);
                let _ = ReleaseDC(Some(hwnd), dc);
            }
        }
    }

    pub(crate) fn owner_message(&self, hwnd: HWND, message: u32, lparam: LPARAM) -> bool {
        if !self.dark.get() {
            return false;
        }
        match message {
            WM_MEASUREITEM => {
                let Some(data) = (unsafe { (lparam.0 as *mut MEASUREITEMSTRUCT).as_mut() }) else {
                    return false;
                };
                if data.CtlType != ODT_MENU {
                    return false;
                }
                let Some(item) = self.item(data.itemData) else {
                    return false;
                };
                item.measure(hwnd, data);
                true
            }
            WM_DRAWITEM => {
                let Some(data) = (unsafe { (lparam.0 as *const DRAWITEMSTRUCT).as_ref() }) else {
                    return false;
                };
                if data.CtlType != ODT_MENU {
                    return false;
                }
                let Some(item) = self.item(data.itemData) else {
                    return false;
                };
                item.draw(hwnd, data);
                true
            }
            _ => false,
        }
    }

    fn item(&self, data: usize) -> Option<&PaintItem> {
        self.items.get(data.checked_sub(1)?)
    }
}

fn append_submenu(
    parent: &OwnedMenu,
    group: &MenuGroup,
    position: u32,
    placement: Placement,
    keys: &mut Vec<ACCEL>,
    paint: &mut Vec<PaintItem>,
) -> Result<()> {
    let menu = OwnedMenu(unsafe { CreatePopupMenu()? });
    for (index, item) in group.items.iter().enumerate() {
        match item {
            MenuItem::Submenu(group) => {
                append_submenu(&menu, group, index as u32, Placement::Submenu, keys, paint)?;
            }
            MenuItem::Separator => unsafe { AppendMenuW(menu.0, MF_SEPARATOR, 0, PCWSTR::null())? },
            MenuItem::Command {
                label,
                id,
                enabled,
                checked,
                shortcut,
            } => {
                let mut shortcut_label = String::new();
                if let Some(shortcut) = shortcut {
                    shortcut_label.push_str(if shortcut.shift {
                        "Ctrl+Shift+"
                    } else {
                        "Ctrl+"
                    });
                    let key = shortcut.key.to_ascii_uppercase();
                    shortcut_label.push(char::from(key));
                    if *enabled {
                        let mut f_virt = FVIRTKEY | FCONTROL;
                        if shortcut.shift {
                            f_virt |= FSHIFT;
                        }
                        keys.push(ACCEL {
                            fVirt: f_virt,
                            key: u16::from(key),
                            cmd: *id,
                        });
                    }
                }
                let mut flags = MF_STRING;
                if !enabled {
                    flags |= MF_GRAYED;
                }
                if *checked {
                    flags |= MF_CHECKED;
                }
                let mut caption = label.replace('&', "&&");
                if !shortcut_label.is_empty() {
                    caption.push('\t');
                    caption.push_str(&shortcut_label);
                }
                let caption = HSTRING::from(caption);
                unsafe { AppendMenuW(menu.0, flags, usize::from(*id), &caption)? };
                paint.push(PaintItem {
                    menu: menu.0,
                    position: index as u32,
                    label: label.encode_utf16().collect(),
                    shortcut: shortcut_label.encode_utf16().collect(),
                    placement: Placement::Command,
                });
            }
        }
    }
    let title = HSTRING::from(group.label.replace('&', "&&"));
    unsafe { AppendMenuW(parent.0, MF_POPUP, menu.0.0.addr(), &title)? };
    paint.push(PaintItem {
        menu: parent.0,
        position,
        label: group.label.encode_utf16().collect(),
        shortcut: Vec::new(),
        placement,
    });
    // The submenu is now owned by its parent.
    std::mem::forget(menu);
    Ok(())
}

impl PaintItem {
    fn measure(&self, hwnd: HWND, data: &mut MEASUREITEMSTRUCT) {
        let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
        let dc = unsafe { GetDC(Some(hwnd)) };
        if dc.is_invalid() {
            return;
        }
        with_menu_font(dc, dpi, || {
            let label = text_extent(dc, &self.label);
            let padding = if self.placement == Placement::Bar {
                16
            } else {
                52
            };
            let shortcut = if self.shortcut.is_empty() {
                0
            } else {
                text_extent(dc, &self.shortcut).cx + pixels(24, dpi)
            };
            let menu_height = unsafe { GetSystemMetricsForDpi(SM_CYMENU, dpi) };
            data.itemWidth = (label.cx + pixels(padding, dpi) + shortcut) as u32;
            data.itemHeight = menu_height.max(label.cy + pixels(5, dpi)) as u32;
        });
        let _ = unsafe { ReleaseDC(Some(hwnd), dc) };
    }

    fn draw(&self, hwnd: HWND, data: &DRAWITEMSTRUCT) {
        let dc = data.hDC;
        let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
        let state = data.itemState.0;
        let selected = state & (ODS_SELECTED.0 | ODS_HOTLIGHT.0) != 0;
        let muted = state & (ODS_GRAYED.0 | ODS_DISABLED.0 | ODS_INACTIVE.0) != 0;
        with_menu_font(dc, dpi, || {
            unsafe {
                let background = GetStockObject(DC_BRUSH);
                SetDCBrushColor(dc, if selected { HIGHLIGHT } else { BACKGROUND });
                FillRect(dc, &data.rcItem, HBRUSH(background.0));
                SetBkMode(dc, TRANSPARENT);
                SetTextColor(dc, if muted { MUTED } else { TEXT });
            }
            if self.placement == Placement::Bar {
                draw_label(dc, &self.label, data.rcItem, DT_CENTER);
                return;
            }
            let mut label = data.rcItem;
            label.left += pixels(24, dpi);
            label.right -= pixels(16, dpi);
            draw_label(dc, &self.label, label, DT_LEFT);
            if !self.shortcut.is_empty() {
                draw_label(dc, &self.shortcut, label, DT_RIGHT);
            }
            if state & ODS_CHECKED.0 != 0 {
                let mut check = data.rcItem;
                check.right = label.left;
                draw_label(dc, &[0x2713], check, DT_CENTER);
            }
            if self.placement == Placement::Submenu {
                let mut arrow = data.rcItem;
                arrow.left = label.right;
                draw_label(dc, &[0x203a], arrow, DT_CENTER);
            }
        });
    }
}

fn pixels(points: i32, dpi: u32) -> i32 {
    (points * dpi as i32 + 48) / 96
}

fn with_menu_font(dc: HDC, dpi: u32, draw: impl FnOnce()) {
    let mut metrics = NONCLIENTMETRICSW {
        cbSize: size_of::<NONCLIENTMETRICSW>() as u32,
        ..Default::default()
    };
    unsafe {
        let state = SaveDC(dc);
        let font = if state != 0
            && SystemParametersInfoForDpi(
                SPI_GETNONCLIENTMETRICS.0,
                metrics.cbSize,
                Some(from_mut(&mut metrics).cast()),
                0,
                dpi,
            )
            .is_ok()
        {
            CreateFontIndirectW(&metrics.lfMenuFont)
        } else {
            HFONT::default()
        };
        if !font.is_invalid() {
            SelectObject(dc, font.into());
        }
        draw();
        if state != 0 {
            let _ = RestoreDC(dc, state);
        }
        if !font.is_invalid() {
            let _ = DeleteObject(font.into());
        }
    }
}

fn text_extent(dc: HDC, label: &[u16]) -> SIZE {
    let mut size = SIZE::default();
    let _ = unsafe { GetTextExtentPoint32W(dc, label, &mut size) };
    size
}

fn draw_label(dc: HDC, label: &[u16], mut bounds: RECT, align: DRAW_TEXT_FORMAT) {
    let _ = unsafe {
        DrawTextW(
            dc,
            &mut label.to_vec(),
            &mut bounds,
            align | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
        )
    };
}
