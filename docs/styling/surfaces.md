---
title: Surfaces & Regions
description: Solid, zero-backdrop-cost presets for workspace panes (region-*) and elevation (surface-*), and how to customize them.
sidebar: { label: "Surfaces & Regions", order: 4 }
---

Surfaces are the solid fills your layout is built from. They add no extra `HostNode` and no `BackdropPass`, so they are the default for anything people read or type into.

- **`region-*`** paints panes that sit side by side on the same plane (`Z=0`).
- **`surface-*`** paints things that sit above or below that plane.

For effects that sample the pixels behind a view, see [Backdrop Effects](/docs/styling/backdrop-effects/).

[Regions & Surface Elevation](./_demos/surfaces-regions-and-elevation.tsx "live mode=split")

## Workspace regions (`region-*`)

In multi-pane desktop workspaces, 90%+ of panes sit on the same `Z=0` plane separated by `1px border-border` seams with no drop shadows. `region-*` follows a consistent **visual-focus polarity** in both light and dark modes (**brightest/clearest at the primary viewport `focal`, progressively receding outward**; `darkroom` inverts to deep neutral darkness so luminous 3D/photo content dominates):

| Utility | Light / Dark Fill | Typical Pane | Translucent Upgrade (Desktop Vibrancy) |
| --- | --- | --- | --- |
| `region-focal` | `bg-s0 dark:bg-s1` | Primary editor / document / canvas | Keep opaque for peak legibility |
| `region-dock` | `bg-s1 dark:bg-s1` | Primary inspector docked beside `focal` | Pair with `surface-recessed` inner slots |
| `region-aux` | `bg-s2 dark:bg-s0` | File tree / outliner / sidebar | Override with `bg-s1/70 dark:bg-s0/65` on translucent desktop windows |
| `region-shelf` | `bg-s2 dark:bg-s0` | Activity bar / narrow icon rail | Solid or shared sidebar vibrancy |
| `region-well` | `bg-s3 dark:bg-black` | Console / timeline / sunken tray | Keep recessed |
| `region-chrome` | `bg-s2 dark:bg-s0` | Top menu bar / toolbar / tab strip | Vibrancy at Level 0 or frosted/glass over scrolling media |
| `region-ground` | `bg-s3 dark:bg-black` | Bottom status bar / outer bezel | Lowest visual presence |
| `region-darkroom` | `bg-s9 dark:bg-black` | 3D / photo / video darkroom stage | Deep neutral ground behind vibrant artwork |

## Elevation (`surface-*`)

- `surface-base` (`bg-s0`)
- `surface-card` (`bg-s1 border border-border rounded-xl`)
- `surface-raised` (`bg-s2 border border-border rounded-xl shadow-sm`)
- `surface-floating` (`bg-s0 dark:bg-s3 border border-border rounded-2xl shadow-lg`)
- `surface-recessed` (`bg-s2 dark:bg-s0 border border-border rounded-lg`)

The presets are backed by the `s0`–`s9` luminance scale described in [Theming](/docs/styling/themes/#surface-elevation-ladder--state-tokens).

## Customizing surfaces

`region-*` and `surface-*` are Tailwind v4 `@utility` rules backed by semantic tokens, so you can change them at three levels:

1. **On one view** — append standard utilities (`surface-card rounded-2xl` overrides the preset radius).
2. **Through theme tokens** — adjust `--theme-base`, `--color-s0`..`--color-s9` or `--color-border` in `@theme` / `.dark` to re-skin every preset.
3. **By redefining the preset** — for example, to make every sidebar translucent:

   ```css
   @utility region-aux {
     @apply bg-s1/70 dark:bg-s0/65;
   }
   ```
