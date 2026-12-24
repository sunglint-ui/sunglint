---
title: Roles & Sub-Elements
description: Semantic roles, labels, decorative hiding, and multi-element sub-regions in @sunglint/ui's A11y namespace.
sidebar: { label: "Roles & Sub-Elements", order: 1 }
---

Because Sunglint renders directly on the GPU without DOM nodes, the `A11y` namespace synchronizes a semantic **Accessibility Tree** every frame and publishes it natively to Web (ARIA mirror), macOS (`NSAccessibility` / VoiceOver), Windows (UI Automation / Narrator), Linux (AT-SPI / Orca), and the headless `@sunglint/testing` queries.

Every accessible node is described by a `role` + `label` pair — the role is one of the 25 semantic roles below, and the accessible name is read from `label` — with optional state fields layered on top (see [States & Actions](/docs/accessibility/states-actions/)).

[Accessibility — Headings, Decorative Hiding & Expanded State](./_demos/roles-roles-and-hiding.tsx "live group=roles-demo tab='Roles & Hiding' mode=split")

## Semantic Roles

Supported roles in [AccessibilityRole](sym:@sunglint/ui#AccessibilityRole):

- **Content**: `text` (default for `<Text>` / `<Paragraph>`), `heading` (`level` 1..n), `img` (`alt` from `<Image>` / `<Svg>` / `<Video>`).
- **Actions & Links**: `button` (pressable controls and surfaces), `link` (`href` from `<Link>`).
- **Inputs, Progress & Toggles**: `switch` / `checkbox` / `radio` (`checked`: `true` / `false` / `"mixed"`), `slider` (`value` / `min` / `max` / `step`), `progressbar` (`value` / `min` / `max` / `"loading"`), `textbox` (`multiline`, `value`), `spinbutton` (`value` / `min` / `max` / `step`, `onAdjust`), `combobox` (`value`, `expanded`, `selected`, `onSetValue`).
- **Collections, Menus & Landmarks (Containers)**:
  - **Container / landmark roles** automatically establish cross-node `parentId` ownership for all descendant accessible nodes (isolated at `<Overlay>` boundaries, published as `aria-owns` on Web, `AXChildren` on macOS, UIA tree children on Windows, and AT-SPI children on Linux): `navigation`, `menu`, `tablist`, `tabpanel`, `listbox`, `radiogroup`, `dialog`, and `tree`.
  - **Collection items**: `option`, `tab`, `menuitem`, and `treeitem` (`level`, `expanded`, `selected`, `disabled`).

## Describing Views

- **Reactive callback**: `accessibility={() => ({ role, label, ... })}` republishes automatically when tracked signals change (see [AccessibilityProps](sym:@sunglint/ui#AccessibilityProps)).
- **Decorative hiding**: `accessibility={false}` excludes decorative icons, hairlines, or duplicated inner `<Text>` inside composite widgets.
- **Sub-element regions**: `accessibility={[{ key, role, label, bounds, parentKey }, ...]}` publishes multiple virtual child regions from a single `<Rect>` or `<Canvas>` (unique `key`s within the node; bounds re-project automatically on resize).
- **Live announcements**: `liveRegion` announces changes automatically — see [Live Regions](/docs/accessibility/live-regions/).
