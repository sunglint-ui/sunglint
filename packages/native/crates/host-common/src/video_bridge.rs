use std::cell::RefCell;
use std::ffi::{CStr, c_void};
use std::ptr::{NonNull, null_mut};

use napi_sys::*;

use crate::js::{Object, boolean, number, wide_string};
use crate::node_api::{Call, Result, byte_array, check, define_methods, method};

pub trait VideoPlayerBackend: Sized + 'static {
    fn new(source: String) -> Result<Self>;
    fn play(&mut self) -> Result<()>;
    fn pause(&mut self) -> Result<()>;
    fn seek(&mut self, time: f64) -> Result<()>;
    fn set_volume(&mut self, volume: f64) -> Result<()>;
    fn set_muted(&mut self, muted: bool) -> Result<()>;
    fn set_playback_rate(&mut self, rate: f64) -> Result<()>;
    fn set_loop(&mut self, looping: bool) -> Result<()>;
    fn snapshot(&mut self) -> Result<VideoSnapshot>;
    fn copy_frame(&mut self) -> Result<Option<VideoFrame>>;
}

const VIDEO_TAG: napi_type_tag = napi_type_tag {
    lower: 0xa1d3_7c4b_9e20_51f8,
    upper: 0x6b2f_48e1_c390_d74a,
};

pub enum VideoStatus {
    Loading,
    Paused,
    Playing,
    Buffering,
    Ended,
    Error(String),
}

impl VideoStatus {
    fn label(&self) -> &CStr {
        match self {
            Self::Loading => c"loading",
            Self::Paused => c"paused",
            Self::Playing => c"playing",
            Self::Buffering => c"buffering",
            Self::Ended => c"ended",
            Self::Error(_) => c"error",
        }
    }
}

pub struct VideoSnapshot {
    pub status: VideoStatus,
    pub current_time: f64,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub seeking: bool,
    pub volume: f64,
    pub muted: bool,
    pub playback_rate: f64,
    pub looping: bool,
}

pub struct VideoFrame {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

type Handle<T> = RefCell<Option<T>>;

pub unsafe extern "C" fn create_player<V: VideoPlayerBackend>(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let source = String::from_utf16(&wide_string(env, call.args[0])?)?;
        wrap(
            env,
            &VIDEO_TAG,
            &[
                method(c"play", play::<V>),
                method(c"pause", pause::<V>),
                method(c"seek", seek::<V>),
                method(c"setVolume", set_volume::<V>),
                method(c"setMuted", set_muted::<V>),
                method(c"setPlaybackRate", set_playback_rate::<V>),
                method(c"setLoop", set_loop::<V>),
                method(c"snapshot", snapshot::<V>),
                method(c"copyFrame", copy_frame::<V>),
                method(c"dispose", dispose::<V>),
            ],
            || V::new(source),
        )
    })
}

fn wrap<T>(
    env: napi_env,
    tag: &napi_type_tag,
    methods: &[napi_property_descriptor],
    create: impl FnOnce() -> Result<T>,
) -> Result<napi_value> {
    let object = Object::new(env)?;
    define_methods(env, object.handle, methods)?;
    check(
        unsafe { napi_type_tag_object(env, object.handle, tag) },
        "tag video handle",
    )?;
    let data = Box::into_raw(Box::new(RefCell::new(Some(create()?))));
    let status = unsafe {
        napi_wrap(
            env,
            object.handle,
            data.cast(),
            Some(finalize::<T>),
            null_mut(),
            null_mut(),
        )
    };
    if let Err(error) = check(status, "wrap video handle") {
        unsafe { drop(Box::from_raw(data)) };
        return Err(error);
    }
    Ok(object.handle)
}

unsafe extern "C" fn finalize<T>(_: napi_env, data: *mut c_void, _: *mut c_void) {
    unsafe { drop(Box::from_raw(data.cast::<Handle<T>>())) };
}

fn handle<T, const N: usize>(call: &Call<N>, tag: &napi_type_tag) -> Result<NonNull<Handle<T>>> {
    let mut tagged = false;
    check(
        unsafe { napi_check_object_type_tag(call.env, call.receiver, tag, &mut tagged) },
        "check video handle type",
    )?;
    if !tagged {
        return Err("Expected a matching native video handle.".into());
    }
    let mut data = null_mut();
    check(
        unsafe { napi_unwrap(call.env, call.receiver, &mut data) },
        "unwrap video handle",
    )?;
    NonNull::new(data.cast()).ok_or_else(|| "Native video handle data is missing.".into())
}

fn with_player<V: VideoPlayerBackend, const N: usize>(
    env: napi_env,
    info: napi_callback_info,
    run: impl FnOnce(&mut V, &Call<N>) -> Result<napi_value>,
) -> napi_value {
    Call::<N>::dispatch(env, info, |call| {
        let mut data =
            unsafe { handle::<V, N>(&call, &VIDEO_TAG)?.as_ref() }.try_borrow_mut()?;
        run(
            data.as_mut().ok_or("The video player has been disposed.")?,
            &call,
        )
    })
}

fn command<V: VideoPlayerBackend, const N: usize>(
    env: napi_env,
    info: napi_callback_info,
    run: impl FnOnce(&mut V, &Call<N>) -> Result<()>,
) -> napi_value {
    with_player::<V, N>(env, info, |player, call| {
        run(player, call)?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn play<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<V, 0>(env, info, |player, _| player.play())
}

unsafe extern "C" fn pause<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<V, 0>(env, info, |player, _| player.pause())
}

unsafe extern "C" fn seek<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<V, 1>(env, info, |player, call| {
        let time = number(env, call.args[0])?;
        if time < 0.0 {
            return Err("Video seek time must be nonnegative.".into());
        }
        player.seek(time)
    })
}

unsafe extern "C" fn set_volume<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<V, 1>(env, info, |player, call| {
        let volume = number(env, call.args[0])?;
        if !(0.0..=1.0).contains(&volume) {
            return Err("Video volume must be between zero and one.".into());
        }
        player.set_volume(volume)
    })
}

unsafe extern "C" fn set_muted<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<V, 1>(env, info, |player, call| {
        player.set_muted(boolean(env, call.args[0])?)
    })
}

unsafe extern "C" fn set_playback_rate<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<V, 1>(env, info, |player, call| {
        let rate = number(env, call.args[0])?;
        let platform_rate = rate as f32;
        if !platform_rate.is_finite() || platform_rate <= 0.0 {
            return Err("Video playback rate must be a finite positive number.".into());
        }
        player.set_playback_rate(rate)
    })
}

unsafe extern "C" fn set_loop<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<V, 1>(env, info, |player, call| {
        player.set_loop(boolean(env, call.args[0])?)
    })
}

unsafe extern "C" fn snapshot<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    with_player::<V, 0>(env, info, |player, _| {
        let state = player.snapshot()?;
        let object = Object::new(env)?;
        object.label(c"status", state.status.label())?;
        object.number(c"currentTime", state.current_time)?;
        object.number(c"duration", state.duration)?;
        object.number(c"width", f64::from(state.width))?;
        object.number(c"height", f64::from(state.height))?;
        object.number(c"volume", state.volume)?;
        object.boolean(c"muted", state.muted)?;
        object.number(c"playbackRate", state.playback_rate)?;
        object.boolean(c"loop", state.looping)?;
        object.boolean(c"seeking", state.seeking)?;
        if let VideoStatus::Error(message) = state.status {
            object.string(c"error", &message)?;
        }
        Ok(object.handle)
    })
}

unsafe extern "C" fn copy_frame<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    with_player::<V, 0>(env, info, |player, _| {
        let Some(frame) = player.copy_frame()? else {
            let mut null_val = null_mut();
            check(unsafe { napi_get_null(env, &mut null_val) }, "create null")?;
            return Ok(null_val);
        };
        let object = Object::new(env)?;
        object.number(c"width", f64::from(frame.width))?;
        object.number(c"height", f64::from(frame.height))?;
        object.set(
            c"pixels",
            byte_array(env, frame.pixels.len(), |target| {
                target.copy_from_slice(&frame.pixels);
                Ok(())
            })?,
        )?;
        Ok(object.handle)
    })
}

unsafe extern "C" fn dispose<V: VideoPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<0>::dispatch(env, info, |call| {
        let video = unsafe { handle::<V, 0>(&call, &VIDEO_TAG)?.as_ref() }
            .try_borrow_mut()?
            .take();
        drop(video);
        Ok(null_mut())
    })
}
