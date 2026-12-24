---
title: Recording
description: Record the microphone or a PCM16 stream to WAV with createAudioRecorder(), with pause, 100 ms chunks and microphone permission setup.
sidebar: { label: "Recording", order: 2 }
---

`createAudioRecorder()` records the default microphone (48 kHz, mono, 16-bit) and hands you a WAV `Blob` when it finishes. Creating one does not touch the microphone; `start()` does.

[Record, then play the clip back](./_examples/audio-recorder.tsx "example")

## Lifecycle

`status` is a signal: `idle`, `starting`, `recording`, `paused`, `stopping` or `disposed`.

| Method | Behaviour |
| --- | --- |
| `start()` | Asks for microphone access if needed. Throws unless the recorder is `idle` |
| `pause()` / `resume()` | Paused audio is left out of the recording |
| `stop()` | Finishes and delivers `stop`. While still `starting`, it cancels and delivers nothing |
| `dispose()` | Discards an active recording |

| Event | Receives |
| --- | --- |
| `start`, `pause`, `resume` | Nothing |
| `dataavailable` | A complete WAV `Blob` for each 100 ms, and a shorter last one |
| `stop` | The whole recording as one WAV `Blob` |
| `error` | An `Error`, including denied permission and a recording with no samples |

A recording is held in memory and stops by itself at `maxBytes`, delivering `stop` as usual. The default is 64 MiB, a little over 11 minutes from the microphone. To keep a clip, write the `Blob` to disk, for example with `await Bun.write(path, blob)`.

## Microphone permission

On macOS the app must say why it records. Without this the recorder reports an `error`. Add it to `package.json`, then relaunch the app:

```json
{
  "sunglint": {
    "microphoneUsageDescription": "Record voice notes."
  }
}
```

The system asks the user once. If access was refused, they have to allow it in System Settings. On Windows, desktop apps must be allowed to use the microphone in Windows Settings.

## Recording your own audio

Pass `input`, a `ReadableStream<Uint8Array>` of interleaved little-endian PCM16 in whole frames, to package audio you already have, such as synthesized speech or samples from another device. Set `sampleRate` and `channels` to match it. No microphone or running app is needed, so this also works in tests.

[Turn a PCM stream into a WAV file](./_examples/audio-pcm-stream.ts "example")

## API Reference

```api-props @sunglint/native#AudioRecorder @sunglint/native#AudioRecorderOptions
```

See [createAudioRecorder()](sym:@sunglint/native#createAudioRecorder) in source.
