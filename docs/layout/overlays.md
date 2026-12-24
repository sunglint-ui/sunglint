---
title: Overlays
description: Scene-level floating GPU overlays with anchored, point, viewport, and centered placement, automatic edge flipping, out-paint surfaces, backdrop blur, and dismissal.
sidebar: { order: 6 }
---

[Overlays — Anchored Popover & Out-paint](./_demos/overlays-anchored.tsx "live group=overlays-demo tab='Anchored Popover' mode=split")

[Overlays — Modal & Viewport Placements](./_demos/overlays-viewport-modal.tsx "live group=overlays-demo tab='Modal & Viewport' mode=split")

## Overview

`<Overlay>` promotes a subtree to a **scene-level floating layer** above all parent clips and scroll containers. It is the single foundation powering Sunglint's [Overlays](/docs/components/overlays/tooltip/) (`Tooltip`, `ContextMenu`, `Drawer`, `CommandDialog`, `Toast`) as well as [`Dialog`](/docs/components/overlays/dialog/), [`DropdownMenu`](/docs/components/overlays/dropdown-menu/), [`Select`](/docs/components/input/select/), [`DatePicker`](/docs/components/input/date-picker/), and [`ColorPicker`](/docs/components/input/color-picker/).

- **Five placement modes (`placement`)**:
  - `kind: "anchor"` — Attach `anchorRef={anchor}` (from `createOverlayAnchor()`) to a trigger and pass `placement={{ kind: "anchor", anchor, side: "bottom", align: "start", gap: 4 }}`. Pair with `createGeometry(anchor)` to match trigger width dynamically.
  - `kind: "point"` — Position at pointer coordinates `{ x, y }` (used by [`ContextMenu`](/docs/components/overlays/context-menu/)).
  - `kind: "viewport"` — Align to viewport corners or edges with `horizontal` / `vertical`, `margin`, and optional `fill="width" | "height" | "both"` (used by [`Drawer`](/docs/components/overlays/drawer/) and [`Toast`](/docs/components/overlays/toast/)).
  - `kind: "center"` — Center inside the viewport (used by [`Dialog`](/docs/components/overlays/dialog/) and [`CommandDialog`](/docs/components/overlays/command/)).
  - `kind: "absolute"` — Place at explicit scene coordinates `{ x, y }`.
- **Auto-flip & out-paint**: Anchored overlays automatically flip sides when constrained by viewport space, render unclipped shadows outside their content clip, and expand onto the host's out-paint overlay surface when available (pass `clipToContent` to confine them inside the content viewport).
- **Modal isolation, optical backdrops & shared-element FLIP**: Set `modal` to trap background interaction and isolate accessibility tree hierarchy, `backdrop` for a scrim fill, `backdropClass` (e.g. `backdropClass="backdrop-blur-[2px]"`) to blur the modal scrim, `class="backdrop-glass-floating ..."` to apply a backdrop effect directly onto the overlay panel (with unclipped outer shadows), `layoutId` / `layoutTransition` to FLIP-morph a resting solid host directly into an elevated overlay panel, or `interactive={false}` for passive non-interactive overlays like tooltips.
- **Dismissal & deadlock freedom**: `dismissOnBackdrop`, `dismissOnBlur`, and `dismissOnEscape` route outside clicks, blur, and `Escape` to `onDismiss(reason)` while keeping the overlay mounted until its `transition.exit` finishes. Empty modal overlays with both `dismissOnBackdrop={false}` and `dismissOnEscape={false}` still yield to `Escape` automatically to prevent modal deadlocks, and clicking the anchor itself does not trigger an `"outside"` dismissal.

For local stacking within a single container (`sizing="overlay"`, `sizing="matchParent"`, `zIndex`), see [Layers](/docs/layout/layers/).

## API Reference

```api-props @sunglint/ui#OverlayProps
```

See [Overlay](sym:@sunglint/ui#Overlay), [OverlayPlacement](sym:@sunglint/ui#OverlayPlacement), and [createOverlayAnchor](sym:@sunglint/ui#createOverlayAnchor) in source.
