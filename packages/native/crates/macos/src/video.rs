use std::ffi::c_void;
use std::ptr::{NonNull, null_mut};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use block2::RcBlock;
use dispatch2::{DispatchQueue, MainThreadBound, run_on_main};
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool, ProtocolObject};
use objc2::{MainThreadMarker, msg_send};
use objc2_av_foundation::{
    AVPlayer, AVPlayerActionAtItemEnd, AVPlayerItem, AVPlayerItemDidPlayToEndTimeNotification,
    AVPlayerItemStatus, AVPlayerStatus, AVPlayerTimeControlStatus,
};
use objc2_core_foundation::CGSize;
use objc2_core_media::CMTime;
use objc2_foundation::{
    NSDictionary, NSNotification, NSNotificationCenter, NSObjectProtocol, NSOperationQueue,
    NSString, NSURL, ns_string,
};

use crate::node_api::Result;
use crate::video_bridge::{VideoFrame, VideoSnapshot, VideoStatus};

const K_CV_PIXEL_FORMAT_TYPE_32BGRA: u32 = 0x4247_5241;
const K_CV_PIXEL_BUFFER_LOCK_READ_ONLY: u64 = 1;

#[link(name = "CoreVideo", kind = "framework")]
unsafe extern "C" {
    fn CVPixelBufferLockBaseAddress(pixel_buffer: *mut c_void, lock_flags: u64) -> i32;
    fn CVPixelBufferUnlockBaseAddress(pixel_buffer: *mut c_void, unlock_flags: u64) -> i32;
    fn CVPixelBufferGetWidth(pixel_buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetHeight(pixel_buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetBytesPerRow(pixel_buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetBaseAddress(pixel_buffer: *mut c_void) -> *const u8;
    fn CVPixelBufferRelease(pixel_buffer: *mut c_void);
}

pub(crate) struct VideoPlayer(Option<MainThreadBound<VideoPlayback>>);

struct VideoPlayback {
    player: Retained<AVPlayer>,
    item: Retained<AVPlayerItem>,
    video_output: Retained<AnyObject>,
    end_observer: Retained<ProtocolObject<dyn NSObjectProtocol>>,
    intent: Arc<PlaybackIntent>,
    next_seek: u64,
    has_copied_initial_frame: bool,
}

#[derive(Default)]
struct PlaybackIntent {
    ended: AtomicBool,
    seeking: AtomicU64,
    wants_play: AtomicBool,
    looping: AtomicBool,
}

fn require_main_queue() -> Result<()> {
    if !crate::app::has_session() {
        return Err("macOS video requires the AppKit application's main run loop.".into());
    }
    Ok(())
}

unsafe fn create_video_output() -> std::result::Result<Retained<AnyObject>, &'static str> {
    let output_cls =
        AnyClass::get(c"AVPlayerItemVideoOutput").ok_or("AVPlayerItemVideoOutput unavailable.")?;
    let number_cls = AnyClass::get(c"NSNumber").ok_or("NSNumber unavailable.")?;
    let pixel_format: Retained<AnyObject> = unsafe {
        msg_send![number_cls, numberWithUnsignedInt: K_CV_PIXEL_FORMAT_TYPE_32BGRA]
    };
    let key = ns_string!("PixelFormatType");
    let keys: [&NSString; 1] = [key];
    let values: [&AnyObject; 1] = [&*pixel_format];
    let attrs: Retained<NSDictionary<NSString, AnyObject>> =
        NSDictionary::from_slices(&keys, &values);
    let allocated: *mut AnyObject = unsafe { msg_send![output_cls, alloc] };
    let raw: *mut AnyObject =
        unsafe { msg_send![allocated, initWithPixelBufferAttributes: &*attrs] };
    unsafe { Retained::from_raw(raw) }.ok_or("Could not create AVPlayerItemVideoOutput.")
}

fn premultiply_bgra_to_rgba(
    src: &[u8],
    width: usize,
    height: usize,
    bytes_per_row: usize,
) -> Vec<u8> {
    let mut dst = vec![0u8; width * height * 4];
    for y in 0..height {
        let src_row = &src[y * bytes_per_row..y * bytes_per_row + width * 4];
        let dst_row = &mut dst[y * width * 4..(y + 1) * width * 4];
        for (s, d) in src_row.chunks_exact(4).zip(dst_row.chunks_exact_mut(4)) {
            let b = s[0];
            let g = s[1];
            let r = s[2];
            let a = s[3];
            if a == 255 {
                d[0] = r;
                d[1] = g;
                d[2] = b;
                d[3] = 255;
            } else if a == 0 {
                d[0] = 0;
                d[1] = 0;
                d[2] = 0;
                d[3] = 0;
            } else {
                let alpha = u16::from(a);
                d[0] = ((u16::from(r) * alpha + 127) / 255) as u8;
                d[1] = ((u16::from(g) * alpha + 127) / 255) as u8;
                d[2] = ((u16::from(b) * alpha + 127) / 255) as u8;
                d[3] = a;
            }
        }
    }
    dst
}

impl VideoPlayer {
    pub(crate) fn new(source: String) -> Result<Self> {
        require_main_queue()?;
        run_on_main(move |mtm| {
            autoreleasepool(|_| {
                let url = NSURL::URLWithString(&NSString::from_str(&source))
                    .ok_or("Invalid video URL.")?;
                let item = unsafe { AVPlayerItem::playerItemWithURL(&url, mtm) };
                let video_output = unsafe { create_video_output()? };
                unsafe {
                    let _: () = msg_send![&*item, addOutput: &*video_output];
                }
                let player = unsafe { AVPlayer::playerWithPlayerItem(Some(&item), mtm) };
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
                    VideoPlayback {
                        player,
                        item,
                        video_output,
                        end_observer,
                        intent,
                        next_seek: 1,
                        has_copied_initial_frame: false,
                    },
                    mtm,
                ))))
            })
        })
        .map_err(|error: &'static str| error.into())
    }

    fn with<T: Send>(&mut self, action: impl FnOnce(&mut VideoPlayback) -> T + Send) -> Result<T> {
        require_main_queue()?;
        let playback = self.0.as_mut().expect("live video player");
        Ok(run_on_main(|mtm| {
            autoreleasepool(|_| action(playback.get_mut(mtm)))
        }))
    }

    pub(crate) fn play(&mut self) -> Result<()> {
        self.with(|playback| {
            playback.intent.wants_play.store(true, Ordering::Release);
            playback.intent.ended.store(false, Ordering::Release);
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
            playback.has_copied_initial_frame = false;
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

    pub(crate) fn snapshot(&mut self) -> Result<VideoSnapshot> {
        self.with(|playback| unsafe {
            let player = &playback.player;
            let item = &playback.item;
            let item_status = item.status();
            let current_time = player.currentTime().seconds();
            let duration = item.duration().seconds();
            let size: CGSize = msg_send![&**item, presentationSize];
            let width = if size.width.is_finite() && size.width > 0.0 {
                size.width.round() as u32
            } else {
                0
            };
            let height = if size.height.is_finite() && size.height > 0.0 {
                size.height.round() as u32
            } else {
                0
            };
            let seeking = playback.intent.seeking.load(Ordering::Acquire) != 0;
            let status = if item_status == AVPlayerItemStatus::Failed
                || player.status() == AVPlayerStatus::Failed
            {
                let message = item
                    .error()
                    .or_else(|| player.error())
                    .map(|error| error.localizedDescription().to_string());
                VideoStatus::Error(
                    message.unwrap_or_else(|| "AVFoundation could not play this video.".to_owned()),
                )
            } else if item_status != AVPlayerItemStatus::ReadyToPlay {
                VideoStatus::Loading
            } else if playback.intent.ended.load(Ordering::Acquire) && !seeking {
                VideoStatus::Ended
            } else if player.timeControlStatus() == AVPlayerTimeControlStatus::Playing {
                VideoStatus::Playing
            } else if playback.intent.wants_play.load(Ordering::Acquire) {
                VideoStatus::Buffering
            } else {
                VideoStatus::Paused
            };
            VideoSnapshot {
                status,
                current_time,
                duration,
                width,
                height,
                seeking,
                volume: f64::from(player.volume()),
                muted: player.isMuted(),
                playback_rate: f64::from(player.defaultRate()),
                looping: playback.intent.looping.load(Ordering::Acquire),
            }
        })
    }

    pub(crate) fn copy_frame(&mut self) -> Result<Option<VideoFrame>> {
        self.with(|playback| unsafe {
            if playback.item.status() != AVPlayerItemStatus::ReadyToPlay {
                return None;
            }
            let time = playback.player.currentTime();
            let has_new: Bool =
                msg_send![&*playback.video_output, hasNewPixelBufferForItemTime: time];
            if !has_new.as_bool() && playback.has_copied_initial_frame {
                return None;
            }
            let pixel_buffer: *mut c_void = msg_send![
                &*playback.video_output,
                copyPixelBufferForItemTime: time,
                itemTimeForDisplay: null_mut::<CMTime>()
            ];
            if pixel_buffer.is_null() {
                return None;
            }
            let frame = (|| {
                if CVPixelBufferLockBaseAddress(pixel_buffer, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY) != 0
                {
                    return None;
                }
                let width = CVPixelBufferGetWidth(pixel_buffer);
                let height = CVPixelBufferGetHeight(pixel_buffer);
                let bytes_per_row = CVPixelBufferGetBytesPerRow(pixel_buffer);
                let base = CVPixelBufferGetBaseAddress(pixel_buffer);
                let result = if !base.is_null()
                    && width > 0
                    && height > 0
                    && bytes_per_row >= width * 4
                {
                    let slice = std::slice::from_raw_parts(base, bytes_per_row * height);
                    let pixels = premultiply_bgra_to_rgba(slice, width, height, bytes_per_row);
                    Some(VideoFrame {
                        width: width as u32,
                        height: height as u32,
                        pixels,
                    })
                } else {
                    None
                };
                CVPixelBufferUnlockBaseAddress(pixel_buffer, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY);
                result
            })();
            CVPixelBufferRelease(pixel_buffer);
            if frame.is_some() {
                playback.has_copied_initial_frame = true;
            }
            frame
        })
    }
}

impl Drop for VideoPlayback {
    fn drop(&mut self) {
        self.intent.wants_play.store(false, Ordering::Release);
        let observer: &ProtocolObject<dyn NSObjectProtocol> = &self.end_observer;
        unsafe {
            NSNotificationCenter::defaultCenter().removeObserver(observer.as_ref());
            let _: () = msg_send![&*self.item, removeOutput: &*self.video_output];
            self.player.pause();
            self.player.replaceCurrentItemWithPlayerItem(None);
        }
    }
}

impl Drop for VideoPlayer {
    fn drop(&mut self) {
        let playback = self.0.take();
        let release = move || autoreleasepool(|_| drop(playback));
        if MainThreadMarker::new().is_some() {
            release();
        } else {
            DispatchQueue::main().exec_async(release);
        }
    }
}
