import { Col, Layers, Text, createSignal } from "@sunglint/ui"

const CARDS = [
  { id: 0, title: "Layer A", dx: 0, dy: 0 },
  { id: 1, title: "Layer B", dx: 56, dy: 24 },
  { id: 2, title: "Layer C", dx: 112, dy: 48 },
]

export default function LayersZIndexDemo() {
  const [front, setFront] = createSignal(2)

  return (
    <Col class="gap-2">
      <Text text="Click any card to raise its zIndex above its siblings:" class="text-xs text-muted-text" />
      <Layers alignment="topStart" height={148}>
        {CARDS.map(card => {
          const isFront = () => front() === card.id
          return (
            <Col
              width={180}
              zIndex={isFront() ? 10 : card.id}
              transform={{ translateX: card.dx, translateY: card.dy, scale: isFront() ? 1.02 : 1 }}
              transition={{ transform: { durationMs: 160, easing: "ease-out" } }}
              class={isFront()
                ? "p-3.5 gap-1 rounded-xl shadow-md cursor-pointer transition-all duration-150 bg-surface border border-accent"
                : "p-3.5 gap-1 rounded-xl shadow-md cursor-pointer transition-all duration-150 bg-panel border border-border hover:bg-s2"}
              onClick={() => setFront(card.id)}
            >
              <Text text={card.title} class="text-sm font-semibold text-text" />
              <Text
                text={isFront() ? "zIndex: 10 (front)" : `zIndex: ${card.id}`}
                class="text-xs font-mono text-muted-text"
              />
            </Col>
          )
        })}
      </Layers>
    </Col>
  )
}
