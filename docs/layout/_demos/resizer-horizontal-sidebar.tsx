import { Col, Resizer, Row, Show, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function ResizerSidebarDemo() {
  const [sidebarWidth, setSidebarWidth] = createSignal(172)
  const [open, setOpen] = createSignal(true)

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Text
          text={open() ? `Sidebar: ${Math.round(sidebarWidth())}px (0px seam gap)` : "Sidebar hidden — Editor stayed mounted"}
          class="text-xs font-mono tabular-nums text-muted-text"
        />
        <Row class="gap-1.5">
          <Button size="sm" variant="outline" onPress={() => setOpen(v => !v)}>{open() ? "Hide Sidebar" : "Show Sidebar"}</Button>
          <Button size="sm" variant="ghost" onPress={() => { setOpen(true); setSidebarWidth(172) }}>Reset</Button>
        </Row>
      </Row>

      <Row height={200} align="stretch" class="rounded-xl overflow-hidden border border-border">
        <Show when={open()}>
          <Col width={sidebarWidth()} class="p-3.5 gap-2 bg-panel">
            <Text text="Explorer" class="text-xs font-semibold uppercase tracking-wider text-muted-text" />
            <Text text="src/App.tsx" class="text-xs font-mono text-text" />
            <Text text="src/theme.css" class="text-xs font-mono text-muted-text" />
            <Text text="vite.config.ts" class="text-xs font-mono text-muted-text" />
          </Col>
          <Resizer
            value={sidebarWidth()}
            onChange={setSidebarWidth}
            min={110}
            max={280}
            ariaLabel="Resize explorer sidebar"
          />
        </Show>

        <Col grow={1} class="p-4 gap-2 bg-surface">
          <Row class="items-center justify-between">
            <Text text="Editor Pane" class="text-sm font-semibold text-text" />
            <Row class="h-5 px-2 items-center rounded-full border border-control-border">
              <Text text="Drag seam" class="text-xs font-medium leading-none text-text" />
            </Row>
          </Row>
          <Text
            text="Resizer takes 0px of layout width in Row while floating above both panes with an 8px hit area. Toggling the sidebar with <Show> never remounts this editor pane."
            class="text-xs leading-relaxed text-muted-text"
          />
        </Col>
      </Row>
    </Col>
  )
}
