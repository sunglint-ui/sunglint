---
title: Number Input
description: GPU numeric spinbutton input with stacked or split steppers, prefix/suffix units, drift-free decimal stepping, Shift/wheel acceleration, and blur clamping.
sidebar: { order: 3 }
---

[NumberInput — Keyboard, Wheel & Stepper](./_demos/number-input-basic.tsx "live group=number-input-demo tab=Basic mode=split")

[NumberInput — Stacked, Split & Adornments](./_demos/number-input-steppers-and-units.tsx "live group=number-input-demo tab='Steppers & Units' mode=split")

[NumberInput — Decimal Precision & Allow Empty](./_demos/number-input-precision.tsx "live group=number-input-demo tab=Precision mode=split")

[NumberInput — Sizes, Invalid, Read-Only & Disabled](./_demos/number-input-sizes-and-states.tsx "live group=number-input-demo tab='Sizes & States' mode=split")

## Overview

`NumberInput` builds on the shared [useNumberInput()](sym:@sunglint/components#useNumberInput) controller and `TextFieldCore` editing engine with a native `"spinbutton"` accessibility role (`onAdjust` + `onSetValue`), `Primitive.Button` steppers, and exported `cva` styling helpers ([numberInputVariants](sym:@sunglint/components#numberInputVariants), `numberInputSplitButtonVariants`, `numberInputStepButtonVariants`). Compose labels via [Field](sym:@sunglint/components#Field) and currency prefixes, unit suffixes, or action buttons inside [InputGroup](sym:@sunglint/components#InputGroup). Pass `class` or `classList` to customize box appearance as well as canvas font and color.

To build your own look, see [`Primitive.NumberInput`](/docs/primitives/input/#primitivenumberinput--usenumberinput).

## API Reference

```api-props @sunglint/components#NumberInputProps
```

See [NumberInput](sym:@sunglint/components#NumberInput), [PrimitiveNumberInput](sym:@sunglint/components#PrimitiveNumberInput), [useNumberInput](sym:@sunglint/components#useNumberInput), and [numberInputVariants](sym:@sunglint/components#numberInputVariants) in source.
