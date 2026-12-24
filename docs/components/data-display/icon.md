---
title: Icon
description: GPU vector icon primitive with adapters for Lucide IconNode arrays, Iconify data objects, inline SVG markup, and custom VectorCanvas callbacks.
sidebar: { order: 5 }
---

[Icon — Lucide IconNode Integration & Button Inheritance](./_demos/icon-lucide-icons.tsx "live group=icon-demo tab='Lucide Icons' mode=split")

[Icon — Inline SVG & Iconify JSON Data Adapter](./_demos/icon-svg-and-iconify.tsx "live group=icon-demo tab='SVG & Iconify' mode=split")

[Icon — Sizes & Absolute Stroke Width](./_demos/icon-sizes-and-stroke.tsx "live group=icon-demo tab='Sizes & Stroke' mode=split")

## Overview

`<Icon>` renders crisp vector icons onto Sunglint's GPU `VectorCanvas` without DOM `<svg>` nodes:

- **Preferred Standard Library (`lucide`)**: Pass any icon exported from `"lucide"` (`IconNode` tuples like `Search`, `ChevronLeft`, `Trash2`) with full Vite/Bun tree-shaking and zero runtime XML parsing.
- **Universal Adapters**: Accepts Lucide `IconNode` arrays, Iconify data objects (`{ body, width, height }` from `@iconify-json/*`), inline SVG strings (`<svg ...>...</svg>` or path snippets), or custom `VectorCanvas` draw functions.
- **Theme-Reactive `currentColor`**: Unlike static SVG rasters, `<Icon>` maps `currentColor` directly to Sunglint `PaintColor` tokens (`"text"`, `"mutedText"`, `"disabledText"`, `"onAccent"`, Tailwind `text-*` classes), repainting automatically across Light/Dark theme transitions.
- **Automatic Parent Context (`IconContext`)**: Enclosing controls like `<Button>` provide `IconContext` so nested `<Icon>` elements inherit the active variant foreground color, button size (`sm` 14 px / `md` 16 px), and disabled attenuation automatically.

## API Reference

```api-props @sunglint/components#IconProps
```

See [Icon](sym:@sunglint/components#Icon) and [IconContext](sym:@sunglint/components#IconContext) in source.
