<!-- This file also ships in the npm packages, so images and links use absolute URLs. -->
<p align="center">
  <img src="https://raw.githubusercontent.com/sunglint-ui/sunglint/main/assets/svg/sunglint.svg" alt="" width="96" height="96" />
</p>

<h1 align="center">Sunglint</h1>

<p align="center">
  <strong>Write one TSX app. Run it in the browser and as a native desktop app, drawn entirely on the GPU.</strong>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="https://github.com/sunglint-ui/sunglint/tree/main/docs">Docs</a> ·
  <a href="https://github.com/sunglint-ui/sunglint/tree/main/examples">Examples</a> ·
  <a href="https://github.com/sunglint-ui/sunglint/blob/main/CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/sunglint-ui/sunglint/main/assets/demo.webp" alt="A Sunglint code editor: typing in a file, a Markdown preview, a graph of Git branches and a side-by-side diff." width="800" />
</p>

<!-- GitHub turns an address on a line of its own into a player. Opened directly, the address does not work for visitors. -->
<details>
<summary>Watch the full film (23 seconds, no sound)</summary>

https://github.com/user-attachments/assets/e8df865e-03db-4922-8332-1951844543e4

</details>

Sunglint is a UI framework for TypeScript. It has its own layout, text and input handling, and it paints with WebGPU, WebGL 2, Metal or Direct3D 12 instead of the DOM. Desktop apps open real native windows, with no embedded browser.

```tsx
import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Input } from "@sunglint/components"

export function App() {
  const [name, setName] = createSignal("World")
  const [count, setCount] = createSignal(0)

  return (
    <Col class="gap-4 p-6 rounded-xl bg-panel border border-border shadow-lg">
      <Text text={`Hello, ${name()}!`} class="text-lg font-semibold text-text" />
      <Input value={name()} onChange={setName} />
      <Row class="gap-2">
        <Button onPress={() => setCount(n => n + 1)}>{`Clicked ${count()} times`}</Button>
        <Button variant="outline" onPress={() => setCount(0)}>Reset</Button>
      </Row>
    </Col>
  )
}
```

A component function runs once. After that, each signal updates only the parts of the screen that read it. If you know SolidJS, this will feel familiar.

> [!NOTE]
> Sunglint is at 0.1. Expect breaking changes between releases, and check [platform status](#platform-status) before you build on it.

## Quick start

> [!IMPORTANT]
> The packages are not on npm yet, so the commands below do not work today. Do not install a package of this name from anyone else. Until the first release, [run an example from source](https://github.com/sunglint-ui/sunglint/blob/main/CONTRIBUTING.md#run-an-example).

You need [Bun](https://bun.sh/). For a web app, Node.js (22.18+ or 24.11+) with npm also works. Prebuilt native code is installed for you, so desktop apps need neither Rust nor Xcode.

```bash
bun create sunglint my-app
cd my-app
bun install
bun run dev           # in the browser
bun run dev:desktop   # in a native window
```

With npm, run `npm create sunglint@latest my-app`, then `npm install` and `npm run dev`. `dev:desktop` needs Bun either way.

To build a desktop app for release, or to add Sunglint to an existing project, follow the [Quick Start guide](https://github.com/sunglint-ui/sunglint/blob/main/docs/getting-started/quick-start.md).

## What you get

- **Styling with Tailwind CSS v4 classes**, compiled at build time, with light and dark themes.
- **Ready-made components**: menus, dialogs, date and color pickers, virtualized tables and trees, charts, a command palette, and more. [Headless primitives](https://github.com/sunglint-ui/sunglint/blob/main/docs/primitives/guide.md) give you the behaviour without the look.
- **Text input that handles real languages**, including IME composition and right-to-left text.
- **Accessibility** through an ARIA mirror on the web, VoiceOver on macOS, UI Automation on Windows and AT-SPI on Linux.
- **Desktop features**: multiple windows, native menus, tray icons, file dialogs, notifications, audio and signed auto-updates.
- **Custom drawing** with a canvas API and your own shaders.
- **Fast UI tests** that run without a browser or GPU and find elements by role and label.

## Is it a good fit?

**Consider it for** apps that behave like desktop software: editors, dashboards, timelines, design and monitoring tools, or anything that draws a lot and should look the same on every platform.

**Choose something else if you need:**

- Pages that depend on search indexing or browser extensions. The UI is a canvas, not HTML.
- Existing DOM or React components inside your UI.
- iOS and Android apps. There is no native host for them.

## Platform status

| Platform | Renderer | Status |
| --- | --- | --- |
| Web | WebGPU, with WebGL 2 as the fallback | Alpha |
| macOS (Apple Silicon, Intel) | Metal | Alpha. The main development platform |
| Windows (x64, arm64) | Direct3D 12, or Vulkan as an option | Early. Compiled in CI, with little testing on real machines |
| Linux (Wayland) | Vulkan | In development. Runs with `sunglint dev` and packages with `sunglint build` |
| iOS, Android | None | No native host |

Tried it on Windows? [Tell us how it went](https://github.com/sunglint-ui/sunglint/issues).

## Examples

| Example | What it shows |
| --- | --- |
| [Markdown](https://github.com/sunglint-ui/sunglint/tree/main/examples/markdown) | Split-pane editor with live preview, file drop and native menus |
| [Gantt](https://github.com/sunglint-ui/sunglint/tree/main/examples/gantt) | Zoomable project timeline with dependencies |
| [Chart](https://github.com/sunglint-ui/sunglint/tree/main/examples/chart) | Interactive time-series charts |
| [Player](https://github.com/sunglint-ui/sunglint/tree/main/examples/player) | Video player |
| [Shader Studio](https://github.com/sunglint-ui/sunglint/tree/main/examples/shader-studio) | Shader playground |
| [System Monitor](https://github.com/sunglint-ui/sunglint/tree/main/examples/sysmon) | Tray popover with animated gauges, using simulated data |

To run one from source, see [Contributing](https://github.com/sunglint-ui/sunglint/blob/main/CONTRIBUTING.md#run-an-example).

## Documentation

- [Reactivity](https://github.com/sunglint-ui/sunglint/blob/main/docs/reactive/index.md), [layout](https://github.com/sunglint-ui/sunglint/blob/main/docs/layout/index.md) and [styling](https://github.com/sunglint-ui/sunglint/blob/main/docs/styling/tailwind.md)
- [Components](https://github.com/sunglint-ui/sunglint/blob/main/docs/components/index.md) and [accessibility](https://github.com/sunglint-ui/sunglint/blob/main/docs/accessibility/index.md)
- [Web host](https://github.com/sunglint-ui/sunglint/blob/main/docs/app-host/web.md), [desktop host](https://github.com/sunglint-ui/sunglint/blob/main/docs/app-host/desktop.md) and [packaging, signing and updates](https://github.com/sunglint-ui/sunglint/blob/main/docs/distribute/index.md)
- [Testing](https://github.com/sunglint-ui/sunglint/blob/main/docs/testing/index.md) and [performance](https://github.com/sunglint-ui/sunglint/blob/main/docs/testing/performance.md)

## Contributing

Bug reports, questions and pull requests are welcome. [CONTRIBUTING.md](https://github.com/sunglint-ui/sunglint/blob/main/CONTRIBUTING.md) covers setup, the packages in this repository and the checks to run.

## License

[MIT](https://github.com/sunglint-ui/sunglint/blob/main/LICENSE)
