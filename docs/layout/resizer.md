---
title: Resizer
description: Zero-footprint overlay seam resizer for Row and Col layouts with hover/drag hit areas, edge direction, partial-seam regions, and on-demand handle rendering.
sidebar: { order: 2 }
---

[Row + Resizer — Collapsible Resizable Sidebar](./_demos/resizer-horizontal-sidebar.tsx "live group=resizer-demo tab='Horizontal Sidebar' mode=split")

[Resizer — Partial-Seam On-Demand Handle](./_demos/resizer-on-demand-handle.tsx "live group=resizer-demo tab='On-Demand Handle' mode=split")

[Col + Resizer — Bottom Terminal Drawer (edge='end')](./_demos/resizer-vertical-drawer.tsx "live group=resizer-demo tab='Vertical Drawer' mode=split")

[Seam & DropSlot — Zero-Shift Block Inserter + DnD Reorder](./_demos/resizer-block-inserter-and-dropslot.tsx "live group=resizer-demo tab='Block Inserter & DropSlot' mode=split")

## Overview

`Resizer` is a composable, zero-footprint seam resizer designed to drop directly between sibling views inside `Row` or `Col`—without wrapping your layout in a dedicated split container:

- **Zero layout footprint & gap-neutrality**: Takes `0px` along the stack axis (`width=0` in `Row`, `height=0` in `Col`) and marks `layoutRole="seam"` so parent `gap` spacing is never doubled—seams automatically center themselves in the gap between adjacent siblings.
- **Overlay hit zone (`zIndex=1`)**: Floats above sibling panes and straddles the seam by `hitSize` (default `8px`), automatically managing `ew-resize` / `ns-resize` cursors, pointer capture, and keyboard arrow nudging.
- **Non-destructive collapsing**: Put a sidebar and its `<Resizer>` inside `<Show when={open()}>` inside a plain `<Row>`—the main workspace pane stays mounted and never loses scroll offset or text focus when the sidebar toggles.
- **On-demand & partial-seam handles**: Pass a render function child `({ hovered, dragging, focused, pointerOffset, length }) => Child` together with `length` or `inset` to listen only on a specific region of the border and mount custom handle chrome strictly when needed.
- **Shared seam primitives (`<Seam>`, `<DropSlot>`)**: Reuse the same zero-footprint straddling layout protocol for hover-revealed `+` block inserters, edge reveal strips, gap-neutral `<Separator seam />` hairlines, and jitter-free DnD list/kanban insertion indicators (`<DropSlot />`).

## API Reference

### `Resizer`

```api-props @sunglint/ui#ResizerProps
```

### `Seam` & `DropSlot`

```api-props @sunglint/ui#SeamProps @sunglint/ui#DropSlotProps
```

See [Resizer](sym:@sunglint/ui#Resizer), [Seam](sym:@sunglint/ui#Seam), and [DropSlot](sym:@sunglint/ui#DropSlot) in source.
