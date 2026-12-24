import { createRequire } from "node:module"
import { Col, Rect, Row, rawColor, type Child } from "@sunglint/ui"
import { EditorTheme } from "../../editor/src/theme"
import { componentsAt, stage } from "./timeline"
import { time } from "./time"

declare const Bun: {
  plugin(plugin: { name: string; setup(build: { onResolve(options: { filter: RegExp }, run: (request: { path: string }) => { path: string }): void }): void }): void
}
// The website finds these packages for the documentation, and here this does.
Bun.plugin({ name: "docs", setup(build) { build.onResolve({ filter: /^@sunglint\/|^lucide/ }, ({ path }) => ({ path: createRequire(import.meta.url).resolve(path) })) } })
const demo = async (path: string) => (await import(`../../../docs/components/${path}.tsx`)).default as () => Child

/** Working components from the documentation. */
const columns = await Promise.all([
  ["basic/_demos/slider-basic", "data-display/_demos/chart-candlestick-volume", "basic/_demos/switch-settings"],
  ["data-display/_demos/table-selection-and-resize", "overlays/_demos/command-inline", "basic/_demos/progress-variants"],
  ["basic/_demos/radio-group-cards", "data-display/_demos/tree-view-file-explorer", "navigation/_demos/tabs-pill"],
  ["data-display/_demos/chart-bar-grouped-stacked", "input/_demos/select-basic", "basic/_demos/checkbox-description"],
].map(paths => Promise.all(paths.map(demo))))

/** They pass by, each column at its own speed. */
export function Components() {
  const gone = () => time() - componentsAt
  return (
    <EditorTheme>
      <Row minWidth={1408} minHeight={1000} class="gap-4 items-start" transform={{ translateX: -224, translateY: -205, rotate: -0.12, scale: 0.88 }}>
        {columns.map((column, index) => (
          <Col width={340} shrink={0} class="gap-4" transform={{ translateY: [40, 10, 0, 30][index] + gone() * [-34, 30, -26, 24][index] }}>
            {column.map(Demo => <Col width="100%" shrink={0} class="p-3 rounded-xl bg-surface border border-border shadow-lg"><Demo /></Col>)}
          </Col>
        ))}
      </Row>
      <Rect width={stage.width} height={200} transform={{ translateY: stage.height - 200 }}
        style={{ fill: { kind: "linear-gradient", direction: "bottom", from: rawColor("#07131d00"), to: rawColor("#07131d") } }} />
    </EditorTheme>
  )
}
