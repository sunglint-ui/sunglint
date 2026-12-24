use std::ffi::{CStr, CString};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr::{null, null_mut};
use std::slice;
use std::sync::OnceLock;

use napi_sys::*;

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

static HOST: OnceLock<libloading::Library> = OnceLock::new();

#[unsafe(no_mangle)]
pub extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    8
}

pub fn register(
    env: napi_env,
    exports: napi_value,
    methods: &[napi_property_descriptor],
) -> napi_value {
    // Resolve against the Bun executable once, including when a worker loads the addon.
    if catch_unwind(|| HOST.get_or_init(|| unsafe { napi_sys::setup() })).is_err() {
        return null_mut();
    }
    guarded(env, || {
        define_methods(env, exports, methods)?;
        Ok(exports)
    })
}

pub struct Call<const N: usize> {
    pub env: napi_env,
    pub receiver: napi_value,
    pub args: [napi_value; N],
}

impl<const N: usize> Call<N> {
    pub fn dispatch(
        env: napi_env,
        info: napi_callback_info,
        f: impl FnOnce(Self) -> Result<napi_value>,
    ) -> napi_value {
        guarded(env, || {
            let mut call = Self {
                env,
                receiver: null_mut(),
                args: [null_mut(); N],
            };
            let mut argc = N;
            let argv = if N == 0 {
                null_mut()
            } else {
                call.args.as_mut_ptr()
            };
            check(
                unsafe {
                    napi_get_cb_info(env, info, &mut argc, argv, &mut call.receiver, null_mut())
                },
                "read callback arguments",
            )?;
            if argc < N {
                return Err(format!("Expected {N} native addon arguments.").into());
            }
            f(call)
        })
    }

    // T must match the Node-API element type. Views are consumed synchronously.
    pub unsafe fn array<T>(
        &self,
        index: usize,
        expected: napi_typedarray_type,
    ) -> Result<&[T]> {
        let mut kind = 0;
        let mut length = 0;
        let mut data = null_mut();
        let mut buffer = null_mut();
        unsafe {
            check(
                napi_get_typedarray_info(
                    self.env,
                    self.args[index],
                    &mut kind,
                    &mut length,
                    &mut data,
                    &mut buffer,
                    null_mut(),
                ),
                "read typed array argument",
            )?;
            if kind != expected {
                return Err("Unexpected native typed array element type.".into());
            }
            if length == 0 {
                return Ok(&[]);
            }
            let mut private = false;
            check(
                napi_is_arraybuffer(self.env, buffer, &mut private),
                "check typed array backing buffer",
            )?;
            if !private {
                return Err("Native arguments must use an ArrayBuffer.".into());
            }
            if data.is_null() || length > isize::MAX as usize / size_of::<T>() {
                return Err("Invalid native typed array backing storage.".into());
            }
            Ok(slice::from_raw_parts(data.cast(), length))
        }
    }
}

pub fn guarded(env: napi_env, f: impl FnOnce() -> Result<napi_value>) -> napi_value {
    let error = match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(result)) => return result,
        Ok(Err(error)) => error.to_string(),
        Err(_) => "Unexpected panic in the native addon.".to_owned(),
    };
    let message =
        CString::new(error.replace('\0', " ")).unwrap_or_else(|_| c"Native addon failed.".into());
    unsafe { napi_throw_error(env, null(), message.as_ptr()) };
    null_mut()
}

pub fn check(status: napi_status, operation: &str) -> Result<()> {
    if status != Status::napi_ok {
        return Err(format!("Failed to {operation} (Node-API status {status}).").into());
    }
    Ok(())
}

pub fn value(
    operation: &str,
    create: impl FnOnce(*mut napi_value) -> napi_status,
) -> Result<napi_value> {
    let mut value = null_mut();
    check(create(&mut value), operation)?;
    Ok(value)
}

pub fn byte_array(
    env: napi_env,
    length: usize,
    fill: impl FnOnce(&mut [u8]) -> Result<()>,
) -> Result<napi_value> {
    typed_array(env, TypedarrayType::uint8_array, length, length, fill)
}

pub fn typed_array(
    env: napi_env,
    kind: napi_typedarray_type,
    length: usize,
    byte_length: usize,
    fill: impl FnOnce(&mut [u8]) -> Result<()>,
) -> Result<napi_value> {
    if byte_length > isize::MAX as usize {
        return Err("Invalid Node-API typed array byte length.".into());
    }
    let mut data = null_mut();
    let buffer = value("allocate typed array buffer", |out| unsafe {
        napi_create_arraybuffer(env, byte_length, &mut data, out)
    })?;
    if byte_length == 0 {
        fill(&mut [])?;
    } else {
        if data.is_null() {
            return Err("Invalid Node-API typed array backing storage.".into());
        }
        // The JS-owned buffer remains private until the native write finishes.
        fill(unsafe { slice::from_raw_parts_mut(data.cast::<u8>(), byte_length) })?;
    }
    value("create typed array view", |out| unsafe {
        napi_create_typedarray(env, kind, length, buffer, 0, out)
    })
}

pub fn define_methods(
    env: napi_env,
    target: napi_value,
    methods: &[napi_property_descriptor],
) -> Result<()> {
    check(
        unsafe { napi_define_properties(env, target, methods.len(), methods.as_ptr()) },
        "define native methods",
    )
}

pub fn method(
    name: &'static CStr,
    callback: unsafe extern "C" fn(napi_env, napi_callback_info) -> napi_value,
) -> napi_property_descriptor {
    napi_property_descriptor {
        utf8name: name.as_ptr(),
        name: null_mut(),
        method: Some(callback),
        getter: None,
        setter: None,
        value: null_mut(),
        attributes: PropertyAttributes::default,
        data: null_mut(),
    }
}
