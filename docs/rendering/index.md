---
title: Rendering
description: Render-level host primitives (Rect, Text, Paragraph), shared property contracts, GPU drawing & media, and the canvas layer model in @sunglint/ui.
sidebar: { label: "Overview", order: 0 }
---

The `Views` namespace in `@sunglint/ui` is the render-level foundation of Sunglint: **`<Rect>`**, the one interactive render-level primitive, **`<Text>`** / **`<Paragraph>`**, the text leaves, plus the **shared property contracts** (`ViewLayoutProps`, `InteractionProps`, `ContainerProps`) that bind views to GPU host properties — no wrapper components, no JSX re-renders.

Beyond the render-level atom, the rendering of a scene is driven by optical backdrop materials, canvas layers, vector drawing, media, and GPU shader hooks: [Surfaces & Regions](/docs/styling/surfaces/) for `region-*` / `surface-*`, [Backdrop Effects](/docs/styling/backdrop-effects/) for `backdrop-*`, [Canvas](/docs/rendering/canvas/) for `<Canvas>` / `<CanvasLayer>`, [SVG](/docs/rendering/svg/) for `<Svg>`, [Image](/docs/rendering/image/) for `<Image>`, [Video](/docs/rendering/video/) for `<Video>`, [Shader](/docs/rendering/shader/) for `defineShaderPaint()`, `defineBackdropShader()`, and `registerEffect()`, and [Custom Pass](/docs/rendering/custom-pass/) for `defineCustomPass()`.

Most primitives people actually write views in are layout-family primitives (`Col`, `Row`, `Grid`, `ScrollView`, `Spacer`, `Layers`, `Layout`, `Resizer`, and the composite shells `Overlay`, `Collapse`, `LazyList`). They are cataloged with their guides under [Layout](/docs/layout/) — this page covers the shared contracts and the render-level atom.

## Render-Level Primitives

| Doc | Covers |
| --- | --- |
| [Rect](/docs/rendering/rect/) | Surface styling, `draw` hook, `measureWidth` / `measureHeight`, accessibility & `connect` |
| [Canvas](/docs/rendering/canvas/) | `<Canvas>` & `<CanvasLayer>` — multi-layer GPU 2D drawing, vector paths, independent layer invalidation |
| [SVG](/docs/rendering/svg/) | `<Svg>` — inline SVG markup as a cached GPU texture |
| [Image](/docs/rendering/image/) | `<Image>` — raster texture decoding & caching |
| [Video](/docs/rendering/video/) | `<Video>` — native platform video players |
| [Shader](/docs/rendering/shader/) | `defineShaderPaint()`, `defineBackdropShader()`, and `registerEffect()` — portable WGSL paint & optical backdrop shaders |
| [Custom Pass](/docs/rendering/custom-pass/) | `defineCustomPass()` + `useCustomPassHost()` — runtime-compiled GPU passes with storage buffers |

Text leaves ([`<Text>`](/docs/text/) / [`<Paragraph>`](/docs/text/paragraph/)) and the layout-family primitives (`Col`, `Row`, `Grid`, `ScrollView`, `Spacer`, `Layers`, `Layout`, `Resizer`) live in their own chapters — [Text](/docs/text/) and [Layout](/docs/layout/). The composite shells — `Overlay` ([Overlays](/docs/layout/overlays/)), `Collapse` ([Transitions](/docs/animation/transitions/)), `LazyList` ([Virtualization](/docs/layout/virtualization/)) — mount inside the layout scene tree.

## The Three Shared Prop Contracts

1. **`ViewLayoutProps`** (shared by `Rect`, `Text`, `Paragraph`, and all containers):
   - Tailwind & sizing: `class`, `classList`, `width`, `height`, `grow`, `shrink`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `sizing`, `alignSelf`, `justifySelf`
   - Composition & GPU FX: `opacity`, `transform`, `zIndex`, `sticky`, `stickyOffset`, `visibility`, `pointerEvents` (`"auto" | "none" | "box-none"`)
   - Transitions & anchors: `transition`, `layoutTransition`, `layoutId`, `anchorRef`, `id`, `layoutRole`, `layoutData`, `groupHover`, `groupFocusWithin`
2. **`InteractionProps`** (shared natively by `Rect`, `Col`, `Row`, `Grid`, `GridCell`, `Layers`, `Layout`):
   - Subscription port: `interact` (demand-driven captured pointer streams, trackpad/touch gestures, and `@sunglint/components/fsm` state machines; composable as arrays)
   - Single-shot Web sugars: `onClick`, `onContextMenu`, `onKeyDown`, `onKeyUp`, `onWheel`, `onDragOver`, `onDrop`
   - Hover & focus Web sugars: `onPointerEnter`, `onPointerLeave` (subtree-inclusive), `onFocus`, `onBlur` (`focusVisible`)
   - Base attributes: `cursor`, `tabIndex` (`0 | -1`), `focusRef` (`createFocusHandle()`), `accessibility`, `anchorRef`
3. **`ContainerProps`** (shared by all containers):
   - Stack & box layout: `gap`, `columnGap`, `rowGap`, `padding`, `paddingX`, `paddingY`, `align`, `justify`, `clip`, `selectionScope`, `style`, `contentOffset`

## Next Steps

- Arrange views with [`Layout`](/docs/layout/) (`Col & Row`, `Resizer`, `Grid`, `ScrollView`, `Layers`, `Overlays`, `Virtualization`, `Custom Layout`).
- Style views with [`Styling & Materials`](/docs/styling/tailwind/) (`class`, `cva`, themes, surfaces, backdrop effects).
- Drive pointer/focus/gestures in [`Interaction`](/docs/interaction/) or use zero-style semantic controls in [Headless Primitives](/docs/primitives/guide/).
