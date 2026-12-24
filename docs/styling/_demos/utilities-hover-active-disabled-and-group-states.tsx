import { Col, Row, Text, createSignal } from "@sunglint/ui"

export default function StatesDemo() {
  const [disabled, setDisabled] = createSignal(false)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="gap-3 items-center">
        <Col
          class="group flex-1 p-3 gap-1 rounded-lg bg-panel border border-border cursor-pointer transition-all duration-150 hover:border-accent hover:shadow-md active:scale-98 disabled:opacity-40"
          accessibility={() => ({ role: "button", label: "Interactive card", disabled: disabled() })}
        >
          <Text text="Hover or press me" class="text-sm font-medium text-text group-hover:text-accent" />
          <Text text="active:scale-98 + hover:shadow-md + group-hover" class="text-xs text-muted-text" />
        </Col>
        <Row
          class="px-3 py-2 rounded-lg bg-panel border border-border cursor-pointer hover:bg-surface active:scale-95"
          onClick={() => setDisabled(v => !v)}
        >
          <Text text={disabled() ? "Enable" : "Disable"} class="text-xs font-medium text-text" />
        </Row>
      </Row>
    </Col>
  )
}
