import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"

export default function SemanticControlsDemo() {
  const [enabled, setEnabled] = createSignal(true)
  const [volume, setVolume] = createSignal(65)

  const adjustVolume = (delta: number) => setVolume(v => Math.max(0, Math.min(100, v + delta)))

  return (
    <Col class="gap-3">
      <Row
        align="center"
        justify="between"
        onClick={() => setEnabled(v => !v)}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            setEnabled(v => !v)
          }
        }}
        accessibility={() => ({
          role: "switch",
          label: "Hardware Acceleration",
          checked: enabled(),
          onPress: () => setEnabled(v => !v),
        })}
        class="p-3.5 rounded-xl bg-surface border border-border cursor-pointer focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <Col class="gap-0.5">
          <Text text="Hardware Acceleration" class="text-sm font-medium text-text" />
          <Text text="role='switch' · Space/Enter toggles · VoiceOver/Narrator ready" class="text-xs text-muted-text" />
        </Col>
        <Row
          width={40}
          height={22}
          padding={2}
          align="center"
          justify={enabled() ? "end" : "start"}
          class="rounded-full transition-colors duration-150"
          classList={{
            "bg-accent": enabled(),
            "bg-control border border-border": !enabled(),
          }}
        >
          <Rect width={16} height={16} accessibility={false} class="rounded-full bg-white shadow-sm" />
        </Row>
      </Row>

      <Row
        align="center"
        justify="between"
        onKeyDown={e => {
          if (e.key === "ArrowUp" || e.key === "ArrowRight") {
            e.preventDefault()
            adjustVolume(5)
          } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
            e.preventDefault()
            adjustVolume(-5)
          }
        }}
        accessibility={() => ({
          role: "spinbutton",
          label: "Master Volume",
          value: volume(),
          min: 0,
          max: 100,
          step: 5,
          onAdjust: dir => adjustVolume(dir * 5),
          onSetValue: next => {
            const num = Number(next)
            if (Number.isFinite(num)) setVolume(Math.max(0, Math.min(100, num)))
          },
        })}
        class="p-3.5 rounded-xl bg-surface border border-border focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <Col class="gap-0.5">
          <Text text="Master Volume" class="text-sm font-medium text-text" />
          <Text text="Focus & press ↑ / ↓ arrows (role='spinbutton', step=5)" class="text-xs text-muted-text" />
        </Col>
        <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
          <Text text={`${volume()}%`} class="text-xs font-medium font-mono leading-none text-text" />
        </Row>
      </Row>
    </Col>
  )
}
