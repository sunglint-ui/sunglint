---
title: Slider
description: GPU-rendered single, range, vertical, and stepped slider with pointer drag, keyboard stepping.
sidebar: { order: 8 }
---

[Slider — Basic](./_demos/slider-basic.tsx "live group=slider-demo tab=Basic mode=split")

[Slider — Dual-Thumb Range](./_demos/slider-range.tsx "live group=slider-demo tab=Range mode=split")

[Slider — Vertical Mixer](./_demos/slider-vertical.tsx "live group=slider-demo tab=Vertical mode=split")

[Slider — Stepped with Ticks](./_demos/slider-steps.tsx "live group=slider-demo tab=Steps mode=split")

[Slider — Disabled State](./_demos/slider-disabled.tsx "live group=slider-demo tab=Disabled mode=split")

## Overview

`Slider` draws its rail, active range, optional step ticks, and animated thumbs in a single GPU `Rect.draw` pass with zero layout passes during dragging, styled with `sliderVariants` (`cva`). Pass a single `number` for a standard slider or a `[min, max]` tuple for a dual-thumb range slider. Passing `text-*` classes via `class` overrides the active fill and thumb ring color, while size/container utilities customize the host bounding box.

To build your own look, see [`Primitive.Slider`](/docs/primitives/basic/#primitiveslider--useslider).

## API Reference

```api-props @sunglint/components#SliderProps
```

See [Slider](sym:@sunglint/components#Slider), [PrimitiveSlider](sym:@sunglint/components#PrimitiveSlider), and [useSlider](sym:@sunglint/components#useSlider) in source.
