# Sunglint TSX compiler

Sunglint views run once. A component body builds nodes and wires signal reads to the props that use them. This compiler emits those bindings and is required for Sunglint TSX. The JSX runtime subpaths provide types for `jsxImportSource`. Uncompiled TSX fails to build or load because those subpaths have no executable exports.

## What it emits

Generated code imports its internal helpers from `@sunglint/ui/compiler-runtime`; application code keeps importing public APIs from `@sunglint/ui`.

- **Host primitives**, such as `Rect` and `ScrollView`, are declared by the UI package. Each dynamic prop or style field gets its own binding. A prop is dynamic when its expression calls something (a signal accessor, a function) or reads a property of a non-literal. The binding re-runs only when a signal it read changes. Hosts with JSX spreads use one observed snapshot of their merged attributes for creation and updates. Dynamic children become a reactive `insert`.
- **Other components**, including `LazyList`, become `createComponent(Component, props)`. Dynamic props are getters, so a signal read happens where the component reads `props.value`. `children` is a lazy getter. A render function (`{item => ...}`) passes through as written.
- A function literal passes through as a value. A call or property read that selects a callback stays reactive, for built-in props and user-defined props alike.

## Rules for writing views

These follow from running once:

- Do not destructure `props`. Read `props.x` where it is used, or wrap it in an accessor. Use `splitProps` and `mergeProps`.
- Dynamic expressions among a **component's** children run once. Use `Show`, `Switch`/`Match`, `For` or `Index` for anything that changes.
- A prop that holds JSX compiles to a getter that builds new nodes on every read. Read it once (`createMemo(() => props.items)`) or take a render function (`actions={() => <>…</>}`). Content that must exist per open (`Modal`, `Overlay`) reads its children inside the overlay.
- Style object literals split per field, so a reactive field has to call its accessor inline. A value captured during setup stays as it was.
- JSX at module level is not valid. Nodes belong to a mounted scene.
- `key` on a component is dropped. `For` identifies rows with `itemKey`.

## Vite

`sunglint build` and `sunglint dev --target desktop` add the plugin for you. A web app run through plain `vite` (which is what `sunglint dev` starts for the web) lists it itself, after any Tailwind transform:

```ts
import { defineConfig } from "vite"
import { sunglintApplications } from "@sunglint/ui/vite"
import { sunglintTailwind } from "@sunglint/tailwind/vite"
import { sunglintSolidCompiler } from "@sunglint/compiler/vite"

export default defineConfig({
  plugins: [sunglintApplications("web"), sunglintTailwind(), sunglintSolidCompiler()],
})
```

The plugin compiles every `.tsx` file outside `node_modules`, workspace packages included, in `serve` and in `build`. A second instance in the same config is ignored. Pass `include` (a `RegExp` over absolute paths) to limit it. Files that name a different `@jsxImportSource` are left alone.

## Bun

Tests and scripts that import TSX need the plugin too. Add it to the package's `bunfig.toml`:

```toml
preload = ["../compiler/src/bun-preload.ts"]

[test]
preload = ["../compiler/src/bun-preload.ts"]
```

Adjust the path to where the package sits. The packages that have `.tsx` tests (`ui`, `components`, `perf`, `native`, and examples with view tests) already do this.

## Checks

The compiler suite mounts TSX against the UI runtime from the same checkout. It checks each primitive against its public component, counts prop reads and layout passes, and verifies row reuse and cleanup after a prepend.

```sh
bun --filter @sunglint/compiler check
bun --filter @sunglint/compiler test
```
