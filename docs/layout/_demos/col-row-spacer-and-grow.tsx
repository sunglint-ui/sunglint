import { Col, Row, Spacer, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function SpacerGrowDemo() {
  const [middleGrow, setMiddleGrow] = createSignal(2)

  return (
    <Col class="gap-3">
      <Row class="px-3.5 py-2.5 items-center gap-2 rounded-xl bg-surface border border-border">
        <Text text="App Toolbar" class="text-sm font-semibold text-text" />
        <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
          <Text text="Spacer pushes actions →" class="text-xs font-medium leading-none text-text" />
        </Row>
        <Spacer minLength={16} />
        <Button size="sm" variant="outline">Share</Button>
        <Button size="sm">Deploy</Button>
      </Row>

      <Col class="p-3.5 gap-3 rounded-xl bg-surface border border-border">
        <Row class="items-center justify-between gap-2">
          <Text text="Middle track grow weight:" class="text-xs text-muted-text" />
          <Row class="gap-1.5">
            {[1, 2, 3].map(w => (
              <Button size="sm" variant={middleGrow() === w ? "default" : "outline"} onPress={() => setMiddleGrow(w)}>{`grow={${w}}`}</Button>
            ))}
          </Row>
        </Row>

        <Row class="gap-2">
          <Col grow={1} class="p-3 items-center rounded-lg bg-panel border border-border">
            <Text text="grow={1}" class="text-xs font-mono text-muted-text" />
          </Col>
          <Col grow={middleGrow()} class="p-3 items-center rounded-lg bg-highlight border border-accent">
            <Text text={`grow={${middleGrow()}}`} class="text-xs font-mono font-semibold text-accent" />
          </Col>
          <Col grow={1} class="p-3 items-center rounded-lg bg-panel border border-border">
            <Text text="grow={1}" class="text-xs font-mono text-muted-text" />
          </Col>
        </Row>
      </Col>
    </Col>
  )
}
