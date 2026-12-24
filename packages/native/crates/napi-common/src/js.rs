use std::ffi::CStr;
use std::ptr::null_mut;

use napi_sys::*;

use crate::node_api::{Result, check, typed_array, value};

pub fn named(env: napi_env, object: napi_value, name: &CStr) -> Result<napi_value> {
    value("read JS object property", |out| unsafe {
        napi_get_named_property(env, object, name.as_ptr(), out)
    })
}

pub fn element(env: napi_env, array: napi_value, index: u32) -> Result<napi_value> {
    value("read JS array element", |out| unsafe {
        napi_get_element(env, array, index, out)
    })
}

pub fn count(env: napi_env, array: napi_value) -> Result<u32> {
    let mut count = 0;
    check(
        unsafe { napi_get_array_length(env, array, &mut count) },
        "read JS array length",
    )?;
    Ok(count)
}

pub fn boolean(env: napi_env, input: napi_value) -> Result<bool> {
    let mut flag = false;
    check(
        unsafe { napi_get_value_bool(env, input, &mut flag) },
        "read JS boolean",
    )?;
    Ok(flag)
}

pub fn kind(env: napi_env, input: napi_value) -> Result<napi_valuetype> {
    let mut kind = ValueType::napi_undefined;
    check(
        unsafe { napi_typeof(env, input, &mut kind) },
        "read JS argument type",
    )?;
    Ok(kind)
}

pub fn number(env: napi_env, input: napi_value) -> Result<f64> {
    let mut result = 0.0;
    check(
        unsafe { napi_get_value_double(env, input, &mut result) },
        "read JS number",
    )?;
    if !result.is_finite() {
        return Err("Expected a finite JS number.".into());
    }
    Ok(result)
}

pub fn wide_string(env: napi_env, input: napi_value) -> Result<Vec<u16>> {
    let mut length = 0;
    check(
        unsafe { napi_get_value_string_utf16(env, input, null_mut(), 0, &mut length) },
        "read JS string length",
    )?;
    let mut text = vec![0; length + 1];
    check(
        unsafe {
            napi_get_value_string_utf16(env, input, text.as_mut_ptr(), text.len(), &mut length)
        },
        "read JS UTF-16 string",
    )?;
    text.truncate(length);
    Ok(text)
}

pub fn single_line(env: napi_env, input: napi_value) -> Result<Vec<u16>> {
    let mut text = wide_string(env, input)?;
    // Pretext owns line breaks and uses U+2028 as a space probe.
    for unit in &mut text {
        if matches!(*unit, 0x09..=0x0d | 0x0085 | 0x2028 | 0x2029) {
            *unit = u16::from(b' ');
        }
    }
    Ok(text)
}

#[derive(Clone, Copy)]
pub struct Object {
    env: napi_env,
    pub handle: napi_value,
}

impl Object {
    pub fn env(self) -> napi_env {
        self.env
    }

    pub fn new(env: napi_env) -> Result<Self> {
        let handle = value("create JS object", |out| unsafe {
            napi_create_object(env, out)
        })?;
        Ok(Self { env, handle })
    }

    pub fn set(self, name: &CStr, property: napi_value) -> Result<()> {
        check(
            unsafe { napi_set_named_property(self.env, self.handle, name.as_ptr(), property) },
            "set JS property",
        )
    }

    pub fn number(self, name: &CStr, number: f64) -> Result<()> {
        let property = value("create JS number", |out| unsafe {
            napi_create_double(self.env, number, out)
        })?;
        self.set(name, property)
    }

    pub fn boolean(self, name: &CStr, flag: bool) -> Result<()> {
        let property = value("create JS boolean", |out| unsafe {
            napi_get_boolean(self.env, flag, out)
        })?;
        self.set(name, property)
    }

    pub fn label(self, name: &CStr, text: &CStr) -> Result<()> {
        let property = value("create JS label", |out| unsafe {
            napi_create_string_utf8(self.env, text.as_ptr(), text.to_bytes().len() as isize, out)
        })?;
        self.set(name, property)
    }

    pub fn string(self, name: &CStr, text: &str) -> Result<()> {
        let property = value("create JS string", |out| unsafe {
            napi_create_string_utf8(self.env, text.as_ptr().cast(), text.len() as isize, out)
        })?;
        self.set(name, property)
    }

    pub fn utf16(self, name: &CStr, text: &[u16]) -> Result<()> {
        let property = value("create JS text", |out| unsafe {
            napi_create_string_utf16(self.env, text.as_ptr(), text.len() as isize, out)
        })?;
        self.set(name, property)
    }

    /// Writes the samples one after another into a `Float64Array`.
    pub fn samples<const N: usize>(self, name: &CStr, samples: &[[f64; N]]) -> Result<()> {
        let fill = |output: &mut [u8]| {
            for (slot, number) in output.chunks_exact_mut(size_of::<f64>()).zip(samples.iter().flatten()) {
                slot.copy_from_slice(&number.to_ne_bytes());
            }
            Ok(())
        };
        self.set(name, typed_array(self.env, TypedarrayType::float64_array, samples.len() * N, size_of_val(samples), fill)?)
    }

    pub fn strings(self, name: &CStr, values: &[String]) -> Result<()> {
        let array = value("create JS string array", |out| unsafe {
            napi_create_array_with_length(self.env, values.len(), out)
        })?;
        for (index, item) in values.iter().enumerate() {
            let element = value("create JS string element", |out| unsafe {
                napi_create_string_utf8(self.env, item.as_ptr().cast(), item.len() as isize, out)
            })?;
            check(
                unsafe { napi_set_element(self.env, array, index as u32, element) },
                "set JS string array element",
            )?;
        }
        self.set(name, array)
    }
}

/// A tagged JS object owns its payload until finalization. Only use returned pointers
/// within a synchronous call that keeps the JS object rooted.
pub struct NativeSlot<T> {
    tag: napi_type_tag,
    marker: std::marker::PhantomData<fn() -> T>,
}

impl<T: 'static> NativeSlot<T> {
    /// Safety: this tag must identify T uniquely across all loaded addons.
    pub const unsafe fn new(lower: u64, upper: u64) -> Self {
        Self {
            tag: napi_type_tag { lower, upper },
            marker: std::marker::PhantomData,
        }
    }

    pub fn attach(
        &self,
        env: napi_env,
        object: napi_value,
        payload: T,
    ) -> Result<std::ptr::NonNull<T>> {
        unsafe extern "C" fn finalize<T>(
            _: napi_env,
            data: *mut std::ffi::c_void,
            _: *mut std::ffi::c_void,
        ) {
            unsafe { drop(Box::from_raw(data.cast::<T>())) };
        }
        let data = Box::into_raw(Box::new(payload));
        let status = unsafe {
            napi_wrap(
                env,
                object,
                data.cast(),
                Some(finalize::<T>),
                null_mut(),
                null_mut(),
            )
        };
        if let Err(error) = check(status, "attach native payload") {
            unsafe { drop(Box::from_raw(data)) };
            return Err(error);
        }
        // Wrap first. If an object already has an unrelated payload, a failed
        // wrap must never leave our tag authorizing a cast of the old payload.
        check(
            unsafe { napi_type_tag_object(env, object, &self.tag) },
            "tag native payload",
        )?;
        Ok(std::ptr::NonNull::new(data).unwrap())
    }

    pub fn get(&self, env: napi_env, object: napi_value) -> Result<Option<std::ptr::NonNull<T>>> {
        let mut tagged = false;
        check(
            unsafe { napi_check_object_type_tag(env, object, &self.tag, &mut tagged) },
            "check native payload",
        )?;
        if !tagged {
            return Ok(None);
        }
        let mut data = null_mut();
        check(
            unsafe { napi_unwrap(env, object, &mut data) },
            "read native payload",
        )?;
        Ok(std::ptr::NonNull::new(data.cast::<T>()))
    }
}
