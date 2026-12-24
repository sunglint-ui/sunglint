use std::cell::RefCell;
use std::ffi::{CStr, c_void};
use std::ptr::{NonNull, null_mut};

use napi_sys::*;

use crate::audio_input::CaptureStatus;
use crate::js::{Object, boolean, number, wide_string};
use crate::node_api::{Call, Result, byte_array, check, define_methods, method};

pub trait AudioPlayerBackend: Sized + 'static {
    fn new(source: Source) -> Result<Self>;
    fn play(&mut self) -> Result<()>;
    fn pause(&mut self) -> Result<()>;
    fn seek(&mut self, time: f64) -> Result<()>;
    fn set_volume(&mut self, volume: f64) -> Result<()>;
    fn set_muted(&mut self, muted: bool) -> Result<()>;
    fn set_playback_rate(&mut self, rate: f64) -> Result<()>;
    fn set_loop(&mut self, looping: bool) -> Result<()>;
    fn snapshot(&mut self) -> Result<Snapshot>;
}

pub trait MicrophoneBackend: Sized + 'static {
    fn new() -> Result<Self>;
    fn read(&mut self) -> Result<(CaptureStatus, Vec<u8>)>;
    fn set_paused(&mut self, paused: bool) -> Result<()>;
    fn stop(&mut self) -> Result<()>;
}

const AUDIO_TAG: napi_type_tag = napi_type_tag {
    lower: 0x8734_ded7_b38e_0d2b,
    upper: 0x85db_94cc_0980_4bde,
};

const RECORDER_TAG: napi_type_tag = napi_type_tag {
    lower: 0x9222_4629_900f_4b47,
    upper: 0xbcec_b6b5_1311_f20c,
};

pub enum Status {
    Loading,
    Paused,
    Playing,
    Buffering,
    Ended,
    Error(String),
}

pub enum Source {
    Url(String),
    Wave(Vec<u8>),
}

impl Status {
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

pub struct Snapshot {
    pub status: Status,
    pub current_time: f64,
    pub duration: f64,
    pub seeking: bool,
    pub volume: f64,
    pub muted: bool,
    pub playback_rate: f64,
    pub looping: bool,
}

type Handle<T> = RefCell<Option<T>>;

pub unsafe extern "C" fn create_player<P: AudioPlayerBackend>(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let source = String::from_utf16(&wide_string(env, call.args[0])?)?;
        player_object::<P>(env, Source::Url(source))
    })
}

pub unsafe extern "C" fn create_player_from_wave<P: AudioPlayerBackend>(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let bytes = unsafe { call.array::<u8>(0, TypedarrayType::uint8_array)? };
        if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
            return Err("In-memory audio requires WAV bytes.".into());
        }
        player_object::<P>(env, Source::Wave(bytes.to_vec()))
    })
}

fn player_object<P: AudioPlayerBackend>(env: napi_env, source: Source) -> Result<napi_value> {
    wrap(
        env,
        &AUDIO_TAG,
        &[
            method(c"play", play::<P>),
            method(c"pause", pause::<P>),
            method(c"seek", seek::<P>),
            method(c"setVolume", set_volume::<P>),
            method(c"setMuted", set_muted::<P>),
            method(c"setPlaybackRate", set_playback_rate::<P>),
            method(c"setLoop", set_loop::<P>),
            method(c"snapshot", snapshot::<P>),
            method(c"dispose", dispose::<P>),
        ],
        || P::new(source),
    )
}

pub unsafe extern "C" fn create_audio_input<M: MicrophoneBackend>(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    Call::<0>::dispatch(env, info, |_| {
        wrap(
            env,
            &RECORDER_TAG,
            &[
                method(c"read", read_audio_input::<M>),
                method(c"stop", stop_recording::<M>),
                method(c"setPaused", set_recording_paused::<M>),
                method(c"dispose", dispose_recorder::<M>),
            ],
            M::new,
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
        "tag audio handle",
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
    if let Err(error) = check(status, "wrap audio handle") {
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
        "check audio handle type",
    )?;
    if !tagged {
        return Err("Expected a matching native audio handle.".into());
    }
    let mut data = null_mut();
    check(
        unsafe { napi_unwrap(call.env, call.receiver, &mut data) },
        "unwrap audio handle",
    )?;
    NonNull::new(data.cast()).ok_or_else(|| "Native audio handle data is missing.".into())
}

fn with_player<P: AudioPlayerBackend, const N: usize>(
    env: napi_env,
    info: napi_callback_info,
    run: impl FnOnce(&mut P, &Call<N>) -> Result<napi_value>,
) -> napi_value {
    Call::<N>::dispatch(env, info, |call| {
        // The callback receiver roots the wrapped player during the call.
        let mut data =
            unsafe { handle::<P, N>(&call, &AUDIO_TAG)?.as_ref() }.try_borrow_mut()?;
        run(
            data.as_mut().ok_or("The audio player has been disposed.")?,
            &call,
        )
    })
}

fn command<P: AudioPlayerBackend, const N: usize>(
    env: napi_env,
    info: napi_callback_info,
    run: impl FnOnce(&mut P, &Call<N>) -> Result<()>,
) -> napi_value {
    with_player::<P, N>(env, info, |player, call| {
        run(player, call)?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn play<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<P, 0>(env, info, |player, _| player.play())
}

unsafe extern "C" fn pause<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<P, 0>(env, info, |player, _| player.pause())
}

unsafe extern "C" fn seek<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<P, 1>(env, info, |player, call| {
        let time = number(env, call.args[0])?;
        if time < 0.0 {
            return Err("Audio seek time must be nonnegative.".into());
        }
        player.seek(time)
    })
}

unsafe extern "C" fn set_volume<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<P, 1>(env, info, |player, call| {
        let volume = number(env, call.args[0])?;
        if !(0.0..=1.0).contains(&volume) {
            return Err("Audio volume must be between zero and one.".into());
        }
        player.set_volume(volume)
    })
}

unsafe extern "C" fn set_muted<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<P, 1>(env, info, |player, call| {
        player.set_muted(boolean(env, call.args[0])?)
    })
}

unsafe extern "C" fn set_playback_rate<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<P, 1>(env, info, |player, call| {
        let rate = number(env, call.args[0])?;
        let platform_rate = rate as f32;
        if !platform_rate.is_finite() || platform_rate <= 0.0 {
            return Err("Audio playback rate must be a finite positive number.".into());
        }
        player.set_playback_rate(rate)
    })
}

unsafe extern "C" fn set_loop<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    command::<P, 1>(env, info, |player, call| {
        player.set_loop(boolean(env, call.args[0])?)
    })
}

unsafe extern "C" fn snapshot<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    with_player::<P, 0>(env, info, |player, _| {
        let state = player.snapshot()?;
        let object = Object::new(env)?;
        object.label(c"status", state.status.label())?;
        object.number(c"currentTime", state.current_time)?;
        object.number(c"duration", state.duration)?;
        object.number(c"volume", state.volume)?;
        object.boolean(c"muted", state.muted)?;
        object.number(c"playbackRate", state.playback_rate)?;
        object.boolean(c"loop", state.looping)?;
        object.boolean(c"seeking", state.seeking)?;
        if let Status::Error(message) = state.status {
            object.string(c"error", &message)?;
        }
        Ok(object.handle)
    })
}

unsafe extern "C" fn dispose<P: AudioPlayerBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    dispose_handle::<P>(env, info, &AUDIO_TAG)
}

fn dispose_handle<T>(env: napi_env, info: napi_callback_info, tag: &napi_type_tag) -> napi_value {
    Call::<0>::dispatch(env, info, |call| {
        let audio = unsafe { handle::<T, 0>(&call, tag)?.as_ref() }
            .try_borrow_mut()?
            .take();
        drop(audio);
        Ok(null_mut())
    })
}

fn with_recorder<M: MicrophoneBackend>(
    env: napi_env,
    info: napi_callback_info,
    run: impl FnOnce(&mut M) -> Result<napi_value>,
) -> napi_value {
    Call::<0>::dispatch(env, info, |call| {
        let mut data =
            unsafe { handle::<M, 0>(&call, &RECORDER_TAG)?.as_ref() }.try_borrow_mut()?;
        run(data
            .as_mut()
            .ok_or("The audio recorder has been disposed.")?)
    })
}

unsafe extern "C" fn read_audio_input<M: MicrophoneBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    with_recorder::<M>(env, info, |recorder| {
        let (status, data) = recorder.read()?;
        let object = Object::new(env)?;
        object.label(
            c"status",
            match status {
                CaptureStatus::Starting => c"starting",
                CaptureStatus::Capturing => c"capturing",
                CaptureStatus::Ended => c"ended",
            },
        )?;
        if !data.is_empty() {
            object.set(
                c"data",
                byte_array(env, data.len(), |target| {
                    target.copy_from_slice(&data);
                    Ok(())
                })?,
            )?;
        }
        Ok(object.handle)
    })
}

unsafe extern "C" fn set_recording_paused<M: MicrophoneBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let paused = boolean(env, call.args[0])?;
        let mut data =
            unsafe { handle::<M, 1>(&call, &RECORDER_TAG)?.as_ref() }.try_borrow_mut()?;
        data.as_mut()
            .ok_or("The audio input has been disposed.")?
            .set_paused(paused)?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn stop_recording<M: MicrophoneBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    with_recorder::<M>(env, info, |recorder| {
        recorder.stop()?;
        Ok(null_mut())
    })
}

unsafe extern "C" fn dispose_recorder<M: MicrophoneBackend>(env: napi_env, info: napi_callback_info) -> napi_value {
    dispose_handle::<M>(env, info, &RECORDER_TAG)
}
