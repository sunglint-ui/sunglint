---
title: Backdrop Effects
description: Optical backdrop-* effects that sample the pixels behind any box host or Overlay, their sampling order, built-in presets, selection rules and performance behavior.
sidebar: { label: "Backdrop Effects", order: 5 }
---

A backdrop effect (`backdrop-*`, `--sunglint-backdrop`) samples what is already drawn behind a view. It works on any box host (`<Rect>`, `<Col>`, `<Row>`, `<Layers>`, `<Grid>`, `<GridCell>`, `<ScrollView>`) and on `<Overlay>` through `class` / `backdropClass`.

The effects never add a `border`, `rounded` or `shadow`, so compose them with ordinary box utilities:

```tsx
<Col class="bg-s1/78 dark:bg-s1/74 backdrop-blur-md border border-glass-border rounded-xl p-5" />
```

## Blur

`backdrop-blur`, `backdrop-blur-xs/sm/md/lg/xl`, `backdrop-blur-[Npx]`, `backdrop-blur-[var(--b)]` and `backdrop-blur-none` are native Tailwind utilities. Pair them with a translucent fill such as `bg-s1/78 dark:bg-s1/74` for legible frosted panels.

## Built-in glass presets

`theme.css` also ships a refracting `"glass"` effect with four presets. They take their tint from the `glass-tint` theme token; add `border border-glass-border` yourself for a matching edge.

| Preset | Blur | Refraction | Vibrancy | Rim |
| --- | --- | --- | --- | --- |
| `backdrop-glass-subtle` | 3 | 10 | 1.25 | 0.78 |
| `backdrop-glass` | 5 | 18 | 1.38 | 0.95 |
| `backdrop-glass-floating` | 9 | 20 | 1.4 | 0.96 |
| `backdrop-glass-prominent` | 10 | 24 | 1.45 | 1 |

Override single fields with `backdrop-refract-*`, `backdrop-vibrancy-*`, `backdrop-rim-*`, `backdrop-tint-*`, `backdrop-spot-x-*`, `backdrop-spot-y-*` and `backdrop-spot-intensity-*`. An explicit `backdrop-blur-*` overrides the preset's blur.

All of these accept `var(--*)` with `vars`, so continuous values update without re-rendering:

```tsx
<Row
  class="backdrop-glass backdrop-blur-[2px] backdrop-spot-x-(--spot-x) backdrop-spot-intensity-(--spot-i) border border-glass-border rounded-full px-4 h-10"
  vars={{ "--spot-x": spotX, "--spot-i": spotIntensity }}
/>
```

[Liquid Glass](/docs/styling/liquid-glass/) shows these presets in working controls.

## Your own effect

Register a WGSL backdrop shader with `registerEffect()` (see [Shader](/docs/rendering/shader/)), then give it a utility name:

```css
@utility backdrop-frosted-lens {
  --sunglint-backdrop: "frosted-lens"; /* the name passed to registerEffect() */
  --sunglint-effect-blur: 14;
  --sunglint-effect-strength: 0.35;
}
```

## Sampling order

1. **Layer 0 (Behind-window OS Vibrancy)**: On macOS (`NSVisualEffectView BehindWindow`), Windows (`DWMWA_SYSTEMBACKDROP_TYPE`), and transparent Web canvases (CSS `backdrop-filter`), behind-window desktop/wallpaper blur is provided by the host compositor. Pair a translucent window background with semi-transparent `bg-s1/70 dark:bg-s0/65` on structural panes (`region-aux` / `region-chrome`) without stacking a redundant GPU `backdrop-blur`.
2. **Layer ≥ 1 (Same-canvas GPU `BackdropPass`)**: Any view or `<Overlay>` drawn above lower layers with `backdrop-*` snapshots everything already rendered in the same framebuffer and runs Gaussian blur, glass Snell refraction, or a custom `defineBackdropShader()`. Draw order is `backdrop → outer shadow/ring → fill → inset shadow → border → children`, guaranteeing **zero shadow self-refraction** and **zero child self-refraction**.

## When to use one

- Keep reading surfaces and forms solid ([`region-*` / `surface-*`](/docs/styling/surfaces/)).
- For floating panels that carry text, use a high-opacity frosted panel (`74%`–`82%` fill plus `backdrop-blur-*`).
- Reserve `backdrop-glass*` for floating controls, docks, lifted thumbs and focused overlays.
- Keep containers inside an effect `bg-transparent` with `hover:bg-state-hover`, and never nest `backdrop-glass*` inside `backdrop-glass*`.

## Performance & transition invariants

- **Zero-opacity draw elision**: Any box host at `opacity <= 0` (or backface-culled past `90°`) is skipped completely during `DrawList` building — so hidden glass or GPU Shader layers cost **0 `BackdropPass` runs and 0 draw calls** at rest.
- **Exact per-effect backdrop footprint**: Each backdrop shader declares its `maxDisplacement` (clamped to `48` logical px) and `needsBlur`. Pure `backdrop-blur-*` pads by `3*sigma + 3` only (no glass refraction over-padding), and non-blur optical shaders (`needsBlur: false`) skip the horizontal Gaussian blur pass entirely.
- **Opacity-decoupled backdrop sampling**: Because `ViewRecorder` emits the backdrop batch before outer shadows, fills, and children, animating `opacity: 0 → 1` on a box host or `<Overlay>` carrying both `backdrop-glass*` and `shadow-lg` cleanly crosses the empty opacity scope via `sampleThroughOpacity` and modulates `filterOpacity` against the real underlying scene.
- **Zero-self-refraction layer order**: When cross-fading Solid → Glass inside `<Layers>`, place the glass `<Rect>` **first** (directly over the background) and the dissolving Solid `<Rect>` **second** above it so the fading solid fill never enters the glass refraction buffer.
- **Same-canvas backdrop sampling**: GPU `backdrop-*` samples pixels already rendered in the same GPU surface. Inside full-window desktop/web apps (or `<Overlay clipToContent>`), `backdrop-*` blurs and refracts underlying views cleanly; in Web widgets with out-painted `<Overlay>` canvases (`overlayOutpaint: true` and `clipToContent={false}`), keep out-painted popovers solid (`surface-floating`) because a separate transparent overlay canvas cannot sample HTML DOM behind it.
- **Scoped backdrop damage & adaptive degradation**: Non-overlapping sibling animations keep partial dirty-rect redraws next to static glass (`3*sigma + maxDisplacement + 3` expansion only on intersection). Sustained slow frames step down smoothly through `FrameDegradationController` hysteresis.
