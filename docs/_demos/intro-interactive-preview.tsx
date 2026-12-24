import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Label, Progress, Switch } from "@sunglint/components"

export default function WelcomeSunglint() {
  const [progress, setProgress] = createSignal(65)
  const [turbo, setTurbo] = createSignal(true)

  return (
    <Col class="max-w-[440px] p-4.5 gap-3.5 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-2">
        <Col class="gap-0.5">
          <Text text="Sunglint Scene" class="text-base font-semibold text-text" />
          <Text text="Setup-once TSX rendered directly on GPU" class="text-xs text-muted-text" />
        </Col>
        <Row class="h-5 px-2 items-center gap-1.5 rounded-full bg-panel border border-border">
          <Rect class="size-1.5 rounded-full" style={{ fill: turbo() ? "success" : "mutedText" }} />
          <Text text={turbo() ? "120 FPS" : "60 FPS"} class="text-xs font-medium leading-none text-text" />
        </Row>
      </Row>

      <Col class="gap-1.5">
        <Row class="items-center justify-between gap-2">
          <Text text="Pipeline Progress" class="text-sm font-medium text-text" />
          <Text text={`${progress()}%`} class="text-xs font-mono tabular-nums text-muted-text" />
        </Row>
        <Progress ariaLabel="Pipeline Progress" value={progress()} />
      </Col>

      <Label text="Hardware Instancing" class="items-start gap-2.5">
        <Col class="pt-0.5">
          <Switch checked={turbo()} onChange={setTurbo} />
        </Col>
        <Col class="gap-0.5">
          <Text text="Hardware Instancing" accessibility={false} class="text-sm font-medium text-text" />
          <Text text="Batch SDF shapes and text glyphs into a single GPU pass." accessibility={false} class="text-xs text-muted-text" />
        </Col>
      </Label>

      <Row class="items-center gap-2">
        <Button size="sm" onPress={() => setProgress(v => Math.min(100, v + 15))}>+15%</Button>
        <Button size="sm" variant="outline" onPress={() => setProgress(v => Math.max(0, v - 15))}>-15%</Button>
        <Button size="sm" variant="ghost" onPress={() => setProgress(65)}>Reset</Button>
      </Row>
    </Col>
  )
}
