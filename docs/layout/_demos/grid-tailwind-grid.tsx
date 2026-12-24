import { Grid, GridCell, Text } from "@sunglint/ui"

export default function GridTailwindDemo() {
  return (
    <Grid class="grid-cols-3 gap-3">
      <GridCell class="col-span-2 p-3.5 gap-1 rounded-xl bg-surface border border-border">
        <Text text='class="col-span-2"' class="text-xs font-mono font-semibold text-accent" />
        <Text text="Compiled ahead of time to columnSpan={2}." class="text-xs text-muted-text" />
      </GridCell>
      <GridCell class="p-3.5 gap-1 rounded-xl bg-panel border border-border">
        <Text text="Cell 2" class="text-xs font-semibold text-text" />
        <Text text="1 column" class="text-xs text-muted-text" />
      </GridCell>
      <GridCell class="p-3.5 gap-1 rounded-xl bg-panel border border-border">
        <Text text="Cell 3" class="text-xs font-semibold text-text" />
        <Text text="1 column" class="text-xs text-muted-text" />
      </GridCell>
      <GridCell class="col-span-2 p-3.5 gap-1 rounded-xl bg-surface border border-border">
        <Text text="Auto-flow placement" class="text-xs font-semibold text-text" />
        <Text text="Additional rows size automatically to their tallest cell." class="text-xs text-muted-text" />
      </GridCell>
    </Grid>
  )
}
