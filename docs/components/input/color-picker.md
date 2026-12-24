---
title: Color Picker
description: Anchored GPU HSVA color picker with 2D saturation-brightness plane, hue/alpha sliders, direct LLM setValue support.
sidebar: { order: 6 }
---

[ColorPicker — GPU 2D Plane, Hue & Hex Input](./_demos/color-picker-basic.tsx "live group=color-picker-demo tab=Basic mode=split")

[ColorPicker — Opacity Channel & Checkerboard Preview](./_demos/color-picker-alpha-rgba.tsx "live group=color-picker-demo tab='Alpha (RGBA)' mode=split")

[ColorPicker — Sizes, Invalid & Disabled](./_demos/color-picker-sizes-and-states.tsx "live group=color-picker-demo tab='Sizes & States' mode=split")

## Overview

`ColorPicker` renders an anchored GPU popover featuring a vector-gradient 2D saturation × brightness canvas, a 7-stop hue spectrum slider, an optional checkerboard alpha slider (`showAlpha`), and a live-synced hex `Input`. Internal HSVA state preserves hue even when dragging through pure white or black. Its `role="combobox"` trigger also supports direct accessibility `expand` / `collapse` and `setValue` (`"#rrggbb"` / `"#rrggbbaa"`), so assistive technologies and LLM agents can apply exact colors without dragging a 2D canvas. Trigger styles are exported via `cva` helpers (`colorPickerTriggerVariants`, `colorPickerValueVariants`, `colorPickerContentVariants`) and can be customized with `class` / `classList`.

To build your own look, see [`Primitive.ColorPicker`](/docs/primitives/input/#primitivecolorpicker).

## API Reference

```api-props @sunglint/components#ColorPickerProps
```

See [ColorPicker](sym:@sunglint/components#ColorPicker), [PrimitiveColorPicker](sym:@sunglint/components#PrimitiveColorPicker), and [useColorPicker](sym:@sunglint/components#useColorPicker) in source.
