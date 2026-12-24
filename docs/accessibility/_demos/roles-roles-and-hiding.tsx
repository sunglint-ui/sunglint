import { Col, Rect, Row, Show, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function AccessibilitySemanticsDemo() {
  const [expanded, setExpanded] = createSignal(false)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-2">
        <Text
          text="Release Diagnostics"
          accessibility={{ role: "heading", label: "Release Diagnostics", level: 2 }}
          class="text-base font-semibold text-text"
        />
        <Row accessibility={false} class="h-5 px-2 items-center gap-1.5 rounded-full bg-success/12 border border-success">
          <Rect class="size-1.5 rounded-full bg-success" />
          <Text text="Decorative" class="text-xs font-medium leading-none text-success" />
        </Row>
      </Row>

      <Row
        align="center"
        justify="between"
        onClick={() => setExpanded(v => !v)}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            setExpanded(v => !v)
          }
        }}
        accessibility={() => ({
          role: "button",
          label: "Toggle diagnostic details",
          expanded: expanded(),
          onPress: () => setExpanded(v => !v),
        })}
        class="px-3 py-2 rounded-lg bg-panel border border-border cursor-pointer focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <Text text="Diagnostic Metadata" class="text-xs font-medium text-text" />
        <Text text={expanded() ? "expanded: true" : "expanded: false"} class="text-xs font-mono text-muted-text" />
      </Row>

      <Show when={expanded()}>
        <Row class="px-3 py-2 items-center justify-between rounded-lg bg-panel/60">
          <Text text="Tree published automatically to VoiceOver, Narrator & DOM mirror." class="text-xs text-muted-text" />
          <Button size="sm" variant="ghost" onPress={() => setExpanded(false)}>Hide</Button>
        </Row>
      </Show>
    </Col>
  )
}
