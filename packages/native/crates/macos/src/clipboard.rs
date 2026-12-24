use std::ptr::null_mut;

use napi_sys::*;
use objc2::rc::Retained;
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSPasteboard, NSPasteboardTypePNG,
    NSPasteboardTypeString, NSPasteboardTypeTIFF,
};
use objc2_foundation::{NSCopying, NSData, NSDictionary, NSString};

use crate::dispatch;
use crate::js::Object;
use crate::node_api::{Result, byte_array, check, value};

fn read_utf8_arg(env: napi_env, arg: napi_value) -> Result<String> {
    let mut length = 0;
    check(
        unsafe { napi_get_value_string_utf8(env, arg, null_mut(), 0, &mut length) },
        "read clipboard string length",
    )?;
    let mut bytes = vec![0u8; length + 1];
    check(
        unsafe {
            napi_get_value_string_utf8(
                env,
                arg,
                bytes.as_mut_ptr().cast(),
                bytes.len(),
                &mut length,
            )
        },
        "read clipboard UTF-8 string",
    )?;
    bytes.truncate(length);
    Ok(String::from_utf8(bytes)?)
}

fn create_utf8_string(env: napi_env, text: &str) -> Result<napi_value> {
    let len = isize::try_from(text.len())?;
    value("create clipboard string", |out| unsafe {
        napi_create_string_utf8(env, text.as_ptr().cast(), len, out)
    })
}

fn pasteboard_type_for_mime(mime: &str) -> Retained<NSString> {
    match mime {
        "image/png" => unsafe { NSPasteboardTypePNG }.copy(),
        "image/tiff" => unsafe { NSPasteboardTypeTIFF }.copy(),
        "image/jpeg" | "image/jpg" => NSString::from_str("public.jpeg"),
        "image/gif" => NSString::from_str("com.compuserve.gif"),
        "image/webp" => NSString::from_str("org.webmproject.webp"),
        _ => unsafe { NSPasteboardTypePNG }.copy(),
    }
}

pub(crate) unsafe extern "C" fn read_clipboard_text(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<0>(env, info, |_| {
        let pasteboard = NSPasteboard::generalPasteboard();
        let text = pasteboard
            .stringForType(unsafe { NSPasteboardTypeString })
            .map(|value| value.to_string())
            .unwrap_or_default();
        create_utf8_string(env, &text)
    })
}

pub(crate) unsafe extern "C" fn write_clipboard_text(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<1>(env, info, |call| {
        let text = read_utf8_arg(env, call.args[0])?;
        let pasteboard = NSPasteboard::generalPasteboard();
        pasteboard.clearContents();
        let ok = pasteboard.setString_forType(&NSString::from_str(&text), unsafe {
            NSPasteboardTypeString
        });
        value("create clipboard write result", |out| unsafe {
            napi_get_boolean(env, ok, out)
        })
    })
}

pub(crate) unsafe extern "C" fn read_clipboard_image(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<0>(env, info, |_| {
        let pasteboard = NSPasteboard::generalPasteboard();
        let png_data = pasteboard
            .dataForType(unsafe { NSPasteboardTypePNG })
            .or_else(|| {
                let tiff = pasteboard.dataForType(unsafe { NSPasteboardTypeTIFF })?;
                let rep = NSBitmapImageRep::imageRepWithData(&tiff)?;
                let props = NSDictionary::new();
                unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &props) }
            });
        let Some(data) = png_data else {
            return value("create null clipboard image", |out| unsafe {
                napi_get_null(env, out)
            });
        };
        let slice = unsafe { data.as_bytes_unchecked() };
        if slice.is_empty() {
            return value("create null clipboard image", |out| unsafe {
                napi_get_null(env, out)
            });
        }
        let bytes = byte_array(env, slice.len(), |dest| {
            dest.copy_from_slice(slice);
            Ok(())
        })?;
        let result = Object::new(env)?;
        result.set(c"bytes", bytes)?;
        result.set(c"mimeType", create_utf8_string(env, "image/png")?)?;
        Ok(result.handle)
    })
}

pub(crate) unsafe extern "C" fn write_clipboard_image(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<2>(env, info, |call| {
        let bytes = unsafe { call.array::<u8>(0, TypedarrayType::uint8_array)? };
        if bytes.is_empty() {
            return Err("Clipboard image requires non-empty bytes.".into());
        }
        let mime = read_utf8_arg(env, call.args[1])?;
        let data = NSData::with_bytes(bytes);
        let ptype = pasteboard_type_for_mime(&mime);
        let pasteboard = NSPasteboard::generalPasteboard();
        pasteboard.clearContents();
        let ok = pasteboard.setData_forType(Some(&data), &ptype);
        value("create clipboard image write result", |out| unsafe {
            napi_get_boolean(env, ok, out)
        })
    })
}
