---
title: FLIP & Shared Elements
description: GPU-anchored FLIP layoutTransition and shared-element layoutId handoffs in @sunglint/ui — zero-layout-pass position/size interpolation and scene-space handoffs.
sidebar: { label: "FLIP & Shared Elements", order: 3 }
---

`layoutTransition` and `layoutId` are the **post-layout** half of the animation story: layout moves and shared-element handoffs interpolate on GPU presentation anchors with **zero follow-up layout passes**. The browser/host layout still runs once per frame — Sunglint simply does not re-record everything downstream of it when only layout geometry changed.

[Animation — FLIP layoutTransition & Shared-Element layoutId](./_demos/layout-transition-flip-and-layoutid.tsx "live group=layout-transition-demo tab='FLIP & layoutId' mode=split")

## How FLIP Works

1. Layout resolves the new box; the host publishes the node's new `bounds` and the parent's space matrix.
2. `paint-tree.ts` resolves `layoutTransition` + `layoutId` into `ResolvedLayoutTransition` (`animation`, `size`, `handoffOnly`).
3. For each FLIP-bound node, the previous snapshot (or the departed `layoutId` rect, when the node is fresh) is compared against the new bounds. If the box moved, the node enters the FLIP group with `x`/`y`/`scaleX`/`scaleY` animation tracks starting from the inverse of that delta.
4. The animation tracks are composited into the paint node — the view keeps its layout position while the visual interpolates. Interrupting the layout pass (e.g. resizing ancestors) never causes the GPU interpolation to lag, because the GPU anchor is driven independently of layout.

`layoutTransition` defaults: `true` → `{ durationMs: 240, easing: "ease-out" }`; `false` disables; `{ mode: "position" | "size" }` selects only position (default `"size"`, animates both position and size); `{ scope: "all" | "handoff" }` — `"all"` (default) animates in-place moves and `layoutId` handoffs; `"handoff"` animates only handoffs so ancestors resizing never produces lag.

## Shared Elements — layoutId

A view with `layoutId` hands its scene-space bounds to the next node mounted with the same id — the previous node's rect is published to the `departedLayoutIds` map and the fresh node animates from that rect. This works across `For`/`Show` swaps and **root ↔ `<Overlay>` expansions** (the overlay's root node carries the same `layoutId`), including the shared-element tab pill in the demo above. When a view with `layoutId` unmounts, its rect is remembered so the successor can interpolate from that position — `<Overlay>` children participate the same way.

## API Reference

```api-props @sunglint/ui#LayoutTransitionSpec
```

## Reduced Motion & Degraded Frames

FLIP is fully suppressed under `theme.motion.reduce` (and scene degradation) — the layout anchor clears immediately and no FLIP tracks are recorded. See the [Reduced Motion](/docs/animation/transitions/#reduced-motion--degraded-frames) section in Transitions for the full picture.
