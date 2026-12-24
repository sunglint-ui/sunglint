//! The few parts of GStreamer that playback and recording need.
//!
//! The library is loaded when something plays for the first time, so an application also runs on a system without it.

use std::ffi::{CStr, CString, c_char, c_double, c_int, c_void};
use std::ptr::{null, null_mut};
use std::sync::OnceLock;

use libloading::Library;

const EOS: u32 = 1 << 0;
const ERROR: u32 = 1 << 1;
const BUFFERING: u32 = 1 << 5;
const APPLICATION: u32 = 1 << 14;
const ELEMENT: u32 = 1 << 15;
const DURATION_CHANGED: u32 = 1 << 18;
const ASYNC_DONE: u32 = 1 << 21;
const HEARD: u32 = EOS | ERROR | BUFFERING | APPLICATION | ELEMENT | DURATION_CHANGED | ASYNC_DONE;

const FORMAT_TIME: c_int = 3;
const SECOND: f64 = 1e9;
const SEEK_FLUSH_ACCURATE: c_int = 1 | 2;
const SEEK_TYPE_NONE: c_int = 0;
const SEEK_TYPE_SET: c_int = 1;
const MAP_READ: c_int = 1;

#[repr(C)]
struct RawMessage {
    /// `GstMiniObject`.
    base: [u64; 8],
    kind: u32,
}

#[repr(C)]
struct RawError {
    domain: u32,
    code: c_int,
    message: *mut c_char,
}

#[repr(C)]
struct Map {
    memory: *mut c_void,
    flags: c_int,
    data: *const u8,
    size: usize,
    maxsize: usize,
    reserved: [*mut c_void; 8],
}

macro_rules! library {
    ($($library:literal { $(fn $name:ident($($argument:ty),* $(; $rest:tt)?) $(-> $result:ty)?;)* })*) => {
        struct Api {
            $($($name: unsafe extern "C" fn($($argument),* $(, $rest)?) $(-> $result)?,)*)*
            _libraries: Vec<Library>,
        }

        impl Api {
            fn load() -> Result<Self, libloading::Error> {
                let mut libraries = Vec::new();
                $(
                    let library = unsafe { Library::new($library)? };
                    $(let $name = *unsafe { library.get(concat!(stringify!($name), "\0").as_bytes())? };)*
                    libraries.push(library);
                )*
                Ok(Self { $($($name,)*)* _libraries: libraries })
            }
        }
    };
}

library! {
    "libglib-2.0.so.0" {
        fn g_error_free(*mut RawError);
        fn g_free(*mut c_void);
    }
    "libgobject-2.0.so.0" {
        fn g_object_get(*mut c_void, *const c_char; ...);
        fn g_object_set(*mut c_void, *const c_char; ...);
        fn g_signal_emit_by_name(*mut c_void, *const c_char; ...);
    }
    "libgstreamer-1.0.so.0" {
        fn gst_bin_get_by_name(*mut c_void, *const c_char) -> *mut c_void;
        fn gst_buffer_map(*mut c_void, *mut Map, c_int) -> c_int;
        fn gst_buffer_unmap(*mut c_void, *mut Map);
        fn gst_bus_post(*mut c_void, *mut RawMessage) -> c_int;
        fn gst_bus_timed_pop_filtered(*mut c_void, u64, u32) -> *mut RawMessage;
        fn gst_caps_get_structure(*mut c_void, u32) -> *mut c_void;
        fn gst_element_get_bus(*mut c_void) -> *mut c_void;
        fn gst_element_query_duration(*mut c_void, c_int, *mut i64) -> c_int;
        fn gst_element_query_position(*mut c_void, c_int, *mut i64) -> c_int;
        fn gst_element_seek(*mut c_void, c_double, c_int, c_int, c_int, i64, c_int, i64) -> c_int;
        fn gst_element_set_state(*mut c_void, c_int) -> c_int;
        fn gst_init_check(*mut c_int, *mut c_void, *mut *mut RawError) -> c_int;
        fn gst_message_get_structure(*mut RawMessage) -> *const c_void;
        fn gst_message_new_custom(u32, *mut c_void, *mut c_void) -> *mut RawMessage;
        fn gst_message_parse_buffering(*mut RawMessage, *mut c_int);
        fn gst_message_parse_error(*mut RawMessage, *mut *mut RawError, *mut *mut c_char);
        fn gst_mini_object_unref(*mut c_void);
        fn gst_object_ref_sink(*mut c_void) -> *mut c_void;
        fn gst_object_unref(*mut c_void);
        fn gst_parse_bin_from_description(*const c_char, c_int, *mut *mut RawError) -> *mut c_void;
        fn gst_parse_launch(*const c_char, *mut *mut RawError) -> *mut c_void;
        fn gst_sample_get_buffer(*mut c_void) -> *mut c_void;
        fn gst_sample_get_caps(*mut c_void) -> *mut c_void;
        fn gst_structure_get_int(*const c_void, *const c_char, *mut c_int) -> c_int;
        fn gst_structure_get_string(*const c_void, *const c_char) -> *const c_char;
        fn gst_structure_has_name(*const c_void, *const c_char) -> c_int;
        fn gst_util_set_object_arg(*mut c_void, *const c_char, *const c_char);
    }
}

/// Loads and starts the library. The first call can take a while, because the library then looks at its plugins.
fn api() -> Result<&'static Api, String> {
    static API: OnceLock<Result<Api, String>> = OnceLock::new();
    API.get_or_init(|| {
        let api = Api::load().map_err(|error| format!("Audio and video need GStreamer 1.x: {error}"))?;
        let mut error = null_mut();
        if unsafe { (api.gst_init_check)(null_mut(), null_mut(), &mut error) } == 0 {
            return Err(format!("GStreamer did not start: {}", take_error(&api, error)));
        }
        Ok(api)
    }).as_ref().map_err(Clone::clone)
}

/// For objects, which only a loaded library makes.
fn loaded() -> &'static Api {
    api().expect("an object of a loaded library")
}

fn take_error(api: &Api, error: *mut RawError) -> String {
    if error.is_null() {
        return "unknown error".into();
    }
    unsafe {
        let message = CStr::from_ptr((*error).message).to_string_lossy().into_owned();
        (api.g_error_free)(error);
        message
    }
}

/// A counted reference to an element or a bus.
pub(crate) struct Object(*mut c_void);

// The library locks its objects itself.
unsafe impl Send for Object {}
unsafe impl Sync for Object {}

impl Drop for Object {
    fn drop(&mut self) {
        unsafe { (loaded().gst_object_unref)(self.0) };
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum State {
    Null = 1,
    Paused = 3,
    Playing = 4,
}

pub(crate) enum Change {
    Done,
    /// `Message::Done` follows.
    Later,
    Failed,
}

pub(crate) enum Message {
    Done,
    End,
    Error(String),
    /// Nothing can play this format here.
    Missing(String),
    Starved(bool),
    Duration,
    /// Somebody called `wake`.
    Woken,
}

/// Elements in the notation of `gst-launch-1.0`.
pub(crate) fn pipeline(description: &str) -> Result<Object, String> {
    let api = api()?;
    parsed(api, |error| unsafe { (api.gst_parse_launch)(c_string(description).as_ptr(), error) })
}

/// Elements to put into another one. The ends that lead nowhere become its own.
pub(crate) fn bin(description: &str) -> Result<Object, String> {
    let api = api()?;
    parsed(api, |error| unsafe { (api.gst_parse_bin_from_description)(c_string(description).as_ptr(), 1, error) })
}

fn parsed(api: &Api, parse: impl FnOnce(*mut *mut RawError) -> *mut c_void) -> Result<Object, String> {
    let mut error = null_mut();
    let object = parse(&mut error);
    // It can make an incomplete one and an error, for example when an element is missing. A new element belongs to
    // whoever claims it first, which is not to be the one it goes into.
    let object = (!object.is_null()).then(|| Object(unsafe { (api.gst_object_ref_sink)(object) }));
    match object {
        Some(object) if error.is_null() => Ok(object),
        _ => Err(take_error(api, error)),
    }
}

fn c_string(text: &str) -> CString {
    CString::new(text.replace('\0', "")).expect("no zero")
}

impl Object {
    pub(crate) fn child(&self, name: &CStr) -> Option<Object> {
        let child = unsafe { (loaded().gst_bin_get_by_name)(self.0, name.as_ptr()) };
        (!child.is_null()).then(|| Object(child))
    }

    pub(crate) fn set(&self, property: &CStr, value: &str) {
        unsafe { (loaded().gst_util_set_object_arg)(self.0, property.as_ptr(), c_string(value).as_ptr()) };
    }

    /// Hands an element over to this one.
    pub(crate) fn install(&self, property: &CStr, element: &Object) {
        unsafe { (loaded().g_object_set)(self.0, property.as_ptr(), element.0, null::<c_char>()) };
    }

    pub(crate) fn bus(&self) -> Object {
        Object(unsafe { (loaded().gst_element_get_bus)(self.0) })
    }

    pub(crate) fn change(&self, state: State) -> Change {
        match unsafe { (loaded().gst_element_set_state)(self.0, state as c_int) } {
            0 => Change::Failed,
            2 => Change::Later,
            // A live source delivers nothing while it is paused, which is fine.
            _ => Change::Done,
        }
    }

    /// Returns whether the source can do it. `Message::Done` follows then.
    pub(crate) fn seek(&self, time: f64, rate: f64) -> bool {
        let time = (time * SECOND) as i64;
        unsafe {
            (loaded().gst_element_seek)(
                self.0, rate, FORMAT_TIME, SEEK_FLUSH_ACCURATE, SEEK_TYPE_SET, time, SEEK_TYPE_NONE, -1,
            ) != 0
        }
    }

    pub(crate) fn position(&self) -> Option<f64> {
        let mut time = -1;
        let known = unsafe { (loaded().gst_element_query_position)(self.0, FORMAT_TIME, &mut time) != 0 };
        (known && time >= 0).then(|| time as f64 / SECOND)
    }

    pub(crate) fn duration(&self) -> Option<f64> {
        let mut time = -1;
        let known = unsafe { (loaded().gst_element_query_duration)(self.0, FORMAT_TIME, &mut time) != 0 };
        (known && time >= 0).then(|| time as f64 / SECOND)
    }

    /// For a bus: makes `next` return.
    pub(crate) fn wake(&self) {
        let api = loaded();
        unsafe { (api.gst_bus_post)(self.0, (api.gst_message_new_custom)(APPLICATION, null_mut(), null_mut())) };
    }

    /// For a bus: the next message of interest, or none within the time.
    pub(crate) fn next(&self, wait: Option<std::time::Duration>) -> Option<Message> {
        let api = loaded();
        let wait = wait.map_or(u64::MAX, |time| time.as_nanos() as u64);
        loop {
            let message = unsafe { (api.gst_bus_timed_pop_filtered)(self.0, wait, HEARD) };
            if message.is_null() {
                return None;
            }
            let read = unsafe { read(api, message) };
            unsafe { (api.gst_mini_object_unref)(message.cast()) };
            if read.is_some() {
                return read;
            }
        }
    }

    /// For a sink: the sample it shows.
    pub(crate) fn shown(&self) -> Option<Sample> {
        let mut sample: *mut c_void = null_mut();
        unsafe { (loaded().g_object_get)(self.0, c"last-sample".as_ptr(), &mut sample, null::<c_char>()) };
        (!sample.is_null()).then(|| Sample(sample))
    }

    /// For an `appsink`: takes the next sample, or none within the time.
    pub(crate) fn pull(&self, wait: std::time::Duration) -> Option<Sample> {
        let mut sample: *mut c_void = null_mut();
        let wait = wait.as_nanos() as u64;
        unsafe {
            (loaded().g_signal_emit_by_name)(self.0, c"try-pull-sample".as_ptr(), wait, &mut sample);
        }
        (!sample.is_null()).then(|| Sample(sample))
    }
}

unsafe fn read(api: &Api, message: *mut RawMessage) -> Option<Message> {
    unsafe {
        match (*message).kind {
            ASYNC_DONE => Some(Message::Done),
            EOS => Some(Message::End),
            DURATION_CHANGED => Some(Message::Duration),
            APPLICATION => Some(Message::Woken),
            BUFFERING => {
                let mut percent = 100;
                (api.gst_message_parse_buffering)(message, &mut percent);
                Some(Message::Starved(percent < 100))
            }
            ERROR => {
                let (mut error, mut details) = (null_mut(), null_mut());
                (api.gst_message_parse_error)(message, &mut error, &mut details);
                (api.g_free)(details.cast());
                Some(Message::Error(take_error(api, error)))
            }
            ELEMENT => {
                let structure = (api.gst_message_get_structure)(message);
                if structure.is_null() || (api.gst_structure_has_name)(structure, c"missing-plugin".as_ptr()) == 0 {
                    return None;
                }
                let name = (api.gst_structure_get_string)(structure, c"name".as_ptr());
                let name = if name.is_null() { "this format".into() } else { CStr::from_ptr(name).to_string_lossy() };
                Some(Message::Missing(name.into_owned()))
            }
            _ => None,
        }
    }
}

pub(crate) struct Sample(*mut c_void);

unsafe impl Send for Sample {}

/// A sink wraps the same picture anew whenever it is asked, so the pictures count. While both exist, their addresses
/// differ if they do.
impl PartialEq for Sample {
    fn eq(&self, other: &Self) -> bool {
        let buffer = |sample: &Self| unsafe { (loaded().gst_sample_get_buffer)(sample.0) };
        buffer(self) == buffer(other)
    }
}

impl Drop for Sample {
    fn drop(&mut self) {
        unsafe { (loaded().gst_mini_object_unref)(self.0) };
    }
}

impl Sample {
    pub(crate) fn size(&self) -> Option<(u32, u32)> {
        let api = loaded();
        unsafe {
            let caps = (api.gst_sample_get_caps)(self.0);
            if caps.is_null() {
                return None;
            }
            let structure = (api.gst_caps_get_structure)(caps, 0);
            let number = |name: &CStr| {
                let mut number = 0;
                let known = (api.gst_structure_get_int)(structure, name.as_ptr(), &mut number) != 0;
                u32::try_from(number).ok().filter(|number| known && *number > 0)
            };
            Some((number(c"width")?, number(c"height")?))
        }
    }

    pub(crate) fn with_bytes<T>(&self, run: impl FnOnce(&[u8]) -> T) -> Option<T> {
        let api = loaded();
        unsafe {
            let buffer = (api.gst_sample_get_buffer)(self.0);
            let mut map: Map = std::mem::zeroed();
            if buffer.is_null() || (api.gst_buffer_map)(buffer, &mut map, MAP_READ) == 0 {
                return None;
            }
            let bytes = if map.size == 0 { &[] } else { std::slice::from_raw_parts(map.data, map.size) };
            let result = run(bytes);
            (api.gst_buffer_unmap)(buffer, &mut map);
            Some(result)
        }
    }
}
