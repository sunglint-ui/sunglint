---
title: Layers
description: Local multi-layer GPU composition with Layers sizing modes (ordinary, overlay, matchParent), pointer passthrough, and sibling zIndex paint order.
sidebar: { order: 5 }
---

[Layers — Sizing & Pointer Passthrough](./_demos/layers-layers.tsx "live group=layers-demo tab=Layers mode=split")

[Layers — Sibling zIndex Paint Order](./_demos/layers-zindex.tsx "live group=layers-demo tab=zIndex mode=split")

## Overview

Sunglint composes local overlapping GPU layers inside any container with hardware rounded-rect clipping and independent hit-testing:

1. **`<Layers>` (local multi-layer stack)**: Stacks children inside a single box (Sunglint's equivalent of CSS `position: relative` + `absolute` layers).
   - **Ordinary children** (no `sizing` prop) establish the container's measured dimensions and support proportional sizes like `width="100%"`.
   - **`sizing="overlay"`** children (or `class="absolute"`) measure *after* ordinary children and keep their own intrinsic, explicit, or single-axis proportional size (e.g. `width={10} height="100%"`)—ideal for floating badges, corner close buttons, and [`ScrollView`](/docs/layout/scrollview/) scrollbars.
   - **`sizing="matchParent"`** children (or `class="absolute inset-0"`) stretch to fill the container's settled bounds—ideal for backdrops, scrims, and selection highlights. For backdrop effects, bind `backdrop-blur-*` / `backdrop-glass*` directly on any box host (see [Backdrop Effects](/docs/styling/backdrop-effects/)).
   - Use **`pointerEvents="box-none"`** on transparent overlay rows so empty space passes pointer events through to lower layers while interactive descendants still receive input.
2. **`zIndex` (sibling paint order)**: Overrides the paint and hit-test order among siblings inside the same container without moving nodes in the JSX tree.

For scene-level floating layers that escape parent clips and scroll viewports (popovers, menus, dialogs, drawers, toasts, and tooltips), see [Overlays](/docs/layout/overlays/).

## API Reference

```api-props @sunglint/ui#LayersProps @sunglint/ui#LayerChildProps
```

Hit-testing and stacking (`pointerEvents`, `zIndex`) are inherited from [ViewLayoutProps](sym:@sunglint/ui#ViewLayoutProps). See [Layers](sym:@sunglint/ui#Layers) in source.
