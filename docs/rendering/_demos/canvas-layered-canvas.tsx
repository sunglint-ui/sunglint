import { Canvas, CanvasLayer, Col, Row, Text, createSignal, interact, withAlpha } from "@sunglint/ui"

const SERIES = [28, 44, 39, 62, 55, 78, 71, 92, 84, 96, 88, 104]

export default function LayeredCanvasDemo() {
  const [hoverIdx, setHoverIdx] = createSignal<number | null>(null)
  const [hoverX, setHoverX] = createSignal(0)

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between">
        <Text text="Move pointer across chart — only the top crosshair layer redraws:" class="text-xs text-muted-text" />
        <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
          <Text
            text={hoverIdx() !== null ? `Pt #${hoverIdx()! + 1}: ${SERIES[hoverIdx()!]} fps` : "Hover chart"}
            class="text-xs font-medium leading-none text-text"
          />
        </Row>
      </Row>

      <Canvas
        height={176}
        clip
        style={{ fill: "surface", radius: 12, border: { width: 1, color: "border" } }}
        interact={interact(target => target.on("pointermove", e => {
          if (e.buttons !== 0) return
          const pad = 20
          const innerW = Math.max(1, e.size.width - pad * 2)
          const t = Math.max(0, Math.min(1, (e.position.x - pad) / innerW))
          const idx = Math.round(t * (SERIES.length - 1))
          setHoverIdx(idx)
          setHoverX(pad + (idx / (SERIES.length - 1)) * innerW)
        }))}
        onPointerLeave={() => setHoverIdx(null)}
      >
        {/* Layer 1: Static grid + sparkline (never re-runs on mouse move) */}
        <CanvasLayer
          draw={(ctx, { width, height }) => {
            const pad = 20
            const innerW = width - pad * 2
            const innerH = height - pad * 2
            const gridColor = withAlpha(ctx.theme.colors.border, 0.7)

            for (let i = 0; i <= 3; i++) {
              const y = pad + (innerH * i) / 3
              ctx.drawLine(pad, y, width - pad, y, gridColor, 1)
            }

            const pts: [number, number][] = SERIES.map((v, i) => [
              pad + (i / (SERIES.length - 1)) * innerW,
              pad + innerH - (v / 120) * innerH,
            ])

            // Subtle bars beneath the polyline
            for (const [x, y] of pts) {
              ctx.fillRect(x - 6, y, 12, pad + innerH - y, withAlpha(ctx.theme.colors.accent, 0.14), 3)
            }
            ctx.drawPolyline(pts, "accent", 2.5, { join: "round", cap: "round" })
            for (const [x, y] of pts) {
              ctx.fillCircle(x, y, 3.5, "accent")
            }
          }}
        />

        {/* Layer 2: High-frequency hover crosshair (only layer invalidated on hover) */}
        <CanvasLayer
          pointerEvents="none"
          draw={(ctx, { height }) => {
            const idx = hoverIdx()
            if (idx === null) return
            const pad = 20
            const innerH = height - pad * 2
            const x = hoverX()
            const y = pad + innerH - (SERIES[idx] / 120) * innerH
            ctx.drawLine(x, pad, x, height - pad, withAlpha(ctx.theme.colors.accent, 0.55), 1)
            ctx.fillCircle(x, y, 6.5, withAlpha(ctx.theme.colors.accent, 0.25))
            ctx.fillCircle(x, y, 3.5, "accent")
          }}
        />
      </Canvas>
    </Col>
  )
}
