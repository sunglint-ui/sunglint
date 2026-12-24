---
title: Desktop (@sunglint/native)
description: Build native macOS (Metal) and Windows (Direct3D 12 / Vulkan) multi-window desktop apps with menus, tray windows, frameless chrome, and commands.
sidebar: { order: 1 }
---

`@sunglint/native` hosts your Sunglint TSX views inside native OS windows rendered directly on **Metal** (macOS) or **Direct3D 12 / Vulkan** (Windows). The OS window loop runs on the main thread while your UI scene executes on a dedicated Bun worker thread—preventing JavaScript work from ever blocking native window drag or resize smoothness.

## Multi-Window Application Shell

Declare windows, menus, and system-tray popovers as normal reactive TSX components under `<Application>` and boot them with `runNativeApp()` from `@sunglint/native/app`:

[Multi-Window Desktop App & Tray](./_examples/desktop-multi-window.tsx "example")

## Frameless Title Bars & Window Materials

Set `frameless` (and optionally `backgroundMaterial`) on `<Window>` to extend your GPU scene into the native title bar. Use `WindowTitleBar`, `WindowDragRegion`, and `WindowControlsSpace` from `@sunglint/native/app` so macOS traffic lights and Windows caption buttons never overlap your controls:

[Frameless Desktop Window & Title Bar](./_examples/desktop-frameless-window.tsx "example")

## Application & Window Lifecycle

`@sunglint/native` follows native OS conventions by default via `quitOnLastWindowClosed: "platform"`:

- **macOS**: Closing the last window keeps the process alive with its global menu bar; clicking the Dock icon triggers `onReopen` (which defaults to reopening or focusing `mainWindow`).
- **Windows**: Closing the last non-tray window quits the application by default. Set `quitOnLastWindowClosed: false` (paired with a `<TrayWindow>` or `singleInstance: true`) to keep running in the background and forward second-instance launches to `onReopen`.

[Desktop Application Lifecycle](./_examples/desktop-lifecycle.tsx "example")

- Set `closeBehavior="hide"` on `<Window>` (or `useWindow({ closeBehavior: "hide" })`) to hide the window while preserving its GPU scene and reactive state across macOS Dock reopens; `app.quit()` still tears down all hidden windows cleanly.
- `onBeforeClose` and `onBeforeQuit` accept sync or async functions returning `false` to cancel user-initiated close/quit requests (`app.quit({ force: true })` and OS shutdowns bypass veto and run `onWillQuit`).
- **After quitting**: the process ends even if your code left a timer, socket or other handle open, so you don't have to close them. Do work that must finish, such as saving a file, in `onWillQuit`: the app waits for the promise it returns, with its windows still open. Anything else still running once the app has quit gets one more second on the UI thread, then one second on the main thread, and is then cut off. That includes a write you didn't await and code after `await runNativeApp()`. If nothing is left running, the process ends at once.
- **Errors in a window**: an uncaught error in a window's content closes that window and quits the app, including its other windows. `onWillQuit` still runs, the error is printed, and the process fails. To handle the error yourself, wait for the window's `closed` promise, for example with `useWindow().closed.catch(report)`: the app then treats it like any other closed window. `sunglint dev` prints the error and keeps running, and the next reload opens the window again.
- **`onOpenFiles(paths, app)` & `onOpenUrls(urls, app)`**: Handle files opened from Finder / Apple Events on macOS (`application:openURLs:` / `application:openFiles:`) and file or custom-scheme URL arguments forwarded from second-instance launches on Windows.
- **Window State Signals & Controls**: `useWindow()` returns a `NativeWindow` with reactive `focused`, `visible`, `minimized`, `maximized`, and `fullscreen` signals, programmatic controls (`minimize()`, `unminimize()`, `maximize()`, `unmaximize()`, `setFullscreen(bool)`), and matching lifecycle callbacks.

## Audio

`@sunglint/native/audio` plays files and URLs and records the microphone from inside a desktop app. See [Audio](/docs/audio/).

## GPU Backend Selection

- **macOS**: Uses **Metal** by default.
- **Windows**: Uses **Direct3D 12** by default (with full sidebar material and layered overlay out-paint support).
- **Vulkan (opt-in)**: Pass `--vulkan` / `--gpu=vulkan` or set `SUNGLINT_GPU_BACKEND=vulkan` to run the Vulkan presenter backend.

- **Linux**: Always uses **Vulkan**.

## Linux

Linux support is in development and needs a Wayland session. `sunglint dev --target linux` runs an app, and `sunglint build --target linux` [packages it](/docs/distribute/#linux). The prebuilt addons need glibc 2.35 or later (Ubuntu 22.04, Debian 12, Fedora 36), and `libwayland-client`, `libxkbcommon`, `fontconfig`, `freetype` and `harfbuzz`, which desktop systems have.

- **Title bar**: The desktop draws it where it offers to, as KDE does. Elsewhere, as on GNOME, Sunglint draws one above your content, in the theme's colors. `frameless` works as on Windows. Windows have no shadow or rounded corners of their own.
- **Portals**: The color scheme, file dialogs and links go through `xdg-desktop-portal`. Without it the theme stays light, and opening a dialog fails with an error. A save dialog does not add the file extension for the user.
- **Clipboard**: Wayland lets an app read the clipboard only while one of its windows has the keyboard focus, and write it only after some input. The API reports an error otherwise.
- **Input methods**: Work with any that the desktop connects to Wayland's text input protocol. They do not see the text around the caret.
- **Menus**: Sunglint draws the menu bar at the top of the window, above your content. F10 opens it unless a view handles that key. A `frameless` window has no menu bar, but the shortcuts in its menus work.
- **Tray windows**: The icon appears in panels that support StatusNotifierItem, as those of KDE, Waybar and Quickshell do. GNOME needs an extension for it. The window opens beside the icon where the compositor supports `wlr-layer-shell`, and as an ordinary window elsewhere.
- **Notifications**: Go through the desktop's notification service. Showing one fails with an error if there is none.
- **Dropped files**: An app can only copy them. Dragging files from an app that insists on moving them does nothing.
- **Accessibility**: Screen readers such as Orca read and use an app through AT-SPI. They can read a text field and follow its caret, but not move it.
- **Audio and video**: Go through GStreamer 1.x. The formats that play depend on its installed plugins. See [Audio on Linux](/docs/audio/#linux).
- **Overlays**: With `overlayOutpaint`, menus and tooltips reach outside their window. They find their place on the screen when they open, so one that stays open while the user moves the window may end up partly off the screen. On compositors without `xdg_wm_base` version 3, overlays stay inside the window.

## API Reference

```api-props @sunglint/native#ApplicationProps @sunglint/native#WindowProps @sunglint/native#TrayWindowProps @sunglint/native#DesktopApplication
```

- **App Boot & Lifecycle**: [runNativeApp()](sym:@sunglint/native#runNativeApp), [runDesktopApplication()](sym:@sunglint/native#runDesktopApplication), [Application](sym:@sunglint/native#Application), [Window](sym:@sunglint/native#Window), [TrayWindow](sym:@sunglint/native#TrayWindow)
- **Hooks & Shell**: [useApp()](sym:@sunglint/native#useApp), [useWindow()](sym:@sunglint/native#useWindow), [useCommand()](sym:@sunglint/native#useCommand), [useClipboard()](sym:@sunglint/ui#useClipboard), [WindowTitleBar](sym:@sunglint/native#WindowTitleBar), [WindowDragRegion](sym:@sunglint/ui#WindowDragRegion), [WindowControlsSpace](sym:@sunglint/ui#WindowControlsSpace)
