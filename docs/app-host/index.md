---
title: App & Host
description: Application-shell primitives (RouteView, TitleBar, SafeArea, Locale, Storage, Clipboard), ViewHost low-level connections, and multi-target bootstrapping across Web and Desktop.
---

Sunglint cleanly separates **scene-graph UI** (`Views`, `ControlFlow`, `Reactive`, `Layouts`, `Interaction`, `Animation`, `Rendering`) from **platform shell & host bindings** grouped under the **`App`** and **`Host`** namespaces in `@sunglint/ui`:

- **`App` namespace**: Cross-platform shell primitives (`RouteView` & `createRouter`, `TitleBar`, `WindowControlsSpace`, `WindowDragRegion`, `useSafeArea`, `LocaleContext` / `useLocale`, `useAppStorage`, `useSceneStorage`, `useClipboard`). In `@sunglint/live`'s `"generative"` sandbox, the `App` namespace is automatically stripped so embedded generative UI stays pure and isolated.
- **`Host` namespace**: Low-level host contracts (`ViewHost`, `ViewConnection`) supplied to `<Rect connect={(host) => ...} />` when integrating custom focus targets, IME text-input streams (`TextEngine`), or client bounds synchronization.
- **Target Selection (`@sunglint/ui/application` & `@sunglint/ui/vite`)**: `loadApplication()` + `sunglintApplications()` select `"web"` vs `"desktop"` application loaders cleanly during Vite and native builds without bundling desktop modules into browser output.

## Cross-Platform Shell Primitives (`App`)

- **Routing**: [createRouter()](sym:@sunglint/ui#createRouter) and [RouteView](sym:@sunglint/ui#RouteView) handle client-side navigation (`push`, `replace`, `back`, route params), synced with browser hash history on Web via `connectHashRouter()`.
- **Titlebar & Safe Area**: [TitleBar](sym:@sunglint/ui#TitleBar), [WindowControlsSpace](sym:@sunglint/ui#WindowControlsSpace), [WindowDragRegion](sym:@sunglint/ui#WindowDragRegion), and [useSafeArea()](sym:@sunglint/ui#useSafeArea) adapt frameless window layouts to macOS traffic lights and Windows caption buttons.
- **Locale**: [createLocale()](sym:@sunglint/ui#createLocale), [useLocale()](sym:@sunglint/ui#useLocale), [detectSystemLocale()](sym:@sunglint/ui#detectSystemLocale), and [localeDirection()](sym:@sunglint/ui#localeDirection) propagate reactive `"ltr"` / `"rtl"` directionality.
- **Storage**: [useAppStorage()](sym:@sunglint/ui#useAppStorage) and [useSceneStorage()](sym:@sunglint/ui#useSceneStorage) back persistent key-value storage across Web (`localStorage`) and Desktop.
- **Clipboard**: [useClipboard()](sym:@sunglint/ui#useClipboard) and [ClipboardError](sym:@sunglint/ui#ClipboardError) expose async text and image clipboard access across Browser, `NSPasteboard`, and Win32.

## Low-Level Host Connections (`Host`)

When building fundamental interactive atoms (such as [`Primitive.Input` / `TextBox`](/docs/primitives/input/#primitiveinput) or [`Primitive.Slider` / `useSlider`](/docs/primitives/basic/#primitiveslider--useslider)), pass `connect={(host: ViewHost) => ViewConnection}` ([ViewHost](sym:@sunglint/ui#ViewHost), [ViewConnection](sym:@sunglint/ui#ViewConnection)) to `<Rect>` to register custom keyboard focus targets, IME composition handlers, and coordinate transforms:

[Low-Level Rect Host Connection](./_examples/host-connect-rect.tsx "example")

## Platform Hosts & App Shortcuts

- [Desktop (`@sunglint/native`)](/docs/app-host/desktop/) — Multi-window native macOS (Metal) & Windows (Direct3D 12 / Vulkan) apps, menus, tray windows, and OS lifecycle hooks.
- [Web & Live Embeds (`@sunglint/web` & `@sunglint/live`)](/docs/app-host/web/) — Full-page WebGPU/WebGL 2 `mount()`, lightweight `mountWidget()`, and sandboxed `<sunglint-live>` embeds.
- [Shortcuts](/docs/app-host/shortcuts/) — Primary-modifier app-level key bindings (`Shortcut`, `ShortcutContext`, `ShortcutSource`) dispatched across Desktop and Web hosts.
