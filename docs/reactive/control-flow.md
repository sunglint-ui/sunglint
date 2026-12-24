---
title: Control Flow
description: Declarative Setup-once structural control flow (<Show>, <For>, <Index>, <Switch>, <Match>, and <ErrorBoundary>) in @sunglint/ui.
sidebar: { label: "Control Flow", order: 2 }
---

Because Sunglint components execute **once** (`Setup-once`), structural branches and lists cannot rely on plain JavaScript `if (...)` or `.map(...)` at the top of a component body. The `ControlFlow` namespace (`Show`, `For`, `Index`, `Switch`, `Match`, `ErrorBoundary`) mounts, keys, updates, and tears down GPU subtrees reactively without re-running parent components.

[ControlFlow — <Show>, <Switch> & <Match>](./_demos/control-flow-show-and-switch.tsx "live group=controlflow-demo tab='Show & Switch' mode=split")

[ControlFlow — Keyed <For> vs Slot-Indexed <Index>](./_demos/control-flow-for-vs-index.tsx "live group=controlflow-demo tab='For vs Index' mode=split")

[ControlFlow — Subtree <ErrorBoundary>](./_demos/control-flow-errorboundary.tsx "live group=controlflow-demo tab=ErrorBoundary mode=split")

## Choosing the Right Primitive

- **`<Show>` vs `<Switch>` / `<Match>`**: Use `<Show when={...} fallback={...}>` for binary presence, and `<Switch>` + `<Match>` when mutually exclusive branches share one mounting slot (evaluating top to bottom).
- **`<For>` vs `<Index>`**: Use `<For each={...} itemKey={...}>` for domain objects with stable identities—each item runs its setup callback once (`item` stays fixed while `index()` updates reactively) and pairs seamlessly with FLIP [`layoutTransition`](/docs/animation/layout-transition/). Use `<Index each={...}>` for primitive arrays or fixed positional slots (`item()` updates in place while `index` stays constant).
- **`<ErrorBoundary>`**: Isolates setup and reactive errors inside a subtree, displaying `fallback(error, reset)` without tearing down the rest of the scene.

> You can import directly (`import { Show, For } from "@sunglint/ui"`) or via the namespace (`import { ControlFlow } from "@sunglint/ui"`).

## API Reference

```api-props @sunglint/ui#ShowProps @sunglint/ui#ForProps @sunglint/ui#IndexProps @sunglint/ui#SwitchProps @sunglint/ui#MatchProps @sunglint/ui#ErrorBoundaryProps
```

Primitives: [Show](sym:@sunglint/ui#Show), [For](sym:@sunglint/ui#For), [Index](sym:@sunglint/ui#Index), [Switch](sym:@sunglint/ui#Switch), [Match](sym:@sunglint/ui#Match), and [ErrorBoundary](sym:@sunglint/ui#ErrorBoundary).
