---
title: Field
description: Composable form field wrapper and FieldSet grouping with labels, hints, errors and control binding.
sidebar: { order: 8 }
---

[Field — Labels, Hints & Automatic Context](./_demos/field-basic.tsx "live group=field-demo tab=Basic mode=split")

[Field — Horizontal Settings Layout](./_demos/field-horizontal.tsx "live group=field-demo tab=Horizontal mode=split")

[FieldSet — Grouped Section & Cascading Disabled](./_demos/field-fieldset.tsx "live group=field-demo tab=FieldSet mode=split")

[Field — Live Validation & Error Propagation](./_demos/field-validation.tsx "live group=field-demo tab=Validation mode=split")

## Overview

`Field` and `FieldSet` compose consistent form chrome—labels, required asterisks, right-aligned hints, helper descriptions, and validation error messages—without duplicating state across child controls. Every built-in form component (`Input`, `Textarea`, `NumberInput`, `Select`, `Checkbox`, `Switch`, `Slider`) reads `useFieldContext()` automatically, inheriting `invalid`, `disabled`, `readOnly`, the accessible `label`, and a shared `controlHandle` so clicking the `Field` label activates or focuses the bound control.

For lightweight inline label + control rows without full `Field` chrome (such as `<Checkbox>`, `<Switch>`, or `<Radio>` options), use [Label](sym:@sunglint/components#Label), a styled wrapper around [Primitive.Label](sym:@sunglint/components#PrimitiveLabel).

In `orientation="horizontal"` mode, both the label column and the primary control slot share a 32 px (`h-8`) vertical alignment track, so shorter inline controls (`Switch`, `Checkbox`, `Slider`, `sm` inputs) center optically against the label while helper/error copy stacks cleanly underneath without pulling the label downward.

To build your own look, see [`Primitive.Label`](/docs/primitives/input/#primitivelabel).

## API Reference

Exported `cva` helpers: `fieldVariants`, `fieldLabelVariants`, `fieldDescriptionVariants`, `fieldErrorVariants`, `fieldHintVariants`, `fieldSetVariants`, `fieldSetLegendVariants`, `fieldSetDescriptionVariants`, `labelVariants`, and `labelTextVariants`.

```api-props @sunglint/components#FieldProps @sunglint/components#FieldSetProps @sunglint/components#LabelProps
```

See [Field](sym:@sunglint/components#Field), [FieldSet](sym:@sunglint/components#FieldSet), [Label](sym:@sunglint/components#Label), [PrimitiveLabel](sym:@sunglint/components#PrimitiveLabel), and [createControlHandle](sym:@sunglint/components#createControlHandle) in source.
