---
title: Date Picker
description: Anchored GPU calendar date picker with ISO YYYY-MM-DD values, keyboard grid navigation, direct LLM setValue support.
sidebar: { order: 5 }
---

[DatePicker — Calendar Popup & Clearable](./_demos/date-picker-basic.tsx "live group=date-picker-demo tab=Basic mode=split")

[DatePicker — Date Range Selection](./_demos/date-picker-range.tsx "live group=date-picker-demo tab=Range mode=split")

[DatePicker — Min/Max Bounds & Weekday Filter](./_demos/date-picker-constraints.tsx "live group=date-picker-demo tab=Constraints mode=split")

[DatePicker — Sizes, Validation & Disabled](./_demos/date-picker-sizes-and-states.tsx "live group=date-picker-demo tab='Sizes & States' mode=split")

## Overview

`DatePicker` uses timezone-safe ISO `"YYYY-MM-DD"` calendar strings (`parseIsoDate`, `formatIsoDate`, `todayIsoDate`) and supports both single-date (`mode="single"`, default) and two-click date-range (`mode="range"`) selection with live hover preview bands. Its `role="combobox"` trigger also supports direct accessibility `expand` / `collapse` and `setValue` (`"2026-12-25"`, `"2026-12-10..2026-12-20"`, or `""` to clear) so assistive technologies and LLM agents can set dates without stepping through months. Trigger and calendar cells are styled via exported `cva` helpers (`datePickerTriggerVariants`, `datePickerValueVariants`, `datePickerNavButtonVariants`, `datePickerContentVariants`, `datePickerDayCellVariants`, `datePickerDayTextVariants`) and accept `class` / `classList` trigger overrides.

To build your own look, see [`Primitive.DatePicker`](/docs/primitives/input/#primitivedatepicker).

## API Reference

```api-props @sunglint/components#DatePickerProps
```

See [DatePicker](sym:@sunglint/components#DatePicker), [PrimitiveDatePicker](sym:@sunglint/components#PrimitiveDatePicker), [useDatePicker](sym:@sunglint/components#useDatePicker), and [DateRange](sym:@sunglint/components#DateRange) in source.
