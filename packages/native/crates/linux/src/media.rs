//! Audio and video players. `playback` decides what to do, and a thread for each player does it.
//!
//! Opening a source and seeking can wait for a network, so the UI only leaves its wishes and reads the state.

use std::os::fd::{AsRawFd, OwnedFd};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use sunglint_host_common::audio_bridge::{AudioPlayerBackend, Snapshot, Source, Status as AudioStatus};
use sunglint_host_common::video_bridge::{VideoFrame, VideoPlayerBackend, VideoSnapshot, VideoStatus};
use sunglint_napi_common::node_api::Result;
use rustix::fs::{MemfdFlags, memfd_create};

use crate::gst::{self, Change, Message, Object, Sample, State};
use crate::playback::{Player, Status, Step};

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Audio,
    Video,
}

struct Wishes {
    player: Player,
    volume: f64,
    muted: bool,
    duration: Option<f64>,
    disposed: bool,
}

struct Pipeline {
    element: Object,
    bus: Object,
    /// What makes the sound quieter. It is ours, because that of the sink is the user's own setting for the application.
    volume: Option<Object>,
    picture: Option<Object>,
}

struct Shared {
    wishes: Mutex<Wishes>,
    pipeline: OnceLock<Pipeline>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Wishes> {
        self.wishes.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// The thread reads the wishes before it waits, so it also finds those from before it had a pipeline.
    fn wish(&self, change: impl FnOnce(&mut Wishes)) {
        change(&mut self.lock());
        if let Some(pipeline) = self.pipeline.get() {
            pipeline.bus.wake();
        }
    }
}

pub(crate) struct Media {
    shared: Arc<Shared>,
}

impl Media {
    fn new(uri: String, bytes: Option<OwnedFd>, kind: Kind) -> Result<Self> {
        let shared = Arc::new(Shared {
            wishes: Mutex::new(Wishes {
                player: Player::default(), volume: 1.0, muted: false, duration: None, disposed: false,
            }),
            pipeline: OnceLock::new(),
        });
        let worker = shared.clone();
        std::thread::Builder::new().name("sunglint-media".into()).spawn(move || {
            let _bytes = bytes;
            match build(&uri, kind) {
                Ok(pipeline) => run(&worker, worker.pipeline.get_or_init(|| pipeline)),
                Err(error) => worker.lock().player.fail(error),
            }
        })?;
        Ok(Self { shared })
    }

    /// The status, the time and the duration.
    fn read(&self) -> (Status, f64, f64) {
        let (status, seeking, duration) = {
            let wishes = self.shared.lock();
            (wishes.player.status(), wishes.player.seeking(), wishes.duration)
        };
        let time = seeking.or_else(|| self.shared.pipeline.get().filter(|_| status != Status::Loading)?.element.position());
        (status, time.unwrap_or(0.0), duration.unwrap_or(f64::NAN))
    }
}

impl Drop for Media {
    fn drop(&mut self) {
        self.shared.wish(|wishes| wishes.disposed = true);
    }
}

fn build(uri: &str, kind: Kind) -> std::result::Result<Pipeline, String> {
    let element = gst::pipeline("playbin")?;
    element.set(c"uri", uri);
    element.set(c"flags", if kind == Kind::Video { "video+audio+deinterlace" } else { "audio" });
    // The first keeps the pitch at another speed.
    let filter = gst::bin("scaletempo ! volume name=volume").or_else(|_| gst::bin("volume name=volume"))?;
    let volume = filter.child(c"volume");
    element.install(c"audio-filter", &filter);
    // The first asks for the server of the desktop, and stays silent where there is none. `pipewiresink` is no
    // alternative, because a seek in it can hang.
    if let Ok(sink) = gst::bin("autoaudiosink").or_else(|_| gst::bin("alsasink")) {
        element.install(c"audio-sink", &sink);
    }
    let mut picture = None;
    if kind == Kind::Video {
        // It keeps the picture that is due now, which is the one the UI wants whenever it asks. Nobody takes pictures
        // out of its queue, so the end must not wait for that.
        let sink = gst::bin(
            "appsink name=picture max-buffers=1 drop=true wait-on-eos=false \
             caps=video/x-raw,format=RGBA,pixel-aspect-ratio=1/1",
        )?;
        picture = sink.child(c"picture");
        element.install(c"video-sink", &sink);
        // Phones store the direction beside the pictures.
        if let Ok(flip) = gst::bin("videoflip video-direction=auto") {
            element.install(c"video-filter", &flip);
        }
    }
    Ok(Pipeline { bus: element.bus(), element, volume, picture })
}

fn run(shared: &Shared, pipeline: &Pipeline) {
    let mut sound = None;
    let mut missing: Option<String> = None;
    loop {
        let (step, wanted) = {
            let mut wishes = shared.lock();
            if wishes.disposed {
                break;
            }
            (wishes.player.next(), (wishes.volume, wishes.muted))
        };
        if sound != Some(wanted) {
            sound = Some(wanted);
            if let Some(volume) = &pipeline.volume {
                volume.set(c"volume", &wanted.0.to_string());
                volume.set(c"mute", if wanted.1 { "true" } else { "false" });
            }
        }
        if let Some(step) = step {
            let change = match step {
                Step::Open | Step::Halt => pipeline.element.change(State::Paused),
                Step::Run => pipeline.element.change(State::Playing),
                Step::Seek { time, rate } => {
                    let time = time.or_else(|| pipeline.element.position()).unwrap_or(0.0);
                    if pipeline.element.seek(time, rate) { Change::Later } else {
                        shared.lock().player.refused();
                        continue;
                    }
                }
            };
            match change {
                Change::Done => finish(shared, pipeline),
                Change::Later => {}
                Change::Failed => {
                    // The bus knows more, if anything does.
                    let mut reason = None;
                    while let Some(message) = pipeline.bus.next(Some(std::time::Duration::ZERO)) {
                        match message {
                            Message::Error(error) => reason = reason.or(Some(error)),
                            Message::Missing(name) => missing = missing.or(Some(name)),
                            _ => {}
                        }
                    }
                    fail(shared, reason.unwrap_or_else(|| "GStreamer could not play this source.".into()), &missing);
                }
            }
            continue;
        }
        match pipeline.bus.next(None) {
            Some(Message::Done) => finish(shared, pipeline),
            Some(Message::End) => shared.lock().player.end(),
            Some(Message::Starved(starved)) => shared.lock().player.starved(starved),
            Some(Message::Duration) => {
                let duration = pipeline.element.duration();
                shared.lock().duration = duration;
            }
            Some(Message::Missing(name)) => missing = missing.or(Some(name)),
            Some(Message::Error(error)) => fail(shared, error, &missing),
            Some(Message::Woken) | None => {}
        }
    }
    pipeline.element.change(State::Null);
}

fn finish(shared: &Shared, pipeline: &Pipeline) {
    // Before the status says that the source is open.
    let duration = pipeline.element.duration();
    let mut wishes = shared.lock();
    wishes.duration = duration.or(wishes.duration);
    wishes.player.done();
}

fn fail(shared: &Shared, error: String, missing: &Option<String>) {
    shared.lock().player.fail(match missing {
        Some(name) => format!("This system has no GStreamer plugin for this: {name}."),
        None => error,
    });
}

macro_rules! controls {
    ($media:tt) => {
        fn play(&mut self) -> Result<()> { self.$media.shared.wish(|wishes| wishes.player.play()); Ok(()) }
        fn pause(&mut self) -> Result<()> { self.$media.shared.wish(|wishes| wishes.player.pause()); Ok(()) }
        fn seek(&mut self, time: f64) -> Result<()> { self.$media.shared.wish(|wishes| wishes.player.seek(time)); Ok(()) }
        fn set_volume(&mut self, volume: f64) -> Result<()> { self.$media.shared.wish(|wishes| wishes.volume = volume); Ok(()) }
        fn set_muted(&mut self, muted: bool) -> Result<()> { self.$media.shared.wish(|wishes| wishes.muted = muted); Ok(()) }
        fn set_playback_rate(&mut self, rate: f64) -> Result<()> { self.$media.shared.wish(|wishes| wishes.player.set_rate(rate)); Ok(()) }
        fn set_loop(&mut self, looping: bool) -> Result<()> { self.$media.shared.wish(|wishes| wishes.player.set_loop(looping)); Ok(()) }
    };
}

pub(crate) struct AudioPlayer(Media);

impl AudioPlayerBackend for AudioPlayer {
    fn new(source: Source) -> Result<Self> {
        Ok(Self(match source {
            Source::Url(uri) => Media::new(uri, None, Kind::Audio)?,
            Source::Wave(bytes) => {
                let file = memfd_create(c"sunglint-audio", MemfdFlags::CLOEXEC)?;
                let mut rest = &bytes[..];
                while !rest.is_empty() {
                    rest = &rest[rustix::io::write(&file, rest)?..];
                }
                Media::new(format!("file:///proc/self/fd/{}", file.as_raw_fd()), Some(file), Kind::Audio)?
            }
        }))
    }

    controls!(0);

    fn snapshot(&mut self) -> Result<Snapshot> {
        let (status, current_time, duration) = self.0.read();
        let wishes = self.0.shared.lock();
        Ok(Snapshot {
            status: match status {
                Status::Loading => AudioStatus::Loading,
                Status::Paused => AudioStatus::Paused,
                Status::Playing => AudioStatus::Playing,
                Status::Buffering => AudioStatus::Buffering,
                Status::Ended => AudioStatus::Ended,
                Status::Error(message) => AudioStatus::Error(message),
            },
            current_time,
            duration,
            seeking: wishes.player.seeking().is_some(),
            volume: wishes.volume,
            muted: wishes.muted,
            playback_rate: wishes.player.rate(),
            looping: wishes.player.looping(),
        })
    }
}

pub(crate) struct VideoPlayer {
    media: Media,
    /// The picture that the UI has.
    shown: Option<Sample>,
}

impl VideoPlayerBackend for VideoPlayer {
    fn new(source: String) -> Result<Self> {
        Ok(Self { media: Media::new(source, None, Kind::Video)?, shown: None })
    }

    controls!(media);

    fn snapshot(&mut self) -> Result<VideoSnapshot> {
        let (status, current_time, duration) = self.media.read();
        let (width, height) = self.shown.as_ref().and_then(Sample::size).unwrap_or_default();
        let wishes = self.media.shared.lock();
        Ok(VideoSnapshot {
            status: match status {
                Status::Loading => VideoStatus::Loading,
                Status::Paused => VideoStatus::Paused,
                Status::Playing => VideoStatus::Playing,
                Status::Buffering => VideoStatus::Buffering,
                Status::Ended => VideoStatus::Ended,
                Status::Error(message) => VideoStatus::Error(message),
            },
            current_time,
            duration,
            width,
            height,
            seeking: wishes.player.seeking().is_some(),
            volume: wishes.volume,
            muted: wishes.muted,
            playback_rate: wishes.player.rate(),
            looping: wishes.player.looping(),
        })
    }

    fn copy_frame(&mut self) -> Result<Option<VideoFrame>> {
        let sink = self.media.shared.pipeline.get().and_then(|pipeline| pipeline.picture.as_ref());
        let Some(sample) = sink.and_then(Object::shown).filter(|sample| self.shown.as_ref() != Some(sample)) else {
            return Ok(None);
        };
        let Some((width, height)) = sample.size() else { return Ok(None) };
        let length = width as usize * height as usize * 4;
        let pixels = sample.with_bytes(|bytes| bytes.get(..length).map(premultiplied)).flatten();
        self.shown = Some(sample);
        Ok(pixels.map(|pixels| VideoFrame { width, height, pixels }))
    }
}

fn premultiplied(pixels: &[u8]) -> Vec<u8> {
    let mut pixels = pixels.to_vec();
    for pixel in pixels.chunks_exact_mut(4).filter(|pixel| pixel[3] != 255) {
        let alpha = u16::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
    pixels
}
