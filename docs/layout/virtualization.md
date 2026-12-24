---
title: Virtualization
description: Virtualize 10,000+ variable-size rows or columns with LazyList, Fenwick-tree prefix sums, O(log N) scrollTo(itemKey), and stable host reuse.
sidebar: { order: 7 }
---

[LazyList — 10,000 Variable-Height Virtualized Rows](./_demos/virtualization-lazylist-10k-rows.tsx "live group=virtualization-demo tab='LazyList (10k Rows)' mode=split")

## Overview

`<LazyList>` is Sunglint's built-in 1D virtualized scroll list for large variable-size datasets (logs, feeds, chats, file explorers) without writing a custom layout engine:

- **Block Fenwick-tree indexing ($O(\log N)$)**: Rows are grouped into blocks backed by a Fenwick tree of block extents. Looking up any item key and its scroll offset prefix sum takes $O(\log N)$ time, so `controller.scrollTo(itemKey)` can jump directly to row #5,000 even before that row has ever mounted.
- **Variable-size measurement & overscan**: Supply `estimatedItemHeight` (or `estimatedItemWidth`) and `overscan` to control the pre-mounted buffer outside the visible viewport. Once a row mounts, its exact measured extent patches the Fenwick tree automatically.
- **Multi-axis support**: Works along `"vertical"`, `"horizontal"`, or `"both"` axes and shares the same `createScrollController()` metrics and scrollbar APIs as [`ScrollView`](/docs/layout/scrollview/).
- **Stable host identity**: A mounted row preserves its GPU host node and internal state while its `itemKey`, item identity, and `renderItem` function stay the same. Replacing `renderItem` starts fresh row setups and invalidates sizes measured by the previous renderer.

Need 2D virtualization, sticky grouped headers, masonry grids, timelines, or node graphs? Build directly on [`defineLayoutProtocol()`](/docs/layout/custom-layout/).

## API Reference

```api-props @sunglint/ui#LazyListProps
```

See [LazyList](sym:@sunglint/ui#LazyList) and [createScrollController](sym:@sunglint/ui#createScrollController) in source.
