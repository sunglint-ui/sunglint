---
title: Radio Group
description: Accessible single-choice radio group with animated vector indicator, arrow-key navigation, composable children.
sidebar: { order: 7 }
---

[RadioGroup — Basic](./_demos/radio-group-basic.tsx "live group=radio-demo tab=Basic mode=split")

[RadioGroup — Horizontal Orientation](./_demos/radio-group-horizontal.tsx "live group=radio-demo tab=Horizontal mode=split")

[RadioGroup — Selectable Cards](./_demos/radio-group-cards.tsx "live group=radio-demo tab=Cards mode=split")

[RadioGroup — Disabled & Invalid](./_demos/radio-group-states.tsx "live group=radio-demo tab=States mode=split")

## Overview

`RadioGroup` and `Radio` are built on [Primitive.RadioGroup](sym:@sunglint/components#PrimitiveRadioGroup) and [Primitive.Radio](sym:@sunglint/components#PrimitiveRadio), exporting [radioGroupVariants](sym:@sunglint/components#radioGroupVariants) and [radioIndicatorVariants](sym:@sunglint/components#radioIndicatorVariants) with WAI-ARIA roving arrow-key navigation (`Arrow` keys, `Home`, `End`, skipping disabled options). Each `Radio` draws a spring-animated vector dot (`canvas.animated`) that scales cleanly with indicator size overrides and supports `text-*` dot coloring. Compose inline labels with [Label](sym:@sunglint/components#Label), or pass `children` and card classes directly to `<Radio>` to build rich selectable cards.

To build your own look, see [`Primitive.RadioGroup` & `Primitive.Radio`](/docs/primitives/basic/#primitiveradiogroup--primitiveradio).

## API Reference

```api-props @sunglint/components#RadioGroupProps @sunglint/components#RadioProps
```

See [RadioGroup](sym:@sunglint/components#RadioGroup), [Radio](sym:@sunglint/components#Radio), [PrimitiveRadioGroup](sym:@sunglint/components#PrimitiveRadioGroup), and [PrimitiveRadio](sym:@sunglint/components#PrimitiveRadio) in source.
