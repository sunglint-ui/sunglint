use std::ptr::NonNull;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::Duration;

use block2::RcBlock;
use dispatch2::{DispatchQueue, run_on_main};
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool, ProtocolObject};
use objc2::{AnyThread, DefinedClass, define_class, msg_send};
use objc2_av_foundation::{
    AVAuthorizationStatus, AVCaptureAudioDataOutput, AVCaptureAudioDataOutputSampleBufferDelegate,
    AVCaptureConnection, AVCaptureDevice, AVCaptureDeviceInput, AVCaptureOutput, AVCaptureSession,
    AVMediaTypeAudio,
};
use objc2_core_media::{CMAudioFormatDescriptionGetStreamBasicDescription, CMSampleBuffer};
use objc2_foundation::{NSBundle, NSDictionary, NSNumber, NSObject, NSObjectProtocol, NSString};

use crate::audio_input::{CaptureSamples, CaptureStatus, FRAME_BYTES, SAMPLE_RATE, SharedSamples};
use crate::node_api::Result;

#[link(name = "AVFAudio", kind = "framework")]
unsafe extern "C" {
    static AVFormatIDKey: &'static NSString;
    static AVSampleRateKey: &'static NSString;
    static AVNumberOfChannelsKey: &'static NSString;
    static AVLinearPCMBitDepthKey: &'static NSString;
    static AVLinearPCMIsBigEndianKey: &'static NSString;
    static AVLinearPCMIsFloatKey: &'static NSString;
}

const PCM: u32 = u32::from_be_bytes(*b"lpcm");
const PENDING: u8 = 0;
const GRANTED: u8 = 1;
const DENIED: u8 = 2;
const PERMISSION_DENIED: &str =
    "Microphone access is disabled. Allow it for this app in System Settings.";

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "SunglintAudioInputDelegate"]
    #[ivars = SharedSamples]
    struct InputDelegate;

    unsafe impl NSObjectProtocol for InputDelegate {}

    unsafe impl AVCaptureAudioDataOutputSampleBufferDelegate for InputDelegate {
        #[unsafe(method(captureOutput:didOutputSampleBuffer:fromConnection:))]
        unsafe fn capture_output_did_output_sample_buffer_from_connection(
            &self,
            _: &AVCaptureOutput,
            sample: &CMSampleBuffer,
            _: &AVCaptureConnection,
        ) {
            let Ok(mut samples) = self.ivars().lock() else {
                return;
            };
            if samples.paused || matches!(samples.status, CaptureStatus::Ended) {
                return;
            }
            if let Err(error) = append_sample(&mut samples, sample) {
                samples.finish(Err(error));
            }
        }
    }
);

pub(crate) struct Microphone {
    permission: Arc<AtomicU8>,
    samples: SharedSamples,
    worker: Option<Sender<()>>,
}

impl Microphone {
    pub(crate) fn new() -> Result<Self> {
        if !crate::app::has_session() {
            return Err(
                "macOS audio recording requires the AppKit application's main run loop.".into(),
            );
        }
        let permission = run_on_main(|_| {
            autoreleasepool(|_| unsafe {
                let description = NSBundle::mainBundle()
                    .objectForInfoDictionaryKey(&NSString::from_str("NSMicrophoneUsageDescription"))
                    .and_then(|value| value.downcast::<NSString>().ok());
                if !description
                    .is_some_and(|description| !description.to_string().trim().is_empty())
                {
                    return Err(
                        "This app needs NSMicrophoneUsageDescription to record. Set sunglint.microphoneUsageDescription in package.json and relaunch the macOS app.",
                    );
                }
                let audio = AVMediaTypeAudio.ok_or("AVFoundation audio capture is unavailable.")?;
                match AVCaptureDevice::authorizationStatusForMediaType(audio) {
                    AVAuthorizationStatus::Authorized => Ok(Arc::new(AtomicU8::new(GRANTED))),
                    AVAuthorizationStatus::NotDetermined => {
                        let permission = Arc::new(AtomicU8::new(PENDING));
                        let status = permission.clone();
                        let callback = RcBlock::new(move |allowed: Bool| {
                            status.store(
                                if allowed.as_bool() { GRANTED } else { DENIED },
                                Ordering::Release,
                            );
                        });
                        AVCaptureDevice::requestAccessForMediaType_completionHandler(
                            audio, &callback,
                        );
                        Ok(permission)
                    }
                    _ => Err(PERMISSION_DENIED),
                }
            })
        })?;
        Ok(Self {
            permission,
            samples: SharedSamples::default(),
            worker: None,
        })
    }

    pub(crate) fn read(&mut self) -> Result<(CaptureStatus, Vec<u8>)> {
        match self.permission.load(Ordering::Acquire) {
            PENDING => return Ok((CaptureStatus::Starting, Vec::new())),
            GRANTED => {}
            _ => return Err(PERMISSION_DENIED.into()),
        }
        if self.worker.is_none() {
            let (stop, wait) = mpsc::channel();
            let samples = self.samples.clone();
            std::thread::Builder::new()
                .name("sunglint-audio-capture".into())
                .spawn(move || {
                    let result = autoreleasepool(|_| run_capture(&samples, wait));
                    if let Ok(mut samples) = samples.lock() {
                        samples.finish(result);
                    }
                })?;
            self.worker = Some(stop);
        }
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
        if let Some(worker) = &self.worker {
            let _ = worker.send(());
        }
        Ok(())
    }
}

fn run_capture(samples: &SharedSamples, stop: Receiver<()>) -> Result<()> {
    unsafe {
        let media_type = AVMediaTypeAudio.ok_or("AVFoundation audio capture is unavailable.")?;
        let device = AVCaptureDevice::defaultDeviceWithMediaType(media_type)
            .ok_or("No default microphone is available.")?;
        let input = AVCaptureDeviceInput::deviceInputWithDevice_error(&device)
            .map_err(|error| error.localizedDescription().to_string())?;
        let output = AVCaptureAudioDataOutput::new();
        let session = AVCaptureSession::new();
        if !session.canAddInput(&input) {
            return Err("AVFoundation cannot connect the default microphone.".into());
        }
        session.addInput(&input);
        if !session.canAddOutput(&output) {
            return Err("AVFoundation cannot produce microphone samples.".into());
        }
        let settings = NSDictionary::from_retained_objects(
            &[
                AVFormatIDKey,
                AVSampleRateKey,
                AVNumberOfChannelsKey,
                AVLinearPCMBitDepthKey,
                AVLinearPCMIsBigEndianKey,
                AVLinearPCMIsFloatKey,
            ],
            &[
                NSNumber::numberWithUnsignedInt(PCM),
                NSNumber::numberWithUnsignedInt(SAMPLE_RATE),
                NSNumber::numberWithUnsignedInt(1),
                NSNumber::numberWithUnsignedInt(16),
                NSNumber::numberWithBool(false),
                NSNumber::numberWithBool(false),
            ]
            .map(|value| Retained::cast_unchecked::<AnyObject>(value)),
        );
        output.setAudioSettings(Some(&settings));
        session.addOutput(&output);
        let delegate: Retained<InputDelegate> = msg_send![
            super(InputDelegate::alloc().set_ivars(samples.clone())),
            init
        ];
        let callback_queue = DispatchQueue::new("dev.sunglint.audio-samples", None);
        output.setSampleBufferDelegate_queue(
            Some(ProtocolObject::from_ref(&*delegate)),
            Some(&callback_queue),
        );

        if !matches!(stop.try_recv(), Err(mpsc::TryRecvError::Empty)) {
            output.setSampleBufferDelegate_queue(None, None);
            return Ok(());
        }
        session.startRunning();
        let result = if !session.isRunning() {
            Err("Could not start recording from the default microphone.".into())
        } else {
            if let Ok(mut samples) = samples.lock() {
                if !matches!(samples.status, CaptureStatus::Ended) {
                    samples.status = CaptureStatus::Capturing;
                }
            }
            loop {
                match stop.recv_timeout(Duration::from_secs(1)) {
                    Ok(()) | Err(RecvTimeoutError::Disconnected) => break Ok(()),
                    Err(RecvTimeoutError::Timeout) if !session.isRunning() => {
                        break Err("The microphone stopped recording unexpectedly.".into());
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                }
            }
        };
        session.stopRunning();
        // Deliver any callback already queued before declaring end of input.
        callback_queue.exec_sync(|| {});
        output.setSampleBufferDelegate_queue(None, None);
        result
    }
}

fn append_sample(samples: &mut CaptureSamples, sample: &CMSampleBuffer) -> Result<()> {
    unsafe {
        let description = sample
            .format_description()
            .ok_or("The microphone supplied no audio format.")?;
        let format = CMAudioFormatDescriptionGetStreamBasicDescription(&description)
            .as_ref()
            .ok_or("The microphone supplied no PCM format.")?;
        if format.mFormatID != PCM
            || format.mSampleRate != f64::from(SAMPLE_RATE)
            || format.mBytesPerFrame != FRAME_BYTES
            || format.mChannelsPerFrame != 1
            || format.mBitsPerChannel != 16
            || format.mFormatFlags & 0b111 != 0b100
        {
            return Err("The microphone supplied an unexpected PCM format.".into());
        }
        let data = sample
            .data_buffer()
            .ok_or("The microphone supplied no audio samples.")?;
        let bytes = data.data_length();
        if bytes == 0 {
            return Ok(());
        }
        if bytes % FRAME_BYTES as usize != 0 {
            return Err("The microphone supplied an incomplete PCM frame.".into());
        }
        samples.append(bytes, |target| {
            let target = NonNull::from(target).cast();
            let status = data.copy_data_bytes(0, bytes, target);
            if status != 0 {
                return Err(format!("Could not copy microphone samples ({status}).").into());
            }
            Ok(())
        })
    }
}
