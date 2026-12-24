---
title: Tooltip
description: Non-interactive GPU floating hint triggered on hover-within and keyboard focus-within, with configurable delay, auto-flipping placement, and shortcut badges.
sidebar: { order: 6 }
---

[Tooltip — Hover & Keyboard Shortcut Hints](./_demos/tooltip-basic.tsx "live group=tooltip-demo tab=Basic mode=split")

[Tooltip — Four Sides](./_demos/tooltip-placements.tsx "live group=tooltip-demo tab=Placements mode=split")

[Tooltip — Delay Timing & Disabled](./_demos/tooltip-delay-and-disabled.tsx "live group=tooltip-demo tab='Delay & Disabled' mode=split")

To build your own look, see [`Primitive.Tooltip`](/docs/primitives/overlays/#primitivetooltip).

## API

Built on [Primitive.Tooltip](sym:@sunglint/components#PrimitiveTooltip) and [useTooltip](sym:@sunglint/components#useTooltip) with shared sibling warm-up skip-delay (`skipDelayMs`) and polite focus live-region announcements. Pass plain text or composable rich content (strings, `<Row>`, `<Kbd>`) via `content`.

```api-props @sunglint/components#TooltipProps
```

See [Tooltip](sym:@sunglint/components#Tooltip), [PrimitiveTooltip](sym:@sunglint/components#PrimitiveTooltip), and [tooltipTextVariants](sym:@sunglint/components#tooltipTextVariants) in source.
