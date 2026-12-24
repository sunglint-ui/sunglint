use std::collections::VecDeque;
use std::ffi::{CStr, CString, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr::{null, null_mut};
use std::slice;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

pub use napi_sys;
use napi_sys::*;

/// Current Sunglint native plugin protocol ABI version exported via `__sunglintPluginAbi`.
pub const PLUGIN_ABI_VERSION: u32 = 1;

/// Default bounded capacity for `ThreadsafeCallback` queues (prevents unbounded OOM under burst load).
pub const DEFAULT_CALLBACK_QUEUE_CAPACITY: usize = 256;

/// Declares which runtime thread(s) may load and invoke a native plugin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PluginThreadAffinity {
    Any,
    WorkerOnly,
    MainOnly,
}

impl PluginThreadAffinity {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Any => "any",
            Self::WorkerOnly => "worker-only",
            Self::MainOnly => "main-only",
        }
    }
}

/// Backpressure policy when a bounded `ThreadsafeCallback` queue reaches `capacity`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverflowPolicy {
    /// Reject the incoming payload and return `false` from `send()`.
    Reject,
    /// Evict the oldest queued payload to make room for the incoming payload.
    DropOldest,
    /// Overwrite the newest queued payload in place (last-write-wins coalescing).
    Coalesce,
}

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

static HOST: OnceLock<libloading::Library> = OnceLock::new();

/// Initialize dynamic Node-API symbol resolution against the hosting Bun executable.
pub fn init_host() -> bool {
    catch_unwind(|| {
        HOST.get_or_init(|| unsafe { napi_sys::setup() });
    })
    .is_ok()
}

/// Register a plugin's exported methods and ABI metadata during `napi_register_module_v1`.
pub fn register(
    env: napi_env,
    exports: napi_value,
    methods: &[napi_property_descriptor],
) -> napi_value {
    register_with_affinity(env, exports, methods, PluginThreadAffinity::Any)
}

/// Register a plugin's exported methods with explicit ABI and thread-affinity metadata.
pub fn register_with_affinity(
    env: napi_env,
    exports: napi_value,
    methods: &[napi_property_descriptor],
    affinity: PluginThreadAffinity,
) -> napi_value {
    if !init_host() {
        return null_mut();
    }
    guarded(env, || {
        define_methods(env, exports, methods)?;
        let abi = u32(env, PLUGIN_ABI_VERSION)?;
        let thread = string(env, affinity.as_str())?;
        check(
            unsafe { napi_set_named_property(env, exports, c"__sunglintPluginAbi".as_ptr(), abi) },
            "export plugin ABI version",
        )?;
        check(
            unsafe {
                napi_set_named_property(env, exports, c"__sunglintPluginAffinity".as_ptr(), thread)
            },
            "export plugin thread affinity",
        )?;
        Ok(exports)
    })
}

/// Declare the required Node-API module entry points for a Sunglint native plugin.
///
/// Supports optional thread affinity declaration:
/// ```ignore
/// export_plugin! {
///     affinity: WorkerOnly,
///     "add" => add,
/// }
/// ```
#[macro_export]
macro_rules! export_plugin {
    (affinity: $affinity:ident, $($name:literal => $func:path),* $(,)?) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn node_api_module_get_api_version_v1() -> i32 {
            8
        }

        #[unsafe(no_mangle)]
        pub extern "C" fn napi_register_module_v1(
            env: $crate::napi_sys::napi_env,
            exports: $crate::napi_sys::napi_value,
        ) -> $crate::napi_sys::napi_value {
            let methods = [
                $(
                    $crate::method(
                        ::std::ffi::CStr::from_bytes_with_nul(concat!($name, "\0").as_bytes())
                            .expect("plugin method name must not contain interior NUL bytes"),
                        $func,
                    ),
                )*
            ];
            $crate::register_with_affinity(
                env,
                exports,
                &methods,
                $crate::PluginThreadAffinity::$affinity,
            )
        }
    };
    ($($name:literal => $func:path),* $(,)?) => {
        $crate::export_plugin! {
            affinity: Any,
            $($name => $func),*
        }
    };
}

/// Parsed Node-API callback invocation with `N` required positional arguments.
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
                return Err(format!("Expected {N} native plugin arguments.").into());
            }
            f(call)
        })
    }

    /// Borrow a TypedArray argument synchronously.
    ///
    /// # Safety
    /// `T` must match the Node-API element type `expected`.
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

    pub fn bytes(&self, index: usize) -> Result<&[u8]> {
        unsafe { self.array::<u8>(index, TypedarrayType::uint8_array) }
    }

    pub fn string(&self, index: usize) -> Result<String> {
        js::string(self.env, self.args[index])
    }

    pub fn wide_string(&self, index: usize) -> Result<Vec<u16>> {
        js::wide_string(self.env, self.args[index])
    }

    pub fn number(&self, index: usize) -> Result<f64> {
        js::number(self.env, self.args[index])
    }

    pub fn i32(&self, index: usize) -> Result<i32> {
        js::i32(self.env, self.args[index])
    }

    pub fn u32(&self, index: usize) -> Result<u32> {
        js::u32(self.env, self.args[index])
    }

    pub fn boolean(&self, index: usize) -> Result<bool> {
        js::boolean(self.env, self.args[index])
    }
}

pub fn guarded(env: napi_env, f: impl FnOnce() -> Result<napi_value>) -> napi_value {
    let error = match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(result)) => return result,
        Ok(Err(error)) => error.to_string(),
        Err(_) => "Unexpected panic in the native plugin.".to_owned(),
    };
    let message =
        CString::new(error.replace('\0', " ")).unwrap_or_else(|_| c"Native plugin failed.".into());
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
    let mut out = null_mut();
    check(create(&mut out), operation)?;
    Ok(out)
}

pub fn undefined(env: napi_env) -> Result<napi_value> {
    value("get undefined", |out| unsafe { napi_get_undefined(env, out) })
}

pub fn boolean(env: napi_env, flag: bool) -> Result<napi_value> {
    value("create JS boolean", |out| unsafe { napi_get_boolean(env, flag, out) })
}

pub fn number(env: napi_env, number: f64) -> Result<napi_value> {
    value("create JS number", |out| unsafe { napi_create_double(env, number, out) })
}

pub fn i32(env: napi_env, number: i32) -> Result<napi_value> {
    value("create JS int32", |out| unsafe { napi_create_int32(env, number, out) })
}

pub fn u32(env: napi_env, number: u32) -> Result<napi_value> {
    value("create JS uint32", |out| unsafe { napi_create_uint32(env, number, out) })
}

pub fn string(env: napi_env, text: &str) -> Result<napi_value> {
    value("create JS string", |out| unsafe {
        napi_create_string_utf8(env, text.as_ptr().cast(), text.len() as isize, out)
    })
}

pub fn utf16(env: napi_env, text: &[u16]) -> Result<napi_value> {
    value("create JS UTF-16 string", |out| unsafe {
        napi_create_string_utf16(env, text.as_ptr(), text.len() as isize, out)
    })
}

pub fn byte_array(
    env: napi_env,
    length: usize,
    fill: impl FnOnce(&mut [u8]) -> Result<()>,
) -> Result<napi_value> {
    typed_array(env, TypedarrayType::uint8_array, length, length, fill)
}

pub fn bytes(env: napi_env, slice: &[u8]) -> Result<napi_value> {
    byte_array(env, slice.len(), |out| {
        out.copy_from_slice(slice);
        Ok(())
    })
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

/// Bounded, backpressure-aware queue shared between background OS threads and JS delivery.
struct BoundedQueue<T> {
    items: VecDeque<T>,
    capacity: usize,
    policy: OverflowPolicy,
    dropped: u64,
    pending_wake: bool,
    closed: bool,
    released: bool,
    handle: napi_threadsafe_function,
}

impl<T> BoundedQueue<T> {
    fn new(capacity: usize, policy: OverflowPolicy) -> Self {
        let bounded = capacity.max(1);
        Self {
            items: VecDeque::with_capacity(bounded.min(64)),
            capacity: bounded,
            policy,
            dropped: 0,
            pending_wake: false,
            closed: false,
            released: false,
            handle: null_mut(),
        }
    }

    /// Push a payload according to `policy`. Returns `(accepted, should_wake)`.
    fn push(&mut self, payload: T) -> (bool, bool) {
        if self.closed {
            return (false, false);
        }
        if self.items.len() >= self.capacity {
            match self.policy {
                OverflowPolicy::Reject => {
                    self.dropped = self.dropped.saturating_add(1);
                    return (false, false);
                }
                OverflowPolicy::DropOldest => {
                    self.items.pop_front();
                    self.dropped = self.dropped.saturating_add(1);
                    self.items.push_back(payload);
                }
                OverflowPolicy::Coalesce => {
                    if let Some(tail) = self.items.back_mut() {
                        *tail = payload;
                    } else {
                        self.items.push_back(payload);
                    }
                    self.dropped = self.dropped.saturating_add(1);
                }
            }
        } else {
            self.items.push_back(payload);
        }
        let should_wake = !self.pending_wake;
        if should_wake {
            self.pending_wake = true;
        }
        (true, should_wake)
    }

    fn drain_batch(&mut self) -> Vec<T> {
        self.pending_wake = false;
        let count = self.items.len().min(self.capacity);
        let mut batch = Vec::with_capacity(count);
        for _ in 0..count {
            if let Some(item) = self.items.pop_front() {
                batch.push(item);
            }
        }
        batch
    }
}

struct CallbackShared<T: Send + 'static> {
    state: Mutex<BoundedQueue<T>>,
    marshal: fn(napi_env, T) -> Result<napi_value>,
}

unsafe impl<T: Send + 'static> Send for CallbackShared<T> {}
unsafe impl<T: Send + 'static> Sync for CallbackShared<T> {}

impl<T: Send + 'static> CallbackShared<T> {
    fn close(&self) {
        let handle = {
            let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            state.closed = true;
            if state.released || state.handle.is_null() {
                return;
            }
            state.released = true;
            state.handle
        };
        // Release outside the lock with `release` mode so items enqueued before `close()` still deliver.
        unsafe {
            napi_release_threadsafe_function(handle, ThreadsafeFunctionReleaseMode::release);
        }
    }
}

/// Rust-side RAII owner: when the last `ThreadsafeCallback` clone drops, automatically closes
/// and releases the underlying Node-API threadsafe function so the JS worker event loop cannot hang.
struct CallbackHandle<T: Send + 'static> {
    shared: Arc<CallbackShared<T>>,
}

impl<T: Send + 'static> Drop for CallbackHandle<T> {
    fn drop(&mut self) {
        self.shared.close();
    }
}

/// Thread-safe, bounded, RAII handle for delivering events from background OS threads
/// (e.g. PTY readers) to JS without blocking or preventing worker shutdown.
pub struct ThreadsafeCallback<T: Send + 'static> {
    handle: Arc<CallbackHandle<T>>,
}

impl<T: Send + 'static> Clone for ThreadsafeCallback<T> {
    fn clone(&self) -> Self {
        Self { handle: Arc::clone(&self.handle) }
    }
}

impl<T: Send + 'static> ThreadsafeCallback<T> {
    /// Create a bounded callback with `DEFAULT_CALLBACK_QUEUE_CAPACITY` (256) and `OverflowPolicy::Reject`.
    pub fn new(
        env: napi_env,
        callback: napi_value,
        resource_name: &CStr,
        marshal: fn(napi_env, T) -> Result<napi_value>,
    ) -> Result<Self> {
        Self::new_bounded(
            env,
            callback,
            resource_name,
            DEFAULT_CALLBACK_QUEUE_CAPACITY,
            OverflowPolicy::Reject,
            marshal,
        )
    }

    /// Create a bounded callback with explicit queue capacity (`>= 1`) and overflow backpressure policy.
    pub fn new_bounded(
        env: napi_env,
        callback: napi_value,
        resource_name: &CStr,
        capacity: usize,
        policy: OverflowPolicy,
        marshal: fn(napi_env, T) -> Result<napi_value>,
    ) -> Result<Self> {
        let name = value("create threadsafe function name", |out| unsafe {
            napi_create_string_utf8(env, resource_name.as_ptr(), -1, out)
        })?;
        let mut raw_handle: napi_threadsafe_function = null_mut();
        let shared = Arc::new(CallbackShared {
            state: Mutex::new(BoundedQueue::new(capacity, policy)),
            marshal,
        });
        let context = Arc::into_raw(Arc::clone(&shared)) as *mut c_void;
        // At most 1 wake token is kept in flight; payloads live inside `BoundedQueue`.
        let status = unsafe {
            napi_create_threadsafe_function(
                env,
                callback,
                null_mut(),
                name,
                2,
                1,
                context,
                Some(Self::finalize),
                context,
                Some(Self::deliver),
                &mut raw_handle,
            )
        };
        if let Err(error) = check(status, "create threadsafe callback") {
            unsafe { drop(Arc::from_raw(context.cast::<CallbackShared<T>>())) };
            return Err(error);
        }
        shared.state.lock().unwrap_or_else(PoisonError::into_inner).handle = raw_handle;
        Ok(Self {
            handle: Arc::new(CallbackHandle { shared }),
        })
    }

    /// Queue `payload` according to the configured backpressure policy without blocking the caller thread.
    pub fn send(&self, payload: T) -> bool {
        let mut state = self.handle.shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.closed || state.released || state.handle.is_null() {
            return false;
        }
        let (accepted, should_wake) = state.push(payload);
        if !accepted {
            return false;
        }
        if should_wake {
            let status = unsafe {
                napi_call_threadsafe_function(
                    state.handle,
                    null_mut(),
                    ThreadsafeFunctionCallMode::nonblocking,
                )
            };
            if status != Status::napi_ok {
                state.pending_wake = false;
                if status == Status::napi_closing {
                    state.closed = true;
                    state.items.clear();
                    return false;
                }
            }
        }
        true
    }

    /// Number of payloads dropped or coalesced due to queue saturation.
    pub fn dropped_count(&self) -> u64 {
        self.handle.shared.state.lock().unwrap_or_else(PoisonError::into_inner).dropped
    }

    /// Explicitly close and release the underlying Node-API threadsafe function (idempotent; also called on Drop).
    pub fn close(&self) {
        self.handle.shared.close();
    }

    unsafe extern "C" fn finalize(_: napi_env, data: *mut c_void, _: *mut c_void) {
        if !data.is_null() {
            let shared = unsafe { Arc::from_raw(data.cast::<CallbackShared<T>>()) };
            let mut state = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
            state.closed = true;
            state.released = true;
            state.pending_wake = false;
            state.items.clear();
        }
    }

    unsafe extern "C" fn deliver(
        env: napi_env,
        callback: napi_value,
        context: *mut c_void,
        _data: *mut c_void,
    ) {
        if env.is_null() || callback.is_null() || context.is_null() {
            return;
        }
        let shared = unsafe { &*context.cast::<CallbackShared<T>>() };
        // Drain under lock, then invoke JS callback OUTSIDE the lock so reentrant send()/close() cannot deadlock.
        let batch = {
            let mut state = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
            state.drain_batch()
        };
        for payload in batch {
            guarded(env, || {
                let arg = (shared.marshal)(env, payload)?;
                let receiver = undefined(env)?;
                unsafe { napi_call_function(env, receiver, callback, 1, &arg, null_mut()) };
                Ok(null_mut())
            });
        }
        // Re-arm a single wake token if more items arrived while delivering and the handle is still open.
        let mut state = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        if !state.closed && !state.released && !state.items.is_empty() && !state.pending_wake && !state.handle.is_null() {
            state.pending_wake = true;
            let status = unsafe {
                napi_call_threadsafe_function(
                    state.handle,
                    null_mut(),
                    ThreadsafeFunctionCallMode::nonblocking,
                )
            };
            if status != Status::napi_ok {
                state.pending_wake = false;
                if status == Status::napi_closing {
                    state.closed = true;
                    state.items.clear();
                }
            }
        }
    }
}

pub mod js {
    use std::ffi::CStr;
    use std::ptr::null_mut;

    use napi_sys::*;

    use crate::{Result, check, value};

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

    pub fn i32(env: napi_env, input: napi_value) -> Result<i32> {
        let mut result = 0;
        check(
            unsafe { napi_get_value_int32(env, input, &mut result) },
            "read JS int32",
        )?;
        Ok(result)
    }

    pub fn u32(env: napi_env, input: napi_value) -> Result<u32> {
        let mut result = 0;
        check(
            unsafe { napi_get_value_uint32(env, input, &mut result) },
            "read JS uint32",
        )?;
        Ok(result)
    }

    pub fn string(env: napi_env, input: napi_value) -> Result<String> {
        let mut length = 0;
        check(
            unsafe { napi_get_value_string_utf8(env, input, null_mut(), 0, &mut length) },
            "read JS UTF-8 string length",
        )?;
        let mut bytes = vec![0u8; length + 1];
        check(
            unsafe {
                napi_get_value_string_utf8(
                    env,
                    input,
                    bytes.as_mut_ptr().cast(),
                    bytes.len(),
                    &mut length,
                )
            },
            "read JS UTF-8 string",
        )?;
        bytes.truncate(length);
        Ok(String::from_utf8(bytes)?)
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
            let property = crate::number(self.env, number)?;
            self.set(name, property)
        }

        pub fn i32(self, name: &CStr, number: i32) -> Result<()> {
            let property = crate::i32(self.env, number)?;
            self.set(name, property)
        }

        pub fn u32(self, name: &CStr, number: u32) -> Result<()> {
            let property = crate::u32(self.env, number)?;
            self.set(name, property)
        }

        pub fn boolean(self, name: &CStr, flag: bool) -> Result<()> {
            let property = crate::boolean(self.env, flag)?;
            self.set(name, property)
        }

        pub fn label(self, name: &CStr, text: &CStr) -> Result<()> {
            let property = value("create JS label", |out| unsafe {
                napi_create_string_utf8(
                    self.env,
                    text.as_ptr(),
                    text.to_bytes().len() as isize,
                    out,
                )
            })?;
            self.set(name, property)
        }

        pub fn string(self, name: &CStr, text: &str) -> Result<()> {
            let property = crate::string(self.env, text)?;
            self.set(name, property)
        }

        pub fn utf16(self, name: &CStr, text: &[u16]) -> Result<()> {
            let property = crate::utf16(self.env, text)?;
            self.set(name, property)
        }

        pub fn bytes(self, name: &CStr, data: &[u8]) -> Result<()> {
            let property = crate::bytes(self.env, data)?;
            self.set(name, property)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_queue_enforces_reject_drop_oldest_and_coalesce_policies() {
        // Reject policy
        let mut reject = BoundedQueue::new(2, OverflowPolicy::Reject);
        assert_eq!(reject.push(1), (true, true));
        assert_eq!(reject.push(2), (true, false));
        assert_eq!(reject.push(3), (false, false));
        assert_eq!(reject.dropped, 1);
        assert_eq!(reject.drain_batch(), vec![1, 2]);
        assert!(!reject.pending_wake);

        // DropOldest policy
        let mut drop_oldest = BoundedQueue::new(2, OverflowPolicy::DropOldest);
        assert_eq!(drop_oldest.push(1), (true, true));
        assert_eq!(drop_oldest.push(2), (true, false));
        assert_eq!(drop_oldest.push(3), (true, false));
        assert_eq!(drop_oldest.dropped, 1);
        assert_eq!(drop_oldest.drain_batch(), vec![2, 3]);

        // Coalesce policy (keeps oldest, overwrites newest tail in place)
        let mut coalesce = BoundedQueue::new(2, OverflowPolicy::Coalesce);
        assert_eq!(coalesce.push(10), (true, true));
        assert_eq!(coalesce.push(20), (true, false));
        assert_eq!(coalesce.push(30), (true, false));
        assert_eq!(coalesce.push(40), (true, false));
        assert_eq!(coalesce.dropped, 2);
        assert_eq!(coalesce.drain_batch(), vec![10, 40]);

        // Closed queue rejects all pushes without arming wakeups
        coalesce.closed = true;
        assert_eq!(coalesce.push(50), (false, false));
    }

    #[test]
    fn thread_affinity_strings_match_runtime_contract() {
        assert_eq!(PluginThreadAffinity::Any.as_str(), "any");
        assert_eq!(PluginThreadAffinity::WorkerOnly.as_str(), "worker-only");
        assert_eq!(PluginThreadAffinity::MainOnly.as_str(), "main-only");
    }
}
