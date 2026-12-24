---
title: Rect
description: The interactive render-level primitive (Rect) — surface styling, the draw hook, measure hooks, accessibility and programmatic host connections.
sidebar: { label: "Rect", order: 1 }
---

`Rect` is the one interactive **render-level** host primitive: a plain GPU box (a `"rect"` host node) you style with Tailwind, measure, and paint with a custom `draw` callback — no other atom mounts arbitrary GPU drawing into the scene. `Rect` is a `ViewLayoutProps` + `InteractionProps` host, so it natively accepts pointer, hover, focus and a11y channels. See [Rendering](/docs/rendering/) for the shared contracts every `Rect` (and container) uses.

[Rect — Surface Styling & Custom Vector Draw](./_demos/rect-rect-and-sdf-draw.tsx "live group=rect-demo tab='Rect & SDF Draw' mode=split")

## API Reference

```api-props @sunglint/ui#RectProps
```

See [Rect](sym:@sunglint/ui#Rect), [RectStyle](sym:@sunglint/ui#RectStyle), and [DrawCanvas](sym:@sunglint/ui#DrawCanvas) in source. Related: [Canvas](/docs/rendering/canvas/) hosts the same `draw` channel for 2D layers; [Text](/docs/text/) covers text leaves; [Text Engine](/docs/text/text-engine/) is the caret/IME protocol behind the editing surfaces.
