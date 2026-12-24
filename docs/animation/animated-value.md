---
title: Physics Core
description: Frame-clock physics in @sunglint/ui's Animation namespace — createAnimatedValue(), spring physics, decay, hitstop, keyframes, projectValue and rubberBand.
sidebar: { label: "Physics Core", order: 1 }
---

`createAnimatedValue(initial)` creates a number sampled on the scene's **frame clock** by its animated bindings — transforms, opacity, sizes and mapped `NumberSource` objects all read from one track per scene, with zero component re-execution and zero virtual DOM diffing.

[Animation — createAnimatedValue, spring() & keyframes()](./_demos/animated-value-springs-and-keyframes.tsx "live group=animated-value-demo tab='Springs & Keyframes' mode=split")

## API Reference

```api-props @sunglint/ui#AnimatedValue @sunglint/ui#AnimationOptions @sunglint/ui#SpringOptions @sunglint/ui#DecayOptions
```

Helpers: [createAnimatedValue()](sym:@sunglint/ui#createAnimatedValue), [spring()](sym:@sunglint/ui#spring), [keyframes()](sym:@sunglint/ui#keyframes), [projectValue()](sym:@sunglint/ui#projectValue), [rubberBand()](sym:@sunglint/ui#rubberBand), and [isAnimatedValue()](sym:@sunglint/ui#isAnimatedValue).

## AnimationPlayback & State

`animateTo`, `decay` and `play` return an [AnimationPlayback](sym:@sunglint/ui#AnimationPlayback) handle (`finished`, `pause()`, `resume()`, `cancel()`, `finish()`). `val.state` is a reactive signal that flips to `"finished"` when the track settles and is cancelled by any replacement.

```api-props @sunglint/ui#AnimationPlayback
```
