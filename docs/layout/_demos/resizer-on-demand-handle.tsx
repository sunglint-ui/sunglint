import { Col, Rect, Resizer, Row, Show, Text, createSignal } from "@sunglint/ui"

export default function ResizerOnDemandDemo() {
  const [outlineWidth, setOutlineWidth] = createSignal(170)

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Text
          text="Hover the centered 64px region of the border to reveal the resizer pill."
          class="text-xs text-muted-text"
        />
        <Row class="h-5 px-2 items-center rounded-full border border-control-border">
          <Text text={`${Math.round(outlineWidth())}px`} class="text-xs font-medium font-mono leading-none text-text" />
        </Row>
      </Row>

      <Row height={200} align="stretch" class="rounded-xl overflow-hidden border border-border">
        <Col width={outlineWidth()} class="p-3.5 gap-2 bg-panel border-r border-border">
          <Text text="Outline" class="text-xs font-semibold uppercase tracking-wider text-muted-text" />
          <Text text="Introduction" class="text-xs text-text" />
          <Text text="Architecture" class="text-xs text-muted-text" />
          <Text text="Benchmarks" class="text-xs text-muted-text" />
        </Col>

        <Resizer
          value={outlineWidth()}
          onChange={setOutlineWidth}
          min={110}
          max={260}
          hitSize={12}
          length={64}
        >
          {({ hovered, dragging }) => (
            <Show when={hovered.get() || dragging.get()}>
              <Col grow={1} align="center" justify="center">
                <Rect
                  width={dragging.get() ? 4 : 3}
                  height={dragging.get() ? 42 : 34}
                  style={{ fill: "accent", radius: 999 }}
                />
              </Col>
            </Show>
          )}
        </Resizer>

        <Col grow={1} class="p-4 gap-2 bg-surface">
          <Text text="Document Canvas" class="text-sm font-semibold text-text" />
          <Text
            text="At rest nothing extra is rendered. Pointer events outside the centered 64px zone pass straight through to the panes with zero scheduled frames."
            class="text-xs leading-relaxed text-muted-text"
          />
        </Col>
      </Row>
    </Col>
  )
}
