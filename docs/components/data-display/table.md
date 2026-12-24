---
title: Table
description: High-performance GPU data table built on Sunglint's custom layout protocol with 10k+ row virtualization, zero-tear sticky horizontal-synced headers, column drag resizing, sorting, row selection, and modular shadcn-style subcomponents.
sidebar: { order: 1 }
---

[Table — Sortable Columns & Custom Cells](./_demos/table-basic.tsx "live group=table-demo tab=Basic mode=split")

[Table — Modular Subcomponents & Custom Class Overrides](./_demos/table-modular.tsx "live group=table-demo tab=Modular mode=split")

[Table — Multi-Select & Column Drag Resizing](./_demos/table-selection-and-resize.tsx "live group=table-demo tab='Selection & Resize' mode=split")

[Table — 10,000 Rows with Custom 2D Virtualized Layout](./_demos/table-10k-virtualized.tsx "live group=table-demo tab='10k Virtualized' mode=split")

[Table — Live Filtering & Empty State](./_demos/table-filter-and-empty.tsx "live group=table-demo tab='Filter & Empty' mode=split")

To build your own look, see [`Primitive.Table`](/docs/primitives/data-display/#primitivetable).

## API

`Table` supports two authoring modes:
1. **Virtualized data mode** — pass `columns` and `data` for 10k+ row virtualization, sorting, selection, and drag-resizable headers.
2. **Modular composition mode** — compose `<TableHeader>`, `<TableBody>`, `<TableFooter>`, `<TableRow>`, `<TableHead>`, `<TableCell>`, and `<TableCaption>` as `children` for custom declarative tables with full `class` / `classList` overrides.

### Keyboard

When rows are actionable (`onRowClick`, or `selectionMode` `"single"` / `"multiple"`), the rows share one `Tab` stop with a row cursor, so `Tab` does not walk row by row. Sortable headers and row checkboxes remain their own stops (clicking a checkbox does not move the cursor).

| Key | Action |
| --- | --- |
| `ArrowUp` / `ArrowDown` | Move the cursor and scroll it into view |
| `Home` / `End` | Move to the first / last row |
| `Enter` | Same as clicking the row |
| `Space` | `"multiple"`: toggle the row (`Shift` extends the range). Otherwise same as `Enter` |

```api-props @sunglint/components#TableProps @sunglint/components#TableColumn
```

See [Table](sym:@sunglint/components#Table), [TableRow](sym:@sunglint/components#TableRow), [TableHead](sym:@sunglint/components#TableHead), [TableCell](sym:@sunglint/components#TableCell), and [ScrollController](sym:@sunglint/ui#ScrollController) (`scrollTo`, `scrollToStart`, `scrollToEnd`, `scrollToOffset`). Exported `cva` variant helpers: `tableVariants`, `tableHeaderVariants`, `tableHeaderCellVariants`, `tableHeaderCellLabelVariants`, `tableRowVariants`, `tableCellVariants`, `tableCellLabelVariants`, `tableFooterVariants`, `tableCaptionVariants`, `tableCaptionLabelVariants`, and `tableEmptyVariants`.
