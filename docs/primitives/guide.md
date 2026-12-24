---
title: Using Headless Primitives
description: Build your own controls on the Primitive namespace, which supplies behaviour and accessibility and no styling.
sidebar: { label: "Using Primitives", order: 1 }
---

`Primitive.*` in `@sunglint/components` is the behaviour of a control without its appearance. Use it when a styled component's `class` / `classList` overrides are not enough and you want your own structure and look. The [catalog](/docs/primitives/catalog/) lists every primitive.

[A toggle chip built on `Primitive.Toggle`](./_demos/primitive-toggle-chip.tsx "live mode=split")

## Choose the host with `as`

`as` picks the node a primitive renders, such as `Row`, `Col`, `Rect` or `Layers`. The host's own props (`class`, `width`, `draw`, `interact`) pass through, and an `interact` you supply runs alongside the built-in one. Each primitive accepts its own set of hosts and has a default.

Compound primitives are assembled from parts, for example `Primitive.Select` with `.Trigger`, `.Value`, `.Content` and `.Item`.

## Read state from the render prop

Where a primitive or part has state to show, `children` may be a function of it, such as `{state => <Text text={state.pressed ? "On" : "Off"} />}`. The function runs **once**. When the state changes, the parts of the UI that read it update in place; nothing re-renders the whole control.

## Controlled and uncontrolled state

- **Controlled only:** you own the value and pass it back (`checked`, `pressed` or `value` with `onChange`). This covers text inputs, toggles, checkboxes, switches, radio groups, sliders and number and file inputs.
- **Controlled or uncontrolled:** pickers, selects, menus, dialogs, tooltips, disclosures, accordions, tabs, pagination, trees and tables also accept a `default*` prop and keep the state themselves.

Many compound primitives also export the hook that holds their state (`useSelect`, `useDialog`, `useTree` and others) for structures the parts cannot express. The catalog names them.

## What is handled, and what is yours

| Built in | Yours |
| --- | --- |
| Accessibility role and state | All visuals, including hover, pressed and focus rings |
| Keyboard operation for the control's pattern | Layout and size |
| Assistive-technology actions | An accessible name: `ariaLabel`, or a surrounding `Primitive.Label` where the control supports it |
| Blocking activation while `disabled` | Disabled appearance |

For styling, the `hover:`, `active:`, `focus-visible:` and `disabled:` variants resolve natively on the host; see [Tailwind](/docs/styling/tailwind/). A primitive with no `focus-visible` style gives keyboard users no visible focus.
