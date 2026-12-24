---
title: Shortcuts
description: Primary-modifier app-level keyboard shortcut specs (Shortcut, ShortcutContext, ShortcutSource) dispatched by the host app in @sunglint/ui.
sidebar: { label: "Shortcuts", order: 3 }
---

Shortcuts are **app-level** key bindings — the host app owns the shortcut table and native/web menu wiring, and dispatches them on keydown before `Tab` traversal. They are exported as types from `@sunglint/ui` (`Shortcut`, `ShortcutContext`, `ShortcutSource`) and evaluated by hosts via `dispatchShortcuts()` / `readShortcuts()` (`@sunglint/ui/host`). Menu and window command wiring (`<Application menu shortcuts>`, `useApp({ menu, shortcuts })`, `useCommand`) is covered in [Desktop (`@sunglint/native`)](/docs/app-host/desktop/).

[Shortcuts — primary Modifier, when() & allowInTextInput](./_demos/shortcuts-shortcut-dispatch.tsx "live group=shortcuts-demo tab='Shortcut Dispatch' mode=split")

## API Reference

```api-props @sunglint/ui#Shortcut @sunglint/ui#ShortcutContext
```

Helpers: [ShortcutSource](sym:@sunglint/ui#ShortcutSource) (`readonly Shortcut[] | ReadonlySignal<readonly Shortcut[]>`).

## Notes

- Shortcuts and `onKeyDown` operate at different scopes: `onKeyDown` is view-local (documented in [Keyboard & Focus](/docs/interaction/keyboard-focus/)), while `Shortcut` is app-level (dispatched by the host against the window key stream).
- Character shortcuts while a text input is focused are skipped unless `allowInTextInput` is set, preventing typed prose from triggering app commands.
- A throwing shortcut handler never aborts dispatch; errors route cleanly to the host's `fail(error)` boundary.
