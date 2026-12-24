import { Col, Overlay, Row, Show, Spacer, Text, createSignal, spring } from "@sunglint/ui"

const MORPH = spring({ responseMs: 260, dampingRatio: 0.86 })

export default function WorkspaceRegionsAndGlassOverlayDemo() {
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [darkroom, setDarkroom] = createSignal(false)

  return (
    <Col height={280} clip class="rounded-2xl border border-border">
      {/* Level 0 Chrome bar (Z=0 solid, zero shadow) */}
      <Row class="region-chrome h-10 px-3 items-center gap-2 border-b border-border">
        <Text text="Workspace" class="text-xs font-semibold text-text" />
        <Row
          cursor="pointer"
          onClick={() => setDarkroom(v => !v)}
          class="px-2 py-0.5 rounded-md border border-border bg-transparent hover:bg-state-hover"
        >
          <Text
            text={darkroom() ? "Mode: Darkroom" : "Mode: Focal"}
            class="text-[11px] text-muted-text"
          />
        </Row>
        <Spacer />
        <Row class="w-[152px] h-6 items-center justify-end">
          <Show when={!searchOpen()}>
            <Row
              layoutId="workspace-search"
              layoutTransition={MORPH}
              cursor="pointer"
              onClick={() => setSearchOpen(true)}
              class="w-[152px] h-6 px-2.5 items-center justify-between surface-recessed hover:bg-state-hover"
            >
              <Text text="Search workspace…" class="text-[11px] text-muted-text" />
              <Text text="⌘K" class="text-[10px] font-mono text-muted-text" />
            </Row>
          </Show>
        </Row>
      </Row>

      {/* Level 0 Horizontal Z=0 Tiled Panes (aux · focal/darkroom · dock) */}
      <Row class="flex-1 items-stretch">
        <Col class="region-aux w-[124px] p-2.5 gap-1 border-r border-border">
          <Text text="AUX · OUTLINER" class="text-[10px] font-mono text-muted-text" />
          <Text text="scene.tsx" class="text-xs text-text" />
          <Text text="materials.css" class="text-xs text-muted-text" />
          <Text text="shaders.wgsl" class="text-xs text-muted-text" />
        </Col>

        <Col class="flex-1">
          <Col class={darkroom() ? "region-darkroom flex-1 p-4 gap-1.5" : "region-focal flex-1 p-4 gap-1.5"}>
            <Text
              text={darkroom() ? "DARKROOM · MEDIA VIEWPORT" : "FOCAL · PRIMARY EDITOR"}
              class="text-[10px] font-mono text-accent"
            />
            <Text
              text={darkroom() ? "Deep neutral stage keeps color work uncontested." : "Brightest focal plane anchors reading and editing."}
              class={darkroom() ? "text-sm font-semibold text-white" : "text-sm font-semibold text-text"}
            />
            <Text
              text="Click Search (⌘K) in the top bar to FLIP-morph into a Liquid Glass overlay."
              class="text-xs text-muted-text"
            />
          </Col>
          <Row class="region-well h-8 px-3 items-center border-t border-border">
            <Text text="WELL · CONSOLE — 0 errors, 0 idle backdrop passes" class="text-[10px] font-mono text-muted-text" />
          </Row>
        </Col>

        <Col class="region-dock w-[132px] p-2.5 gap-1.5 border-l border-border">
          <Text text="DOCK · INSPECTOR" class="text-[10px] font-mono text-muted-text" />
          <Col class="surface-recessed p-2 gap-0.5">
            <Text text="Elevation" class="text-[10px] text-muted-text" />
            <Text text="Z = 0 (Hairline)" class="text-xs font-medium text-text" />
          </Col>
        </Col>
      </Row>

      {/* Level 0 Ground status bar */}
      <Row class="region-ground h-6 px-3 items-center justify-between border-t border-border">
        <Text text="GROUND · STATUS" class="text-[10px] font-mono text-muted-text" />
        <Text text="Solid at rest · Glass on lift" class="text-[10px] text-muted-text" />
      </Row>

      {/* Level 3 Elevated Liquid Glass Overlay morphing from the resting topbar pill */}
      <Overlay
        open={searchOpen()}
        clipToContent
        modal
        layoutId="workspace-search"
        layoutTransition={MORPH}
        placement={{ kind: "center" }}
        width={340}
        backdrop="backdrop"
        backdropClass="backdrop-blur-[2px]"
        onDismiss={() => setSearchOpen(false)}
        class="backdrop-glass-floating backdrop-blur-[2px] bg-s0/35 dark:bg-s2/45 border border-glass-border rounded-2xl shadow-lg p-3 gap-2"
      >
        <Row class="bg-transparent px-2 py-1 items-center justify-between border-b border-glass-border">
          <Text text="Quick Command" class="text-xs font-semibold text-text" />
          <Row
            cursor="pointer"
            onClick={() => setSearchOpen(false)}
            class="px-1.5 py-0.5 rounded bg-transparent hover:bg-state-hover"
          >
            <Text text="Esc" class="text-[10px] font-mono text-muted-text" />
          </Row>
        </Row>
        <Col class="bg-transparent gap-0.5">
          {["Toggle Darkroom Viewport", "Inspect Surface Ladder", "Open Shader Pipeline"].map(item => (
            <Row
              cursor="pointer"
              onClick={() => {
                if (item.startsWith("Toggle")) setDarkroom(v => !v)
                setSearchOpen(false)
              }}
              class="px-2 py-1.5 rounded-lg bg-transparent hover:bg-state-hover"
            >
              <Text text={item} class="text-xs text-text" />
            </Row>
          ))}
        </Col>
      </Overlay>
    </Col>
  )
}
