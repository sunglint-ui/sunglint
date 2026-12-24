# Contributing to Sunglint

Bug reports and pull requests are welcome. For a large change, open an issue first so we can agree on the approach.

## Set up

Install [Bun](https://bun.sh/) `1.5.0`, the version pinned in `package.json`, then:

```bash
bun install
bun run check        # type-check every package and example
```

The documentation site has its own dependencies:

```bash
cd website && bun install && cd ..
bun run dev          # docs and live previews
```

Work on native code also needs [Rust](https://rustup.rs/), plus:

- **macOS**: Xcode with the Metal Toolchain (`xcodebuild -downloadComponent metalToolchain`).
- **Windows shaders**: Docker, or a DXC binary set through `SUNGLINT_DXC`.

Build a native engine before you run the tests:

```bash
bun run --cwd packages/native build:scene     # any platform; needs only Rust
bun run --cwd packages/native build:metal     # macOS windows and GPU; needed for native apps and benchmarks
```

### Linux

The Linux host is in development. It covers what an application needs from day to day on Wayland; the [desktop guide](docs/app-host/desktop.md#linux) lists what is missing. Building it needs the development files of `libwayland`, `libxkbcommon`, `fontconfig`, `freetype` and `harfbuzz`. [linux-dev.sh](packages/native/scripts/linux-dev.sh) wraps the tools for working on it:

```bash
packages/native/scripts/linux-dev.sh build
packages/native/scripts/linux-dev.sh check bun test --isolate packages/native/test/presenter.test.ts
(cd examples/markdown && bun ../../packages/cli/src/cli.mjs dev --linux)   # runs an example and reloads it
bun test packages/native/test/linux-window.test.ts     # opens windows in an invisible Weston session
bun test packages/native/test/linux-input.test.ts      # needs Hyprland; uses a mouse and keyboard of its own
bun test packages/native/test/linux-desktop.test.ts    # needs Hyprland; uses desktop services of its own
bun test packages/native/test/linux-accessibility.test.ts   # needs Hyprland, at-spi2-core and python-gobject
bun test packages/native/test/linux-media.test.ts      # needs PipeWire, WirePlumber, ffmpeg and GStreamer plugins
```

`check` turns on Vulkan validation (`SUNGLINT_GPU_DEBUG=1`) and fails if it reports anything. Run the script without arguments for the rest: a software driver, CPU profiles, and a virtual screen for test windows. RenderDoc cannot capture native Wayland windows, so give it an X11 window.

## Run an example

On macOS, from the repository root:

```bash
bun run --cwd examples/markdown dev:macos     # or examples/player
bun run --cwd examples/markdown build:macos   # a packaged .app
```

## Test your change

```bash
bun test --isolate packages/ui/test           # the core runtime; swap in the package you changed
cargo test --locked -p sunglint-scene-core       # layout, painting and hit testing
bun run verify:docs                           # docs and the site
bun run perf run                              # Metal benchmarks, macOS only
```

Some tests in `packages/ui/test` compare the WebAssembly and native engines. They use the addon for your platform if you built one, and otherwise the headless `scene.node`. CI runs the full list of checks in [ci.yml](.github/workflows/ci.yml).

A bug fix should come with a test that fails without it. Prefer a property-based test when the bug has a general rule behind it. If your change adds or alters a rule that other modules rely on, say so in the pull request.

After you change `packages/ui/crates/scene-core`, rebuild and commit the WebAssembly file:

```bash
bun run --cwd packages/ui build:wasm
```

## Packages

| Package | What it contains |
| --- | --- |
| [`ui`](packages/ui) | Core runtime: signals, layout, text, animation, input and accessibility. The Rust engine is in `packages/ui/crates` |
| [`compiler`](packages/compiler) | TSX compiler, with Vite, Bun and in-browser entry points |
| [`tailwind`](packages/tailwind) | Tailwind CSS v4 compiler and the default theme |
| [`components`](packages/components) | Styled components and headless primitives |
| [`web`](packages/web) | Browser host: WebGPU and WebGL 2 renderers |
| [`native`](packages/native) | macOS, Windows and Linux host: windows, menus, audio, updates and GPU renderers |
| [`cli`](packages/cli) | The `sunglint` command: `init`, `dev`, `build` and release signing |
| [`create-sunglint`](packages/create-sunglint) | `bun create sunglint` |
| [`testing`](packages/testing) | Headless UI tests |
| [`live`](packages/live) | The `<sunglint-live>` element for embedded previews |
| [`perf`](packages/perf) | Rendering benchmarks |

`website/` builds the documentation site from `docs/`.

## Further reading

- [Packaging and distribution](docs/distribute/index.md): how desktop builds are put together
