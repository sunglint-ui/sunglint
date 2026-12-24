---
title: Checkbox
description: Accessible GPU-rendered checkbox with animated checkmark draw, indeterminate and invalid states.
sidebar: { order: 3 }
---

[Checkbox — Basic](./_demos/checkbox-basic.tsx "live group=checkbox-demo tab=Basic mode=split")

[Checkbox — With Description](./_demos/checkbox-description.tsx "live group=checkbox-demo tab=Description mode=split")

[Checkbox — Select All (Indeterminate)](./_demos/checkbox-indeterminate.tsx "live group=checkbox-demo tab=Indeterminate mode=split")

[Checkbox — Disabled & Invalid](./_demos/checkbox-states.tsx "live group=checkbox-demo tab=States mode=split")

## Overview

`Checkbox` renders a single accessible indicator box on top of [Primitive.Checkbox](sym:@sunglint/components#PrimitiveCheckbox) styled via [checkboxIndicatorVariants](sym:@sunglint/components#checkboxIndicatorVariants), draws a smooth GPU-animated vector checkmark or indeterminate dash, and maps `"indeterminate"` to `checked="mixed"` for assistive technologies. Compose labels, descriptions, or rich layouts around it with [Label](sym:@sunglint/components#Label) or [Field](sym:@sunglint/components#Field) so clicking the label activates the checkbox and propagates its accessible name automatically.

To build your own look, see [`Primitive.Checkbox`](/docs/primitives/basic/#primitivecheckbox).

## API Reference

```api-props @sunglint/components#CheckboxProps
```

See [Checkbox](sym:@sunglint/components#Checkbox) and [PrimitiveCheckbox](sym:@sunglint/components#PrimitiveCheckbox) in source.
