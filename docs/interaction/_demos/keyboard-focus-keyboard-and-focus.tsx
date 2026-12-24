import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"

export default function KeyboardFocusDemo() {
  const [focused, setFocused] = createSignal(false)
  const [focusVisible, setFocusVisible] = createSignal(false)
  const [hovered, setHovered] = createSignal(false)
  const [lastKey, setLastKey] = createSignal("Click or Tab here, then press any key")

  return (
    <Col class="gap-3">
      <Row class="items-center gap-2">
        <Row
          class="h-5 px-2 items-center gap-1.5 rounded-full"
          classList={{
            "bg-success/12 border border-success": focused(),
            "border border-control-border": !focused(),
          }}
        >
          <Rect class="size-1.5 rounded-full" style={{ fill: focused() ? "success" : "mutedText" }} />
          <Text
            text={focused() ? (focusVisible() ? "Focused (Ring)" : "Focused (Pointer)") : "Blurred"}
            class="text-xs font-medium leading-none"
            classList={{ "text-success": focused(), "text-text": !focused() }}
          />
        </Row>
        <Row
          class="h-5 px-2 items-center rounded-full"
          classList={{
            "bg-panel border border-border": hovered(),
            "border border-control-border": !hovered(),
          }}
        >
          <Text text={hovered() ? "Pointer Inside" : "Idle"} class="text-xs font-medium leading-none text-text" />
        </Row>
      </Row>

      <Col
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={e => {
          setFocused(e.focused)
          setFocusVisible(e.focusVisible)
        }}
        onBlur={() => {
          setFocused(false)
          setFocusVisible(false)
        }}
        onKeyDown={e => {
          e.preventDefault()
          setFocusVisible(true)
          const mods = [
            e.metaKey && "Meta",
            e.ctrlKey && "Ctrl",
            e.altKey && "Alt",
            e.shiftKey && "Shift",
          ].filter(Boolean)
          const combo = [...mods, e.key === " " ? "Space" : e.key].join(" + ")
          setLastKey(`Key: ${combo}${e.repeat ? " (repeat)" : ""}`)
        }}
        accessibility={() => ({ role: "button", label: "Keyboard capture surface" })}
        class="p-4 gap-1.5 rounded-xl bg-surface border border-border cursor-pointer focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <Text text="Focusable Interactive Surface" class="text-sm font-semibold text-text" />
        <Text text={lastKey()} class="text-xs font-mono text-accent" />
        <Text
          text="Any view with onKeyDown or onFocus automatically joins keyboard focus order and receives authoritative focusVisible modality."
          class="text-xs text-muted-text"
        />
      </Col>
    </Col>
  )
}
