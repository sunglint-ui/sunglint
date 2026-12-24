import { Col, Grid, GridCell, Row, Text, createSignal, fr, type Track } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const PRESETS: Record<string, readonly Track[]> = {
  "Equal 3": [fr(1), fr(1), fr(1)],
  "Sidebar + 1fr": [130, fr(1)],
  "120px + 1fr + 2fr": [120, fr(1), fr(2)],
}

export default function GridTrackPresetsDemo() {
  const [preset, setPreset] = createSignal<keyof typeof PRESETS>("120px + 1fr + 2fr")

  return (
    <Col class="gap-3">
      <Row class="items-center gap-1.5">
        {(Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map(name => (
          <Button size="sm" variant={preset() === name ? "default" : "outline"} onPress={() => setPreset(name)}>{name}</Button>
        ))}
      </Row>

      <Grid columns={PRESETS[preset()]} columnGap={10} rowGap={10}>
        {["Track A", "Track B", "Track C", "Track D", "Track E", "Track F"].map((label, i) => (
          <GridCell class="p-3 gap-0.5 rounded-lg bg-surface border border-border">
            <Text text={label} class="text-xs font-semibold text-text" />
            <Text text={`Cell #${i + 1}`} class="text-xs font-mono text-muted-text" />
          </GridCell>
        ))}
      </Grid>
    </Col>
  )
}
