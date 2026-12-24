---
title: Video
description: GPU-rendered video player backed by native platform players — state, playback controls, canvas composition, and headless testing.
sidebar: { label: "Video", order: 3 }
---

`<Video>` is the raster family's sibling view — a GPU-rendered video player backed by native platform players, with zero-layout frame repaints. `src` auto-manages a `VideoPlayer`; `player` accepts an externally managed one (it takes precedence and is not disposed by the view).

[Video — Poster Fallback, Controlled Playback, Fit Modes & Drop](./_demos/video-video-player.tsx "live group=video-demo tab='Video Player' mode=split")

For sound without a picture, see [Audio](/docs/audio/).

## API Reference

```api-props @sunglint/ui#VideoProps @sunglint/ui#VideoPlayer
```

Create standalone players with [createVideoPlayer()](sym:@sunglint/ui#createVideoPlayer) (configured via [VideoPlayerOptions](sym:@sunglint/ui#VideoPlayerOptions)) and render live frames inside `<Canvas>` or `Rect.draw` via [CanvasContext.drawVideo](sym:@sunglint/ui#CanvasContext).

Native platform paths: Web (`HTMLVideoElement` + `requestVideoFrameCallback`), macOS (`AVPlayer` + `AVPlayerItemVideoOutput`), Windows (`IMFMediaEngine`), Linux ([GStreamer](/docs/audio/#linux)), and headless `@sunglint/testing` (`render().video`).
