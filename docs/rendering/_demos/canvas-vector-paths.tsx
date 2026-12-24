import { Canvas, Col, Row, Text, createSignal, withAlpha } from "@sunglint/ui"
import { Slider } from "@sunglint/components"

export default function VectorPathsDemo() {
  const [amplitude, setAmplitude] = createSignal(42)

  return (
    <Col class="gap-3">
      <Row class="items-center gap-3">
        <Text text="Wave Amplitude" class="text-xs font-medium text-muted-text" />
        <Slider grow={1} min={8} max={64} step={1} value={amplitude()} onChange={setAmplitude} />
        <Text text={`${amplitude()}px`} class="w-10 text-xs font-mono tabular-nums text-text" />
      </Row>

      <Canvas
        height={164}
        clip
        style={{ fill: "surface", radius: 12, border: { width: 1, color: "border" } }}
        draw={(ctx, { width, height }) => {
          const midY = height * 0.54
          const amp = amplitude()

          // Filled cubic Bezier ribbon
          ctx.beginPath()
          ctx.moveTo(0, height)
          ctx.lineTo(0, midY)
          ctx.bezierTo(width * 0.25, midY - amp * 1.4, width * 0.45, midY + amp * 1.2, width * 0.68, midY - amp * 0.5)
          ctx.quadTo(width * 0.85, midY - amp * 1.1, width, midY + amp * 0.3)
          ctx.lineTo(width, height)
          ctx.closePath()
          ctx.fill(withAlpha(ctx.theme.colors.accent, 0.18))

          // Crisp stroked curve along the top edge
          ctx.beginPath()
          ctx.moveTo(0, midY)
          ctx.bezierTo(width * 0.25, midY - amp * 1.4, width * 0.45, midY + amp * 1.2, width * 0.68, midY - amp * 0.5)
          ctx.quadTo(width * 0.85, midY - amp * 1.1, width, midY + amp * 0.3)
          ctx.stroke("accent", { width: 2.5, cap: "round", join: "round" })

          // Gauge arc badge in top-right corner
          const cx = width - 40
          const cy = 38
          ctx.beginPath()
          ctx.arc(cx, cy, 18, -Math.PI * 0.75, Math.PI * 0.75)
          ctx.stroke(withAlpha(ctx.theme.colors.border, 0.9), { width: 4, cap: "round" })
          ctx.beginPath()
          ctx.arc(cx, cy, 18, -Math.PI * 0.75, -Math.PI * 0.75 + (amp / 64) * Math.PI * 1.5)
          ctx.stroke("accent", { width: 4, cap: "round" })
        }}
      />
    </Col>
  )
}
