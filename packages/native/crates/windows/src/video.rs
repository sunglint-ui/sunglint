use std::ffi::c_void;
use std::ptr::null_mut;

use libloading::os::windows::{LOAD_LIBRARY_SEARCH_SYSTEM32, Library};
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Imaging::{
    GUID_WICPixelFormat32bppBGRA, IWICBitmap, IWICImagingFactory, WICBitmapCacheOnLoad,
    WICBitmapLockRead, WICRect,
};
use windows::Win32::Media::MediaFoundation::{
    CLSID_MFMediaEngineClassFactory, IMFAttributes, IMFMediaEngine, IMFMediaEngineClassFactory,
    IMFMediaEngineNotify, IMFMediaEngineNotify_Impl, MF_MEDIA_ENGINE_CALLBACK,
    MF_MEDIA_ENGINE_ERR_NOERROR, MF_MEDIA_ENGINE_PRELOAD_AUTOMATIC,
    MF_MEDIA_ENGINE_READY_HAVE_CURRENT_DATA, MF_MEDIA_ENGINE_READY_HAVE_FUTURE_DATA,
    MF_MEDIA_ENGINE_READY_HAVE_METADATA, MF_MEDIA_ENGINE_VIDEO_OUTPUT_FORMAT, MF_VERSION, MFARGB,
    MFSTARTUP_FULL,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CO_MTA_USAGE_COOKIE, CoCreateInstance, CoDecrementMTAUsage,
    CoIncrementMTAUsage,
};
use windows_core::{BSTR, HRESULT, IUnknown, Interface, implement};

use crate::node_api::Result;
use crate::video_bridge::{VideoFrame, VideoSnapshot, VideoStatus};
use crate::wic;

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
        unsafe { create(&mut pointer, 2).ok()? };
        if pointer.is_null() {
            return Err("Media Foundation did not return an attribute store.".into());
        }
        Ok(unsafe { IMFAttributes::from_raw(pointer) })
    }
}

impl Drop for MediaFoundation {
    fn drop(&mut self) {
        let _ = unsafe { (self.shutdown)() };
    }
}

#[implement(IMFMediaEngineNotify)]
struct VideoNotifications;

impl IMFMediaEngineNotify_Impl for VideoNotifications_Impl {
    fn EventNotify(&self, _: u32, _: usize, _: u32) -> windows_core::Result<()> {
        Ok(())
    }
}

pub(crate) struct VideoPlayer {
    engine: IMFMediaEngine,
    wic_factory: IWICImagingFactory,
    surface: Option<(u32, u32, IWICBitmap)>,
    has_copied_initial_frame: bool,
    last_pts: Option<i64>,
    _runtime: MediaFoundation,
}

impl VideoPlayer {
    pub(crate) fn new(source: String) -> Result<Self> {
        let runtime = MediaFoundation::new()?;
        let wic_factory = wic::factory()?;
        let attributes = runtime.attributes()?;
        let notifications: IMFMediaEngineNotify = VideoNotifications.into();
        let factory: IMFMediaEngineClassFactory = unsafe {
            attributes.SetUnknown(&MF_MEDIA_ENGINE_CALLBACK, &notifications)?;
            attributes.SetUINT32(
                &MF_MEDIA_ENGINE_VIDEO_OUTPUT_FORMAT,
                DXGI_FORMAT_B8G8R8A8_UNORM.0 as u32,
            )?;
            CoCreateInstance(&CLSID_MFMediaEngineClassFactory, None, CLSCTX_INPROC_SERVER)?
        };
        // Frame-server mode (flags = 0): Media Foundation decodes video and audio,
        // and frames are transferred via TransferVideoFrame into an IWICBitmap.
        let engine = unsafe { factory.CreateInstance(0, &attributes)? };
        unsafe {
            engine.SetPreload(MF_MEDIA_ENGINE_PRELOAD_AUTOMATIC)?;
            engine.SetSource(&BSTR::from(source.as_str()))?;
        }
        Ok(Self {
            engine,
            wic_factory,
            surface: None,
            has_copied_initial_frame: false,
            last_pts: None,
            _runtime: runtime,
        })
    }

    pub(crate) fn play(&mut self) -> Result<()> {
        Ok(unsafe { self.engine.Play()? })
    }

    pub(crate) fn pause(&mut self) -> Result<()> {
        Ok(unsafe { self.engine.Pause()? })
    }

    pub(crate) fn seek(&mut self, seconds: f64) -> Result<()> {
        self.has_copied_initial_frame = false;
        self.last_pts = None;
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
            self.engine.SetDefaultPlaybackRate(rate)?;
        }
        Ok(())
    }

    pub(crate) fn set_loop(&mut self, looping: bool) -> Result<()> {
        Ok(unsafe { self.engine.SetLoop(looping)? })
    }

    pub(crate) fn snapshot(&mut self) -> Result<VideoSnapshot> {
        let engine = &self.engine;
        unsafe {
            let error = engine.GetError().ok().and_then(|error| {
                let code = error.GetErrorCode();
                if code == MF_MEDIA_ENGINE_ERR_NOERROR.0 as u16 {
                    return None;
                }
                Some(match error.GetExtendedErrorCode() {
                    Err(detail) => format!("Media Foundation video error {code}: {detail}"),
                    Ok(()) => format!("Media Foundation video error {code}."),
                })
            });
            let ready = engine.GetReadyState();
            let mut width = 0u32;
            let mut height = 0u32;
            if ready >= MF_MEDIA_ENGINE_READY_HAVE_METADATA.0 as u16 {
                let _ = engine.GetNativeVideoSize(Some(&mut width), Some(&mut height));
            }
            let status = if let Some(message) = error {
                VideoStatus::Error(message)
            } else if ready < MF_MEDIA_ENGINE_READY_HAVE_METADATA.0 as u16 {
                VideoStatus::Loading
            } else if engine.IsEnded().as_bool() {
                VideoStatus::Ended
            } else if engine.IsPaused().as_bool() {
                VideoStatus::Paused
            } else if ready < MF_MEDIA_ENGINE_READY_HAVE_FUTURE_DATA.0 as u16 {
                VideoStatus::Buffering
            } else {
                VideoStatus::Playing
            };
            Ok(VideoSnapshot {
                status,
                current_time: engine.GetCurrentTime(),
                duration: engine.GetDuration(),
                width,
                height,
                seeking: engine.IsSeeking().as_bool(),
                volume: engine.GetVolume(),
                muted: engine.GetMuted().as_bool(),
                playback_rate: engine.GetPlaybackRate(),
                looping: engine.GetLoop().as_bool(),
            })
        }
    }

    pub(crate) fn copy_frame(&mut self) -> Result<Option<VideoFrame>> {
        unsafe {
            if !self.engine.HasVideo().as_bool()
                || self.engine.GetReadyState() < MF_MEDIA_ENGINE_READY_HAVE_CURRENT_DATA.0 as u16
            {
                return Ok(None);
            }
            let pts = self.engine.OnVideoStreamTick().ok().filter(|&t| t >= 0);
            let is_new_frame = pts.is_some() && pts != self.last_pts;
            if !is_new_frame && self.has_copied_initial_frame {
                return Ok(None);
            }
            let mut width = 0u32;
            let mut height = 0u32;
            if self
                .engine
                .GetNativeVideoSize(Some(&mut width), Some(&mut height))
                .is_err()
                || width == 0
                || height == 0
            {
                return Ok(None);
            }
            let needs_alloc = match &self.surface {
                Some((w, h, _)) => *w != width || *h != height,
                None => true,
            };
            if needs_alloc {
                let bitmap = self.wic_factory.CreateBitmap(
                    width,
                    height,
                    &GUID_WICPixelFormat32bppBGRA,
                    WICBitmapCacheOnLoad,
                )?;
                self.surface = Some((width, height, bitmap));
            }
            let bitmap = &self.surface.as_ref().expect("allocated WIC bitmap").2;
            let dst_rect = RECT {
                left: 0,
                top: 0,
                right: width as i32,
                bottom: height as i32,
            };
            let border = MFARGB {
                rgbBlue: 0,
                rgbGreen: 0,
                rgbRed: 0,
                rgbAlpha: 255,
            };
            let surface_unknown: IUnknown = bitmap.cast()?;
            if let Err(err) =
                self.engine
                    .TransferVideoFrame(&surface_unknown, None, &dst_rect, Some(&border))
            {
                if is_new_frame {
                    return Err(format!("Media Foundation TransferVideoFrame failed: {err}").into());
                }
                return Ok(None);
            }
            let lock_rect = WICRect {
                X: 0,
                Y: 0,
                Width: width as i32,
                Height: height as i32,
            };
            let lock = bitmap.Lock(&lock_rect, WICBitmapLockRead.0 as u32)?;
            let stride = lock.GetStride()? as usize;
            let mut buf_len = 0u32;
            let mut ptr = null_mut();
            lock.GetDataPointer(&mut buf_len, &mut ptr)?;
            let row_bytes = (width as usize) * 4;
            if ptr.is_null() || stride < row_bytes || (buf_len as usize) < stride * (height as usize) {
                return Ok(None);
            }
            let src = std::slice::from_raw_parts(ptr, stride * (height as usize));
            let mut pixels = vec![0u8; row_bytes * (height as usize)];
            for y in 0..(height as usize) {
                let src_row = &src[y * stride..y * stride + row_bytes];
                let dst_row = &mut pixels[y * row_bytes..(y + 1) * row_bytes];
                for (dst_px, src_px) in dst_row.chunks_exact_mut(4).zip(src_row.chunks_exact(4)) {
                    // Convert BGRA8 from DXGI_FORMAT_B8G8R8A8_UNORM to RGBA8.
                    dst_px[0] = src_px[2];
                    dst_px[1] = src_px[1];
                    dst_px[2] = src_px[0];
                    dst_px[3] = src_px[3];
                }
            }
            self.has_copied_initial_frame = true;
            if pts.is_some() {
                self.last_pts = pts;
            }
            Ok(Some(VideoFrame {
                width,
                height,
                pixels,
            }))
        }
    }
}

impl Drop for VideoPlayer {
    fn drop(&mut self) {
        let _ = unsafe { self.engine.Shutdown() };
    }
}
