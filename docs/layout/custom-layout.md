---
title: Custom Layout
description: Author custom GPU layout engines and windowed virtualized viewports with Layout, defineLayoutProtocol(), resolveViewportWindow(), and createLayoutWindow().
sidebar: { order: 8 }
---

[Layout — Custom Masonry LayoutProtocol](./_demos/custom-layout-masonry.tsx "live group=custom-layout-demo tab='Custom Masonry' mode=split")

[ScrollView + defineLayoutProtocol — Windowed Virtualization](./_demos/custom-layout-viewport-protocol.tsx "live group=custom-layout-demo tab='Viewport Protocol' mode=split")

## Overview

When standard stacks, grids, and 1D `<LazyList>` are not enough, `<Layout>` and `defineLayoutProtocol()` let you plug custom two-pass GPU layout algorithms directly into Sunglint's layout engine:

- **Direct two-pass protocol (`measure` → `place`)**: Powers Sunglint's own virtualized [`Table`](/docs/components/data-display/table/) and [`TreeView`](/docs/components/data-display/tree-view/) components, and unlocks masonry grids, timelines, calendars, Gantt charts, and node graphs—with zero DOM reflows or `ResizeObserver` loops.
- **Viewport window reuse (`resolveViewportWindow()`)**: Pair `viewport.prepare()` with `resolveViewportWindow()` and `createLayoutWindow()` on `<ScrollView layout={protocol} windowRef={windowRef}>`. Expanding the visible rectangle by `overscan` yields a reusable `coverage` band: while the user scrolls inside `coverage`, Sunglint skips re-mounting and re-measuring children entirely and only translates existing GPU geometry.
- **Floating `origin` coordinates (`float64` precision)**: For million-pixel or infinite scroll extents, return `origin: { x: coverage.x, y: coverage.y }` and place children relative to `origin`. The engine subtracts `origin - scrollOffset` in `float64` before emitting GPU vertices so geometry stays crisp without `float32` jitter.
- **Child metadata channels**: Tag direct children with `layoutRole` (e.g. `"header"`, `"row"`) and `layoutData` (e.g. logical row index or coordinates) so your `measure()` and `place()` callbacks can classify and position children without extra maps.

For ready-made 1D list virtualization, see [Virtualization](/docs/layout/virtualization/).

## API Reference

```api-props @sunglint/ui#LayoutProps @sunglint/ui#LayoutProtocol
```

Custom layout helpers: [defineLayoutProtocol()](sym:@sunglint/ui#defineLayoutProtocol), [resolveViewportWindow()](sym:@sunglint/ui#resolveViewportWindow), [createLayoutWindow()](sym:@sunglint/ui#createLayoutWindow), and child metadata `layoutRole` / `layoutData` on [ViewLayoutProps](sym:@sunglint/ui#ViewLayoutProps).
