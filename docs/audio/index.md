---
title: Audio
description: Play and record audio in Sunglint desktop apps with @sunglint/native/audio on macOS, Windows and Linux.
sidebar: { label: "Overview", order: 0 }
---

`@sunglint/native/audio` plays and records audio through the operating system. It has no view of its own: you create a player or a recorder, read its state from signals and draw whatever controls you like.

| Doc | Covers |
| --- | --- |
| [Playback](/docs/audio/playback/) | `createAudioPlayer()`: sources, transport controls, state and events |
| [Recording](/docs/audio/recording/) | `createAudioRecorder()`: microphone or PCM stream to WAV, chunks and permissions |

## Where it runs

| Target | Playback | Microphone recording | Recording from your own PCM stream |
| --- | --- | --- | --- |
| macOS desktop app | Yes | Yes, with a usage description | Yes |
| Windows desktop app | Yes | Yes | Yes |
| Linux desktop app | Yes, with GStreamer | Yes, with GStreamer | Yes |
| Web and `<sunglint-live>` | No | No | No |

- Run players and microphone recorders inside a [desktop app](/docs/app-host/desktop/). On macOS they need the app's main run loop. Without it, `createAudioPlayer()` with a path or URL throws; a `Blob` source and a recorder report an `error` event instead.
- [Recording your own PCM stream](/docs/audio/recording/#recording-your-own-audio) needs no running app, so it also works in scripts and tests.
- `@sunglint/native` is a desktop package. In an app that also targets the web, keep the audio imports in the desktop entry. See [App & Host](/docs/app-host/).

## Linux

Playback, recording and [`<Video>`](/docs/rendering/video/) use GStreamer 1.x from the system. The app starts without it, and players and recorders then report an `error` that says what is missing.

| Plugins | What they add |
| --- | --- |
| `gst-plugins-base` | Ogg, Opus, Vorbis |
| `gst-plugins-good` | WAV, MP3, FLAC, MP4 and WebM files, HTTP sources, and the same pitch at another speed |
| `gst-libav` | H.264, H.265 and AAC |

These are the names on Arch Linux. Debian and Ubuntu call them `gstreamer1.0-plugins-base`, `gstreamer1.0-plugins-good` and `gstreamer1.0-libav`.

## Lifetime

Players and recorders hold system resources and are not tied to a component. Call `dispose()` when you are done, usually from `onCleanup`. Disposing also removes every listener.

```tsx
const player = createAudioPlayer(source)
onCleanup(player.dispose)
```

For video with sound, use [`<Video>`](/docs/rendering/video/).
