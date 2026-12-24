---
title: Paragraph
description: Rich copyable multi-run text (Paragraph) with selectable defaults, mixed TextRun arrays, inline href links, glyph-atlas control, and custom backdrop hooks.
sidebar: { label: "Paragraph", order: 2 }
---

`<Paragraph>` always runs the full paragraph engine: selection defaults to enabled, mixed `TextRun` arrays are first-class, inline `href` links are activatable, and it owns wrapping, selection and link activation across the entire body. Use it when you need **selectable, mixed-style text**; use [`<Text>`](/docs/text/) for simple single-style labels.

Both `<Text>` and `<Paragraph>` share the same [Content Sources](/docs/text/#content-sources) model — a text body, an explicit `text` string, or a `runs` array all follow the same path. Only the defaults differ (see the [API Reference](/docs/text/) on the Text page).

Inside a `Paragraph`, mix plain text with inline `<Text>` spans. Each span accepts the run fields `font`, `color`, `href`, `underline` and `strikethrough`. The compiler emits the same `TextRun[]` that you can supply via `runs`. Use `{" "}` to preserve a space at a JSX line break.

[Paragraph — Selectable Runs, Inline Links & drawBackground](./_demos/paragraph-paragraph-and-links.tsx "live group=text-demo tab='Paragraph & Links' mode=split")

## API Reference

```api-props @sunglint/ui#ParagraphProps @sunglint/ui#TextRun
```

See [Paragraph](sym:@sunglint/ui#Paragraph) in source. Shared typography props (`runs`, `align`, `lineHeight`, `maxLines`, `overflow`, `letterSpacing`, `whiteSpace`, `textTransform`, `tabularNums`, `onLink`, …) behave identically to the [Text](/docs/text/#api-reference) page.
