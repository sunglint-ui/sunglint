---
title: Keyboard & Focus
description: Logical focus, focusVisible modality, subtree focusin/focusout subscriptions, focus handles, and roving focus in @sunglint/ui.
sidebar: { label: "Keyboard & Focus", order: 2 }
---

Keyboard access is built on three pillars: direct view-level focus (`tabIndex` + `focusRef`), Web-named `onKeyDown` / `onKeyUp` and `onFocus` / `onBlur` handlers (carrying authoritative `{ focused, focusVisible }` modality from `SceneFocus`), and composite keyboard navigation (`createRovingFocus`). Any view with `onKeyDown`, `onKeyUp`, `onFocus`, `onBlur`, `tabIndex`, or an `interact` keyboard/focus subscription automatically joins logical focus order.

[Interaction — Keyboard Events, Focus Modality & Hover](./_demos/keyboard-focus-keyboard-and-focus.tsx "live group=keyboard-focus-demo tab='Keyboard & Focus' mode=split")

## Subtree Focus (`focusin` / `focusout`) & Roving Focus

- **Authoritative `focusVisible`**: `onFocus` and `target.on("focus", ...)` receive `{ focused, focusVisible }` directly from `SceneFocus` — pointer presses focus with `focusVisible: false`, while `Tab` and keyboard navigation upgrade `focusVisible: true` without global DOM listeners.
- **Subtree focus awareness**: Containers subscribe to Web-standard `target.on("focusin", ...)` and `target.on("focusout", ...)` via `interact` when they need to track focus anywhere inside their descendant subtree (such as floating toolbars or tooltips), incurring zero tracking cost when unsubscribed.
- **Composable `createRovingFocus()`**: `roving.item({ id, disabled?, order?, onKeyDown?, onFocus?, onBlur? })` implements `InteractController` (`interact={[press, item]}` + `tabIndex={item.tabIndex()}` + `focusRef={item.focusRef}`) and also exposes `.props` (`{ tabIndex, focusRef, interact }`) for direct spreading.

## API Reference

Keyboard & focus props (`onKeyDown`, `onKeyUp`, `onFocus`, `onBlur`, `tabIndex`, `focusRef`) live on [InteractionProps](sym:@sunglint/ui#InteractionProps), paired with [createFocusHandle()](sym:@sunglint/ui#createFocusHandle) and [createRovingFocus()](sym:@sunglint/ui#createRovingFocus):

```api-props @sunglint/ui#RovingFocusOptions @sunglint/ui#RovingFocusController @sunglint/ui#FocusInputEvent
```

Composite-widget semantics that belong to the `A11y` namespace — roles, live regions, and roving-focus announcements — are documented in [Accessibility](/docs/accessibility/).
