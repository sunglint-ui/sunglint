---
title: Theming (@theme & Presets)
description: Define light and dark themes in Tailwind CSS v4 with the canonical theme.css stylesheet, semantic roles, and automatic OKLCH scale synthesis.
sidebar: { label: "Theming", order: 3 }
---

`@sunglint/tailwind` is the single source of truth for styling and themes. Import the canonical `@sunglint/tailwind/theme.css` stylesheet (also re-exported as `@sunglint/components/theme.css`), override tokens in `@theme` and `.dark` / `[data-theme="dark"]`, and style views directly with `class` / `classList` / `cn()`.

## Authoring a theme in CSS

Import the baseline theme with `@import "@sunglint/tailwind/theme.css";`, then define light overrides inside `@theme` and dark mode overrides inside `.dark`, `:root.dark`, `[data-theme="dark"]`, or `:root[data-theme="dark"]`:

[Light & Dark Theme CSS (@theme)](./_examples/theme-light-dark.css "example")

## Semantic roles vs numbered palettes

- **Semantic roles** (`bg-background`, `bg-surface`, `bg-panel`, `text-text`, `text-muted-text`, `text-disabled-text`, `bg-accent`, `text-on-accent`, `border-border`, `bg-control`, `border-control-border`, `text-danger`, `text-success`, `text-warning`, `bg-indicator`, `text-indicator-text`, `bg-selection`, `ring-focus-ring`) and adaptive `base-*` / `accent-*` aliases switch automatically between light and dark modes.
- **Numbered palettes** (`bg-blue-500`, `bg-zinc-900`, `bg-brand-500`) keep their exact shade across both modes.
- **Arbitrary CSS color literals**: JSX `class` accepts arbitrary CSS colors (`bg-[#1e293b]`, `text-[oklch(...)]`) compiled at build time with a non-fatal theme-token warning (suppressed when paired with `dark:`). Prefer semantic roles and `@theme` tokens for light/dark parity — see [Utilities & Behavior](/docs/styling/utilities/#remaining-differences-vs-browser-css).

[Semantic Roles (Toggle Site Theme to Compare)](./_demos/themes-semantic-roles-toggle-site-theme-to-compare.tsx "live mode=split")

## Theme contract & validation

- **Canonical stylesheet**: `@sunglint/tailwind/theme.css` (also exported as `@sunglint/components/theme.css`) ships the unified default light/dark `@theme` tokens, CJK font stacks, and all built-in `@utility region-*`, `surface-*`, and `backdrop-*` presets. Relative `@import "./tokens.css";` imports are resolved at build time with Vite HMR.
- **Typography**: `--font-sans` and `--font-mono` fall back to Sunglint's CJK-friendly system font stacks when omitted.
- **Radii**: `--radius-sm < --radius-md < --radius-lg < --radius-xl` must stay strictly monotonic (use `rounded-full` for pills).
- **3D perspective tokens**: Custom `--perspective-*` scale tokens belong in `@theme` (alongside Tailwind's built-in `perspective-dramatic`..`perspective-distant`) — see [3D perspective and backface visibility](/docs/styling/utilities/#3d-perspective-and-backface-visibility).
- **Contrast check**: call `checkTheme(theme)` from `@sunglint/tailwind` to verify built-in and custom themes pass contrast checks in both light and dark modes.

## Surface elevation ladder & state tokens

Beyond `background` / `surface` / `panel`, `@sunglint/tailwind` generates a monotonic 10-step surface scale and polarity-aware overlay/glass roles:

- **Elevation scale (`s0`–`s9`)**: Use `bg-s0`..`bg-s9`, `border-s0`..`border-s9`, and the built-in `surface-*` Tailwind presets to separate nested surfaces cleanly in both light mode (`s0` brightest → `s9` darkest) and dark mode (`s0` deepest → `s9` brightest, keeping `panel` on `base-800` distinct from `surface` on `base-900`).
- **Polarity-inverted state scrims**: `stateHover` and `stateActive` overlay dark/light tint shifts without replacing the underlying material.
- **Solid fill states**: `accentHover` / `accentActive` and `dangerHover` / `dangerActive` are derived from the fill, away from its text colour, so overriding `accent` or `danger` carries them; `trackHover` is the hovered off-state track.
- **Glass tokens**: `glassTint` and `glassBorder` pair with `@sunglint/tailwind`'s `backdrop-glass*` presets on any box host or `<Overlay>`. See [Backdrop Effects](/docs/styling/backdrop-effects/).

## API Reference

Programmatic theme construction via [createTheme()](sym:@sunglint/tailwind#createTheme) and [checkTheme()](sym:@sunglint/tailwind#checkTheme) ([DesignTheme](sym:@sunglint/tailwind#DesignTheme)):

```api-props @sunglint/tailwind#ThemeConfig
```
