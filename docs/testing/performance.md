---
title: Profiling & Performance
description: Measure CPU, GPU, layout, and UI Worker performance across desktop and web using Bun CPU Profiler, FrameStats, and @sunglint/perf benchmarks.
sidebar: { label: "Performance", order: 2 }
---

Sunglint executes component setup once, updates reactive properties directly on retained scene nodes, and renders instanced GPU batches. When diagnosing frame-time regressions or optimizing complex views, measure across three complementary layers:

1. **UI Worker CPU profiling (`SUNGLINT_CPU_PROFILE`)** — call-stack sampling inside a live desktop app.
2. **Runtime frame telemetry (`FrameStats`)** — lightweight per-frame CPU timing, draw calls, and layout counts on Web and Desktop.
3. **Repeatable GPU & CPU benchmarks (`@sunglint/perf`)** — isolated offscreen Metal benchmarks with commit-to-commit regression comparison.

## 1. Profiling the Desktop UI Worker (Bun CPU Profiler)

On desktop (`@sunglint/native`), the application UI runs inside a dedicated Bun UI Worker thread while AppKit/Win32 manages the native window thread. Running Bun's process-level `--cpu-prof` only profiles the launcher's main thread.

To profile the **UI Worker** directly, set `SUNGLINT_CPU_PROFILE` to a new file path inside an existing directory before launching desktop dev:

```bash
profile="$(mktemp -d)/ui-worker.cpuprofile"
SUNGLINT_CPU_PROFILE="$profile" bunx sunglint dev --target desktop
```

### How it works

- When `SUNGLINT_CPU_PROFILE` is set, the desktop host activates Bun's `node:inspector/promises` CPU profiler inside the UI Worker. When unset, profiling overhead is zero.
- JavaScript hot reloads within the same dev session continue sampling into the same profile.
- When you quit the desktop app cleanly, the worker writes a standard `.cpuprofile` file to `$profile`.
- Open `$profile` in **Chrome DevTools → Performance** or **VS Code's JavaScript CPU Profiler** to inspect flame charts and bottom-up self times.

### Reading the UI Worker Call Tree

Expand `presentFrame` in the flame chart to break down where each frame spends CPU time:

| Call-tree region | What it measures | What to look for |
| --- | --- | --- |
| **Text check, animations & pending state** | Advancing active `AnimatedValue` / `spring` / transitions and resolving invalidated text metrics. | Unexpected continuous frames when the UI should be idle. |
| **Layout & dirty tracking** | Two-pass `idealWidth → measure → place` layout passes. | Steady scrolling, hover colors, opacity, and 2D transforms should trigger **0 layout passes**. |
| **Geometry, hit, focus & drag-region sync** | Updating screen-space bounds (`PaintTree.syncTree`), scroll metrics, focus targets, and native window drag regions. | Dominant during high-frequency scroll/pan when many visible nodes move together. |
| **Accessibility sync (`AccessibilityTree.update`)** | Building, diffing, and bridging visible accessibility snapshots to AppKit/Win32. | At most once per second after the first assistive query, or ten times per second while the focused element changes; verify `accessibility={false}` is set on decorative nodes in large lists. |
| **Dirty paint recording & texture flush** | Recording changed SDF quads/vectors and flushing glyph or image atlas uploads. | Frequent full-subtree repaints or excessive dynamic texture uploads. |
| **Batch collection & presenter packing** | Sorting draw batches, packing typed-array command buffers, and preparing dirty ranges. | High draw-call counts caused by interleaved clip/blur/blend state changes. |
| **Synchronous native `render()`** | Node-API handoff into Metal / Direct3D 12 HAL (`Renderer::render`, pass encoding, and `Queue::submit`). | Extra render-pass splits caused by `backdrop-blur-*` layers or oversized retained targets. |
| **`tree.flushEffects()`** | Post-commit reactive effects under `flush`. | Heavy synchronous work inside `createEffect` that should be deferred or batched. |

## 2. Reading Runtime Frame Telemetry (`FrameStats`)

Every Sunglint scene records per-frame diagnostics (`FrameStats`), including:

- `frameTimeMs` — total CPU time spent in layout, paint recording, batching, and command encoding for the frame.
- `drawCalls` — number of GPU draw calls submitted.
- `layoutPasses` — number of layout passes executed (`0` for paint-only or transform-only frames).

On the web, combine `FrameStats` with Chrome DevTools Performance traces (filtering for WebGPU/WebGL 2 queue submissions), the renderer backend telemetry exposed by `@sunglint/web` (`webgpu` vs `webgl2`), and `MountedView.sceneBackend` (`"wasm" | "js"`). When `sceneWasm` is enabled, `WasmSceneCore` executes dirty layout passes inside single-threaded WASM linear memory (zero `SharedArrayBuffer`/COOP/COEP) and caches Pretext word widths inside WASM so warm width-reflow frames require zero JS text callbacks.

## 3. Repeatable GPU & CPU Benchmarks (`@sunglint/perf`)

For deterministic, commit-to-commit regression testing on macOS (Metal), use the workspace benchmark suite in `packages/perf`:

```bash
# List available benchmark scenes and what each one exercises
bun run perf list

# Run all scenes on the current working tree
bun run perf run

# Run specific scenes only
bun run perf run cards-one-card list-scroll

# Compare the current working tree against another Git ref (interleaved passes)
bun run perf compare main
bun run perf compare HEAD~3 list-scroll --repeat 3

# Compare against an older ref from before an API change (uses each ref's own scenes)
bun run perf compare <ref> --own-scenes
```

:::note[Prerequisites]
`@sunglint/perf` runs offscreen through the real macOS Metal addon (`packages/native/dist/metal.node`) at `1440 × 900 pt` (`2×` scale). If Rust or shader sources are newer than the compiled addon, rebuild it first with `bun --filter @sunglint/native build:metal`.
:::

### Benchmark Methodology & Metrics

Each scene runs in its own isolated `bun` process with a deterministic `1/60 s` manual clock:

1. **Warmup**: mounts the scene and renders at least 60 frames and 1 second so GPU clocks stabilize.
2. **Measurement**: executes 8 rounds of 40 frames (waiting for the GPU between rounds so command buffers never back-pressure CPU timings).
3. **Invariant checks**: every frame mutates a signal and asserts that a frame was scheduled and non-empty draw work occurred.

| Metric | Meaning |
| --- | --- |
| `cpu ms` | `FrameStats.frameTimeMs` — layout, paint, batching, and command encoding per frame. |
| `gpu ms` | GPU execution time of the frame's command buffer (including buffer/table uploads). |
| `draws` | Draw calls submitted (`FrameStats.drawCalls`). |
| `layout` | Layout passes executed per frame. |

Each metric reports the median of round medians, the median of round p90s, and the min–max noise band across rounds. During `perf compare`, a timing delta is flagged only when it exceeds `--threshold` (default `5%`) **and** the two noise bands do not overlap; otherwise it prints `~`.

### Adding a Custom Benchmark Scene

Add a deterministic Setup-once TSX entry to `packages/perf/src/scenes.tsx` returning `{ view, step }`:

- `view` constructs the scene once.
- `step(frame)` mutates one or more signals before each frame (avoid random data, timers, or network I/O).
- Verify determinism headlessly with `bun --filter @sunglint/perf test`, which renders every scene twice and asserts identical draw instances in identical order.

## 4. Common Performance Diagnostics

- **Verify zero-layout steady frames**: Scrolling (`ScrollView`, `LazyList`), sticky headers, FLIP animations (`layoutTransition`, `layoutId`), opacity pulses (`Skeleton`), and 2D transforms (`transform` / `class="scale-* translate-* rotate-*"`) all execute on GPU presentation anchors with **0 layout passes**. If `layout` is non-zero during scrolling or animation, check whether a signal is mutating `width`, `height`, `padding`, or `gap` instead of transform/scroll state.
- **Audit `backdrop-blur-*` & glass damage**: Static blurred surfaces no longer force full-frame redraws for unrelated sibling animations—`DamageTracker` keeps partial dirty rects unless an animation overlaps a backdrop's `3*sigma + 3` padded sample region (at which point intersecting backdrops are unioned up to a 65% viewport threshold). Still avoid stacking dozens of independent blurs in long scrolling lists.
- **Adaptive graceful degradation (`FrameDegradationController`)**: Configure `degradation` in `SceneOptions` (`slowFrameMs: 33`, `enterFrames: 4`, `recoverFrameMs: 20`, `recoverFrames: 30` defaults) so sustained slow frames drop shadows, backdrop blur/refraction, and intermediate transition curves cleanly with hysteresis instead of flickering on single-frame spikes (`theme.motion.reduce` also snaps transitions immediately).
- **Virtualize large collections**: Use `<LazyList>`, `<Table>`, `<TreeView>`, or custom `defineLayoutProtocol()` + `resolveViewportWindow()` for lists exceeding a few hundred items so only visible rows mount host nodes.
- **Hide decorative nodes from accessibility**: Mark purely decorative shapes, icons, and divider rects with `accessibility={false}` to keep assistive snapshots compact and fast.
- **Keep desktop accessibility throttling in mind**: Production desktop builds enable accessibility snapshots on demand (upon first VoiceOver/Narrator query) and coalesce updates to at most once per second per window, clearing snapshots when hidden. Focus moves and changes to the focused element wait at most 100 ms. Every update copies all visible nodes to the host, whatever changed.
