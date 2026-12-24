---
title: ScrollView
description: Headless GPU scroll viewport with createScrollController(), reactive scroll metrics, zero-layout GPU sticky headers, elastic overscroll rubber-banding, and custom SDF scrollbars.
sidebar: { order: 4 }
---

[ScrollView — Controller & Metrics](./_demos/scrollview-controller.tsx "live group=scrollview-demo tab=Controller mode=split")

[ScrollView — Custom Floating GPU SDF Scrollbar](./_demos/scrollview-gpu-scrollbar.tsx "live group=scrollview-demo tab='GPU Scrollbar' mode=split")

[ScrollView — Horizontal Strip](./_demos/scrollview-horizontal.tsx "live group=scrollview-demo tab=Horizontal mode=split")

[ScrollView — GPU Sticky Section Headers & Overscroll Bounces](./_demos/scrollview-sticky-and-bounces.tsx "live group=scrollview-demo tab='Sticky & Bounces' mode=split")

## Overview

`ScrollView` is a **headless GPU scroll viewport**—it clips its children, routes wheel/trackpad/drag gestures, and publishes live scroll geometry through `createScrollController()` without injecting platform-specific scrollbar chrome.

- **Headless by design**: Components like [`Select`](/docs/components/input/select/) layer a custom floating GPU SDF scrollbar over `ScrollView` using `Layers` + `sizing="overlay"` + `controller.metrics`. When `metrics.maxOffset <= 0.5`, the scrollbar hides itself and switches to `pointerEvents="none"`.
- **Zero-rerender metrics**: `controller.metrics` and `controller.horizontalMetrics` are fine-grained signals (`offset`, `maxOffset`, `viewportHeight`, `contentHeight`). Reading them inside `Rect.draw` repaints only the scrollbar quad at display refresh rate with zero layout passes.
- **Horizontal axis**: `ScrollView` stacks its direct children vertically like a `Col` on every axis. When using `axis="horizontal"` or `axis="both"`, place a `<Row>` inside the `ScrollView` to lay out wide content horizontally.
- **Programmatic scrolling**: Pass a stable `id` to any descendant and call `controller.scrollTo(id, { align: "nearest" | "start" | "center" | "end" })`—this is how `Select` keeps the keyboard-highlighted option visible as you step with arrow keys.
- **Zero-layout GPU sticky headers**: Set `sticky="top"` or `sticky="bottom"` (or `class="sticky top-0"`, `class="sticky top-4"`, `class="sticky bottom-0"`) on section headers or direct `ScrollView` children. Sticky offsets clamp directly inside the GPU anchor matrix during scrolling—keeping scroll frames layout-free, pushing headers out cleanly at section boundaries, and keeping hit-testing aligned above scrolled rows.
- **Elastic overscroll (`bounces`)**: Enable `bounces` on `ScrollView` or `LazyList` to apply non-linear `rubberBand()` resistance when dragging past scroll boundaries and spring back smoothly on release (automatically snapping cleanly when `theme.motion.reduce` is active).

## API Reference

```api-props @sunglint/ui#ScrollViewProps @sunglint/ui#ScrollController
```

Create controllers with [createScrollController()](sym:@sunglint/ui#createScrollController). Child pinning uses `sticky` / `stickyOffset` on [ViewLayoutProps](sym:@sunglint/ui#ViewLayoutProps) (also compiled from Tailwind `sticky top-*` / `sticky bottom-*`).
