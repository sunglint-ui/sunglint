import { Col, Match, Row, Show, Switch, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

type Mode = "idle" | "running" | "error"

export default function ConditionalBranchDemo() {
  const [mode, setMode] = createSignal<Mode>("idle")
  const [showDetails, setShowDetails] = createSignal(true)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-2 flex-wrap">
        <Row class="gap-1.5">
          {(["idle", "running", "error"] as const).map(next => (
            <Button size="sm" variant={mode() === next ? "default" : "outline"} onPress={() => setMode(next)}>{next}</Button>
          ))}
        </Row>
        <Button size="sm" variant="ghost" onPress={() => setShowDetails(v => !v)}>{showDetails() ? "Hide Note" : "Show Note"}</Button>
      </Row>

      <Switch fallback={<Text text="Unknown state" class="text-xs text-muted-text" />}>
        <Match when={mode() === "idle"}>
          <Row class="p-3 rounded-lg bg-panel border border-border">
            <Text text="Scene idle — waiting for input." class="text-xs text-text" />
          </Row>
        </Match>
        <Match when={mode() === "running"}>
          <Row class="p-3 rounded-lg bg-highlight border border-accent">
            <Text text="Rendering GPU pass at 120 Hz." class="text-xs font-medium text-accent" />
          </Row>
        </Match>
        <Match when={mode() === "error"}>
          <Row class="p-3 rounded-lg bg-danger/10 border border-danger">
            <Text text="Shader compilation failed — inspect console." class="text-xs font-medium text-danger" />
          </Row>
        </Match>
      </Switch>

      <Show
        when={showDetails()}
        fallback={<Text text="Note collapsed." class="text-xs text-muted-text" />}
      >
        <Row class="px-3 py-2 rounded-lg bg-panel border border-border">
          <Text
            text="Only the active <Match> or <Show> branch mounts its host nodes."
            class="text-xs text-muted-text"
          />
        </Row>
      </Show>
    </Col>
  )
}
