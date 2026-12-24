---
title: Playback
description: Play local files, HTTP(S) URLs and in-memory WAV data with createAudioPlayer(), with reactive state, transport controls and events.
sidebar: { label: "Playback", order: 1 }
---

`createAudioPlayer(source, options)` opens a source in the system player. Its `state` and `currentTime` are signals, so a view that reads them with `.get()` updates on its own.

[A player bar with play, seek and volume](./_examples/audio-player.tsx "example")

## Sources

| Source | Notes |
| --- | --- |
| File path | Relative paths resolve against the process's working directory, so prefer absolute paths in packaged apps |
| `file:`, `http:`, `https:` URL | String or `URL`; other protocols throw a `TypeError` |
| `Blob` or `Uint8Array` | WAV data only, such as a [recording](/docs/audio/recording/) |

Which file and stream formats play depends on the operating system's decoder.

`options` sets the starting `volume`, `muted`, `playbackRate` and `loop`.

## Controls

| Method | Behaviour |
| --- | --- |
| `play()` / `pause()` | After `ended`, `play()` starts again from the beginning |
| `seek(seconds)` | Must not be negative; values past a known duration are clamped to it |
| `setVolume(level)` | `0` to `1` |
| `setMuted(muted)` | Keeps the volume |
| `setPlaybackRate(rate)` | Any finite positive number the system player accepts |
| `setLoop(loop)` | A looping player does not reach `ended` |
| `dispose()` | Safe to call twice; every other command throws afterwards |

## State and events

`state.get().status` is one of `loading`, `paused`, `playing`, `buffering`, `ended` or `error`. `duration` is `null` until it is known.

`on(name, listener)` returns a function that removes the listener. Listeners added right after `createAudioPlayer()` receive every event.

| Event | When |
| --- | --- |
| `ready` | The source can be played; at most once |
| `playing`, `pause`, `buffering`, `ended` | The status changed |
| `seeked` | The latest seek has finished |
| `error` | The source could not be loaded or played; the listener receives an `Error` |

A bad file or URL is usually reported through `error` and `state.get().error`, not thrown.

## API Reference

```api-props @sunglint/native#AudioPlayer @sunglint/native#AudioState @sunglint/native#AudioOptions @sunglint/native#AudioPlayerEvents @sunglint/native#AudioPlaybackEvent
```

See [createAudioPlayer()](sym:@sunglint/native#createAudioPlayer) and [AudioSource](sym:@sunglint/native#AudioSource) in source.
