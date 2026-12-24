---
title: Accessibility
description: Semantic roles, reactive states, keyboard actions, live regions, and roving focus in @sunglint/ui's A11y namespace — a semantic tree published to Web, macOS, Windows and Linux.
sidebar: { label: "Overview", order: 0 }
---

Because Sunglint renders directly on the GPU without DOM elements, the `A11y` namespace and `Views.accessibility` synchronize a semantic **Accessibility Tree** every frame and publish it natively to:

- **Web (`@sunglint/web`)**: Transparent semantic ARIA mirror synchronized with canvas focus and hit bounds.
- **macOS (`@sunglint/native`)**: Native `NSAccessibility` / VoiceOver elements with bounding rects, values, and actions.
- **Windows (`@sunglint/native`)**: UI Automation (UIA) provider tree for Narrator and NVDA.
- **Linux (`@sunglint/native`)**: AT-SPI objects for Orca and other assistive technologies.
- **Headless Tests ([`@sunglint/testing`](/docs/testing/))**: Semantic queries (`getByRole`, `getByLabel`, `snapshot()`, `announcements`).

## Chapter Pages

| Doc | Covers |
| --- | --- |
| [Roles & Sub-Elements](/docs/accessibility/roles/) | Semantic roles, accessible labels, reactive callbacks, decorative hiding, multi-element sub-regions |
| [States & Actions](/docs/accessibility/states-actions/) | `checked` / `selected` / `expanded` / `disabled` / `value` / `min` / `max` / `step` / `level` / `multiline` — and `onPress` / `onSetValue` / `onAdjust` |
| [Live Regions](/docs/accessibility/live-regions/) | `useAnnouncer()`, `liveRegion: "polite" \| "assertive"`, announced status messages |

## Composition

- **Reactive `accessibility` callbacks** ([Roles & Sub-Elements](/docs/accessibility/roles/)): Pass `accessibility={() => ({ role: "checkbox", label: "...", checked: checked() })}` on any view — signal reads republish automatically.
- **Hide decorative visuals**: Pass `accessibility={false}` on decorative icons, hairlines, or thumbs — plain `<Text>` publishes `role: "text"` unless `accessibility={false}` is set.
- **Sub-element regions**: A single `<Rect>` or `<Canvas>` may return an array of `AccessibilityProps` with local `bounds`, `key` and `parentKey` ([Roles & Sub-Elements](/docs/accessibility/roles/)).
- **Live Regions & Roving Focus**: Call `useAnnouncer()` or set `liveRegion: "polite" \| "assertive"`, and pair composite widgets with `createRovingFocus()` + `tabIndex` + `focusRef` — see [Live Regions](/docs/accessibility/live-regions/) and [Keyboard & Focus](/docs/interaction/keyboard-focus/).

## Next Steps

- Drive semantic queries in tests with [Testing](/docs/testing/) (`getByRole`, `getByLabel`, `snapshot()`, `announcements`).
- Verify GPU steady-frame and accessibility-sync performance with [Performance](/docs/testing/performance/).
- Style the animated interactive views with [Styling & Materials](/docs/styling/tailwind/).
