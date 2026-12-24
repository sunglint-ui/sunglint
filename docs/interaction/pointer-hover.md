---
title: Pointer & Press
description: Demand-driven interact pointer capture, trackpad/multi-touch gesture subscriptions, subtree-inclusive onPointerEnter/onPointerLeave, click, context menu, and wheel channels in @sunglint/ui.
sidebar: { label: "Pointer & Press", order: 1 }
---

Host views expose single-shot Web sugars (`onClick`, `onContextMenu`, `onWheel`, and subtree-inclusive `onPointerEnter` / `onPointerLeave`) directly on JSX, while continuous captured pointer streams (`pointerdown` → `pointermove` / `pointerup` / `pointercancel`), multi-button capture (`{ buttons: [1] }`), and trackpad/two-finger gestures (`gesture`) subscribe on demand through **`interact`**.

[Pointer & Press — Dynamic Capture, Hover & Wheel](./_demos/pointer-hover-pointer-wheel-and-hover.tsx "live group=pointer-hover-demo tab='Capture, Hover & Wheel' mode=split")

[Pointer & Press — Velocity-Preserving Spring Drag](./_demos/pointer-hover-spring-drag.tsx "live group=pointer-hover-demo tab='Spring Drag' mode=split")

## Demand-Driven Capture & `ScrollView` Handoff

- **Zero idle `pointermove` cost**: Subscribing to `pointermove`, `pointerup`, and `pointercancel` *inside* `target.on("pointerdown", down => ...)` keeps `subMask` free of hover-move work at rest and automatically receives captured pointer coordinates, `translation`, `delta`, `velocity`, `pressure`, and `tiltX/Y` until release.
- **Touch `ScrollView` arbitration**: Inside a `<ScrollView>`, un-prevented touch presses automatically hand off to native-feel scrolling (cancelling the pending press via `pointercancel`) once movement crosses the 8px touch slop along the scroll axis. Calling `down.preventDefault()` on dedicated drag controls (sliders, resizers, scrubbers) retains pointer capture.
- **Trackpad & two-finger gestures**: `target.on("gesture", event => ...)` receives unified `pinch`, `rotate`, and `smartMagnify` streams across native trackpads, `Ctrl+Wheel`, and two-finger touch without mounting unused recognizers.

## API Reference

```api-props @sunglint/ui#InteractionProps exclude=accessibility,onKeyDown,onKeyUp,onFocus,onBlur,tabIndex,focusRef,onDragOver,onDrop
```

Subscription helpers: [interact()](sym:@sunglint/ui#interact), [composeInteract()](sym:@sunglint/ui#composeInteract), [connectInteract()](sym:@sunglint/ui#connectInteract), [InteractionTarget](sym:@sunglint/ui#InteractionTarget), and [InteractController](sym:@sunglint/ui#InteractController). For renderer-agnostic behavior state machines (`createPressable`, `createTrack`), pair `@sunglint/components/fsm` controllers directly via `interact={press}`.
