use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::null_mut;
use std::sync::Arc;

use windows::Win32::Foundation::{E_ACCESSDENIED, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::Media::Audio::{
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator, WAVEFORMATEX,
    eCapture, eConsole,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::System::Threading::{
    CreateEventW, SetEvent, WaitForMultipleObjects, WaitForSingleObject,
};
use windows_core::PCWSTR;

use crate::audio_input::{CaptureStatus, FRAME_BYTES, SAMPLE_RATE, SharedSamples};
use crate::node_api::Result;

pub(crate) struct Microphone {
    stop_event: Arc<OwnedHandle>,
    samples: SharedSamples,
}

impl Microphone {
    pub(crate) fn new() -> Result<Self> {
        let stop_event = Arc::new(create_event()?);
        let samples = SharedSamples::default();
        let worker_event = stop_event.clone();
        let worker_samples = samples.clone();
        std::thread::Builder::new().name("sunglint-audio-capture".into()).spawn(move || {
            let result = capture(handle(&worker_event), &worker_samples).map_err(|error| {
                if error.downcast_ref::<windows_core::Error>().is_some_and(|error| error.code() == E_ACCESSDENIED) {
                    return "Microphone access is disabled. Allow desktop apps to use it in Windows Settings.".into();
                }
                format!("Could not record audio: {error}").into()
            });
            if let Ok(mut samples) = worker_samples.lock() { samples.finish(result); }
        })?;
        Ok(Self {
            stop_event,
            samples,
        })
    }

    pub(crate) fn read(&mut self) -> Result<(CaptureStatus, Vec<u8>)> {
        self.samples
            .lock()
            .map_err(|_| "The audio input queue is unavailable.")?
            .read()
    }

    pub(crate) fn set_paused(&mut self, paused: bool) -> Result<()> {
        self.samples
            .lock()
            .map_err(|_| "The audio input queue is unavailable.")?
            .paused = paused;
        Ok(())
    }

    pub(crate) fn stop(&mut self) -> Result<()> {
        Ok(unsafe { SetEvent(handle(&self.stop_event))? })
    }
}

impl Drop for Microphone {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

fn handle(event: &OwnedHandle) -> HANDLE {
    HANDLE(event.as_raw_handle())
}

fn create_event() -> Result<OwnedHandle> {
    let event = unsafe { CreateEventW(None, false, false, PCWSTR::null())? };
    Ok(unsafe { OwnedHandle::from_raw_handle(event.0) })
}

struct ComApartment;

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn capture(stop: HANDLE, samples: &SharedSamples) -> Result<()> {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    let _apartment = ComApartment;
    // Declare the event before the audio client so the client releases it first.
    let ready = create_event()?;
    let format = WAVEFORMATEX {
        wFormatTag: 1, // WAVE_FORMAT_PCM
        nChannels: 1,
        nSamplesPerSec: SAMPLE_RATE,
        nAvgBytesPerSec: SAMPLE_RATE * FRAME_BYTES,
        nBlockAlign: FRAME_BYTES as u16,
        wBitsPerSample: 16,
        cbSize: 0,
    };
    let (client, capture): (IAudioClient, IAudioCaptureClient) = unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
        let device = enumerator.GetDefaultAudioEndpoint(eCapture, eConsole)?;
        let client: IAudioClient = device.Activate(CLSCTX_INPROC_SERVER, None)?;
        client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
            0,
            0,
            &format,
            None,
        )?;
        client.SetEventHandle(handle(&ready))?;
        let capture = client.GetService()?;
        (client, capture)
    };
    if unsafe { WaitForSingleObject(stop, 0) } == WAIT_OBJECT_0 {
        return Ok(());
    }
    unsafe { client.Start()? };
    samples
        .lock()
        .map_err(|_| "The audio input queue is unavailable.")?
        .status = CaptureStatus::Capturing;
    let recorded = capture_packets(&capture, samples, [stop, handle(&ready)]);
    let stopped = unsafe { client.Stop() };
    recorded?;
    Ok(stopped?)
}

fn capture_packets(
    capture: &IAudioCaptureClient,
    samples: &SharedSamples,
    events: [HANDLE; 2],
) -> Result<()> {
    loop {
        let event = unsafe { WaitForMultipleObjects(&events, false, 1_000) };
        if event != WAIT_OBJECT_0 && event.0 != WAIT_OBJECT_0.0 + 1 && event != WAIT_TIMEOUT {
            return Err(windows_core::Error::from_thread().into());
        }
        // Check for device removal even if the endpoint stops signaling packets.
        while unsafe { capture.GetNextPacketSize()? } > 0 {
            let mut data = null_mut();
            let mut frames = 0;
            let mut flags = 0;
            unsafe { capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)? };
            if frames == 0 {
                break;
            }
            let bytes = frames as usize * FRAME_BYTES as usize;
            let appended = (|| -> Result<()> {
                samples
                    .lock()
                    .map_err(|_| "The audio input queue is unavailable.")?
                    .append(bytes, |target| {
                        if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                            target.fill(0);
                        } else {
                            if data.is_null() {
                                return Err(
                                    "The microphone returned an invalid audio packet.".into()
                                );
                            }
                            target.copy_from_slice(unsafe {
                                std::slice::from_raw_parts(data, bytes)
                            });
                        }
                        Ok(())
                    })
            })();
            let released = unsafe { capture.ReleaseBuffer(frames) };
            appended?;
            released?;
        }
        if event == WAIT_OBJECT_0 {
            return Ok(());
        }
    }
}
