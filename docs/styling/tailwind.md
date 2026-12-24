---
title: Tailwind CSS Overview
description: Style Sunglint host views and components with SolidJS-compatible class, className, classList, cn(), cva(), and resolveClassProps() compiled at build time.
sidebar: { label: "Tailwind CSS", order: 1 }
---

Vite, Live, the SDK build, and the Bun compiler preload share one Tailwind CSS v4 pipeline (`@sunglint/tailwind`). Style all 18 `@sunglint/ui` views and custom/built-in components using **standard SolidJS `class` / `className` and `classList` props** (plus `cn(...)`, `cva(...)`, and `resolveClassProps(...)` for merging, variants, and headless prop extraction).

## SolidJS-compatible `class`, `className`, `classList`, & `cn()`

- **All 18 `@sunglint/ui` views (`Col`, `Row`, `Rect`, `Grid`, `GridCell`, `Layers`, `Layout`, `ScrollView`, `Text`, `Paragraph`, `Image`, `Svg`, `Video`, `Canvas`, `CanvasLayer`, `LazyList`, `Collapse`, `Overlay`)**: Static `class="..."` / `className="..."` compiles on a **zero-overhead fast path** directly into native GPU props with zero runtime CSS parsing, while dynamic `ClassValue` tokens unpack natively inside `mountHost` / `setHostProp`.
- **Custom & built-in components (`Button`, `Select`, ...)**: `class="..."` and `classList={{ ... }}` compile into a dual-channel style token (`box` + `text`), so a single `class` string can override layout, borders, shadows, backdrop effects, and inner text typography just like shadcn/ui.
- **Headless mode & `resolveClassProps()`**: Components like `Button` and `Select` accept `variant="unstyled"` to drop built-in visual defaults while keeping accessibility, focus, and keyboard interaction intact. When building headless components that need to read a compiled field directly (for example, forwarding foreground `color` into a custom `<Canvas>` or `<Icon>`), call `resolveClassProps(props.class, "box" | "text")` from `@sunglint/tailwind`.

[SolidJS class, classList, and Component Overrides](./_demos/tailwind-solidjs-class-classlist-and-component-overrides.tsx "live mode=split")

### Composing reusable components with `cn()`

Exported from `@sunglint/tailwind` (and compatible with re-exporting from your own `lib/utils.ts`), `cn(...)` merges compiled `ClassValue`s left-to-right across `style`, `border`, `shadow`, `paintEffect`, `backdropEffect`, `transform`, `transition`, and `padding` — including partial patches like `cn("border border-border", "border-accent")` or `cn("transition-colors duration-150", "duration-300")`:

[Composing reusable Chip with cn()](./_examples/tailwind-chip-cn.tsx "example")

### Variant systems with `cva()` & `VariantProps`

`@sunglint/tailwind` ships a build-time **`cva()`** (compatible with `class-variance-authority`) so components can declare `variants`, boolean variants, `compoundVariants`, and `defaultVariants` with full TypeScript inference via `VariantProps<typeof ...>` and zero runtime CSS parsing. Built-in controls such as `Button` (`buttonVariants`), `Checkbox`, `Switch`, and `RadioGroup` drive `hover:`, `active:`, `focus-visible:`, `disabled:`, and `group-*` natively on the scene graph without re-running `cva()` in JavaScript on hover or press:

[Variant system StatusPill with cva()](./_examples/tailwind-status-pill-cva.tsx "example")

## Reactive runtime values & continuous custom variables (`var(--*)` & `vars`)

For non-CSS interaction states and continuous motion (such as long-press charging `0 → 1`, dynamic scale, opacity, or colors), reference runtime `--*` custom variables directly in `class` or `cva()` — including fallbacks (`var(--hold, 0)`), Tailwind v4 shorthands (`opacity-(--hold)`), and linear affine expressions (`scale-[calc(1-var(--hold,0)*0.06)]`) — and bind them via `cva({ vars })` or the JSX `vars` prop. When bound to an `AnimatedValue` (such as `press.holdProgress`), the compiler lowers the variable directly into GPU frame-clock sampling (`{ source, map }`) with **zero per-frame JS Signal or `cva()` recomputation**:

```tsx
import { Row, Text } from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { usePressable } from "@sunglint/components"

const holdButton = cva(
  "rounded-md px-3.5 h-8 items-center justify-center scale-[calc(1-var(--hold,0)*0.06)] transition-colors duration-150",
  {
    variants: {
      longPressed: {
        true: "bg-danger ring-2 ring-danger/35",
        false: "bg-accent hover:bg-accent/90",
      },
    },
  },
)

const press = usePressable({ holdThresholdMs: 360 })

<Row
  class={holdButton({ longPressed: press.longPressed(), vars: { "--hold": press.holdProgress } })}
  interact={press}
>
  <Text class="text-sm font-medium text-on-accent" text="Hold to confirm" />
</Row>
```

Static variants can also declare default variable values with `[--press-scale:0.94]`, while explicit typed host props (`width`, `style={{ fill }}`) remain available for dynamic widths or custom WGSL shader fills.

## Precedence rules

- **Inside a single class list**: standard Tailwind CSS cascade precedence applies (for example, `p-4 p-2` resolves to `p-2`, and `surface-card rounded-2xl` overrides the preset radius).
- **Across attributes & `cn(...)`**: JSX attribute order and argument order win — later classes and explicit props override earlier ones field-by-field (`style`, `border`, `shadow`, `paintEffect`, `backdropEffect`, `transform`, `transition`, `padding`), and partial patches (`border-accent`, `border-2`, `shadow-accent/30`, `duration-300`, `ease-linear`, `backdrop-blur-*`, `backdrop-rim-*`) compose associatively regardless of order.
- **Paint vs Backdrop effects (`--sunglint-paint` vs `--sunglint-backdrop`)**: Self-illuminated `--sunglint-paint` effects bind on any box host (mutually overriding solid `bg-*` fills), and optical `--sunglint-backdrop` effects (`backdrop-*` utilities) bind directly on **any box host or `<Overlay>`** (`class` / `backdropClass`), where translucent `bg-*/alpha` fills composite cleanly over the sampled backdrop pass. All `--sunglint-effect-*` parameters support `var(--*)` + `vars` continuous binding.

## Live runtime & lazy loading

When rendering inside `<sunglint-live>` or `LiveView`, `@sunglint/tailwind/browser` (`sunglint-tailwind.js`) is split into an on-demand dynamic chunk and loaded only when a snippet uses `@sunglint/tailwind` or `class` / `className` / `classList`. Pages without Tailwind snippets pay zero Tailwind/PostCSS download cost.
