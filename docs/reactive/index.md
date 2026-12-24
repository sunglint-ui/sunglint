---
title: Reactive
description: Setup-once fine-grained signals, memos, effects, contexts, stores, ownership, and structural control flow in @sunglint/ui.
sidebar: { label: "Reactive", order: 1 }
---

Sunglint runs on a **Setup-once** fine-grained reactive graph in the `Reactive` namespace (`import { createSignal } from "@sunglint/ui"` or `import { Reactive } from "@sunglint/ui"`). Component bodies execute **once** to allocate host nodes and bind reactive getters directly onto GPU layout, paint, and transform channels—no virtual DOM diffing, no re-renders.

[Reactive — createSignal, createMemo & batch](./_demos/reactive-signals-and-memos.tsx "live group=reactivity-demo tab='Signals & Memos' mode=split")

[Reactive — createSelector, createEffect & onCleanup](./_demos/reactive-selector-and-effects.tsx "live group=reactivity-demo tab='Selector & Effects' mode=split")

[Reactive — createContext & createStore](./_demos/reactive-context-and-store.tsx "live group=reactivity-demo tab='Context & Store' mode=split")

## Coming from React: 4 Golden Rules

1. **Never destructure props at the top level.**
   `const { label } = props` reads `props.label` once during setup and breaks updates. Read `props.label` inside JSX attributes or reactive closures (`() => props.label`).
2. **Use [`ControlFlow`](/docs/reactive/control-flow/) for dynamic branches and lists.**
   Top-level `if (open()) return ...` executes only once on mount. Wrap conditional branches in `<Show>` / `<Switch>` and dynamic lists in `<For>` / `<Index>`.
3. **Remember `mergeProps` and `splitProps` preserve reactivity.**
   When forwarding or defaulting props in custom components, use `mergeProps` / `splitProps` instead of object spread `{ ...props }`.
4. **Always clean up side effects with `onCleanup()`.**
   Register timers, listeners, or subscriptions inside `onCleanup(() => ...)` so unmounted branches release resources deterministically.

## API Reference (`Reactive`)

- **Signals & Derivations**: [createSignal()](sym:@sunglint/ui#createSignal) (`SignalTuple<T>`), [signal()](sym:@sunglint/ui#signal) (`{ get(), set(v) }` host/animation signal), [createMemo()](sym:@sunglint/ui#createMemo), [createSelector()](sym:@sunglint/ui#createSelector) (`O(1)` lookup predicate).
- **Effects & Scheduling**: [createEffect()](sym:@sunglint/ui#createEffect), [createRenderEffect()](sym:@sunglint/ui#createRenderEffect), [observe()](sym:@sunglint/ui#observe), [batch()](sym:@sunglint/ui#batch), [untracked()](sym:@sunglint/ui#untracked).
- **Ownership & Lifecycle**: [createRoot()](sym:@sunglint/ui#createRoot), [getOwner()](sym:@sunglint/ui#getOwner), [runWithOwner()](sym:@sunglint/ui#runWithOwner), [onMount()](sym:@sunglint/ui#onMount), [onCleanup()](sym:@sunglint/ui#onCleanup), [catchError()](sym:@sunglint/ui#catchError).
- **Props, Context & Store**: [mergeProps()](sym:@sunglint/ui#mergeProps), [splitProps()](sym:@sunglint/ui#splitProps), [createContext()](sym:@sunglint/ui#createReactiveContext) / [useContext()](sym:@sunglint/ui#useReactiveContext), [createStore()](sym:@sunglint/ui#createStore) / [useStore()](sym:@sunglint/ui#useStore).
