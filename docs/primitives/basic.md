---
title: "Basic Primitives"
description: Headless buttons, toggles, checks, sliders, progress, headings, links and collapsibles.
sidebar: { label: "Basic", order: 3 }
---

Behaviour and accessibility with no styling. See [Using Primitives](/docs/primitives/guide/) for hosts, render-prop state and controlled values.

## `Primitive.Button` & `Primitive.Toggle`

Build completely custom-styled buttons or two-state toggle buttons while preserving `role="button"`, pointer cursor, keyboard activation (`Enter` / `Space`), and `usePressable` physics (`slopPx`, `holdThresholdMs`, `pressureThreshold`, GPU `vars`):

- **`<Primitive.Button as={Row | Col | Rect | Layers}>`** ([PrimitiveButton](sym:@sunglint/components#PrimitiveButton)) mounts a single real `HostNode` with zero default visual styling and passes reactive `state` (`disabled`, `focused`, `focusVisible`, `longPressed`, `deepPressed`, `press`) to Setup-once render-prop `children`.
- **`<Primitive.Toggle as={Row | Col | Rect | Layers}>`** ([PrimitiveToggle](sym:@sunglint/components#PrimitiveToggle)) adds controlled `pressed` / `onChange` state synced to ARIA `checked`.

[Primitive.Button — Action, Long-Press & Disabled](./_demos/primitive-button.tsx "live group=button-primitive-demo tab='Primitive.Button' mode=split")

[Primitive.Toggle — Controlled Pressed State](./_demos/primitive-toggle.tsx "live group=button-primitive-demo tab='Primitive.Toggle' mode=split")

Ready-made: [`Button`](/docs/components/basic/button/).

```api-props @sunglint/components#PrimitiveButtonOwnProps @sunglint/components#PrimitiveToggleOwnProps
```

## `Primitive.Checkbox`

Use `<Primitive.Checkbox>` ([PrimitiveCheckbox](sym:@sunglint/components#PrimitiveCheckbox)) when building a custom checkbox indicator or selectable pill. It supports `true`, `false`, and `"indeterminate"` (ARIA `checked="mixed"`), renders directly onto `as={Row | Col | Rect | Layers}`, and registers in the accessibility tree even on childless self-drawn `<Primitive.Checkbox as={Rect} draw={...} />`. Pair with `<Primitive.Label>` to share label text and deduplicate clicks.

[Primitive.Checkbox — Self-Drawn Rect & Custom Row](./_demos/primitive-checkbox.tsx "live group=checkbox-primitive-demo tab='Primitive.Checkbox' mode=split")

Ready-made: [`Checkbox`](/docs/components/basic/checkbox/).

```api-props @sunglint/components#PrimitiveCheckboxOwnProps
```

## `Primitive.Switch`

Use `<Primitive.Switch>` ([PrimitiveSwitch](sym:@sunglint/components#PrimitiveSwitch)) to build custom switches or pill toggles with zero preset styling. Backed by `useTrack({ mode: "stops", stops: 2 })`, it supports click, `Enter` / `Space`, and horizontal drag scrubbing while exposing `state.checked`, `state.dragging`, and `state.progress` (`0..1`) on a single `as={Rect | Row | Col | Layers}` host.

[Primitive.Switch — Custom Row & Draggable Rect Track](./_demos/primitive-switch.tsx "live group=switch-primitive-demo tab='Primitive.Switch' mode=split")

Ready-made: [`Switch`](/docs/components/basic/switch/).

```api-props @sunglint/components#PrimitiveSwitchOwnProps
```

## `Primitive.RadioGroup` & `Primitive.Radio`

Build segmented pills, plan cards, or custom radio indicators with `<Primitive.RadioGroup>` ([PrimitiveRadioGroup](sym:@sunglint/components#PrimitiveRadioGroup)) and `<Primitive.Radio>` ([PrimitiveRadio](sym:@sunglint/components#PrimitiveRadio)). Omit `as` on `Primitive.RadioGroup` for a zero-node Context Provider, or pass `as={Row | Col | Grid}` to mount a single layout container. Arrow keys (`ArrowLeft/Right/Up/Down`), `Home`, and `End` automatically rove focus and skip disabled items.

[Primitive.RadioGroup & Primitive.Radio — Roving Focus](./_demos/primitive-radio-group.tsx "live group=radio-primitive-demo tab='Primitive.RadioGroup' mode=split")

Ready-made: [`RadioGroup`](/docs/components/basic/radio-group/).

```api-props @sunglint/components#PrimitiveRadioGroupOwnProps @sunglint/components#PrimitiveRadioOwnProps
```

## `Primitive.Slider` & `useSlider`

Use `<Primitive.Slider>` ([PrimitiveSlider](sym:@sunglint/components#PrimitiveSlider)) or the underlying [useSlider()](sym:@sunglint/components#useSlider) hook (which powers `<Slider>`) when rendering a custom scrubber, fader, or dual-thumb range bar. Both provide decimal-safe step snapping, horizontal & vertical mapping, `Arrow` / `PageUp` / `PageDown` / `Home` / `End` / `Tab` thumb cycling, and multi-thumb ARIA bounds.

[Primitive.Slider — Single & Dual-Thumb Range](./_demos/primitive-slider.tsx "live group=slider-primitive-demo tab='Primitive.Slider' mode=split")

Ready-made: [`Slider`](/docs/components/basic/slider/).

```api-props @sunglint/components#PrimitiveSliderOwnProps @sunglint/components#UseSliderOptions
```

## `Primitive.Progress`

Build completely custom progress meters, circular gauges, or segmented bars with `<Primitive.Progress>`, which clamps `value` against `min`/`max`, computes `fraction` and `percentage`, and publishes `role="progressbar"` on a single polymorphic host node:

[Primitive.Progress — Zero-Style Progress Bar](./_demos/primitive-progress.tsx "live group=progress-primitive-demo tab='Primitive.Progress' mode=split")

Ready-made: [`Progress`](/docs/components/basic/progress/).

```api-props @sunglint/components#PrimitiveProgressOwnProps
```

## `Primitive.Heading`

`<Primitive.Heading>` is the same component as `<Heading>`. Pass `unstyled` to drop the preset type scale; the semantics stay. The [Heading](/docs/components/basic/heading/) page shows all six levels.

Ready-made: [`Heading`](/docs/components/basic/heading/).

## `Primitive.Link`

`<Primitive.Link>` ([PrimitiveLink](sym:@sunglint/components#PrimitiveLink)) provides zero-style navigation link semantics (`role="link"`, `Enter` activation while ignoring `Space`, pointer cursor, and optional external `href` handling). Pass `as={Row | Col | Rect | Layers}` to render a single interactive block host, or `as={Text}` for an inline text link.

[Primitive.Link — Block Row and Inline Text Links](./_demos/link-basic.tsx "live group=link-demo tab=Basic mode=split")

```api-props @sunglint/components#PrimitiveLinkOwnProps @sunglint/components#PrimitiveLinkRenderState
```

## `Primitive.Disclosure` & `Primitive.Accordion`

Use `<Primitive.Disclosure>` for a standalone collapsible section or `<Primitive.Accordion>` for grouped single/multiple collapsible sections — both publish `role="button"` + `expanded` and respond automatically to assistive `expand` / `collapse` actions:

[Primitive.Disclosure & Primitive.Accordion — Zero-Style Collapsibles](./_demos/primitive-disclosure-accordion.tsx "live group=accordion-primitive-demo tab='Primitive.Disclosure & Accordion' mode=split")

Ready-made: [`Accordion`](/docs/components/basic/accordion/).

```api-props @sunglint/components#PrimitiveDisclosureOwnProps @sunglint/components#PrimitiveAccordionOwnProps
```
