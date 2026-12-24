---
title: Progress
description: GPU-rendered determinate and indeterminate progress bar with role="progressbar", progressTrackVariants, Tailwind class/classList overrides.
sidebar: { order: 6 }
---

[Progress — Basic](./_demos/progress-basic.tsx "live group=progress-demo tab=Basic mode=split")

[Progress — Animated Updates](./_demos/progress-interactive.tsx "live group=progress-demo tab=Interactive mode=split")

[Progress — Indeterminate](./_demos/progress-indeterminate.tsx "live group=progress-demo tab=Indeterminate mode=split")

[Progress — Sizes, Variants & Tailwind Overrides](./_demos/progress-variants.tsx "live group=progress-demo tab=Variants mode=split")

## Overview

`Progress` renders a pure recessed track on top of [Primitive.Progress](sym:@sunglint/components#PrimitiveProgress), publishing `role="progressbar"` (`min` / `max` / `value`, or `"loading"` when indeterminate) across Web ARIA, macOS `AXProgressIndicator`, and Windows `UIA_ProgressBarControlTypeId`. It draws smooth analytical GPU SDF pill fills and animates determinate value changes with `canvas.animated`. Omitting `value` switches to indeterminate mode, using a GPU-clipped sliding pill bar driven by `createAnimatedValue` that automatically respects `theme.motion.reduce`. Track and indicator styling are powered by exported `cva` helpers ([progressTrackVariants](sym:@sunglint/components#progressTrackVariants) and [progressIndicatorVariants](sym:@sunglint/components#progressIndicatorVariants)); compose labels or percentage readouts alongside `<Progress>` as needed.

To build your own look, see [`Primitive.Progress`](/docs/primitives/basic/#primitiveprogress).

## API Reference

```api-props @sunglint/components#ProgressProps
```

See [Progress](sym:@sunglint/components#Progress), [PrimitiveProgress](sym:@sunglint/components#PrimitiveProgress), and [progressTrackVariants](sym:@sunglint/components#progressTrackVariants) in source.
