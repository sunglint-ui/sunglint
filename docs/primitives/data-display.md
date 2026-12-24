---
title: "Data & Display Primitives"
description: Headless tree and table.
sidebar: { label: "Data & Display", order: 7 }
---

Behaviour and accessibility with no styling. See [Using Primitives](/docs/primitives/guide/) for hosts, render-prop state and controlled values.

## `Primitive.Tree` & `useTree`

Build custom outlines or file explorers with `<Primitive.Tree>` (`role="tree"`) and `<Primitive.Tree.Item>` (`role="treeitem"`, `level`, `expanded`, `selected`, decoupled `onPress` selection and `onExpand` `expand`/`collapse` actions), or consume [useTree()](sym:@sunglint/components#useTree) directly in virtualized lists:

[Primitive.Tree — Zero-Style Hierarchical Tree](./_demos/primitive-tree.tsx "live group=tree-primitive-demo tab='Primitive.Tree' mode=split")

Ready-made: [`TreeView`](/docs/components/data-display/tree-view/).

```api-props @sunglint/components#PrimitiveTreeOwnProps @sunglint/components#PrimitiveTreeItemOwnProps
```

## `Primitive.Table`

`<Primitive.Table>` with `.Head`, `.Body` and `.Row`, or [useTable()](sym:@sunglint/components#useTable), holds sorting and row selection for a table you lay out yourself. The [Table](/docs/components/data-display/table/) page shows the styled, virtualized form.

Ready-made: [`Table`](/docs/components/data-display/table/).

```api-props @sunglint/components#PrimitiveTableOwnProps
```
