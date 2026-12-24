/** @jsxImportSource @sunglint/ui */
import { Col, Layers, Rect, Row, Text, createSignal } from "@sunglint/ui"

export default function SelectionGrid(props: {
  items: number[]
  glassCards: number[]
  connect(set: (index: number) => void): void
}) {
  const [activeIdx, setActiveIdx] = createSignal(0)
  props.connect(setActiveIdx)
  const { items, glassCards } = props
  return (
    <Layers width={1280} height={800}>
      <Row wrap width={1280} class="gap-1 p-2">
        {items.map(i => (
          <Rect
            width={14}
            height={14}
            class={activeIdx() === i ? "bg-accent rounded-sm" : "bg-s1 rounded-sm"}
          />
        ))}
      </Row>
      <Row sizing="overlay" wrap width={1280} class="gap-3 p-4">
        {glassCards.map(i => (
          <Col width={180} height={90} class="backdrop-glass border border-glass-border rounded-2xl p-3">
            <Text text={`Glass #${i}`} class="text-xs text-text" />
          </Col>
        ))}
      </Row>
    </Layers>
  )
}
