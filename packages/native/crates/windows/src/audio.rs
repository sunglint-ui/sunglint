use std::ffi::c_void;
use std::ptr::null_mut;

use libloading::os::windows::{LOAD_LIBRARY_SEARCH_SYSTEM32, Library};
use windows::Win32::Media::MediaFoundation::{
    CLSID_MFMediaEngineClassFactory, IMFAttributes, IMFByteStream, IMFMediaEngine,
    IMFMediaEngineClassFactory, IMFMediaEngineEx, IMFMediaEngineNotify, IMFMediaEngineNotify_Impl,
    MF_BYTESTREAM_CONTENT_TYPE, MF_MEDIA_ENGINE_AUDIOONLY, MF_MEDIA_ENGINE_CALLBACK,
    MF_MEDIA_ENGINE_ERR_NOERROR, MF_MEDIA_ENGINE_PRELOAD_AUTOMATIC,
    MF_MEDIA_ENGINE_READY_HAVE_FUTURE_DATA, MF_MEDIA_ENGINE_READY_HAVE_METADATA, MF_VERSION,
    MFSTARTUP_FULL,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CO_MTA_USAGE_COOKIE, CoCreateInstance, CoDecrementMTAUsage,
    CoIncrementMTAUsage,
};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows_core::{BSTR, HRESULT, Interface, implement, w};

use crate::audio_bridge::{Snapshot, Source, Status};
use crate::node_api::Result;

struct MtaUsage(CO_MTA_USAGE_COOKIE);

impl Drop for MtaUsage {
    fn drop(&mut self) {
        let _ = unsafe { CoDecrementMTAUsage(self.0) };
    }
}

struct MediaFoundation {
    library: Library,
    shutdown: unsafe extern "system" fn() -> HRESULT,
    _mta: MtaUsage,
}

impl MediaFoundation {
    fn new() -> Result<Self> {
        let mta = MtaUsage(unsafe { CoIncrementMTAUsage()? });
        // Keep the window addon usable when the Windows media components are absent.
        let library =
            unsafe { Library::load_with_flags("mfplat.dll", LOAD_LIBRARY_SEARCH_SYSTEM32) }
                .map_err(|error| format!("Windows Media Foundation is unavailable: {error}"))?;
        let startup = unsafe {
            library.get::<unsafe extern "system" fn(u32, u32) -> HRESULT>(b"MFStartup\0")?
        };
        let shutdown =
            *unsafe { library.get::<unsafe extern "system" fn() -> HRESULT>(b"MFShutdown\0")? };
        unsafe { startup(MF_VERSION, MFSTARTUP_FULL).ok()? };
        Ok(Self {
            library,
            shutdown,
            _mta: mta,
        })
    }

    fn attributes(&self) -> Result<IMFAttributes> {
        type CreateAttributes = unsafe extern "system" fn(*mut *mut c_void, u32) -> HRESULT;
        let create = unsafe {
            self.library
                .get::<CreateAttributes>(b"MFCreateAttributes\0")?
        };
        let mut pointer = null_mut();
        unsafe { create(&mut pointer, 1).ok()? };
        if pointer.is_null() {
            return Err("Media Foundation did not return an attribute store.".into());
        }
        Ok(unsafe { IMFAttributes::from_raw(pointer) })
    }

    fn wave_stream(&self, bytes: &[u8]) -> Result<IMFByteStream> {
        if u32::try_from(bytes.len()).is_err() {
            return Err("The WAV is too large for a Windows memory stream.".into());
        }
        let stream = unsafe { SHCreateMemStream(Some(bytes)) }
            .ok_or("Could not allocate a Windows audio memory stream.")?;
        type CreateByteStream = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT;
        let create = unsafe {
            self.library
                .get::<CreateByteStream>(b"MFCreateMFByteStreamOnStream\0")?
        };
        let mut pointer = null_mut();
        unsafe { create(stream.as_raw(), &mut pointer).ok()? };
        if pointer.is_null() {
            return Err("Media Foundation did not return an audio byte stream.".into());
        }
        let byte_stream = unsafe { IMFByteStream::from_raw(pointer) };
        if let Ok(attributes) = byte_stream.cast::<IMFAttributes>() {
            let _ = unsafe { attributes.SetString(&MF_BYTESTREAM_CONTENT_TYPE, w!("audio/wav")) };
        }
        Ok(byte_stream)
    }
}

impl Drop for MediaFoundation {
    fn drop(&mut self) {
        let _ = unsafe { (self.shutdown)() };
    }
}

#[implement(IMFMediaEngineNotify)]
struct MediaNotifications;

impl IMFMediaEngineNotify_Impl for MediaNotifications_Impl {
    fn EventNotify(&self, _: u32, _: usize, _: u32) -> windows_core::Result<()> {
        // The audio controller reads a snapshot on its owning JS thread.
        Ok(())
    }
}

pub(crate) struct Player {
    engine: IMFMediaEngine,
    wave_stream: Option<IMFByteStream>,
    _runtime: MediaFoundation,
}

impl Player {
    pub(crate) fn new(source: Source) -> Result<Self> {
        let runtime = MediaFoundation::new()?;
        let attributes = runtime.attributes()?;
        let notifications: IMFMediaEngineNotify = MediaNotifications.into();
        let factory: IMFMediaEngineClassFactory = unsafe {
            attributes.SetUnknown(&MF_MEDIA_ENGINE_CALLBACK, &notifications)?;
            CoCreateInstance(&CLSID_MFMediaEngineClassFactory, None, CLSCTX_INPROC_SERVER)?
        };
        let engine =
            unsafe { factory.CreateInstance(MF_MEDIA_ENGINE_AUDIOONLY.0 as u32, &attributes)? };
        let mut player = Self {
            engine,
            wave_stream: None,
            _runtime: runtime,
        };
        unsafe {
            player
                .engine
                .SetPreload(MF_MEDIA_ENGINE_PRELOAD_AUTOMATIC)?;
            match source {
                Source::Url(source) => player.engine.SetSource(&BSTR::from(source.as_str()))?,
                Source::Wave(bytes) => {
                    let stream = player._runtime.wave_stream(&bytes)?;
                    player
                        .engine
                        .cast::<IMFMediaEngineEx>()?
                        .SetSourceFromByteStream(
                            &stream,
                            &BSTR::from("sunglint-audio://memory/recording.wav"),
                        )?;
                    player.wave_stream = Some(stream);
                }
            }
        }
        Ok(player)
    }

    pub(crate) fn play(&mut self) -> Result<()> {
        Ok(unsafe { self.engine.Play()? })
    }

    pub(crate) fn pause(&mut self) -> Result<()> {
        Ok(unsafe { self.engine.Pause()? })
    }

    pub(crate) fn seek(&mut self, seconds: f64) -> Result<()> {
        Ok(unsafe { self.engine.SetCurrentTime(seconds)? })
    }

    pub(crate) fn set_volume(&mut self, volume: f64) -> Result<()> {
        Ok(unsafe { self.engine.SetVolume(volume)? })
    }

    pub(crate) fn set_muted(&mut self, muted: bool) -> Result<()> {
        Ok(unsafe { self.engine.SetMuted(muted)? })
    }

    pub(crate) fn set_playback_rate(&mut self, rate: f64) -> Result<()> {
        unsafe {
            self.engine.SetPlaybackRate(rate)?;
            // Preserve the speed when Media Engine reapplies the source's default rate.
            self.engine.SetDefaultPlaybackRate(rate)?;
        }
        Ok(())
    }

    pub(crate) fn set_loop(&mut self, looping: bool) -> Result<()> {
        Ok(unsafe { self.engine.SetLoop(looping)? })
    }

    pub(crate) fn snapshot(&mut self) -> Result<Snapshot> {
        let engine = &self.engine;
        unsafe {
            let error = engine.GetError().ok().and_then(|error| {
                let code = error.GetErrorCode();
                if code == MF_MEDIA_ENGINE_ERR_NOERROR.0 as u16 {
                    return None;
                }
                Some(match error.GetExtendedErrorCode() {
                    Err(detail) => format!("Media Foundation playback error {code}: {detail}"),
                    Ok(()) => format!("Media Foundation playback error {code}."),
                })
            });
            let ready = engine.GetReadyState();
            let status = if let Some(message) = error {
                Status::Error(message)
            } else if ready < MF_MEDIA_ENGINE_READY_HAVE_METADATA.0 as u16 {
                Status::Loading
            } else if engine.IsEnded().as_bool() {
                Status::Ended
            } else if engine.IsPaused().as_bool() {
                Status::Paused
            } else if ready < MF_MEDIA_ENGINE_READY_HAVE_FUTURE_DATA.0 as u16 {
                Status::Buffering
            } else {
                Status::Playing
            };
            Ok(Snapshot {
                status,
                current_time: engine.GetCurrentTime(),
                duration: engine.GetDuration(),
                seeking: engine.IsSeeking().as_bool(),
                volume: engine.GetVolume(),
                muted: engine.GetMuted().as_bool(),
                playback_rate: engine.GetPlaybackRate(),
                looping: engine.GetLoop().as_bool(),
            })
        }
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        let _ = unsafe { self.engine.Shutdown() };
    }
}
