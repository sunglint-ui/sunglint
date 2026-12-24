import { Col, Row, Text, createSignal, spring } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function MountedTransitionDemo() {
  const [active, setActive] = createSignal(false)

  return (
    <Col class="gap-3">
      <Row class="gap-2">
        <Button size="sm" onPress={() => setActive(v => !v)}>{active() ? "Reset State" : "Activate Card"}</Button>
      </Row>

      <Row
        height={120}
        align="center"
        justify="center"
        class="rounded-xl bg-panel border border-border"
      >
        <Col
          width={210}
          transform={active() ? { scale: 1.06, rotation: 0.04, translateY: -4 } : { scale: 1, rotation: 0, translateY: 0 }}
          opacity={active() ? 1 : 0.72}
          transition={{
            transform: spring({ responseMs: 300, dampingRatio: 0.72 }),
            opacity: { durationMs: 200, easing: "ease-out" },
            colors: { durationMs: 220, easing: "ease-out" },
          }}
          class="p-3.5 gap-1 rounded-xl shadow-sm"
          classList={{
            "bg-highlight border border-accent": active(),
            "bg-surface border border-border": !active(),
          }}
        >
          <Text text={active() ? "Active State" : "Idle State"} class="text-sm font-semibold text-text" />
          <Text text="Transform, opacity, fill & border animate together." class="text-xs text-muted-text" />
        </Col>
      </Row>
    </Col>
  )
}
