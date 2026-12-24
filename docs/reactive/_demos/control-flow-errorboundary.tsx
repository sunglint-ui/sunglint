import { Col, ErrorBoundary, Row, Show, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

function FaultyWidget(props: { shouldThrow: boolean }) {
  if (props.shouldThrow) {
    throw new Error("Simulated render fault inside subtree")
  }
  return (
    <Row class="p-3 rounded-lg bg-panel border border-border">
      <Text text="Subtree healthy." class="text-xs text-text" />
    </Row>
  )
}

export default function BoundaryDemo() {
  const [broken, setBroken] = createSignal(false)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="gap-2">
        <Button size="sm" variant="destructive" onPress={() => setBroken(true)}>Trigger Error</Button>
      </Row>

      <ErrorBoundary
        fallback={(err, reset) => (
          <Row class="p-3 items-center justify-between gap-2 rounded-lg bg-danger/10 border border-danger">
            <Text text={err instanceof Error ? err.message : String(err)} class="text-xs text-danger" />
            <Button size="sm" variant="outline" onPress={() => {
                setBroken(false)
                reset()
              }}>Recover</Button>
          </Row>
        )}
      >
        <Show when={!broken()} fallback={<FaultyWidget shouldThrow />}>
          <FaultyWidget shouldThrow={false} />
        </Show>
      </ErrorBoundary>
    </Col>
  )
}
