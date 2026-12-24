import { Col } from "@sunglint/ui"
import { CodeDiff } from "@sunglint/components"

const BEFORE = `import { createScene } from "@sunglint/ui"

export function boot(canvas: HTMLCanvasElement) {
  const fps = 60
  const theme = "light"
  console.log("starting legacy renderer")
  return createScene({
    canvas,
    theme,
    targetFps: fps,
  })
}`

const AFTER = `import { createScene } from "@sunglint/ui"

export function boot(canvas: HTMLCanvasElement) {
  const fps = 120
  const theme = "dark"
  const overlayOutpaint = true
  return createScene({
    canvas,
    theme,
    overlayOutpaint,
    targetFps: fps,
  })
}`

export default function CodeDiffDemo() {
  return (
    <Col class="p-3 rounded-xl bg-surface border border-border">
      <CodeDiff
        original={BEFORE}
        modified={AFTER}
        language="typescript"
        filename="src/boot.ts"
        originalTitle="Before"
        modifiedTitle="After"
        defaultView="split"
        height={268}
      />
    </Col>
  )
}
