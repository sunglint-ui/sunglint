---
title: Markdown & LaTeX Math
description: GPU-native CommonMark and GFM renderer with virtualized LazyMarkdown, and plugins for LaTeX math and Mermaid diagrams.
sidebar: { order: 11 }
---

[Markdown — Rich GFM, Alerts, Code Meta, Details & LaTeX Math](./_demos/markdown-rich-and-math.tsx "live group=markdown-demo tab='Markdown & GFM' mode=split")

[LaTeX Math — Standalone MathBlock & MathView Typography](./_demos/markdown-streaming-and-mathblock.tsx "live group=markdown-demo tab='LaTeX Math' mode=split")

## Overview

`@sunglint/components` renders Markdown natively onto Sunglint's GPU text and vector pipeline with full cross-block text selection and zero DOM overhead:

- **`<Markdown>` & `<LazyMarkdown>`**: [Markdown](sym:@sunglint/components#Markdown) mounts compact documents inline; [LazyMarkdown](sym:@sunglint/components#LazyMarkdown) virtualizes large documents (100k+ words) over `LazyList` with lazy per-row `DocumentBox` signals, preserving cross-block drag selection even across window eviction.
- **Parser**: [parseMarkdown](sym:@sunglint/components#parseMarkdown) covers CommonMark, GFM, LaTeX math, YAML frontmatter, footnotes, and safe inline HTML (`<details>`, `<kbd>`, `<sub>`, `<sup>`, `<mark>`). Pass its result as `document` to parse somewhere else, like a worker. A block that comes out the same keeps its mounted view.
- **Navigation & Split Sync**: [extractMarkdownHeadings](sym:@sunglint/components#extractMarkdownHeadings) derives `#slug` outline targets, and [createHeadingSlugger](sym:@sunglint/components#createHeadingSlugger) makes the same slugs from heading text, while [extractMarkdownBlockAnchors](sym:@sunglint/components#extractMarkdownBlockAnchors) + [findBlockAnchorForLine](sym:@sunglint/components#findBlockAnchorForLine) map source line numbers to virtualized block keys in O(log B).
- **Pure-TS LaTeX Math Engine**: [MathBlock](sym:@sunglint/components#MathBlock) and [MathView](sym:@sunglint/components#MathView) lay out fractions, radicals, integrals, limits, matrices, `cases`, augmented `array` (`|` / `\hline`), `\overset`/`\underset`, extensible `\xrightarrow`, `\substack`, `\cancel`/`\bcancel`/`\xcancel`, and equation `\tag` directly on `VectorCanvas`. Inline math (`$E = mc^2$`, `$\frac{a}{b}$`) stays in its line of text and can be selected with it. A formula with a fraction, root, or matrix is copied as its LaTeX source.
- **Diagrams & Charts**: [MermaidDiagram](sym:@sunglint/components#MermaidDiagram) draws `flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `xychart-beta`, `pie`, `gantt`, and `quadrantChart`.

## Math and Diagrams

Formulas and diagrams need a plugin, so an app that shows neither does not carry their code. Without one, both show their source.

```tsx
import { Markdown, mathPlugin, mermaidPlugin } from "@sunglint/components"

const plugins = [mathPlugin, mermaidPlugin]

<Markdown text={text} plugins={plugins} />
```

[mathPlugin](sym:@sunglint/components#mathPlugin) draws `$...$`, `$$...$$`, and fenced `math`, `latex`, and `tex` blocks. [mermaidPlugin](sym:@sunglint/components#mermaidPlugin) draws fenced `mermaid` blocks. For other languages, write your own [MarkdownPlugin](sym:@sunglint/components#MarkdownPlugin), or return a view from `renderCode`, which is asked first.

## API Reference

```api-props @sunglint/components#MarkdownProps @sunglint/components#LazyMarkdownProps @sunglint/components#MarkdownPlugin @sunglint/components#MathBlockProps @sunglint/components#MathViewProps
```

See [Markdown](sym:@sunglint/components#Markdown), [LazyMarkdown](sym:@sunglint/components#LazyMarkdown), [parseMarkdown](sym:@sunglint/components#parseMarkdown), [MathBlock](sym:@sunglint/components#MathBlock), and [MathView](sym:@sunglint/components#MathView) in source.
