---
title: Quick Start
description: Configure TypeScript, compile-time Setup-once TSX, and run your first Sunglint application on Web and Desktop.
---

> The packages are not on npm yet, so the install commands on this page do not work today. Until the first release, [run an example from source](https://github.com/sunglint-ui/sunglint/blob/main/CONTRIBUTING.md#run-an-example).

## Prerequisites

- **[Bun](https://bun.sh/)**, the default runtime to develop and build
- **Node.js** (`^22.18.0 || >=24.11.0`) with npm, only if you prefer it to Bun for a Web app. Desktop development, desktop builds and `bun test` need Bun.
- **macOS (Apple Silicon / Intel)** for native Metal desktop builds, **Windows** for Direct3D 12 builds, or **Linux** (Wayland) for Vulkan builds
- Any modern browser with **WebGPU** or **WebGL 2** for web targets

## 1. Create a project and develop (recommended)

Scaffold a Web + Desktop project and start the Vite web dev server. Bun is the default; Node.js with npm also works for Web. Both columns produce the same project.

[Bun](./_examples/dev-bun.sh "example compare=develop")

[Node.js + npm](./_examples/dev-node.sh "example compare=develop")

The native desktop window with hot reload runs on Bun: `bun run dev:desktop`. From an npm project, `npm run dev:desktop` works once Bun is installed.

You can also target a single platform with `--template web` or `--template desktop` (`npm create sunglint@latest my-app -- --template web`), or invoke the CLI directly:

```bash
bunx @sunglint/cli init my-app --template fullstack
```

### Manual installation

To add Sunglint to an existing project, install the core UI runtime, Tailwind styling, built-in components, compiler, and target hosts:

```bash
bun add @sunglint/ui @sunglint/tailwind @sunglint/components @sunglint/web
bun add -d @sunglint/compiler @sunglint/cli @sunglint/testing vite typescript
```

For native macOS, Windows or Linux desktop applications, also add `@sunglint/native`:

```bash
bun add @sunglint/native
```

## 2. Configure TypeScript & Compiler

### `tsconfig.json`

Set `jsx` to `"preserve"` and `jsxImportSource` to `"@sunglint/ui"` so the Sunglint compiler transforms reactive TSX expressions ahead of time:

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "preserve",
    "jsxImportSource": "@sunglint/ui",
    "strict": true,
    "noEmit": true
  },
  "include": ["src"]
}
```

### `vite.config.ts` (Web & bundling)

Register `sunglintSolidCompiler()` from `@sunglint/compiler/vite`. It automatically compiles Setup-once TSX and `class` / `classList` / `cn()` / `cva()` utilities during both `dev` and `build`:

```ts
import { defineConfig } from "vite"
import { sunglintSolidCompiler } from "@sunglint/compiler/vite"
import { sunglintApplications } from "@sunglint/ui/vite"

export default defineConfig({
  plugins: [sunglintApplications(), sunglintSolidCompiler()],
})
```

### `bunfig.toml` (Native desktop & `bun test`)

Preload `@sunglint/compiler/bun/preload` so Bun compiles `.tsx` files directly when running native desktop apps or headless component tests:

```toml
preload = ["@sunglint/compiler/bun/preload"]

[test]
preload = ["@sunglint/compiler/bun/preload"]
```

## 3. Write your first view

Create `src/App.tsx`:

[src/App.tsx](./_examples/App.tsx "example")

## 4. Mount on Web or Desktop

Both desktop compilers and the Vite web plugin select their entry from `src/main.tsx`. Include the targets your project uses.

[src/main.tsx](./_examples/main.ts "example")

### Web entry (`src/web.tsx`)

Place `<canvas id="app"></canvas>` in `index.html`. The Vite plugin loads the web definition and mounts the view.

[src/web.tsx](./_examples/web.tsx "example")

### Desktop entry (`src/desktop.tsx`)

The selected desktop host mounts the declared window. For menus, tray windows, frameless chrome, and lifecycle hooks, see [App & Host / Desktop](/docs/app-host/desktop/).

[src/desktop.tsx](./_examples/desktop.tsx "example")

## 5. Build & ship

In a project from step 1, build the web bundle with `bun run build`, or `npm run build` with Node.js.

A desktop app is the Bun runtime plus the native GPU host. Build it with Bun:

[Build the desktop app (macOS, Windows and Linux)](./_examples/ship-desktop.sh "example")

Before you release a desktop app, [sign it](/docs/distribute/#sign-the-app-for-release). For every `sunglint` command and auto-updates, see [Distribute](/docs/distribute/). For menus, tray windows and lifecycle hooks, see [App & Host / Desktop](/docs/app-host/desktop/).

## Next Steps

Read [Reactive](/docs/reactive/) and [Control Flow](/docs/reactive/control-flow/) to understand Setup-once execution, fine-grained signals, and `<Show>` / `<For>` control flow.
