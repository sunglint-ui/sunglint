---
title: Textarea
description: Multi-line GPU text editor with word wrapping, auto-resize, integrated SDF scrollbar, character counter, native IME.
sidebar: { order: 2 }
---

[Textarea — Counter & Cmd+Enter Submit](./_demos/textarea-basic.tsx "live group=textarea-demo tab=Basic mode=split")

[Textarea — Auto-Resize (2 to 6 Rows)](./_demos/textarea-auto-resize.tsx "live group=textarea-demo tab=Auto-Resize mode=split")

[Textarea — Drag-to-Resize Handle](./_demos/textarea-resizable.tsx "live group=textarea-demo tab=Resizable mode=split")

[Textarea — Long Text & GPU Scrollbar](./_demos/textarea-scrollable.tsx "live group=textarea-demo tab=Scrollable mode=split")

[Textarea — Validation, Read-Only & Disabled](./_demos/textarea-states.tsx "live group=textarea-demo tab=States mode=split")

## Overview

`Textarea` shares the same GPU editing core as [`Text Input`](/docs/components/input/text-input/) (`EditorTextLayout` + native IME stream) and styles its recessed box via [textareaVariants](sym:@sunglint/components#textareaVariants) (`cva`), with built-in auto-resize, interactive drag resize grips, and an analytical GPU scrollbar. Compose labels, descriptions, and live character counts around it with [Field](sym:@sunglint/components#Field) (for example `<Field label="Notes" hint={`${text().length} / 240`}>`). Pass `class` or `classList` to override container radius, border, fill, height, and canvas text font/color.

To build your own look, see [`Primitive.Input`](/docs/primitives/input/#primitiveinput).

## API Reference

```api-props @sunglint/components#TextareaProps
```

See [Textarea](sym:@sunglint/components#Textarea) and [TextBox](sym:@sunglint/components#TextBox) in source.
