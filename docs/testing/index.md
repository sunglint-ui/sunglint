---
title: Testing
description: Fast, deterministic headless GPU-free testing with @sunglint/testing using semantic accessibility queries and a virtual scene clock.
---

`@sunglint/testing` mounts your Sunglint TSX views inside a real **headless scene** (layout engine, reactivity, focus manager, input routing, gestures, and accessibility tree—without requiring a browser or GPU device). Tests run directly under `bun test` in milliseconds.

## Observability

[Testing](/docs/testing/) and [Performance](/docs/testing/performance/) are the two ends of the same observability story for a scene:

- **Testing verifies the scene does the right thing** — semantic accessibility queries, snapshots, pointer/keyboard events, and animation/timer behavior driven by the virtual clock.
- **Performance measures whether the scene stays fast** — UI Worker CPU profiling (`SUNGLINT_CPU_PROFILE`), `FrameStats` frame telemetry, and commit-to-commit regression benchmarks (`@sunglint/perf`).

Use them together: tests catch behavioral regressions in milliseconds; benchmarks catch performance regressions before they ship.

## Setup (`bunfig.toml`)

Register `@sunglint/compiler/bun/preload` in `bunfig.toml` so Bun transforms Setup-once TSX and `@sunglint/tailwind` utilities when running tests:

```toml
[test]
preload = ["@sunglint/compiler/bun/preload"]
```

## Writing Component & View Tests

Mount a view factory with `render(() => <MyView />)`, locate elements semantically by role or label (`getByRole`, `getByLabel`, `queryByRole`), and drive pointer, keyboard, text, and clock events directly:

[Component & Dialog Test (RenameForm)](./_examples/testing-rename-form.tsx "example")

## Testing Animations, Hover Delays & Overlays

Because `@sunglint/testing` owns a **deterministic virtual clock**, animations (`createAnimatedValue`, `spring`, `transition`), tooltip delays, Coyote timers, and toast auto-dismiss timers never require flaky `setTimeout` waits:

[Virtual Clock, Tooltip Delay & Viewport Resize](./_examples/testing-clock-and-resize.tsx "example")

## API Reference

Mount scenes with [render()](sym:@sunglint/testing#render) and [createMemoryClipboard()](sym:@sunglint/ui#createMemoryClipboard):

```api-props @sunglint/testing#RenderOptions
```

### [RenderResult](sym:@sunglint/testing#RenderResult) Capabilities

- **Queries & Snapshots**: `getByRole` / `queryByRole` / `queryAllByRole`, `getByLabel` / `queryByLabel`, and `snapshot()` inspect the live accessibility tree.
- **Pointer, Wheel & OS Drop**: `click`, `drag`, `hover`, `scroll`, `contextMenu`, `dragOver`, `dragLeave`, and `drop` route pointer, wheel, and drag payloads onto nodes or coordinates.
- **Focus & Text Input**: `focus`, `pressKey`, and `typeText` drive keyboard navigation and IME commits.
- **Viewport & Virtual Clock**: `resize`, `rerender`, `flush`, `advanceTime`, and `unmount` control scene layout, virtual clock progression, and teardown.
