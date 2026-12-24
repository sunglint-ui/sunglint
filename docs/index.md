---
title: Introduction
description: Deterministic GPU scene graph, Setup-once fine-grained TSX reactivity, and compile-time Tailwind CSS v4 for Web and Desktop.
---

Sunglint is a GPU-rendered UI framework for building native desktop and web applications from a single TypeScript and TSX codebase.

[Sunglint — GPU Scene Graph + Setup-once TSX](./_demos/intro-interactive-preview.tsx "live group=intro-demo tab='Interactive Preview' mode=split")

## Core Architecture

- **Setup-once reactivity**: Component functions execute **once** to construct a retained GPU view tree. Signals patch individual layout dimensions, paint channels, and transforms directly with zero virtual DOM diffing.
- **Deterministic two-pass layout**: Every frame resolves through `idealWidth → measure → place` with native `Row`, `Col`, `Grid`, `Layers`, `ScrollView`, `Overlay`, and extensible custom `LayoutProtocol` engines (powering 10k+ row virtualized tables and trees).
- **Compile-time Tailwind CSS v4**: Style views with `class` / `classList` / `cn()` and semantic theme tokens (`bg-surface`, `text-text`, `border-border`, `dark:*`, `hover:*`) compiled ahead of time into typed GPU style objects with zero runtime CSS parsing.
- **Four GPU backends**: WebGPU and WebGL 2 in the browser (`@sunglint/web`); Metal on macOS and Direct3D 12 / Vulkan on Windows (`@sunglint/native`).
- **40 built-in primitives & components**: Accessible, desktop-grade controls in `@sunglint/components` with keyboard navigation, IME text editing, anchored overlays, and headless testing (`@sunglint/testing`).

## Where to go next

The sidebar is the primary navigation; the five-stop on-ramp is:

1. [Quick Start](/docs/getting-started/quick-start/) — develop with Bun (or Node.js for Web), then build and ship.
2. [Reactive](/docs/reactive/) — Setup-once signals, memos & effects; [Control Flow](/docs/reactive/control-flow/) — `<Show>` / `<For>` / `<Index>` / `<Switch>` / `<ErrorBoundary>`.
3. [Rendering](/docs/rendering/) — render-level primitives & canvas; [Layout](/docs/layout/) — how they compose into `Col`/`Row`/`Grid`/`ScrollView`.
4. [Styling & Materials](/docs/styling/tailwind/) — Tailwind v4 at build time; [App & Host](/docs/app-host/) — the Web & Desktop shells when you're ready to ship.
5. [Components](/docs/components/) — ready-made, accessible, Setup-once GPU controls; [Headless Primitives](/docs/primitives/guide/) when you want your own look on the same behaviour.

## AI & Coding Agents

- [`/llms.txt`](/llms.txt) — Concise curated index of Sunglint docs, full examples, and package entrypoints for AI agents.
