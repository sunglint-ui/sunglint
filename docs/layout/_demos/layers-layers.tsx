import { Col, Layers, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function LayersBasicDemo() {
  const [locked, setLocked] = createSignal(false)
  const [clicks, setClicks] = createSignal(0)

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between">
        <Button size="sm" variant="outline" onPress={() => setLocked(v => !v)}>{locked() ? "Unlock Card" : "Show Scrim Layer"}</Button>
        <Text text={`Card clicks: ${clicks()}`} class="text-xs font-mono tabular-nums text-muted-text" />
      </Row>

      <Layers alignment="topStart" class="rounded-xl overflow-hidden bg-surface border border-border">
        {/* Layer 1 (ordinary child): establishes the Layers container's height & fills width */}
        <Col width="100%" class="p-4 gap-2">
          <Text text="Base Content Layer" class="text-sm font-semibold text-text" />
          <Text
            text="Ordinary children determine Layers dimensions. Overlay children measure afterward."
            class="text-xs text-muted-text"
          />
          <Row>
            <Button size="sm" onPress={() => setClicks(c => c + 1)}>Interactive Action</Button>
          </Row>
        </Col>

        {/* Layer 2 (sizing="overlay"): positioned badge that does not affect base layout */}
        <Col sizing="overlay" justifySelf="end" alignSelf="start" class="p-3">
          <Row class="px-2 py-0.5 rounded-full bg-highlight border border-accent">
            <Text text="GPU Layer" class="text-xs font-medium text-accent" />
          </Row>
        </Col>

        {/* Layer 3 (sizing="matchParent"): full-bleed scrim toggled reactively */}
        <Row
          sizing="matchParent"
          pointerEvents={locked() ? "auto" : "none"}
          opacity={locked() ? 1 : 0}
          transition={{ opacity: { durationMs: 160, easing: "ease-out" } }}
          class="items-center justify-center bg-backdrop"
        >
          <Row class="px-3 py-1.5 rounded-lg bg-surface border border-border shadow-md">
            <Text text="matchParent Scrim (blocks base clicks)" class="text-xs font-medium text-text" />
          </Row>
        </Row>
      </Layers>
    </Col>
  )
}
