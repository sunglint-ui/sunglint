---
title: Grid
description: Two-dimensional GPU Grid and GridCell layout with fixed pixels, fr() tracks, column/row spans, and Tailwind grid utilities.
sidebar: { order: 3 }
---

[Grid — fr() Tracks, colSpan & rowSpan](./_demos/grid-bento-grid.tsx "live group=grid-demo tab='Bento Grid' mode=split")

[Grid — Fixed + Fluid fr() Track Mixing](./_demos/grid-mixed-tracks.tsx "live group=grid-demo tab='Mixed Tracks' mode=split")

[Grid — Compile-Time Tailwind Grid Utilities](./_demos/grid-tailwind-grid.tsx "live group=grid-demo tab='Tailwind Grid' mode=split")

## Overview

`Grid` and `GridCell` provide deterministic two-dimensional track layout without CSS layout reflows:

- **Track definitions (`Track`)**: Pass pixel numbers (`140`) for fixed tracks and `fr(n)` for proportional fluid tracks—for example, `columns={[140, fr(1), fr(2)]}`. Rows omitted from `rows` size automatically to the tallest cell in each row (`"auto"`).
- **Spanning cells**: Wrap spanning items in `<GridCell columnSpan={2} rowSpan={2}>`. `GridCell` is a full `Col`-like container accepting `padding`, `gap`, `align`, `justify`, and `class` styling.
- **Compile-time Tailwind utilities**: `@sunglint/tailwind` lowers `grid-cols-1`..`grid-cols-12`, `gap-*`, `gap-x-*`, `gap-y-*`, `col-span-*`, and `row-span-*` directly into typed `GridProps` and `GridCellProps`.

## API Reference

```api-props @sunglint/ui#GridProps @sunglint/ui#GridCellProps
```

Create fractional tracks with [fr()](sym:@sunglint/ui#fr) (`(weight: number) => Track`). See [Grid](sym:@sunglint/ui#Grid) and [GridCell](sym:@sunglint/ui#GridCell) in source.
