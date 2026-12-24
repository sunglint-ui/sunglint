---
title: SVG
description: GPU inline SVG vector view — markup parsing, fit modes, caching, and accessible role="img" nodes.
sidebar: { label: "SVG", order: 4 }
---

`<Svg>` renders inline SVG markup as a cached GPU texture — no DOM, no HTML canvas, and no layout-pass re-registration on redraw. Markup is parsed (`saxes`) into vector geometry (`path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `g`, `linearGradient`) resolved against the active theme.

[SVG — Inline Markup & Fit Modes](./_demos/svg-fit-modes.tsx "live group=svg-demo tab='Fit Modes' mode=split")

## API Reference

```api-props @sunglint/ui#SvgProps
```

See [Svg](sym:@sunglint/ui#Svg) in source. The same rasterizing path backs `ctx.drawSvg(markup, x, y, width, height, fit?)` inside `<Canvas>` or a custom `Rect.draw` — see [Canvas](/docs/rendering/canvas/). For raster images use [Image](/docs/rendering/image/).
