---
title: Select
description: Accessible GPU-rendered dropdown select with anchored Overlay out-paint, grouped options, scrollable menu, and full keyboard/typeahead navigation.
sidebar: { order: 7 }
---

[Select — Basic](./_demos/select-basic.tsx "live group=select-demo tab=Basic mode=split")

[Select — Grouped Options & Descriptions](./_demos/select-groups.tsx "live group=select-demo tab=Groups mode=split")

[Select — Long Scrollable List & Typeahead](./_demos/select-scrollable.tsx "live group=select-demo tab=Scrollable mode=split")

[Select — Sizes, Disabled & Invalid](./_demos/select-states.tsx "live group=select-demo tab=States mode=split")

[Select — Compound Composition & Overlay Overrides](./_demos/select-compound-and-styled.tsx "live group=select-demo tab='Compound & Styled' mode=split")

## Overview

`Select` can be composed modularly (`Select` + `SelectTrigger` + `SelectValue` + `SelectOverlay` + `SelectItem` / `SelectGroup` / `SelectLabel` / `SelectSeparator`) or used in shorthand mode with `options`. `SelectOverlay` is built on `OverlayPanel`, so passing `class` (such as `bg-surface/85` or `surface-floating rounded-2xl`) overrides the popup surface directly while preserving automatic edge flipping, scrolling inside `maxHeight`, and full keyboard/typeahead navigation (`Enter`, `Space`, `ArrowDown`, `ArrowUp`, `Home`, `End`, `Escape`).

To build your own look, see [`Primitive.Select`](/docs/primitives/input/#primitiveselect).

## API Reference

```api-props @sunglint/components#SelectProps @sunglint/components#SelectTriggerProps @sunglint/components#SelectValueProps @sunglint/components#SelectOverlayProps @sunglint/components#SelectItemProps
```

Compound grouping helpers ([SelectGroup](sym:@sunglint/components#SelectGroup), [SelectLabel](sym:@sunglint/components#SelectLabel), [SelectSeparator](sym:@sunglint/components#SelectSeparator)) also accept `class` / `classList` overrides; styling exports [selectTriggerVariants](sym:@sunglint/components#selectTriggerVariants), [selectValueVariants](sym:@sunglint/components#selectValueVariants), [selectItemVariants](sym:@sunglint/components#selectItemVariants), and [selectItemLabelVariants](sym:@sunglint/components#selectItemLabelVariants).
