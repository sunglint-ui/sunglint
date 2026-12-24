use napi_sys::{napi_env, napi_value};

use crate::js::{boolean, number, wide_string};
use crate::node_api::Result;

pub struct Notification {
    pub id: u32,
    pub title: Vec<u16>,
    pub body: Vec<u16>,
    pub silent: bool,
}

impl Notification {
    pub fn from_js(
        env: napi_env,
        [id, title, body, silent]: [napi_value; 4],
    ) -> Result<Self> {
        let id = number(env, id)?;
        if id.fract() != 0.0 || !(1.0..=f64::from(u32::MAX)).contains(&id) {
            return Err("Invalid notification request ID.".into());
        }
        let title = wide_string(env, title)?;
        let body = wide_string(env, body)?;
        if title.is_empty() || title.contains(&0) || body.contains(&0) {
            return Err("A notification requires a title and text without null characters.".into());
        }
        Ok(Self {
            id: id as u32,
            title,
            body,
            silent: boolean(env, silent)?,
        })
    }
}
