---
title: "Input Primitives"
description: Headless text, number, file, date, color and select controls, and label binding.
sidebar: { label: "Input", order: 4 }
---

Behaviour and accessibility with no styling. See [Using Primitives](/docs/primitives/guide/) for hosts, render-prop state and controlled values.

## `Primitive.Input`

`<Primitive.Input>` (alias of [TextBox](sym:@sunglint/components#TextBox)) is the zero-chrome text-input primitive backing `Input`, `Textarea`, and `Pagination` inline editing. It mounts a single borderless, backgroundless `<Rect>` wired to `TextFieldCore` (`selection`, `IME preedit`, analytical SDF `caret`) so you can compose custom tag inputs, command search bars, or inline-editable titles without fighting preset borders or padding.

[Primitive.Input — Zero-Chrome Tag Composition](./_demos/primitive-input-tag.tsx "live group=input-primitive-demo tab='Primitive.Input' mode=split")

### Multiline

When building a borderless note canvas or custom multi-line composer without `Textarea` chrome, pass `multiline` to `<Primitive.Input>` (alias of [TextBox](sym:@sunglint/components#TextBox)):

[Primitive.Input — Unstyled Multiline](./_demos/primitive-input-multiline.tsx "live group=textarea-primitive-demo tab='Primitive.Input (multiline)' mode=split")

Ready-made: [`Input`](/docs/components/input/text-input/), [`Textarea`](/docs/components/input/textarea/).

```api-props @sunglint/components#TextBoxProps
```

## `Primitive.NumberInput` & `useNumberInput`

Use `<Primitive.NumberInput>` ([PrimitiveNumberInput](sym:@sunglint/components#PrimitiveNumberInput)) for a single zero-chrome `<Rect>` numeric spinbutton (`role="spinbutton"`, `increment`/`decrement`/`setValue`, drift-free stepping, and wheel support) paired with your own external stepper buttons via `ref`:

[Primitive.NumberInput — Custom Steppers](./_demos/primitive-number-input.tsx "live group=number-input-primitive-demo tab='Primitive.NumberInput' mode=split")

Ready-made: [`NumberInput`](/docs/components/input/number-input/).

```api-props @sunglint/components#PrimitiveNumberInputProps
```

## `Primitive.FileInput`

Build custom upload cards, avatar droppers, or toolbar pickers with `<Primitive.FileInput>` (or `useFileInput()`), inheriting `role="button"`, `Primitive.Label` association, OS file drag-and-drop (`dragging` state), and `accept` / `maxSize` / `maxFiles` validation with structured `onReject` reasons:

[Primitive.FileInput — Zero-Style Upload Dropzone](./_demos/primitive-file-input.tsx "live group=file-input-primitive-demo tab='Primitive.FileInput' mode=split")

Ready-made: [`FileInput`](/docs/components/input/file-input/).

```api-props @sunglint/components#PrimitiveFileInputOwnProps
```

## `Primitive.DatePicker`

Build custom calendar triggers, date pills, or inline scheduling popovers with `<Primitive.DatePicker>`, `<Primitive.DatePicker.Trigger>` (`role="combobox"` + `onSetValue`), `<Primitive.DatePicker.Content>` (anchored `<Overlay>` exposing `cells`, `viewYear`, `viewMonth`, `prevMonth`, `nextMonth`), and `<Primitive.DatePicker.Cell>` (`role="button"`):

[Primitive.DatePicker — Zero-Style Calendar Picker](./_demos/primitive-date-picker.tsx "live group=date-picker-primitive-demo tab='Primitive.DatePicker' mode=split")

Ready-made: [`DatePicker`](/docs/components/input/date-picker/).

```api-props @sunglint/components#PrimitiveDatePickerOwnProps @sunglint/components#PrimitiveDatePickerCellOwnProps
```

## `Primitive.ColorPicker`

Build custom swatch grids, theme token pickers, or inspector color wells with `<Primitive.ColorPicker>`, `<Primitive.ColorPicker.Trigger>` (`role="combobox"` + `onSetValue`), `<Primitive.ColorPicker.Content>` (anchored `<Overlay>`), and `<Primitive.ColorPicker.Swatch>` (`role="button"` with `selected` state):

[Primitive.ColorPicker — Zero-Style Swatch Picker](./_demos/primitive-color-picker.tsx "live group=color-picker-primitive-demo tab='Primitive.ColorPicker' mode=split")

Ready-made: [`ColorPicker`](/docs/components/input/color-picker/).

```api-props @sunglint/components#PrimitiveColorPickerProps @sunglint/components#PrimitiveColorPickerSwatchOwnProps
```

## `Primitive.Select`

Build completely custom-styled dropdown pickers with `<Primitive.Select>`, `<Primitive.Select.Trigger>` (`role="combobox"`, `expanded`, `expand`/`collapse`), `<Primitive.Select.Value>`, `<Primitive.Select.Content>` (anchored `<Overlay>`), and `<Primitive.Select.Item>` (`role="option"`, `selected`), keeping full keyboard navigation, typeahead, and focus restoration:

[Primitive.Select — Zero-Style Combobox & Options](./_demos/primitive-select.tsx "live group=select-primitive-demo tab='Primitive.Select' mode=split")

Ready-made: [`Select`](/docs/components/input/select/).

```api-props @sunglint/components#PrimitiveSelectOwnProps @sunglint/components#PrimitiveSelectItemOwnProps
```

## `Primitive.Label`

Use `<Primitive.Label>` ([PrimitiveLabel](sym:@sunglint/components#PrimitiveLabel)) when building custom labeled controls without `Field` chrome:
- **Wrapping**: Wrap a `Primitive` control inside `<Primitive.Label as={Row} text="Accept Terms">...</Primitive.Label>`. The control automatically inherits `text` as its default accessible name, clicking the label activates/focuses the control, and clicking the control directly is deduplicated so it never fires twice.
- **Explicit handle (`for={handle}`)**: Create a handle with [createControlHandle()](sym:@sunglint/components#createControlHandle), pass `for={handle}` to `<Primitive.Label as={Text} ... />`, and pass `controlRef={handle}` to the target control.

[Primitive.Label — Wrapping & Explicit Handle Binding](./_demos/primitive-label.tsx "live group=field-primitive-demo tab='Primitive.Label' mode=split")

Ready-made: [`Label`](/docs/components/input/field/), [`Field`](/docs/components/input/field/).

```api-props @sunglint/components#PrimitiveLabelOwnProps
```
