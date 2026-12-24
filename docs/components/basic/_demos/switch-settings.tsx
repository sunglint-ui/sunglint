import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Separator, Switch } from "@sunglint/components"

export default function SwitchSettings() {
  const [gpu, setGpu] = createSignal(true)
  const [telemetry, setTelemetry] = createSignal(false)

  return (
    <Col class="p-4 gap-3.5 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-4">
        <Col class="gap-0.5">
          <Text text="Hardware acceleration" class="text-sm font-medium text-text" />
          <Text text="Use WebGPU or Metal when available." class="text-xs text-muted-text" />
        </Col>
        <Switch ariaLabel="Hardware acceleration" checked={gpu()} onChange={setGpu} />
      </Row>
      <Separator />
      <Row class="items-center justify-between gap-4">
        <Col class="gap-0.5">
          <Text text="Crash diagnostics" class="text-sm font-medium text-text" />
          <Text text="Send anonymized stack traces on unhandled errors." class="text-xs text-muted-text" />
        </Col>
        <Switch ariaLabel="Crash diagnostics" checked={telemetry()} onChange={setTelemetry} />
      </Row>
    </Col>
  )
}
