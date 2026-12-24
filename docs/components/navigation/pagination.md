---
title: Pagination
description: Accessible pagination landmark (role="navigation", aria-current="page") — the built-in <Pagination> continuous-tape strip, driven by createPagination().
sidebar: { order: 3 }
---

[Icon Buttons + Built-in <Pagination> Strip via createPagination()](./_demos/pagination-with-icon-buttons.tsx "live group=pagination-demo tab='With Icon Buttons' mode=split")

To build your own look, see [`Primitive.Pagination`](/docs/primitives/navigation/#primitivepagination).

## API

`<Pagination>` renders the central continuous-tape viewport (`role="navigation"`, `current="page"`) with a stationary solid indicator capsule, drag-scrubbing, and inline page-jump editing, meant to be paired with any icon `<Button>` or styled via `cva`.

```api-props @sunglint/components#PaginationProps @sunglint/components#CreatePaginationOptions @sunglint/components#PaginationController
```

See [Pagination](sym:@sunglint/components#Pagination) and [createPagination()](sym:@sunglint/components#createPagination). Exported `cva` variant helpers: `paginationVariants`, `paginationItemVariants`, `paginationItemLabelVariants`, `paginationActivePillVariants`.
