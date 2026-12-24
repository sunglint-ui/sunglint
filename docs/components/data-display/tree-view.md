---
title: Tree View
description: Virtualized GPU hierarchical tree supporting 10k+ nodes via custom layout protocol, indent guides, rotating chevrons, WAI-ARIA keyboard navigation, and checkable multi-select.
sidebar: { order: 2 }
---

[TreeView — IDE Project Explorer](./_demos/tree-view-file-explorer.tsx "live group=tree-view-demo tab='File Explorer' mode=split")

[TreeView — Checkable Multi-Select & Chevron-Only Expand](./_demos/tree-view-checkable.tsx "live group=tree-view-demo tab=Checkable mode=split")

[TreeView — 10,100 Nodes Virtualized via Custom Layout](./_demos/tree-view-10k-virtualized.tsx "live group=tree-view-demo tab='10k Virtualized' mode=split")

To build your own look, see [`Primitive.Tree`](/docs/primitives/data-display/#primitivetree--usetree).

## API

```api-props @sunglint/components#TreeViewProps
```

See [TreeView](sym:@sunglint/components#TreeView), [TreeNode](sym:@sunglint/components#TreeNode), [collectBranchIds()](sym:@sunglint/components#collectBranchIds), and [ScrollController](sym:@sunglint/ui#ScrollController) (`scrollTo`, `scrollToStart`, `scrollToEnd`). Exported `cva` variant helpers: `treeViewVariants`, `treeViewRowVariants`, `treeViewRowLabelVariants`, `treeViewEmptyVariants`, `treeViewMetaVariants`.

### Keyboard Navigation

- `ArrowDown` / `ArrowUp`: Move focus to the next / previous visible enabled node (auto-scrolls into view).
- `ArrowRight`: Expand a collapsed branch, or move into the first child of an expanded branch.
- `ArrowLeft`: Collapse an expanded branch, or jump to the parent branch.
- `Home` / `End`: Jump to the first / last visible enabled node.
- `Enter` / `Space`: Select (and activate / toggle branch on `Enter`).
- `*`: Expand all sibling branches at the current level.
- Printable characters: Typeahead jump to the next matching visible node.
