import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function TextShowcase() {
  const [fps, setFps] = createSignal(120)

  return (
    <Col maxWidth={440} class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-2">
        <Text
          accessibility={{ role: "heading", label: "GPU Glyph Pipeline", level: 2 }}
          class="text-lg font-bold tracking-tight text-text"
        >
          GPU Glyph Pipeline
        </Text>
        <Row class="items-center gap-2">
          <Text
            tabularNums
            class="text-xs font-mono font-semibold text-accent"
          >{fps()}.0 fps</Text>
          <Button size="sm" variant="outline" onPress={() => setFps(v => v + 7)}>+7 fps</Button>
        </Row>
      </Row>

      <Text
        maxLines={2}
        overflow="ellipsis"
        class="text-sm leading-relaxed text-muted-text"
      >
        Single-line clipping and ellipsis truncation prevent overflowing layout tracks in toolbars, sidebars, and dense data tables.
      </Text>

      <Text
        letterSpacing="0.08em"
        textTransform="uppercase"
        class="text-xs font-semibold text-text"
      >
        UPPERCASE LABEL · 0.08em TRACKING
      </Text>
    </Col>
  )
}
