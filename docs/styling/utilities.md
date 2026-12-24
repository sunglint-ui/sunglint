---
title: Utilities & Behavior
description: Native Tailwind utilities for typography, box visuals, layout, interactive states, 3D perspective, behavior notes, and architectural boundaries.
sidebar: { label: "Utilities & Behavior", order: 2 }
---

Sunglint lowers native Tailwind CSS v4 utilities directly onto its GPU scene graph primitives across WebGPU, WebGL2, Metal, and Direct3D 12.

## Box visuals, shadows, and gradients

Box and composite views (`Col`, `Row`, `Rect`, `Grid`, `Layers`, `ScrollView`, `LazyList`, `Canvas`, `CanvasLayer`, `Collapse`, `Overlay`) support:

- **Fills & Oklab linear gradients**: `bg-*`, `bg-linear-to-*` (and `bg-gradient-to-*`), `from-*`, `via-*`, `to-*` with optional percentage stops, plus arbitrary CSS color literals (`bg-[#1e293b]`, `bg-[rgb(...)]`, `bg-[oklch(...)]` — compiled to sRGB hex with a non-fatal theme-token warning unless paired with `dark:`).
- **Surface scale, regions & glass tokens**: `bg-s0`..`bg-s9` elevation, horizontal `Z=0` `region-*` presets, polarity state scrims, and glass tokens — see [Theming](/docs/styling/themes/) for the ladder mechanism and [Surfaces & Regions](/docs/styling/surfaces/) for the preset tables.
- **Borders, per-corner radii & rings**: `border`, `border-t/r/b/l-*`, `rounded-*`, `rounded-t/b/l/r/tl/tr/bl/br-*`, `ring-*`, `ring-offset-*`. Partial border patches (`border-accent`, `border-2`) compose associatively across `class`, `classList`, `cn()`, and `cva()` without repeating width or color.
- **Outer & inset shadows**: `shadow-*`, `inset-shadow-*`, `shadow-inner`, `shadow-[inset_...]`, including standalone colored shadow overrides (`shadow-accent/30`) that retint active shadow layers cleanly.
- **Optical backdrop (any box host & `<Overlay>`)**: `backdrop-*` utilities ([Backdrop Effects](/docs/styling/backdrop-effects/)) compile directly on any box host (`Rect`, `Col`, `Row`, `Layers`, `Grid`, `GridCell`, `ScrollView`) and `<Overlay>` (`class` / `backdropClass`), rejecting only `<Image>` / `<Text>`.
- **Media fit (`Image`, `Svg`, `Video`)**: `object-cover`, `object-contain`, and `object-fill`, plus standard layout sizing (`w-*`, `h-*`, `shrink-*`, `self-*`).
- **Transitions & 2D/3D transforms**: `translate-*`, `scale-*`, `rotate-*`, `rotate-x/y/z-*`, `perspective-*`, `backface-hidden/visible`, `origin-*`, `opacity-*`, and solid-color transitions (`transition-*`, `duration-*`, `delay-*`, `ease-*` — including standalone timing overrides like `duration-300 ease-linear`) lower directly to the GPU presentation anchor. See also [Physics Core](/docs/animation/animated-value/) for physics-driven motion.

[Gradients, Shadows, and Rings](./_demos/utilities-gradients-shadows-and-rings.tsx "live mode=split")

## Typography

`Text` and `Paragraph` compose size, weight, family, and style utilities directly in `class` (and accept base `color`/`font` on `TextProps.style`):

- **Font**: `text-xs`..`text-5xl`, `font-normal`..`font-bold`, `font-sans` / `font-mono`, `italic` / `not-italic`.
- **Spacing & metrics**: `leading-*`, `tracking-*` / `-tracking-*`, `tabular-nums` / `normal-nums`.
- **Wrapping & decoration**: `text-left/center/right/start/end`, `truncate`, `line-clamp-*` / `line-clamp-none`, `whitespace-normal/pre-wrap`, `uppercase` / `lowercase` / `capitalize` / `normal-case`, `underline`, `line-through`, `no-underline`, `select-text` / `select-none`.

[Typography Utilities](./_demos/utilities-typography-utilities.tsx "live mode=split")

## Layout & Grid

- **Sizing & spacing**: `w-*`, `h-*`, `size-*`, `min-w/h-*`, `max-w/h-*`, `w-full`, `h-full`, `size-full` (`{ width: "100%", height: "100%" }`), `w-1/2`, `p/px/py/pt/pr/pb/pl-*`, `gap-*`, `gap-x/y-*`.
- **Stack distribution (`Row` / `Col`)**: `items-*`, `justify-start/center/end/between/around/evenly`, `grow`, `shrink`, `shrink-0`, `shrink-[N]`, `flex-1` / `flex-auto` (`grow: 1, shrink: 1`), `flex-initial` (`grow: 0, shrink: 1`), `flex-none` (`grow: 0, shrink: 0`), `self-start/center/end/stretch`.
- **Grid (`Grid` / `GridCell`)**: `grid-cols-*`, `col-span-*`, `row-span-*`, `justify-self-start/center/end/stretch`, `place-self-start/center/end/stretch`.
- **Stacking & input**: `z-*`, `overflow-hidden/visible`, `pointer-events-none/auto`, `cursor-*`, `absolute inset-0` (`sizing: "matchParent"` inside `Layers`). Use `<Show when={...}>` instead of CSS `hidden` (`display: none`) to conditionally unmount views.

## Interactive states, dark mode, and scene breakpoints

Supported variants lower directly into scene interaction and theme channels:

- **Transforms & 3D perspective**: `translate-x/y-*`, `scale-*`, `rotate-*`, `rotate-x/y/z-*`, `perspective-*` (`perspective-normal`, `perspective-midrange`, `perspective-[900px]`, `perspective-none`), `backface-hidden/visible`, `origin-*`.
- **Interaction states**: `hover:*`, `active:*`, `focus:*`, `focus-visible:*`, `disabled:*` (colors, borders, rings, shadows, opacity, and 2D/3D transforms). When a node is disabled, `disabled:*` takes strict precedence and masks `hover:*` / `active:*` visuals (including `active:scale-*`). In typed JS `style` objects, `active` / `focus` are supported aliases of `pressed` / `focused`, and `rotate` / `rotateZ` alias `rotation`.
- **Group variants**: `group`, `group-hover:*`, `group-active:*`, `group-focus-within:*`, `group-disabled:*`.
- **Theme & viewport**: `dark:*` follows the mounted scene theme; `sm:`, `md:`, `lg:`, `xl:`, `2xl:` track the logical scene width (independent of the outer browser viewport).

[Hover, Active, Disabled, and Group States](./_demos/utilities-hover-active-disabled-and-group-states.tsx "live mode=split")

## 3D perspective and backface visibility

`@sunglint/tailwind` compiles Tailwind v4 3D rotation, `@theme` perspective scales, and backface culling utilities directly to `transform` fields on the GPU compositor:

- **3D rotation (`rotate-x-*`, `rotate-y-*`, `rotate-z-*`)**: Positive/negative angles (`rotate-x-12`, `-rotate-y-45`, `rotate-x-[30deg]`, `rotate-z-6`) lower to radians (`transform.rotateX`, `transform.rotateY`, `transform.rotation`) and support interaction states (`hover:rotate-y-12`, `active:-rotate-x-6`, `focus:*`, `dark:*`). `rotate-none` and `transform-none` reset `rotateX`, `rotateY`, and `rotation` to `0`.
- **Perspective (`perspective-*`)**: Built-in `@theme` scale tokens (`perspective-dramatic` `100px`, `perspective-near` `300px`, `perspective-normal` `500px`, `perspective-midrange` `800px`, `perspective-distant` `1200px`), custom `@theme --perspective-*` tokens, and arbitrary lengths (`perspective-[900px]`) lower to CSS pixels on `transform.perspective`. `perspective-none` sets `perspective: 0` (orthographic projection), while omitting `perspective` in `@sunglint/ui` runtime `TransformTarget` during 3D rotation defaults to `900` px.
- **Backface visibility (`backface-hidden`, `backface-visible`)**: Sets `transform.backfaceVisibility` (`"hidden" | "visible"`, default `"visible"`). When `backface-hidden` is active and `cos(rotateX) * cos(rotateY) <= 0` (past `90°`), the compositor skips capture and draw calls (`0` draw calls) and automatically blocks pointer hit-testing on that face.
- **Pivot (`origin-*`)**: `origin-center`, `origin-top`, `origin-left`, `origin-bottom-right`, and percentage origins set `transform.origin` (`{ x, y }` in `0..1`, default `{ x: 0.5, y: 0.5 }`).

[3D Perspective, Rotate X/Y, and Backface Culling](./_demos/utilities-3d-perspective-rotate-x-y-and-backface-culling.tsx "live mode=split")

[Flip Card with Live Back Face](./_demos/utilities-3d-flip-card.tsx "live mode=split")

## Utility behavior reference

These are the cases where a Tailwind-style utility differs subtly from browser CSS:

| Pattern | Runtime behavior |
| --- | --- |
| `p-4 p-2`, custom `--spacing`, `rounded-card` | Tailwind resolves precedence within a single `class` string; JSX attribute order resolves precedence across `class`, `classList`, `cn()`, and explicit props. Custom spacing and radius tokens come from the active `@theme`. |
| `opacity-0`, `invisible`, `visible` | `opacity-0` keeps pointer hit testing, focus, and accessibility active. `invisible` preserves layout geometry while excluding the view from paint, pointer hits, focus, and accessibility; a descendant can explicitly restore `visible`. |
| `backdrop-*` on any box host or `<Overlay>` | Samples content beneath the host plus earlier paint in the same overlay. Content updates refresh the visible backdrop automatically even when the host subtree itself is unchanged. |
| `tracking-wide`, `-tracking-wide`, `uppercase`, `tabular-nums` | Styled `Text` routes through the rich paragraph layout engine with full wrapping, alignment, ellipsis, bidi, and selection. `em` tracking resolves per run font; clipboard copy and accessible names preserve the source text. |
| `dark:bg-zinc-900 md:w-1/2` | Theme mode and scene-width breakpoints react independently. Resizing an embedded widget or `<sunglint-live>` canvas crosses breakpoints based on its own logical width rather than the browser window width. |
| `transition-all ease-in-out` | Resolves standard CSS cubic-bezier curves (aligned between JS `AnimationEasing` names and Tailwind `ease-*` tokens) and animates transforms, opacity, and solid colors directly on the GPU presentation anchor. |
| `rotate-x-*`, `rotate-y-*`, `perspective-*`, `backface-hidden` | `rotate-x/y/z-*` compile to radians; `perspective-*` resolves `@theme` scale tokens or CSS lengths (`perspective-none` → `0`, orthographic); `backface-hidden` skips paint and blocks pointer hits whenever `cos(rotateX) * cos(rotateY) <= 0`. |

### Remaining differences vs browser CSS

- **Backdrop sampling boundary**: `backdrop-blur-*` samples within the Sunglint scene (stopping at the scene root or nearest isolated opacity group). Underlying HTML DOM elements or native OS desktop wallpaper pixels are outside the sample region.
- **Typography casing & tabular digits**: `tabular-nums` lays out ASCII digits in equal-width cells from the active font face. Case transforms use language-neutral casing, and `capitalize` follows the runtime's word segmentation.
- **Definite heights for percentages**: Percent heights (`h-full`, `h-1/2`) inside stacks require a definite parent height; an intrinsically sized parent measures its children's natural height to prevent layout cycles.
- **Single fill layer per box**: A box holds either a solid fill or a linear gradient. If a template declares both, the linear gradient owns the fill slot — layer separate views inside `<Layers>` when you need both.
- **Transition scope**: `transition-all` in Tailwind classes animates transforms, opacity, and solid colors (not layout dimensions or shadows). Use `layoutTransition` / `layoutId` for animated layout geometry.
- **Arbitrary CSS color literals**: `bg-[#1e293b]`, `text-[rgb(...)]`, and `bg-[oklch(...)]` compile to static sRGB hex values at build time and emit a non-fatal warning recommending semantic theme tokens (suppressed when paired with `dark:` overrides).

## Architectural boundaries

Sunglint is a deterministic, cross-platform GPU scene graph with Setup-once fine-grained reactivity — not a browser DOM/CSS layout engine.

### Sunglint native APIs

Capabilities where Sunglint's typed APIs are faster, safer, or more expressive than CSS utilities:

| Area | Use instead of CSS utilities |
| --- | --- |
| Layout containers & mounting | `Row`, `Col`, `Layers`, `Grid`, `Spacer`, `ScrollView`, `LazyList`, `LayoutProtocol`, `<Show when={...}>` (not `flex`, `flex-col`, `block`, `relative`, `fixed`, `hidden`) |
| Physics & mount animation | `AnimatedValue`, `spring()`, `Keyframes`, and `transition={{ enter, exit }}` on `Show` / `Switch` / `For` / `RouteView` |
| Custom graphics | `Rect.draw`, `drawVector`, `ShaderPaint`, `defineCustomPass` |
| Native input & overlays | `pointerEvents="box-none"`, `interact`, `Overlay` + `anchorRef`, `accessibility` |

### Explicit non-goals

High-cost or web-legacy CSS features intentionally omitted to preserve Setup-once invalidation and four-backend GPU parity:

- **CSS cascade & arbitrary selectors**: `[&>*]:`, `peer-*`, `has-[...]`, `first:` / `odd:` / `nth-*`, `before:` / `after:`, `space-x/y-*` (use `gap-*`). `@apply` is supported only inside custom `@utility` presets in your app theme CSS (see [Customizing surfaces](/docs/styling/surfaces/#customizing-surfaces)) — it is not a general cascade mechanism.
- **HTML document flow**: `inline`, `inline-block`, `float`, `clear`, `table-*`, `columns-*`, negative margin collapsing, `@tailwindcss/typography` (`prose`).
- **Generic offscreen filter chains**: `mix-blend-mode`, `background-blend-mode`, arbitrary `mask-image`, and chained CSS filters (`sepia`, `hue-rotate`, `saturate`, `invert`).
- **Unsupported 3D & transform properties**: `translate-z-*`, `skew-*`, `transform-style` (`preserve-3d`), and `perspective-origin-*` (`rotate-x/y/z-*`, `perspective-*`, `backface-hidden/visible`, and `origin-*` are supported via GPU 3D perspective composition).
- **CSS container queries**: `@container` / `@md:`.

## API Reference

For driving the 3D transform fields from `@sunglint/ui`, see [TransformTarget](sym:@sunglint/ui#TransformTarget):

```api-props @sunglint/ui#TransformTarget
```
