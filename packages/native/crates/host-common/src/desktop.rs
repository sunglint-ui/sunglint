use std::ffi::CStr;

use napi_sys::*;

use crate::js::{Object, boolean, count, element, kind, named, number, wide_string};
use crate::node_api::{Result, check, value};

pub struct MenuSnapshot {
    pub revision: u32,
    pub menus: Vec<MenuGroup>,
}

pub struct MenuGroup {
    pub label: String,
    pub items: Vec<MenuItem>,
}

pub enum MenuItem {
    Submenu(MenuGroup),
    Separator,
    Command {
        label: String,
        id: u16,
        enabled: bool,
        checked: bool,
        shortcut: Option<Shortcut>,
    },
}

#[derive(Clone, Copy)]
pub struct Shortcut {
    pub key: u8,
    pub shift: bool,
}

impl MenuSnapshot {
    pub fn from_js(env: napi_env, input: napi_value) -> Result<Self> {
        let revision = positive_u32(env, named(env, input, c"revision")?)?;
        let menus = list(env, named(env, input, c"menus")?, |menu| {
            MenuGroup::from_js(env, menu, 1)
        })?;
        Ok(Self { revision, menus })
    }
}

impl MenuGroup {
    fn from_js(env: napi_env, input: napi_value, depth: usize) -> Result<Self> {
        if depth > 16 {
            return Err("Menu bars support up to 16 levels.".into());
        }
        let label = text(env, named(env, input, c"label")?)?;
        if label.trim().is_empty() || label.contains(['\r', '\n', '\t']) {
            return Err("Expected a menu label on one line.".into());
        }
        let items = list(env, named(env, input, c"items")?, |item| {
            MenuItem::from_js(env, item, depth)
        })?;
        Ok(Self { label, items })
    }
}

impl MenuItem {
    fn from_js(env: napi_env, input: napi_value, depth: usize) -> Result<Self> {
        match text(env, named(env, input, c"kind")?)?.as_str() {
            "submenu" => Ok(Self::Submenu(MenuGroup::from_js(env, input, depth + 1)?)),
            "separator" => Ok(Self::Separator),
            "command" => {
                let label = text(env, named(env, input, c"label")?)?;
                if label.trim().is_empty() || label.contains(['\r', '\n', '\t']) {
                    return Err("Expected a menu label on one line.".into());
                }
                let id = u16::try_from(positive_u32(env, named(env, input, c"command")?)?)?;
                let enabled = boolean(env, named(env, input, c"enabled")?)?;
                let checked = boolean(env, named(env, input, c"checked")?)?;
                let key = text(env, named(env, input, c"key")?)?;
                let shift = boolean(env, named(env, input, c"shift")?)?;
                let shortcut = match key.as_bytes() {
                    [] => None,
                    [key] if key.is_ascii_lowercase() || key.is_ascii_digit() => {
                        Some(Shortcut { key: *key, shift })
                    }
                    _ => return Err("Menu shortcuts require a single letter or digit.".into()),
                };
                Ok(Self::Command {
                    label,
                    id,
                    enabled,
                    checked,
                    shortcut,
                })
            }
            _ => Err("Unknown menu item kind.".into()),
        }
    }
}

pub enum FileDialogKind {
    Open { multiple: bool, directories: bool },
    Save { default_name: Option<String> },
}

pub struct FileDialog {
    pub id: u32,
    pub kind: FileDialogKind,
    pub title: Option<String>,
    pub extensions: Vec<String>,
}

impl FileDialog {
    pub fn from_js(env: napi_env, id: napi_value, input: napi_value) -> Result<Self> {
        let id = positive_u32(env, id)?;
        let mode = text(env, named(env, input, c"mode")?)?;
        let title = optional(env, input, c"title", text)?;
        let extensions = optional(env, input, c"extensions", |env, array| {
            list(env, array, |item| {
                let extension = text(env, item)?;
                if extension.is_empty()
                    || !extension.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_+-".contains(&byte))
                {
                    return Err("File extensions must use letters, digits, underscores, plus signs or hyphens.".into());
                }
                Ok(extension.to_ascii_lowercase())
            })
        })?.unwrap_or_default();
        let kind = match mode.as_str() {
            "open" => {
                let multiple = optional(env, input, c"multiple", boolean)?.unwrap_or(false);
                let directories = optional(env, input, c"directories", boolean)?.unwrap_or(false);
                if directories && !extensions.is_empty() {
                    return Err("Extension filters apply to files.".into());
                }
                FileDialogKind::Open {
                    multiple,
                    directories,
                }
            }
            "save" => {
                let default_name = optional(env, input, c"defaultName", text)?;
                if default_name
                    .as_ref()
                    .is_some_and(|name| name.contains(['/', '\\']))
                {
                    return Err("The default name must be a filename.".into());
                }
                FileDialogKind::Save { default_name }
            }
            _ => return Err("Unknown file dialog mode.".into()),
        };
        Ok(Self {
            id,
            kind,
            title,
            extensions,
        })
    }
}

pub type FileDialogResult = std::result::Result<Option<Vec<Vec<u16>>>, String>;

pub enum DesktopEvent {
    MenuSelect { revision: u32, command: u16 },
    FileDialog { id: u32, result: FileDialogResult },
    Accessibility(crate::accessibility::Action),
}

impl DesktopEvent {
    pub fn write(&self, env: napi_env, object: Object) -> Result<&'static CStr> {
        match self {
            Self::Accessibility(action) => action.write(object),
            Self::MenuSelect { revision, command } => {
                object.number(c"revision", f64::from(*revision))?;
                object.number(c"command", f64::from(*command))?;
                Ok(c"menuselect")
            }
            Self::FileDialog { id, result } => {
                object.number(c"id", f64::from(*id))?;
                let paths = match result {
                    Ok(Some(paths)) => paths_array(env, paths)?,
                    Ok(None) => value("get null file dialog result", |out| unsafe {
                        napi_get_null(env, out)
                    })?,
                    Err(error) => {
                        object.string(c"error", error)?;
                        value("get null file dialog result", |out| unsafe {
                            napi_get_null(env, out)
                        })?
                    }
                };
                object.set(c"paths", paths)?;
                Ok(c"filedialog")
            }
        }
    }
}

fn paths_array(env: napi_env, paths: &[Vec<u16>]) -> Result<napi_value> {
    let array = value("create selected paths", |out| unsafe {
        napi_create_array_with_length(env, paths.len(), out)
    })?;
    for (index, path) in paths.iter().enumerate() {
        let path = value("create selected path", |out| unsafe {
            napi_create_string_utf16(env, path.as_ptr(), path.len() as isize, out)
        })?;
        check(
            unsafe { napi_set_element(env, array, index as u32, path) },
            "set selected path",
        )?;
    }
    Ok(array)
}

fn text(env: napi_env, input: napi_value) -> Result<String> {
    let text = String::from_utf16(&wide_string(env, input)?)?;
    if text.contains('\0') {
        return Err("Desktop strings cannot contain NUL.".into());
    }
    Ok(text)
}

fn positive_u32(env: napi_env, input: napi_value) -> Result<u32> {
    let number = number(env, input)?;
    if number.fract() != 0.0 || !(1.0..=f64::from(u32::MAX)).contains(&number) {
        return Err("Expected a positive 32-bit integer.".into());
    }
    Ok(number as u32)
}

fn list<T>(
    env: napi_env,
    input: napi_value,
    read: impl Fn(napi_value) -> Result<T>,
) -> Result<Vec<T>> {
    let length = count(env, input)?;
    (0..length)
        .map(|index| read(element(env, input, index)?))
        .collect()
}

fn optional<T>(
    env: napi_env,
    input: napi_value,
    name: &CStr,
    read: impl Fn(napi_env, napi_value) -> Result<T>,
) -> Result<Option<T>> {
    let value = named(env, input, name)?;
    if kind(env, value)? == ValueType::napi_undefined {
        return Ok(None);
    }
    read(env, value).map(Some)
}
