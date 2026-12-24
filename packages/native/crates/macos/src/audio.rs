use std::ptr::NonNull;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use block2::RcBlock;
use dispatch2::{DispatchQueue, MainThreadBound, run_on_main};
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{AnyThread, DefinedClass, MainThreadMarker, define_class, msg_send};
use objc2_av_foundation::{
    AVAssetResourceLoader, AVAssetResourceLoaderDelegate, AVAssetResourceLoadingRequest,
    AVFileTypeWAVE, AVPlayer, AVPlayerActionAtItemEnd, AVPlayerItem,
    AVPlayerItemDidPlayToEndTimeNotification, AVPlayerItemStatus, AVPlayerStatus,
    AVPlayerTimeControlStatus, AVURLAsset,
};
use objc2_core_media::CMTime;
use objc2_foundation::{
    NSData, NSNotification, NSNotificationCenter, NSObject, NSObjectProtocol, NSOperationQueue,
    NSString, NSURL, ns_string,
};

use crate::audio_bridge::{Snapshot, Source, Status};
use crate::node_api::Result;

pub(crate) struct Player(Option<MainThreadBound<Playback>>);

struct Playback {
    player: Retained<AVPlayer>,
    item: Retained<AVPlayerItem>,
    _wave_loader: Option<Retained<WaveLoader>>,
    end_observer: Retained<ProtocolObject<dyn NSObjectProtocol>>,
    intent: Arc<PlaybackIntent>,
    next_seek: u64,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "SunglintWaveLoader"]
    #[ivars = Vec<u8>]
    struct WaveLoader;

    unsafe impl NSObjectProtocol for WaveLoader {}

    unsafe impl AVAssetResourceLoaderDelegate for WaveLoader {
        #[unsafe(method(resourceLoader:shouldWaitForLoadingOfRequestedResource:))]
        fn load_wave(
            &self,
            _: &AVAssetResourceLoader,
            request: &AVAssetResourceLoadingRequest,
        ) -> bool {
            let bytes = self.ivars();
            unsafe {
                if let Some(info) = request.contentInformationRequest() {
                    info.setContentType(AVFileTypeWAVE);
                    info.setContentLength(bytes.len() as i64);
                    info.setByteRangeAccessSupported(true);
                }
                if let Some(data) = request.dataRequest() {
                    let requested = data.requestedOffset().max(0) as usize;
                    let start = data.currentOffset().max(requested as i64) as usize;
                    let end = if data.requestsAllDataToEndOfResource() {
                        bytes.len()
                    } else {
                        requested.saturating_add(data.requestedLength().max(0) as usize).min(bytes.len())
                    };
                    if let Some(range) = bytes.get(start..end) {
                        for chunk in range.chunks(256 * 1024) {
                            data.respondWithData(&NSData::with_bytes(chunk));
                        }
                    }
                }
                request.finishLoading();
            }
            true
        }
    }
);

#[derive(Default)]
struct PlaybackIntent {
    ended: AtomicBool,
    seeking: AtomicU64,
    wants_play: AtomicBool,
    looping: AtomicBool,
}

fn require_main_queue() -> Result<()> {
    if !crate::app::has_session() {
        return Err("macOS audio requires the AppKit application's main run loop.".into());
    }
    Ok(())
}

impl Player {
    pub(crate) fn new(source: Source) -> Result<Self> {
        require_main_queue()?;
        run_on_main(move |mtm| {
            autoreleasepool(|_| {
                let (item, wave_loader) = unsafe {
                    match source {
                        Source::Url(source) => {
                            let url = NSURL::URLWithString(&NSString::from_str(&source))
                                .ok_or("Invalid audio URL.")?;
                            (AVPlayerItem::playerItemWithURL(&url, mtm), None)
                        }
                        Source::Wave(bytes) => {
                            let url = NSURL::URLWithString(ns_string!(
                                "sunglint-audio://memory/recording.wav"
                            ))
                            .ok_or("Invalid in-memory audio URL.")?;
                            let asset = AVURLAsset::URLAssetWithURL_options(&url, None);
                            let loader: Retained<WaveLoader> =
                                msg_send![super(WaveLoader::alloc().set_ivars(bytes)), init];
                            let queue = DispatchQueue::new("dev.sunglint.audio-wave", None);
                            asset.resourceLoader().setDelegate_queue(
                                Some(ProtocolObject::from_ref(&*loader)),
                                Some(&queue),
                            );
                            (AVPlayerItem::playerItemWithAsset(&asset, mtm), Some(loader))
                        }
                    }
                };
                let player = unsafe { AVPlayer::playerWithPlayerItem(Some(&item), mtm) };
                if wave_loader.is_some() {
                    unsafe { player.setAutomaticallyWaitsToMinimizeStalling(false) };
                }
                let intent = Arc::new(PlaybackIntent::default());
                let end_intent = intent.clone();
                let end_player = MainThreadBound::new(player.clone(), mtm);
                let on_end = RcBlock::new(move |_: NonNull<NSNotification>| {
                    let Some(mtm) = MainThreadMarker::new() else {
                        return;
                    };
                    if end_intent.seeking.load(Ordering::Acquire) != 0 {
                        return;
                    }
                    if end_intent.looping.load(Ordering::Acquire)
                        && end_intent.wants_play.load(Ordering::Acquire)
                    {
                        // AVPlayer keeps its playback rate at the end when actionAtItemEnd is None.
                        unsafe {
                            let zero = CMTime::new(0, 1);
                            end_player
                                .get(mtm)
                                .seekToTime_toleranceBefore_toleranceAfter(zero, zero, zero)
                        };
                    } else {
                        end_intent.ended.store(true, Ordering::Release);
                    }
                });
                let end_observer = unsafe {
                    NSNotificationCenter::defaultCenter()
                        .addObserverForName_object_queue_usingBlock(
                            Some(AVPlayerItemDidPlayToEndTimeNotification),
                            Some(&item),
                            Some(&NSOperationQueue::mainQueue()),
                            &on_end,
                        )
                };
                Ok(Self(Some(MainThreadBound::new(
                    Playback {
                        player,
                        item,
                        _wave_loader: wave_loader,
                        end_observer,
                        intent,
                        next_seek: 1,
                    },
                    mtm,
                ))))
            })
        })
        .map_err(|error: &'static str| error.into())
    }

    fn with<T: Send>(&mut self, action: impl FnOnce(&mut Playback) -> T + Send) -> Result<T> {
        require_main_queue()?;
        let playback = self.0.as_mut().expect("live audio player");
        Ok(run_on_main(|mtm| {
            autoreleasepool(|_| action(playback.get_mut(mtm)))
        }))
    }

    pub(crate) fn play(&mut self) -> Result<()> {
        self.with(|playback| {
            playback.intent.wants_play.store(true, Ordering::Release);
            unsafe { playback.player.play() };
        })
    }

    pub(crate) fn pause(&mut self) -> Result<()> {
        self.with(|playback| {
            playback.intent.wants_play.store(false, Ordering::Release);
            unsafe { playback.player.pause() };
        })
    }

    pub(crate) fn seek(&mut self, seconds: f64) -> Result<()> {
        self.with(move |playback| {
            let intent = playback.intent.clone();
            intent.ended.store(false, Ordering::Release);
            let seek = playback.next_seek;
            playback.next_seek = seek.wrapping_add(1).max(1);
            intent.seeking.store(seek, Ordering::Release);
            let finished = RcBlock::new(move |_: Bool| {
                let _ =
                    intent
                        .seeking
                        .compare_exchange(seek, 0, Ordering::AcqRel, Ordering::Acquire);
            });
            unsafe {
                let time = CMTime::with_seconds(seconds, 1_000_000);
                let zero = CMTime::new(0, 1);
                playback
                    .player
                    .seekToTime_toleranceBefore_toleranceAfter_completionHandler(
                        time, zero, zero, &finished,
                    );
            }
        })
    }

    pub(crate) fn set_volume(&mut self, volume: f64) -> Result<()> {
        self.with(move |playback| unsafe { playback.player.setVolume(volume as f32) })
    }

    pub(crate) fn set_muted(&mut self, muted: bool) -> Result<()> {
        self.with(move |playback| unsafe { playback.player.setMuted(muted) })
    }

    pub(crate) fn set_playback_rate(&mut self, rate: f64) -> Result<()> {
        self.with(move |playback| unsafe {
            let rate = rate as f32;
            playback.player.setDefaultRate(rate);
            if playback.player.timeControlStatus() != AVPlayerTimeControlStatus::Paused {
                playback.player.setRate(rate);
            }
        })
    }

    pub(crate) fn set_loop(&mut self, looping: bool) -> Result<()> {
        self.with(move |playback| {
            playback.intent.looping.store(looping, Ordering::Release);
            let action = if looping {
                AVPlayerActionAtItemEnd::None
            } else {
                AVPlayerActionAtItemEnd::Pause
            };
            unsafe { playback.player.setActionAtItemEnd(action) };
        })
    }

    pub(crate) fn snapshot(&mut self) -> Result<Snapshot> {
        self.with(|playback| unsafe {
            let player = &playback.player;
            let item = &playback.item;
            let item_status = item.status();
            let current_time = player.currentTime().seconds();
            let duration = item.duration().seconds();
            let seeking = playback.intent.seeking.load(Ordering::Acquire) != 0;
            let status = if item_status == AVPlayerItemStatus::Failed
                || player.status() == AVPlayerStatus::Failed
            {
                let message = item
                    .error()
                    .or_else(|| player.error())
                    .map(|error| error.localizedDescription().to_string());
                Status::Error(
                    message.unwrap_or_else(|| "AVFoundation could not play this audio.".to_owned()),
                )
            } else if item_status != AVPlayerItemStatus::ReadyToPlay {
                Status::Loading
            } else if playback.intent.ended.load(Ordering::Acquire) && !seeking {
                Status::Ended
            } else if player.timeControlStatus() == AVPlayerTimeControlStatus::Playing {
                Status::Playing
            } else if playback.intent.wants_play.load(Ordering::Acquire) {
                Status::Buffering
            } else {
                Status::Paused
            };
            Snapshot {
                status,
                current_time,
                duration,
                seeking,
                volume: f64::from(player.volume()),
                muted: player.isMuted(),
                playback_rate: f64::from(player.defaultRate()),
                looping: playback.intent.looping.load(Ordering::Acquire),
            }
        })
    }
}

impl Drop for Playback {
    fn drop(&mut self) {
        self.intent.wants_play.store(false, Ordering::Release);
        let observer: &ProtocolObject<dyn NSObjectProtocol> = &self.end_observer;
        unsafe {
            NSNotificationCenter::defaultCenter().removeObserver(observer.as_ref());
            self.player.pause();
            self.player.replaceCurrentItemWithPlayerItem(None);
        }
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        let playback = self.0.take();
        let release = move || autoreleasepool(|_| drop(playback));
        if MainThreadMarker::new().is_some() {
            release();
        } else {
            // Finalizers may run while the host is shutting down. Don't block on AppKit.
            DispatchQueue::main().exec_async(release);
        }
    }
}
