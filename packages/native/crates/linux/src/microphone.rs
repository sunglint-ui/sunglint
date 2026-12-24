//! Records the default microphone.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use sunglint_host_common::audio_bridge::MicrophoneBackend;
use sunglint_host_common::audio_input::{CaptureStatus, SAMPLE_RATE, SharedSamples};
use sunglint_napi_common::node_api::Result;

use crate::gst::{self, Change, Message, Object, State};

/// The desktop connects a stream to nothing, without an error, when there is no microphone.
const SILENCE: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(50);

pub(crate) struct Microphone {
    samples: SharedSamples,
    stopped: Arc<AtomicBool>,
}

impl MicrophoneBackend for Microphone {
    fn new() -> Result<Self> {
        let samples = SharedSamples::default();
        let stopped = Arc::new(AtomicBool::new(false));
        let (queue, stop) = (samples.clone(), stopped.clone());
        std::thread::Builder::new().name("sunglint-microphone".into()).spawn(move || {
            let result = record(&queue, &stop).map_err(|error| format!("Could not record audio: {error}").into());
            if let Ok(mut samples) = queue.lock() {
                samples.finish(result);
            }
        })?;
        Ok(Self { samples, stopped })
    }

    fn read(&mut self) -> Result<(CaptureStatus, Vec<u8>)> {
        self.samples.lock().map_err(|_| "The audio input queue is unavailable.")?.read()
    }

    fn set_paused(&mut self, paused: bool) -> Result<()> {
        self.samples.lock().map_err(|_| "The audio input queue is unavailable.")?.paused = paused;
        Ok(())
    }

    fn stop(&mut self) -> Result<()> {
        self.stopped.store(true, Ordering::Release);
        Ok(())
    }
}

impl Drop for Microphone {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
    }
}

/// Stops the device however the recording ends.
struct Recording(Object);

impl Drop for Recording {
    fn drop(&mut self) {
        self.0.change(State::Null);
    }
}

fn record(samples: &SharedSamples, stopped: &AtomicBool) -> Result<()> {
    let open = |source: &str| {
        gst::pipeline(&format!(
            "{source} ! audioconvert ! audioresample ! appsink name=samples sync=false \
             caps=audio/x-raw,format=S16LE,layout=interleaved,channels=1,rate={SAMPLE_RATE}",
        ))
    };
    let pipeline = Recording(open("autoaudiosrc").or_else(|_| open("alsasrc"))?);
    let bus = pipeline.0.bus();
    let sink = pipeline.0.child(c"samples").ok_or("The audio input is incomplete.")?;
    let failed = matches!(pipeline.0.change(State::Playing), Change::Failed);
    let mut heard = Instant::now();
    loop {
        let stopping = stopped.load(Ordering::Acquire);
        while let Some(message) = bus.next(Some(Duration::ZERO)) {
            match message {
                Message::Error(error) => return Err(error.into()),
                Message::End => return Err("The microphone is gone.".into()),
                _ => {}
            }
        }
        if failed {
            return Err("The microphone does not start.".into());
        }
        // Before it stops it takes what is already there.
        while let Some(sample) = sink.pull(if stopping { Duration::ZERO } else { POLL }) {
            heard = Instant::now();
            sample.with_bytes(|bytes| -> Result<()> {
                let mut samples = samples.lock().map_err(|_| "The audio input queue is unavailable.")?;
                samples.status = CaptureStatus::Capturing;
                samples.append(bytes.len(), |target| {
                    target.copy_from_slice(bytes);
                    Ok(())
                })
            }).ok_or("The microphone returned an invalid audio packet.")??;
            if !stopping && stopped.load(Ordering::Acquire) {
                break;
            }
        }
        if stopping {
            return Ok(());
        }
        if heard.elapsed() > SILENCE {
            return Err("No microphone delivers any sound.".into());
        }
    }
}
