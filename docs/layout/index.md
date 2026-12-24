---
title: Layout
description: Deterministic two-pass GPU layout primitives including Row, Col, Spacer, Resizer, Grid, ScrollView, Layers, Overlay, LazyList, and custom LayoutProtocol.
---

Sunglint computes every frame with a deterministic two-pass GPU layout engine (`idealWidth` → `measure` → `place`)—no browser reflows, no CSS specificity surprises, and sub-pixel accuracy across Web and native desktop hosts.

## How the Layout Pipeline Works

1. **`idealWidth`**: Views report their preferred width before parent space allocation (enabling shrink-to-fit buttons, auto-sized popovers, and flexible `Row` items).
2. **`measure(width)`**: Parents assign a concrete width to each child and receive its settled `{ width, height }`, reading reactive signals only where needed.
3. **`place`**: Parents position measured children in local coordinates—and for custom virtualized protocols, relative to a `float64` floating `origin` so million-pixel scroll viewports never suffer from `float32` jitter.

## Layout Primitives

| Primitive | Doc | Covers |
| --- | --- | --- |
| `Col`, `Row`, `Spacer` | [Col & Row](/docs/layout/col-row/) | Linear stacks; `gap`, `justify`, `align`, `grow`, flow wrapping, `Spacer` |
| `Resizer` | [Resizer](/docs/layout/resizer/) | Zero-footprint seam resize; hover/drag hit areas; `edge="end"`, partial-seam `length`/`inset` |
| `Grid`, `GridCell` | [Grid](/docs/layout/grid/) | 2D grids; `fr()` tracks; `columnSpan`/`rowSpan` |
| `ScrollView` | [ScrollView](/docs/layout/scrollview/) | Headless scroll viewports; `createScrollController()`; reactive metrics; SDF scrollbars |
| `Layers` | [Layers](/docs/layout/layers/) | Local multi-layer composition; `overlay`/`matchParent` sizing; `pointerEvents="box-none"`; sibling `zIndex` |
| `Overlay` | [Overlays](/docs/layout/overlays/) | Scene-level floating layers; `anchor`/`point`/`viewport`/`center` placement; out-paint, modal backdrop & dismissal |
| `LazyList` | [Virtualization](/docs/layout/virtualization/) | 10k+ row/column 1D virtualization; Fenwick-tree $O(\log N)$ `scrollTo(key)`; variable-size overscan |
| `Layout` (custom protocol) | [Custom Layout](/docs/layout/custom-layout/) | `defineLayoutProtocol()`; `resolveViewportWindow()`; `float64` floating `origin`; `layoutRole`/`layoutData` |
| `Collapse` | [Animation](/docs/animation/transitions/) | Animated height collapse without re-wrapping inner text |

## Shared Interaction & Container Channels

Layout containers (`Col`, `Row`, `Grid`, `GridCell`, `Layers`, `Layout`) natively inherit [`Views.InteractionProps` and `Views.ContainerProps`](/docs/rendering/#the-three-shared-prop-contracts), so any layout container can participate directly in `interact` subscriptions, Web event sugars (`onClick`, `onKeyDown`, `onFocus` / `onBlur`, `onPointerEnter` / `onPointerLeave`), `tabIndex` / `focusRef`, `selectionScope`, and `accessibility` without extra wrapper elements.
