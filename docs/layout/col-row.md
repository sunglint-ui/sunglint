---
title: Col & Row
description: Linear stack primitives (Col, Row, and Spacer) with main-axis justify, cross-axis align, gap, padding, and proportional grow.
sidebar: { order: 1 }
---

[Col & Row — Horizontal Row (justify & align)](./_demos/col-row-row.tsx "live group=col-row-demo tab=Row mode=split")

[Col & Row — Vertical Col (justify & align)](./_demos/col-row-col.tsx "live group=col-row-demo tab=Col mode=split")

[Col & Row — Spacer & Proportional grow](./_demos/col-row-spacer-and-grow.tsx "live group=col-row-demo tab='Spacer & Grow' mode=split")

[Col & Row — Wrapping Row (flex-wrap, gap-x & gap-y)](./_demos/col-row-wrap.tsx "live group=col-row-demo tab=Wrap mode=split")

[Col & Row — Native InteractionProps & ContainerProps](./_demos/col-row-native-interaction.tsx "live group=col-row-demo tab='Native Interaction' mode=split")

## Overview

`Col`, `Row`, and `Spacer` are Sunglint's core linear layout primitives:

- **Main & cross axes**: `Row` places children horizontally; `Col` places children vertically. Control item spacing with `gap` (`class="gap-3"`) or independent `columnGap` / `rowGap` (`class="gap-x-3 gap-y-2"`), main-axis distribution with `justify` (`class="justify-between"`), and cross-axis alignment with `align` (`class="items-center"`).
- **Flow wrapping**: Pass `wrap` (`class="flex-wrap"`) on `Row` to wrap overflowing chips, tags, filter bars, and responsive toolbars onto subsequent horizontal lines, applying `justify`, `align`, and `grow` independently per line.
- **Default cross-axis alignment**: `Col` defaults to `align="stretch"` so child rows and inputs automatically fill the column's width, while `Row` defaults to `align="start"` so inline badges and controls keep their intrinsic height unless `align="center"` or `align="stretch"` is specified.
- **Flexible growth & percentages**: Assign `grow={n}` (`class="flex-1"` for `grow={1}`) to divide spare main-axis space proportionally, or pass percentage sizes like `width="100%"` / `width="50%"` (`class="w-full"` / `class="w-1/2"`).
- **`Spacer`**: Inserts an invisible flexible spring (`grow={1}` by default, optional `minLength`) that pushes trailing elements to the far end of toolbars and headers.

## API Reference

```api-props @sunglint/ui#RowProps @sunglint/ui#ContainerProps @sunglint/ui#SpacerProps
```

`<Col>` accepts [ContainerProps](sym:@sunglint/ui#ContainerProps), which extends [ViewLayoutProps](sym:@sunglint/ui#ViewLayoutProps) and [InteractionProps](sym:@sunglint/ui#InteractionProps) (see [Rendering](/docs/rendering/) and [Interaction](/docs/interaction/)).
