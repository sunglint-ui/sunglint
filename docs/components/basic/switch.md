---
title: Switch
description: Accessible GPU-rendered toggle switch with spring thumb animation, compact sizes.
sidebar: { order: 9 }
---

[Switch — Basic](./_demos/switch-basic.tsx "live group=switch-demo tab=Basic mode=split")

[Switch — Settings Card](./_demos/switch-settings.tsx "live group=switch-demo tab=Settings mode=split")

[Switch — Sizes & Description](./_demos/switch-sizes.tsx "live group=switch-demo tab=Sizes mode=split")

[Switch — Disabled State](./_demos/switch-disabled.tsx "live group=switch-demo tab=Disabled mode=split")

## Overview

`Switch` renders a single accessible track on top of [Primitive.Switch](sym:@sunglint/components#PrimitiveSwitch) styled via [switchTrackVariants](sym:@sunglint/components#switchTrackVariants), drawing an analytical GPU SDF thumb with spring-driven sliding and drag scrubbing. Compose labels and descriptions around it with [Label](sym:@sunglint/components#Label) or [Field](sym:@sunglint/components#Field) so clicking the label toggles the switch, `Space` / `Enter` activate when focused, and assistive technologies receive `role="switch"` with live `checked` state.

To build your own look, see [`Primitive.Switch`](/docs/primitives/basic/#primitiveswitch).

## API Reference

```api-props @sunglint/components#SwitchProps
```

See [Switch](sym:@sunglint/components#Switch) and [PrimitiveSwitch](sym:@sunglint/components#PrimitiveSwitch) in source.
