---
title: "Example: Liquid Glass"
description: Worked examples that build a lifting toggle, a draggable lens and a morphing search overlay from the built-in backdrop-glass presets.
sidebar: { label: "Example: Liquid Glass", order: 6 }
---

These examples use the built-in glass presets from [Backdrop Effects](/docs/styling/backdrop-effects/#built-in-glass-presets). Each one keeps glass for the moment or the element that floats, and leaves everything at rest solid.

## A toggle that turns to glass when lifted

Static elevation (`surface-base` → `surface-floating`) describes where a surface sits at rest. When an interactive control lifts above siblings during a press or drag gesture, bind `zIndex`, `transform`, and `opacity` directly from your signal:

- At rest (`lifted() === false`), the glass `<Rect>` sits at `opacity: 0` — the engine skips its `BackdropPass` completely.
- When pressed or dragged (`setLifted(true)`), `zIndex` jumps to `20`, the `<Layers>` thumb scales on the GPU, and the solid top `<Rect>` dissolves (`opacity: 1 → 0`) while the underlying glass `<Rect>` fades in (`opacity: 0 → 1`) directly over the track.

Try **clicking** or **pressing and dragging** the toggle below:

[Surface Layer Lift — Liquid Glass Toggle](./_demos/liquid-glass-toggle.tsx "live group=surface-lift-toggle tab='Liquid Glass Toggle' mode=split")

## A draggable floating lens

Apply `backdrop-glass-floating` and atomic `backdrop-*` overrides directly on a single draggable `<Row>` — **0 wrapper `<Layers>`**, **0 extra `HostNode`s**, and unclipped outer shadow. Drag the floating glass lens across the text below:

[Draggable Floating Liquid Glass Over Text](./_demos/liquid-glass-floating-lens.tsx "live group=liquid-glass-lens tab='Floating Liquid Glass' mode=split")

## A search pill that morphs into an overlay

Combine `region-*` solid panes at rest (**0 `BackdropPass` cost**) with an `<Overlay layoutId="..." clipToContent>` that FLIP-morphs a resting solid search pill directly into a centered `backdrop-glass-floating` Liquid Glass command overlay. Click **Search workspace (⌘K)** or toggle **Mode: Focal / Darkroom** below:

[Workspace Regions & Overlay layoutId Liquid Glass](./_demos/liquid-glass-workspace-overlay.tsx "live group=workspace-regions-demo tab='Workspace & Glass Overlay' mode=split")
