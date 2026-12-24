---
title: Text Input
description: GPU-rendered single-line text input with IME composition, selection, undo/redo, adornments.
sidebar: { order: 1 }
---

[Input — Basic & Submit](./_demos/input-basic.tsx "live group=input-demo tab=Basic mode=split")

[Input — Search, Password & Slots](./_demos/input-adornments.tsx "live group=input-demo tab=Adornments mode=split")

[Input — Compact, Default & Large](./_demos/input-sizes.tsx "live group=input-demo tab=Sizes mode=split")

[Input — Validation, Read-Only & Disabled](./_demos/input-states.tsx "live group=input-demo tab=States mode=split")

## Overview

`Input` styles its recessed field container via [inputVariants](sym:@sunglint/components#inputVariants) (`cva`) and renders single-line text directly on the GPU via `EditorTextLayout` and `TextInputStreamTarget`, giving full CJK IME composition, horizontal scroll-to-caret, selection, copy/cut/paste, and 64-step undo/redo. Wrap with [Field](sym:@sunglint/components#Field) or [Label](sym:@sunglint/components#Label) for labels and validation messages, or compose icons, clear buttons, prefixes, and suffixes inside [InputGroup](sym:@sunglint/components#InputGroup) — nested `<Input>`, `<NumberInput>`, and `<TextBox>` automatically go borderless and drive the group's focus ring. Pass `class` or `classList` to override container styles as well as canvas font and text color.

To build your own look, see [`Primitive.Input`](/docs/primitives/input/#primitiveinput).

## API Reference

```api-props @sunglint/components#InputProps @sunglint/components#InputGroupProps
```

See [Input](sym:@sunglint/components#Input), [InputGroup](sym:@sunglint/components#InputGroup), [inputVariants](sym:@sunglint/components#inputVariants), [TextBox](sym:@sunglint/components#TextBox), and [TextBoxHandle](sym:@sunglint/components#TextBoxHandle) in source.
