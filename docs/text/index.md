---
title: Text
description: Single-style GPU text labels, shared content model, and typography props.
sidebar: { label: "Text", order: 1 }
---

Sunglint separates text rendering into **zero-overhead single-style labels (`<Text>`)**, **rich copyable multi-run text (`<Paragraph>`)**, and the **low-level text layout & IME editing protocol (`TextEngine`)**:

- **`<Text>`** automatically uses a fast single-style glyph line path for simple UI labels, and upgrades seamlessly to the full paragraph engine whenever you pass `runs`, `selectable`, `align`, `direction`, `letterSpacing`, `tabularNums`, `underline`, `strikethrough`, or bidirectional text.
- **`<Paragraph>`** always runs the full paragraph engine — see the [Paragraph](/docs/text/paragraph/) page for rich runs and inline links.
- **`TextEngine`** is the low-level protocol powering custom editors — see the [Text Engine](/docs/text/text-engine/) page for `EditorTextLayout`, `TextInputTarget` and the rest.

[Text — Weight, Tabular Nums, Wrapping & Ellipsis](./_demos/text-text-and-typography.tsx "live group=text-demo tab='Text & Typography' mode=split")

## Content Sources

Write plain text between the tags of `Text` or `Paragraph`, or pass a `text` string. In `<Text>Count: {count()}</Text>`, the compiler binds the body to one text property on the existing host. Numbers contribute their decimal text, and `null`, `undefined` and booleans contribute an empty string. JSX folds indentation across lines. An explicit string expression preserves its whitespace. Use one content source per host. A component can forward its reactive label with `<Text>{props.children}</Text>`. Read the prop inside the binding so it tracks subsequent values.

## API Reference

```api-props @sunglint/ui#TextProps @sunglint/ui#TextRun
```

See also [Text](sym:@sunglint/ui#Text) and [Paragraph](sym:@sunglint/ui#Paragraph). Paragraph-specific props (`rendering`, `measureInsetLeft`, `drawBackground`) and the low-level `TextEngine` protocol live on their own pages — see [Paragraph](/docs/text/paragraph/) and [Text Engine](/docs/text/text-engine/).
