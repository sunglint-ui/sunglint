---
title: Canvas
description: Multi-layer GPU 2D Canvas drawing — independent layer invalidation, CanvasContext primitives, vector paths, and custom GPU pass embedding.
sidebar: { label: "Canvas", order: 5 }
---

`<Canvas>` is the multi-layer GPU 2D drawing container: a `Layers`-based surface hosting `<CanvasLayer>` layers and declarative UI overlays (tooltips, legends) inside a single draw channel — plus a `draw` callback for single-layer canvases. Each `<CanvasLayer>` owns its own reactive `Observation`, so 120 Hz pointer updates re-record only the layers whose signals changed.

[Canvas — Static Chart Layer + Independent Crosshair Layer](./_demos/canvas-layered-canvas.tsx "live group=canvas-demo tab='Layered Canvas' mode=split")

[Canvas — Bezier Curves, Arcs & Vector Tessellation](./_demos/canvas-vector-paths.tsx "live group=canvas-demo tab='Vector Paths' mode=split")

## API Reference

```api-props @sunglint/ui#CanvasProps @sunglint/ui#CanvasLayerProps
```

Drawing helpers (`fillRect`, `strokeRect`, `fillCircle`, `strokeCircle`, `drawLine`, `drawPolyline`, `fillText`, vector path methods `beginPath`/`moveTo`/`lineTo`/`quadTo`/`bezierTo`/`arc`/`roundedRect`/`ellipse`, state stack `save`/`restore`/`translate`/`scale`/`rotate`/`setAlpha`, inline `animated`, and `drawImage`/`drawSvg`/`drawVideo`/`drawCustom`) live on [CanvasContext](sym:@sunglint/ui#CanvasContext).

Related: [Rect](/docs/rendering/rect/) is the plain box atom with the same `draw` channel; [Shaders](/docs/rendering/shader/) fill `style.fill`/layers with portable WGSL; [Custom Pass](/docs/rendering/custom-pass/) embeds runtime-compiled GPU passes.
