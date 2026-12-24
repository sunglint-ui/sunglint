---
title: Code, Editor & Diff
description: GPU syntax-highlighted Code blocks, interactive CodeEditor with line numbers and indentation shortcuts, and Myers CodeDiff viewer with Unified & Split modes.
sidebar: { order: 4 }
---

[CodeEditor — Syntax Highlighting, Line Numbers & Live Cursor](./_demos/code-codeeditor.tsx "live group=code-demo tab=CodeEditor mode=split")

[CodeDiff — Unified & Split Views with Inline Word Highlights](./_demos/code-codediff.tsx "live group=code-demo tab=CodeDiff mode=split")

[Code — Read-Only Block with Header, Copy Button & Line Highlights](./_demos/code-code.tsx "live group=code-demo tab=Code mode=split")

## Overview

`@sunglint/components` ships three cohesive GPU-accelerated code primitives sharing a single zero-allocation lexical highlighter (`codeRuns()` / `resolveCodeLanguage()`):

- **`<Code>`**: Read-only syntax-highlighted block with optional `filename` header, `copyable` clipboard button, `lineNumbers`, `highlightLines`, and horizontal/vertical scrolling.
- **`<CodeEditor>`**: Full GPU code editor built on `TextFieldCore` with visible-row syntax highlighting, sticky line-number gutter, active-line highlight, `Tab` / `Shift+Tab` (single & multi-line indent), `Enter` auto-indent, `Cmd/Ctrl+/` line comment toggle, IME composition, undo/redo, and `onCursorChange`. For search, pass the matches as `highlights` and move between them with the handle from `ref`.
- **`<CodeDiff>`**: Myers line-diff viewer with word-level inline diff highlights, **Unified** and **Split** view switching, `+N / -M` change stats, syntax highlighting, `LazyList` virtualization, and collapsible unchanged hunks (`contextLines`). Long lines wrap.

Supported languages: `text`, `typescript`, `tsx`, `javascript`, `jsx`, `json`, `bash`, `css`, `markdown`, `wgsl`, `rust`, `python`, `html`, `diff` (plus common file-extension aliases such as `ts`, `md`, `rs`, `py`, `sh`, `svg`, `patch`).

## API Reference

```api-props @sunglint/components#CodeProps @sunglint/components#CodeEditorProps @sunglint/components#CodeDiffProps
```

See [Code](sym:@sunglint/components#Code), [CodeEditor](sym:@sunglint/components#CodeEditor), [CodeDiff](sym:@sunglint/components#CodeDiff), and [codeRuns()](sym:@sunglint/components#codeRuns) in source.
