---
title: Button
description: GPU-rendered action button with shadcn/ui New York variants, compact desktop sizes.
sidebar: { order: 2 }
---

[Button — Variants](./_demos/button-variants.tsx "live group=button-demo tab=Variants mode=split")

[Button — Sizes & Icon Buttons](./_demos/button-sizes.tsx "live group=button-demo tab=Sizes mode=split")

[Button — Disabled & Busy States](./_demos/button-states.tsx "live group=button-demo tab=States mode=split")

[Button — Composable Icons & Custom Content](./_demos/button-slots.tsx "live group=button-demo tab='Icons & Content' mode=split")

[Button — Interactive Counter](./_demos/button-interactive.tsx "live group=button-demo tab=Interactive mode=split llms=include")

## Overview

[Button](sym:@sunglint/components#Button) styles every variant with `@sunglint/tailwind` semantic roles ([buttonVariants](sym:@sunglint/components#buttonVariants), [buttonLabelVariants](sym:@sunglint/components#buttonLabelVariants)) on top of [Primitive.Button](sym:@sunglint/components#PrimitiveButton). Compose text, `<Icon>`, badges, or spinners directly via `children` — `Button` supplies [IconContext](sym:@sunglint/components#IconContext) so nested icons automatically match the active variant color, button size, and disabled state, while string/number children inherit typography and default `ariaLabel`. Activates via click, `Enter`, or `Space` with keyboard-only `focus-visible` rings and GPU press scaling (`active:scale-[0.98]`).

To build your own look, see [`Primitive.Button` & `Primitive.Toggle`](/docs/primitives/basic/#primitivebutton--primitivetoggle).

## API Reference

```api-props @sunglint/components#ButtonProps
```
