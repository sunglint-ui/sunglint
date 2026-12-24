---
title: Heading
description: Semantic heading component (Heading / Primitive.Heading, h1–h6) with compiled headingVariants scale and role="heading" accessibility.
sidebar: { order: 4 }
---

[Heading / Primitive.Heading — Levels 1 through 6](./_demos/heading-levels.tsx "live group=heading-demo tab='Headings (h1–h6)' mode=split")

## Overview

`<Heading>` (also exported as `<Primitive.Heading>`) renders semantic `h1`–`h6` headings (`level={1 | 2 | 3 | 4 | 5 | 6}`, defaults to `2`) with `accessibility({ role: "heading", level, label })` and the compiled [headingVariants](sym:@sunglint/components#headingVariants) typography scale. Override classes with `class="..."`, or pass `unstyled` to style cleanly from scratch.

For ordinary body/UI text and rich copyable multi-run prose, see [`<Text>`](/docs/text/) and [`<Paragraph>`](/docs/text/paragraph/) in `@sunglint/ui`. Inside interactive controls such as `<Button>` or `<Primitive.Button>`, pass `accessibility={false}` on nested `<Text>` so assistive tools read the parent control label cleanly.

## API Reference

```api-props @sunglint/components#HeadingProps
```

See [Heading](sym:@sunglint/components#Heading) and [headingVariants](sym:@sunglint/components#headingVariants) in source.
