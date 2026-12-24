use std::ffi::CStr;

use napi_sys::*;

use crate::js::{self, Object};
use crate::node_api::Result;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Text,
    Heading,
    Image,
    Button,
    Link,
    Switch,
    Checkbox,
    Radio,
    Slider,
    ProgressBar,
    TextBox,
    SpinButton,
    ComboBox,
    Option,
    Tab,
    MenuItem,
    Tree,
    TreeItem,
    Navigation,
    Menu,
    TabList,
    TabPanel,
    ListBox,
    RadioGroup,
    Dialog,
}

impl Role {
    fn parse(text: &[u16]) -> Result<Self> {
        Ok(match String::from_utf16_lossy(text).as_str() {
            "text" => Self::Text,
            "heading" => Self::Heading,
            "img" => Self::Image,
            "button" => Self::Button,
            "link" => Self::Link,
            "switch" => Self::Switch,
            "checkbox" => Self::Checkbox,
            "radio" => Self::Radio,
            "slider" => Self::Slider,
            "progressbar" => Self::ProgressBar,
            "textbox" => Self::TextBox,
            "spinbutton" => Self::SpinButton,
            "combobox" => Self::ComboBox,
            "option" => Self::Option,
            "tab" => Self::Tab,
            "menuitem" => Self::MenuItem,
            "tree" => Self::Tree,
            "treeitem" => Self::TreeItem,
            "navigation" => Self::Navigation,
            "menu" => Self::Menu,
            "tablist" => Self::TabList,
            "tabpanel" => Self::TabPanel,
            "listbox" => Self::ListBox,
            "radiogroup" => Self::RadioGroup,
            "dialog" => Self::Dialog,
            _ => return Err("Unknown accessibility role.".into()),
        })
    }
}

#[derive(Clone, PartialEq)]
pub enum Value {
    Number(f64),
    Text(Vec<u16>),
}

#[derive(Clone, PartialEq)]
pub struct Node {
    pub id: i32,
    pub parent_id: Option<i32>,
    pub role: Role,
    pub label: Vec<u16>,
    pub bounds: [f64; 4],
    pub value: Option<Value>,
    pub checked: Option<i32>,
    pub selected: Option<bool>,
    pub expanded: Option<bool>,
    pub current: Option<Vec<u16>>,
    pub level: Option<i32>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
    pub multiline: bool,
    pub disabled: bool,
    pub focused: bool,
    pub focusable: bool,
    pub pressable: bool,
    pub editable: bool,
    pub adjustable: bool,
}

impl Node {
    pub fn read_list(env: napi_env, array: napi_value) -> Result<Vec<Self>> {
        (0..js::count(env, array)?)
            .map(|index| Self::read(env, js::element(env, array, index)?))
            .collect()
    }

    fn read(env: napi_env, object: napi_value) -> Result<Self> {
        let field = |key| js::named(env, object, key);
        let id = js::number(env, field(c"id")?)?;
        if id.fract() != 0.0 || id < 1.0 || id > f64::from(i32::MAX) {
            return Err("Expected a positive accessibility element ID.".into());
        }
        let bounds = field(c"bounds")?;
        let coordinate = |key| js::number(env, js::named(env, bounds, key)?);
        let flag = |key| optional(env, field(key)?, js::boolean);
        let number = |key| optional(env, field(key)?, js::number);
        let raw_value = field(c"value")?;
        let value = match js::kind(env, raw_value)? {
            ValueType::napi_number => Some(Value::Number(js::number(env, raw_value)?)),
            ValueType::napi_string => Some(Value::Text(js::wide_string(env, raw_value)?)),
            ValueType::napi_undefined => None,
            _ => return Err("Expected a numeric or text accessibility value.".into()),
        };
        let checked = field(c"checked")?;
        let checked = match js::kind(env, checked)? {
            ValueType::napi_boolean => Some(i32::from(js::boolean(env, checked)?)),
            ValueType::napi_string
                if js::wide_string(env, checked)?
                    .into_iter()
                    .eq("mixed".encode_utf16()) =>
            {
                Some(2)
            }
            ValueType::napi_undefined => None,
            _ => return Err("Expected a boolean or mixed accessibility state.".into()),
        };
        let current = field(c"current")?;
        let current = match js::kind(env, current)? {
            ValueType::napi_boolean => js::boolean(env, current)?
                .then(|| "true".encode_utf16().collect()),
            ValueType::napi_string => {
                let text = js::wide_string(env, current)?;
                (!text.is_empty()).then_some(text)
            }
            ValueType::napi_undefined => None,
            _ => return Err("Expected a boolean or string accessibility current state.".into()),
        };
        Ok(Self {
            id: id as i32,
            parent_id: number(c"parentId")?.and_then(|value| {
                (value.fract() == 0.0 && value >= 1.0 && value <= f64::from(i32::MAX))
                    .then_some(value as i32)
            }),
            role: Role::parse(&js::wide_string(env, field(c"role")?)?)?,
            label: js::wide_string(env, field(c"label")?)?,
            bounds: [
                coordinate(c"x")?,
                coordinate(c"y")?,
                coordinate(c"width")?,
                coordinate(c"height")?,
            ],
            value,
            checked,
            selected: flag(c"selected")?,
            expanded: flag(c"expanded")?,
            current,
            level: number(c"level")?.map(|value| value.round() as i32),
            min: number(c"min")?,
            max: number(c"max")?,
            step: number(c"step")?,
            multiline: flag(c"multiline")?.unwrap_or(false),
            disabled: flag(c"disabled")?.unwrap_or(false),
            focused: flag(c"focused")?.unwrap_or(false),
            focusable: flag(c"focusable")?.unwrap_or(false),
            pressable: flag(c"pressable")?.unwrap_or(false),
            editable: flag(c"editable")?.unwrap_or(false),
            adjustable: flag(c"adjustable")?.unwrap_or(false),
        })
    }
}

fn optional<T>(
    env: napi_env,
    input: napi_value,
    read: impl FnOnce(napi_env, napi_value) -> Result<T>,
) -> Result<Option<T>> {
    if js::kind(env, input)? == ValueType::napi_undefined {
        Ok(None)
    } else {
        read(env, input).map(Some)
    }
}

pub enum Command {
    Press,
    Focus,
    Increment,
    Decrement,
    Expand,
    Collapse,
    SetValue(Value),
}

pub struct Action {
    pub id: i32,
    pub command: Command,
}

impl Action {
    pub fn write(&self, object: Object) -> Result<&'static CStr> {
        object.number(c"id", f64::from(self.id))?;
        let action = match &self.command {
            Command::Press => c"press",
            Command::Focus => c"focus",
            Command::Increment => c"increment",
            Command::Decrement => c"decrement",
            Command::Expand => c"expand",
            Command::Collapse => c"collapse",
            Command::SetValue(value) => {
                match value {
                    Value::Number(value) => object.number(c"value", *value)?,
                    Value::Text(text) => object.utf16(c"value", text)?,
                }
                c"setValue"
            }
        };
        object.label(c"action", action)?;
        Ok(c"accessibility")
    }
}
