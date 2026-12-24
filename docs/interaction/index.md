---
title: Interaction
description: Demand-driven interact subscription bus, Web-consistent single-shot event sugars, focus & roving focus, and drag & drop in @sunglint/ui.
sidebar: { label: "Overview", order: 0 }
---

The `Interaction` namespace in `@sunglint/ui` converges continuous pointer streams, multi-touch/trackpad gestures, and `@sunglint/components/fsm` state machines onto a single **demand-driven `interact` subscription port**, while retaining concise **Web-standard event sugars** on `<Rect>`, `<Col>`, `<Row>`, `<Grid>`, `<GridCell>`, `<Layers>`, and `<Layout>`.

## Chapter Pages

| Doc | Covers |
| --- | --- |
| [Pointer & Press](/docs/interaction/pointer-hover/) | `interact` dynamic pointer capture (`pointerdown` → `pointermove` / `pointerup` / `pointercancel`), `gesture`, `onPointerEnter` / `onPointerLeave`, `onClick` / `onContextMenu` / `onWheel` |
| [Keyboard & Focus](/docs/interaction/keyboard-focus/) | `onKeyDown` / `onKeyUp`, `onFocus` / `onBlur` (`focusVisible`), `focusin` / `focusout`, `tabIndex`, `createFocusHandle`, `createRovingFocus` |
| [Drag & Drop](/docs/interaction/drag-drop/) | `createDragDrop` / `<DragOverlay>` / `<DropSlot>` + OS file drops (`onDragOver` / `onDrop`) |

App-level primary-modifier keyboard shortcuts (`Shortcut`, `ShortcutContext`, `ShortcutSource`) live in [App & Host → Shortcuts](/docs/app-host/shortcuts/).

## Bidirectional Subscription Architecture

1. **Input Side (`interact` + 18-bit `subMask`)**: Every host view tracks an active bitmask of subscribed event channels. Unsubscribed channels incur **zero** hit-path walks or event allocations; continuous `pointermove` / `pointerup` / `pointercancel` listeners are attached dynamically inside `pointerdown` only for the duration of a captured session.
2. **Array Composition (`interact={[press, rovingItem]}`)**: Pass a single `InteractSubscriber` / `InteractController` or a nested array (`composeInteract(a, b, cond && c)`) without `{...props}` handler overwrite collisions. Cleanups run automatically in reverse mount order.
3. **Output Side (`@sunglint/components/fsm` Tiered Response)**: Renderer-agnostic controllers (`createPressable`, `createTrack`, plus Setup-once reactive hooks `usePressable` and `useTrack`) connect directly to Sunglint GPU views (`<Row interact={press} />`) and can be shared with Web DOM shells. Components subscribe lazily to discrete (`longPress`, `deepPress`, `onExtra(key)`, `value`) or continuous (`scrub`, `dynamics`) topics so 60fps samplers stay dormant unless subscribed, while standard hover/active/focus-visible/disabled states run natively in the engine and continuous dynamics drive `AnimatedValue` / `vars` (`var(--*)` in `cva`) with zero per-frame Signal re-renders.

## The Shared `InteractionProps` Contract

- **Subscription port**: `interact` ([InteractInput](sym:@sunglint/ui#InteractInput)) — accepts any `(target: InteractionTarget) => cleanup`, `{ connect(target) }`, or array of controllers/subscribers.
- **Web single-shot event sugars**: `onClick`, `onContextMenu`, `onKeyDown`, `onKeyUp`, `onWheel`, `onDragOver`, `onDrop`.
- **Web hover & focus sugars**: `onPointerEnter` / `onPointerLeave` (subtree-inclusive W3C `pointerenter`/`pointerleave` semantics) and `onFocus` / `onBlur` (`{ focused, focusVisible }`).
- **Base attributes**: `tabIndex` (`0 | -1`), `focusRef` (`createFocusHandle()`), `cursor`, `accessibility`, `anchorRef`, and `pointerEvents` (`"auto" | "none" | "box-none"` on `ViewLayoutProps`).

## Next Steps

- Arrange views with [`Layout`](/docs/layout/) (`Col & Row`, `Resizer`, `Grid`, `ScrollView`, `Layers`, `Overlays`, `Virtualization`, `Custom Layout`).
- Style views with [`Styling & Materials`](/docs/styling/tailwind/).
- Drive reactive state with [Reactive](/docs/reactive/); wire app-level menus and shortcuts in [App & Host](/docs/app-host/).
