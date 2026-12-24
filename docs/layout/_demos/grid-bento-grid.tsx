import { Col, Grid, GridCell, Rect, Row, Spacer, Text, fr } from "@sunglint/ui"
import { Progress } from "@sunglint/components"

export default function GridBentoDemo() {
  return (
    <Grid
      columns={[fr(1), fr(1), fr(1)]}
      columnGap={12}
      rowGap={12}
    >
      <GridCell columnSpan={2} class="p-4 gap-2 rounded-xl bg-surface border border-border">
        <Row class="items-center justify-between">
          <Text text="Frame Budget" class="text-sm font-semibold text-text" />
          <Row class="h-5 px-2 items-center gap-1.5 rounded-full bg-success/12 border border-success/35">
            <Rect class="size-1.5 rounded-full bg-success" />
            <Text text="120 Hz" class="text-xs font-medium leading-none text-success" />
          </Row>
        </Row>
        <Text text="0.42 ms average GPU encode across 1,280 instanced quads." class="text-xs text-muted-text" />
        <Progress value={84} />
      </GridCell>

      <GridCell rowSpan={2} class="p-4 gap-2 rounded-xl bg-panel border border-border">
        <Col class="gap-1">
          <Text text="Tall Sidebar" class="text-sm font-semibold text-text" />
          <Text text="rowSpan={2} stretches across two tracks automatically." class="text-xs leading-relaxed text-muted-text" />
        </Col>
        <Spacer />
        <Row class="h-5 px-2 items-center rounded-full border border-control-border">
          <Text text="rowSpan: 2" class="text-xs font-medium leading-none text-text" />
        </Row>
      </GridCell>

      <GridCell class="p-3.5 gap-1 rounded-xl bg-surface border border-border">
        <Text text="Draw Calls" class="text-xs text-muted-text" />
        <Text text="14" class="text-xl font-bold font-mono tabular-nums text-text" />
      </GridCell>

      <GridCell class="p-3.5 gap-1 rounded-xl bg-surface border border-border">
        <Text text="Glyph Atlas" class="text-xs text-muted-text" />
        <Text text="38%" class="text-xl font-bold font-mono tabular-nums text-accent" />
      </GridCell>
    </Grid>
  )
}
