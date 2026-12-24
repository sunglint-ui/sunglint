---
title: Transitions
description: Declarative enter/exit, mounted transform/opacity/color transitions, Collapse height animation, and lifecycle callbacks in @sunglint/ui.
sidebar: { label: "Transitions", order: 2 }
---

The `transition` prop animates views declaratively — lifecycle **enter/exit** with `enter`/`exit` values (opacity, translateX/Y, scale, rotation, `heightFactor`), mounted changes to `transform`/`opacity`/`colors`, all evaluated on the scene's frame clock with **zero component re-execution and zero virtual DOM diffing**. Views mount and animate on the same clock path as `AnimatedValue` (see [Physics Core](/docs/animation/animated-value/)).

[Animation — Declarative Enter/Exit & Collapse](./_demos/transitions-enter-and-exit.tsx "live group=transitions-demo tab='Enter & Exit' mode=split")

[Animation — Transform, Opacity & Color Transitions](./_demos/transitions-mounted-transitions.tsx "live group=transitions-demo tab='Mounted Transitions' mode=split")

## API Reference — transition Prop

```api-props @sunglint/ui#TransitionSpec @sunglint/ui#TransitionValues
```

`transition` may also be a single [AnimationOptions](sym:@sunglint/ui#AnimationOptions) shorthand (equivalent to `{ all: opts }`), paired with [spring()](sym:@sunglint/ui#spring). Lifecycle animations keep the view mounted while the exit transition finishes, then dispose — the exit callback fires after disposal only when reduced motion collapses the exit immediately.

## Mounted Transitions — GPU Presentation Anchors

`transform` and `opacity` are animated on **zero-layout GPU presentation anchors**: changing them skips layout entirely, re-recording only the paint node. `colors` animates solid `style` fill, border and interaction-state colors (see [Styling](/docs/styling/utilities/)). Mounted transition timing for opacity/transform does not invalidate layout — a common cause of spurious layout passes is mutating `width`/`height`/`padding`/`gap` instead of transform state (see [Performance](/docs/testing/performance/)).

## Collapse — Animated Height

[Collapse](sym:@sunglint/ui#Collapse) (`<Collapse expanded animation?>`) mounts children while `expanded` and grows/shrinks their height between `0` and natural content height via the enter transition's `heightFactor` — no text rewrap, no layout re-measurement of the contents. It accepts `animation` as [AnimationOptions](sym:@sunglint/ui#AnimationOptions) and the same `children` composition as other containers.

## Reduced Motion & Degraded Frames

`theme.motion.reduce` (and scene degradation) forces every channel to `{ durationMs: 0 }` — lifecycle, mounted and FLIP animations, and color transitions — except where the semantics demand otherwise (e.g. `onEnterComplete` still fires).
