---
title: Animation
description: Frame-clock GPU animations in @sunglint/ui's Animation namespace — createAnimatedValue(), spring physics, hitstop, keyframes, decay, transitions, Collapse, and FLIP layoutTransition / layoutId.
sidebar: { label: "Overview", order: 0 }
---

The `Animation` namespace evaluates motion directly on the scene's frame clock — updating GPU transforms, opacity, and solid fill/border colors at display refresh rate with **zero component re-execution and zero virtual DOM diffing**.

## Chapter Pages

| Doc | Covers |
| --- | --- |
| [Physics Core](/docs/animation/animated-value/) | `createAnimatedValue()`, spring physics, `decay`, `hitstop`, `keyframes()`, `projectValue`, `rubberBand` |
| [Transitions](/docs/animation/transitions/) | Declarative `transition` — enter/exit lifecycles, mounted transform/opacity/`colors`, `<Collapse>`, reduced motion |
| [FLIP & Shared Elements](/docs/animation/layout-transition/) | GPU-anchor `layoutTransition`, `layoutId` shared-element handoffs, reduced-motion gating |

## Composition

- **Declarative `transition` prop** ([Transitions](/docs/animation/transitions/)): Animate `enter`/`exit` lifecycles (`opacity`, `translateX/Y`, `scale`, `rotation`, `heightFactor`) and mounted `transform`, `opacity`, and `colors`.
- **`createAnimatedValue(initial)`** ([Physics Core](/docs/animation/animated-value/)): Bind directly to `transform`, `opacity`, `width`, `height`, or mapped `NumberSource` objects. Supports `animateTo()`, `play(keyframes(...))`, `decay()`, `hitstop(durationMs)`, and `stop()` (`{ value, velocity }` handoff from [`interact` Pointer & Press](/docs/interaction/pointer-hover/)).
- **Zero-layout `transform` & `opacity`**: Animating `transform` and `opacity` skips layout completely, updating only the GPU paint node ([Transitions](/docs/animation/transitions/)).
- **FLIP `layoutTransition` & `layoutId`** ([FLIP & Shared Elements](/docs/animation/layout-transition/)): Interpolates layout position/size on GPU anchors with zero follow-up layout passes, and hands off scene-space bounds across mounting/unmounting branches (including root ↔ `<Overlay>` expansions). Respects `theme.motion.reduce`.

## Reduced Motion & Degraded Frames

`theme.motion.reduce` (and scene degradation when the GPU is busy) forces every channel to `{ durationMs: 0 }` — lifecycle, mounted, FLIP, and color transitions — all on the same clock path as `AnimatedValue`.

## Next Steps

- Style the animated views with [`Styling & Materials`](/docs/styling/tailwind/) (`class`, `cva`, themes, surfaces, backdrop effects).
- Pointer-drag fling feedback uses the `stop()` snapshot handoff from `createAnimatedValue` — see [Pointer & Press](/docs/interaction/pointer-hover/).
- Verify GPU steady-frame behavior with [Testing & Performance](/docs/testing/performance/) (zero-layout `transform`/`opacity`, 0 layout passes).
