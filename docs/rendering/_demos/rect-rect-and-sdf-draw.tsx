import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"

export default function RectDrawDemo() {
  const [hovered, setHovered] = createSignal(false)
  const [level, setLevel] = createSignal(0.68)

  return (
    <Col maxWidth={440} class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between">
        <Text text="Rect (measure + style + GPU draw)" class="text-xs font-semibold text-text" />
        <Text text={`${Math.round(level() * 100)}%`} tabularNums class="text-xs font-mono text-muted-text" />
      </Row>

      <Rect
        height={40}
        cursor="pointer"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onClick={e => setLevel(Math.max(0.05, Math.min(1, e.position.x / Math.max(1, e.size.width))))}
        accessibility={() => ({
          role: "slider",
          label: "Rect intensity bar",
          value: Math.round(level() * 100),
          min: 0,
          max: 100,
        })}
        class="rounded-lg bg-panel border border-border"
        draw={(canvas, size) => {
          const fillWidth = Math.max(4, size.width * level())
          canvas.fillRect(
            0,
            0,
            fillWidth,
            size.height,
            canvas.resolveColor(hovered() ? "accent/85" : "accent"),
            8,
          )
        }}
      />
    </Col>
  )
}
