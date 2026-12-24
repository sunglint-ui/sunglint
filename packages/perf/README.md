# @sunglint/perf

Repeatable performance scenes for sunglint, so a change can be measured against the commit before it.

```bash
bun run perf list                     # the scenes and what each one exercises
bun run perf run                      # run every scene on this working tree
bun run perf run cards-one-card       # run some scenes
bun run perf compare main             # this working tree against main
bun run perf compare HEAD~3 list-scroll --repeat 3
bun run perf compare <ref> --own-scenes   # measure <ref> with the scenes it ships (see "Comparing commits")
```

It needs macOS and a current Metal addon. `run` and `compare` refuse to start when `packages/native/dist/metal.node` is older than the Rust or shader sources; rebuild it with `bun --filter @sunglint/native build:metal`.

## What a run measures

Each scene runs in its own `bun` process, so caches, atlases and JIT state never leak from one scene to the next. It renders offscreen through the real Metal presenter with native text and images at 1440×900 points and 2× scale. A manual clock advances 1/60 s per frame.

A scene mounts a view and warms up for at least 60 frames and one second, because Apple GPUs take a while to raise their clocks. It then renders 8 rounds of 40 frames. Before every frame it changes one thing: a colour, a scroll offset, the viewport width, a batch of signals. The run fails if a change schedules no frame or a frame draws nothing, so a scene that stopped doing work cannot report a fast time.

| Metric | Meaning |
| --- | --- |
| `cpu ms` | `FrameStats.frameTimeMs`: layout, paint, batching and command encoding for one frame. |
| `gpu ms` | GPU time of the frame's command buffer, including its table uploads. Frames queue up on the GPU, so each one counts from the previous frame's end; the times add up to the GPU's busy time. |
| `draws` | Draw calls submitted, as `FrameStats.drawCalls`. |
| `layout` | Layout passes per frame. |

Each metric reports the median of the per-round medians, the median of the per-round 90th percentiles, and the lowest and highest round median. That last range is the run's own noise band.

A round stays at or under 60 frames. Metal lets about 64 command buffers wait at once, and beyond that the CPU blocks on the GPU, which would leak GPU time into `cpu ms`. The runner waits for the GPU between rounds.

Results are saved as JSON under `results/`, which git ignores. Each file records the commit, whether the tree had uncommitted changes, the CPU and GPU, and every summary.

## Comparing commits

`compare <ref>` unpacks the ref into a temporary folder with `git archive`, copies this package's current scenes into it, installs it and builds its Metal addon. The scenes stay fixed and only the framework changes. A ref from before an API change cannot run the current scenes, so pass `--own-scenes`: the ref keeps the scenes and harness it ships, and only the runner and its statistics are copied in. Both sides then run the scenes of the same name, written for their own API. The two builds then run in interleaved passes (`--repeat`, default 2), and the order swaps on each pass, so heat and background load affect both alike.

A time counts as a change only when it moves by at least `--threshold` percent (default 5) and the two noise bands do not overlap; otherwise it shows `~`. Counts such as draw calls report any difference. A scene that fails on either side is skipped, which happens when it uses an API the older commit lacks. Commits before GPU timing report no `gpu ms`.

Comparing `HEAD` against itself is a quick check that the noise rule holds on your machine: every line should show `~`.

## Scenes are Setup-once TSX

Every scene returns `{ view, step }`. `view` is a factory that runs once in the mounted scene, and `step(frame)` writes signals, so a frame's cost is the work those writes cause. Scenes are application TSX, and `bunfig.toml` preloads `@sunglint/compiler`, so they run through the same compiler as an application build. There is no uncompiled mode: without the compiler, TSX would not bind props to signals.

`bun --filter @sunglint/perf test` renders every scene headlessly twice and requires both runs to draw the same instances in the same order, and every step to schedule a frame. Run it after changing a scene or the runtime paths it exercises.

## Limits

- **Offscreen only.** On screen, frames are paced by the display and presented through a drawable. Partial redraw, for example, adds a full-surface copy there that this tier never sees. An onscreen tier is still to come.
- **One backend.** WebGPU and D3D12 are not measured yet.
- **Steady frames.** Every frame follows another without pause. Isolated frames after the GPU idles vary much more and are not covered.
- **Numbers belong to one machine.** Compare runs from the same machine, not against someone else's results.

## Adding a scene

Add an entry to `scenes` in [src/scenes.tsx](src/scenes.tsx). `setup` returns the view to mount and a `step(frame)` that changes something before each frame. Every step must change a value, because one that writes the same value schedules no frame and fails the run. Keep scenes deterministic: no random data, timers or network.
