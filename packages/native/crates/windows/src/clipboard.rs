use std::mem::{size_of, size_of_val};
use std::ptr::copy_nonoverlapping;
use std::slice;

use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, RegisterClipboardFormatW,
    SetClipboardData,
};
use windows::Win32::System::Memory::{
    GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock,
};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows_core::w;

struct Clipboard;

impl Clipboard {
    fn open(hwnd: Option<HWND>) -> Option<Self> {
        unsafe { OpenClipboard(hwnd) }.ok().map(|()| Self)
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        let _ = unsafe { CloseClipboard() };
    }
}

fn png_format() -> Option<u32> {
    let format = unsafe { RegisterClipboardFormatW(w!("PNG")) };
    (format != 0).then_some(format)
}

fn read_text_with(hwnd: Option<HWND>) -> Option<Vec<u16>> {
    let _clipboard = Clipboard::open(hwnd)?;
    let handle = HGLOBAL(unsafe { GetClipboardData(CF_UNICODETEXT.0.into()) }.ok()?.0);
    let length = unsafe { GlobalSize(handle) };
    if !(size_of::<u16>()..=isize::MAX as usize).contains(&length) {
        return None;
    }
    let text = unsafe { GlobalLock(handle) }.cast::<u16>();
    if text.is_null() {
        return None;
    }
    let characters = unsafe { slice::from_raw_parts(text, length / size_of::<u16>()) };
    let end = characters
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(characters.len());
    let text = characters[..end].to_vec();
    let _ = unsafe { GlobalUnlock(handle) };
    Some(text)
}

fn write_text_with(hwnd: Option<HWND>, text: &[u16]) -> bool {
    let mut lines = Vec::with_capacity(text.len() + 1);
    for &unit in text {
        if unit == u16::from(b'\n') && lines.last() != Some(&u16::from(b'\r')) {
            lines.push(u16::from(b'\r'));
        }
        lines.push(unit);
    }
    lines.push(0);

    let Some(_clipboard) = Clipboard::open(hwnd) else {
        return false;
    };
    let Ok(handle) = (unsafe { GlobalAlloc(GMEM_MOVEABLE, size_of_val(lines.as_slice())) }) else {
        return false;
    };
    let bytes = unsafe { GlobalLock(handle) }.cast::<u16>();
    if !bytes.is_null() {
        unsafe { copy_nonoverlapping(lines.as_ptr(), bytes, lines.len()) };
        let _ = unsafe { GlobalUnlock(handle) };
        if unsafe { EmptyClipboard() }.is_ok()
            && unsafe { SetClipboardData(CF_UNICODETEXT.0.into(), Some(HANDLE(handle.0))) }.is_ok()
        {
            // SetClipboardData transfers ownership of the allocation.
            return true;
        }
    }
    let _ = unsafe { GlobalFree(Some(handle)) };
    false
}

pub(crate) fn read(hwnd: HWND) -> Option<Vec<u16>> {
    read_text_with(Some(hwnd))
}

pub(crate) fn write(hwnd: HWND, text: &[u16]) -> bool {
    write_text_with(Some(hwnd), text)
}

pub(crate) fn read_text() -> Option<Vec<u16>> {
    read_text_with(None)
}

pub(crate) fn write_text(text: &[u16]) -> bool {
    write_text_with(None, text)
}

pub(crate) fn read_png() -> Option<Vec<u8>> {
    let format = png_format()?;
    let _clipboard = Clipboard::open(None)?;
    let handle = HGLOBAL(unsafe { GetClipboardData(format) }.ok()?.0);
    let length = unsafe { GlobalSize(handle) };
    if !(1..=isize::MAX as usize).contains(&length) {
        return None;
    }
    let ptr = unsafe { GlobalLock(handle) }.cast::<u8>();
    if ptr.is_null() {
        return None;
    }
    let bytes = unsafe { slice::from_raw_parts(ptr, length) }.to_vec();
    let _ = unsafe { GlobalUnlock(handle) };
    Some(bytes)
}

pub(crate) fn write_png(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    let Some(format) = png_format() else {
        return false;
    };
    let Some(_clipboard) = Clipboard::open(None) else {
        return false;
    };
    let Ok(handle) = (unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) }) else {
        return false;
    };
    let dest = unsafe { GlobalLock(handle) }.cast::<u8>();
    if !dest.is_null() {
        unsafe { copy_nonoverlapping(bytes.as_ptr(), dest, bytes.len()) };
        let _ = unsafe { GlobalUnlock(handle) };
        if unsafe { EmptyClipboard() }.is_ok()
            && unsafe { SetClipboardData(format, Some(HANDLE(handle.0))) }.is_ok()
        {
            return true;
        }
    }
    let _ = unsafe { GlobalFree(Some(handle)) };
    false
}
