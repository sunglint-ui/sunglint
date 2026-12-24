---
title: States & Actions
description: Reactive accessibility states (checked, selected, expanded, current, disabled) and semantic actions (onPress, onExpand, onSetValue, onAdjust) in @sunglint/ui's A11y namespace.
sidebar: { label: "States & Actions", order: 2 }
---

Roles give a node its **identity**; states and actions give it **behavior**. The states below are reactive — signal reads inside the `accessibility` callback republish to the platform automatically, and a state change that fails validation is rejected (not silently dropped).

[Accessibility — Custom GPU Switch & Spinbutton](./_demos/states-actions-semantic-controls.tsx "live group=states-demo tab='Semantic Controls' mode=split")

## Reactive States & Semantic Actions

All accessibility states (`checked`, `selected`, `expanded`, `current`, `disabled`, `level`, `value`, `min`, `max`, `step`, `multiline`) and assistive action handlers (`onPress`, `onExpand`, `onSetValue`, `onAdjust`) are defined on [AccessibilityProps](sym:@sunglint/ui#AccessibilityProps) alongside [AccessibilityRole](sym:@sunglint/ui#AccessibilityRole):

```api-props @sunglint/ui#AccessibilityProps
```

Action gating notes:
- `current` (`boolean | "page" | "step" | "location" | "date" | "time"`) maps to `aria-current` for navigation links, breadcrumbs, and pagination items.
- `onExpand(expanded)` handles `expand` / `collapse` directly (falling back to `onPress()` when omitted and `expanded` disagrees with the action).
- `onPress()` handles `press` on buttons/switches/checkboxes/radios/toggles/links/menu items.
- Disabled nodes are skipped by focus, `onPress`, and `onAdjust` (`menuitem` is the exception for pressability while disabled).

`@sunglint/testing` drives the same actions — `getByRole("spinbutton")`, `getByRole("switch")`, and `snapshot()` all see the same published states and are covered in [Testing](/docs/testing/).
