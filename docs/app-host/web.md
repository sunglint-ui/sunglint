---
title: Web & Live Embeds
description: Mount full-page WebGPU/WebGL 2 apps with @sunglint/web, lightweight auto-height widgets with mountWidget(), and sandboxed <sunglint-live> embeds.
sidebar: { order: 2 }
---

Sunglint targets modern browsers through two packages:

- **`@sunglint/web`** for full-page applications (`mount()`, `runWebApplication()`) and embedded widgets (`mountWidget()`).
- **`@sunglint/live`** for runtime-compiled `<sunglint-live>` Web Components—powering interactive documentation (including every preview on this site) and AI Generative UI sandboxes.

## Full-Page Mounting (`@sunglint/web`)

Pass an `HTMLCanvasElement` and a Setup-once view factory to `mount()`. Set `backend: "auto"` with a lazy `webgl2` shader loader so browsers without WebGPU fall back to WebGL 2 transparently:

[Full-Page Web Mount (mount)](./_examples/web-mount-fullpage.tsx "example")

`@sunglint/web/webgl2-shaders` holds the built-in programs, including the `blur` and `glass` backdrops, and is only downloaded when WebGPU is unavailable. Without a `webgl2` loader there is no fallback, whatever `backend` says.

Your own shaders are written in WGSL and have no WebGL2 translation in that module. A paint shader listed in `mount()`'s `shaders` option needs a generated program or mounting fails on WebGL2. Shaders registered while the app runs draw as a plain surface, and custom backdrops as a plain blur. In the Sunglint repository, `bun packages/native/scripts/prepare-webgl2.ts WGSL_DIRECTORY OUTPUT_DIRECTORY` generates a module with your paint shaders added.

### Single-Threaded WASM Scene Engine (`sceneWasm`)

`@sunglint/ui` bundles `sunglint-scene-core.wasm` (`@sunglint/ui/wasm`), a zero-import, single-threaded WebAssembly SoA layout engine (~17 KiB gzipped) consumed by `@sunglint/web` that shares linear memory views directly with the JS scene host—requiring **no `SharedArrayBuffer` and no COOP/COEP headers**:

- **Zero-config acceleration**: Pass `sceneWasm: "/sdk/sunglint-scene-core.wasm"` (a URL string, `URL`, `WebAssembly.Module`, or raw `ArrayBuffer` / `Uint8Array`) to `mount()` or `mountWidget()`. Compiled modules are deduplicated and cached page-wide across all canvases, and loading runs in parallel with WebGPU/WebGL 2 initialization.
- **Automatic JS fallback**: If `sceneWasm` is omitted, set to `false`, or fails to fetch, Sunglint falls back transparently to the pure-TS layout path. Inspect `mounted.sceneBackend` (`"wasm" | "js"`) or pass a pre-created `sharedBackend` (`WasmSceneCore`) directly when sharing lifecycle management.
- **`<sunglint-live>` integration**: `@sunglint/live/web` resolves `./sunglint-scene-core.wasm` next to the SDK bundle automatically and reports `event.detail.sceneBackend` on the `sunglint-ready` event. Override or disable per element via `scene-wasm="/custom/path.wasm"` or `scene-wasm="false"`.

### Routing, Persistence, Lifecycle & Clipboard

- **`connectHashRouter(router)`**: Synchronizes `@sunglint/ui`'s `createRouter()` with `window.location.hash` and browser Back/Forward navigation.
- **Application Lifecycle (`runWebApplication`)**: `WebApplication.setup()` supports `onActivate(active)` (window `focus`/`blur` + `visibilitychange`), `onVisibilityChange(visible)` (`document.visibilityState`), `onBeforeUnload()` (return `false` to trigger the browser leave prompt), and `onPageHide(persisted)` (auto-disposes non-bfcache unloads). The returned `MountedApplication` also exposes reactive `active` and `visible` signals.
- **Automatic `localStorage` backing**: `useAppStorage()` and `useSceneStorage()` persist automatically to browser storage unless a custom `StateStorage` is supplied.
- **Async Clipboard (`useClipboard()`)**: Wraps the browser Async Clipboard API (`readText`, `writeText`, `readImage`, `writeImage`) with structured `ClipboardError` codes (`"permission-denied"`, `"unsupported"`, `"unavailable"`, `"invalid-data"`). Override via `MountOptions.clipboard` when needed.

## Lightweight Embedded Widgets (`mountWidget`)

When embedding multiple independent Sunglint canvases inside a Markdown page, dashboard, or React/Vue host app, use `mountWidget()`. It omits full-app shell overhead (`localStorage`, safe-area watchers) and defaults to:

- **`sharedDevice: true`** — shares one `GPUDevice` and base pipelines across every widget on the page.
- **`overlayOutpaint: true`** — allows `Select`, `DropdownMenu`, `ContextMenu`, and `Tooltip` overlays to paint cleanly outside the widget's canvas rectangle.
- **`suspendWhenHidden: true`** — pauses frame ticks via `IntersectionObserver` whenever the widget scrolls off-screen.
- **`autoHeight`** — resizes the canvas CSS height automatically to match measured scene content.

[Embedded Auto-Height Widget (mountWidget)](./_examples/web-mount-widget.tsx "example")

## `<sunglint-live>` & Generative UI (`@sunglint/live`)

`<sunglint-live>` is a Custom Element that compiles TSX and Tailwind `class` utilities synchronously in the browser and renders them onto a shared WebGPU / WebGL 2 canvas.

Browsers without WebGPU get WebGL 2: the element loads the built-in programs itself. Set its `webgl2` property to supply your own.

### One Script, No Build

Save this as an `.html` file and open it. It needs no npm and no bundler, and the script registers the element by itself:

[Standalone <sunglint-live> HTML Embed](./_examples/web-sunglint-live-embed.html "example")

The address always serves the newest version. To pin a version, or to run without a network, install `@sunglint/live` and bundle it with your page. The package leaves registration to you:

```ts
import { registerSunglintLiveElement } from "@sunglint/live/web"

registerSunglintLiveElement()
```

### Capability Profiles (`generative` vs `docs`)

`createLiveRegistry({ profile, hostModules, sandbox })` controls what a snippet can import:

- **`profile: "generative"` (default)**: For code a model wrote. It runs in the strict sandbox below, without the parts of `@sunglint/ui` that belong to the app: the `App` namespace, custom GPU programs, and the host's own video players and reactive scopes. Pass data and actions in with `hostModules`, for example `{ "@sunglint/host": { data, emitAction } }`.
- **`profile: "docs"`**: The full web API without a sandbox, for documentation and playgrounds with code you trust.

### What the Strict Sandbox Does

- **Globals**: Only a fixed list of language built-ins is available. `fetch`, `window`, `process` and everything else that belongs to the platform is refused, however the name is written.
- **Endless loops**: Code that runs longer than `budgetMs` without a pause (1000 ms by default) is stopped. The view shows an error with a Retry button.
- **Errors**: An error in an event handler, timer, promise or drawing goes to `onError`. It never reaches your app.
- **Timers**: They end with the view.
- **Images and videos**: They load only from `data:` and `blob:` addresses, from bytes, and from origins you list in `resourceOrigins`. Local paths are refused.
- **Links**: Set `onOpenLink` to decide what a link in the content does.

The sandbox stops mistakes and overreach. It is not a barrier against code written to attack your app: the snippet still shares your process or page, one very large allocation can still end it, and its overlays can cover your own controls. Run code from strangers in a separate process, or in an `<iframe>` with its own origin.

### Sending Problems Back to the Model

`onError` receives a `LiveReport` when the code does not compile or fails while running. `onWarning` receives one when the view renders but part of it was ignored, such as an unknown prop, text in a container that draws none, or a blocked image. `report.feedback` describes every problem at once, ready to send back:

```text
Line 4, error: Sunglint has no <div> element.
  <div />
   ^
  Fix: Use Col or Row.
```

```tsx
<LiveView
  code={reply()}
  resourceOrigins={["https://images.example.com"]}
  onError={report => askForFix(report.feedback)}
  onWarning={report => console.warn(report.feedback)}
/>
```

`<sunglint-live>` sends the same reports as the `detail` of its `sunglint-error` and `sunglint-warning` events. It shows errors in place of the view and prints warnings to the browser console. Call `event.preventDefault()` on a warning to keep it out of the console. Errors that happen while the code runs carry a message but no line number.

## API Reference

```api-props @sunglint/web#MountOptions @sunglint/web#WidgetOptions @sunglint/live#LiveRegistryOptions @sunglint/live#LiveViewProps
```

Entry points: [mount()](sym:@sunglint/web#mount), [runWebApplication()](sym:@sunglint/web#runWebApplication), [mountWidget()](sym:@sunglint/web#mountWidget), and [createLiveRegistry()](sym:@sunglint/live#createLiveRegistry).
