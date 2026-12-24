---
title: Text Engine
description: Low-level text layout and IME editing protocol (EditorTextLayout, TextCaret, TextDirection, TextInputTarget, TextInputCommand, TextInputPreedit) powering TextBox, Input, Textarea, and CodeEditor.
sidebar: { label: "Text Engine", order: 3 }
---

The `TextEngine` is the low-level text layout & IME editing protocol in `@sunglint/ui`. It powers the unstyled [`Primitive.Input` (`TextBox`)](/docs/primitives/input/#primitiveinput) primitive and its styled presets — [`Basic Input`](/docs/components/input/text-input/), [`Textarea`](/docs/components/input/textarea/), and the [`CodeEditor`](/docs/components/data-display/code/) — instead of the [`<Text>`](/docs/text/) / [`<Paragraph>`](/docs/text/paragraph/) rendering primitives.

[TextEngine — EditorTextLayout Wrapping, Hit-Testing & Selection](./_demos/text-engine-editortextlayout-and-caret.tsx "live group=text-engine-demo tab='EditorTextLayout & Caret' mode=split")

## Protocol Exports

- [EditorTextLayout](sym:@sunglint/ui#EditorTextLayout): Wraps a text body into cached lines (`lines`, `lineWidth()`, `hit()`, `selection()`, `caret()`).
- [TextDirection](sym:@sunglint/ui#TextDirection): `"auto" | "ltr" | "rtl"` bidirectional paragraph direction.
- [TextCaret](sym:@sunglint/ui#TextCaret): `{ offset, line, x, y }` caret model in UTF-16 code units.
- [TextInputTarget](sym:@sunglint/ui#TextInputTarget) & [TextInputStreamTarget](sym:@sunglint/ui#TextInputStreamTarget): Input target and DOM/native IME composition stream (`onCommit`, `onPreedit`, `caretBounds`).
- [TextInputCommand](sym:@sunglint/ui#TextInputCommand) & [TextInputPreedit](sym:@sunglint/ui#TextInputPreedit): Typed editing commands and active UTF-16 preedit state.

For anything above this protocol you should be composing [`Primitive.Input` (`TextBox`)](/docs/primitives/input/#primitiveinput) (unstyled) or one of the styled presets — they already handle IME preedit, selection, and caret rendering for you. Reach for `TextEngine` only when building a custom editor, or an editing surface that does not fit any preset.

## API Reference

```api-props @sunglint/ui#EditorTextLayout @sunglint/ui#TextInputStreamTarget
```
