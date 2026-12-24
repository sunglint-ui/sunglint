import { Col, Rect, Row, Text, createSignal, interact, onCleanup, type PointerInputEvent } from "@sunglint/ui"

export default function PointerHoverDemo() {
  const [hovered, setHovered] = createSignal(false)
  const [pressed, setPressed] = createSignal(false)
  const [wheelTotal, setWheelTotal] = createSignal(0)
  const [pointerStatus, setPointerStatus] = createSignal("Click, drag, or scroll inside the pad")
  const [menuOpen, setMenuOpen] = createSignal(false)

  let closeTimer: ReturnType<typeof setTimeout> | undefined
  const enterCorridor = () => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer)
      closeTimer = undefined
    }
    setMenuOpen(true)
  }
  const leaveCorridor = () => {
    if (closeTimer !== undefined) clearTimeout(closeTimer)
    closeTimer = setTimeout(() => {
      closeTimer = undefined
      setMenuOpen(false)
    }, 160)
  }
  onCleanup(() => { if (closeTimer !== undefined) clearTimeout(closeTimer) })

  const report = (e: PointerInputEvent) => {
    setPointerStatus(
      `${e.type} (${Math.round(e.position.x)}, ${Math.round(e.position.y)}) · v=(${Math.round(e.velocity.x)}, ${Math.round(e.velocity.y)})`,
    )
  }

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between gap-2 flex-wrap">
        <Row class="items-center gap-1.5">
          <Row
            class="h-5 px-2 items-center rounded-full"
            classList={{
              "bg-highlight border border-accent": hovered(),
              "border border-control-border": !hovered(),
            }}
          >
            <Text class="text-xs font-medium leading-none text-text">
              {hovered() ? "Hovered" : "Idle"}
            </Text>
          </Row>
          <Row
            class="h-5 px-2 items-center rounded-full"
            classList={{
              "bg-accent border border-accent": pressed(),
              "border border-control-border": !pressed(),
            }}
          >
            <Text
              class="text-xs font-medium leading-none"
              classList={{ "text-on-accent": pressed(), "text-text": !pressed() }}
            >
              {pressed() ? "Captured" : "Released"}
            </Text>
          </Row>
        </Row>
        <Text class="text-xs font-mono tabular-nums text-muted-text">
          wheelY: {Math.round(wheelTotal())}px
        </Text>
      </Row>

      <Col
        height={116}
        align="center"
        justify="center"
        cursor={pressed() ? "grabbing" : "pointer"}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        interact={interact(target => target.on("pointerdown", down => {
          down.preventDefault()
          setPressed(true)
          report(down)
          const offMove = target.on("pointermove", mv => report(mv))
          const finish = (ev: PointerInputEvent) => {
            offMove()
            offUp()
            offCancel()
            setPressed(false)
            report(ev)
          }
          const offUp = target.on("pointerup", finish)
          const offCancel = target.on("pointercancel", finish)
        }))}
        onWheel={e => {
          setWheelTotal(y => y + e.deltaY)
          return e.deltaY
        }}
        class="p-3 gap-1 rounded-xl border transition-colors duration-100"
        classList={{
          "bg-highlight border border-accent": hovered(),
          "bg-surface border border-border": !hovered(),
        }}
      >
        <Text class="text-sm font-semibold text-text">Demand-Driven Pointer & Wheel Pad</Text>
        <Text class="text-xs font-mono text-muted-text">{pointerStatus()}</Text>
      </Col>

      <Row class="items-center gap-3">
        <Row
          cursor="pointer"
          onPointerEnter={enterCorridor}
          onPointerLeave={leaveCorridor}
          class="px-3 py-1.5 rounded-lg bg-panel border border-border"
        >
          <Text class="text-xs font-medium text-text">Hover Trigger (160ms Grace)</Text>
        </Row>

        <Row
          opacity={menuOpen() ? 1 : 0.25}
          pointerEvents={menuOpen() ? "auto" : "none"}
          onPointerEnter={enterCorridor}
          onPointerLeave={leaveCorridor}
          class="px-3 py-1.5 gap-2 items-center rounded-lg border transition-opacity duration-150"
          classList={{
            "bg-surface border border-accent": menuOpen(),
            "bg-panel border border-border": !menuOpen(),
          }}
        >
          <Rect width={6} height={6} class="rounded-full bg-accent" />
          <Text class="text-xs text-text">
            {menuOpen() ? "Corridor Panel Open" : "Panel Closed"}
          </Text>
        </Row>
      </Row>
    </Col>
  )
}
