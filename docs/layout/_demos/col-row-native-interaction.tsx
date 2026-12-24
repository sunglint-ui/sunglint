import { Col, Rect, Row, Text, createFocusHandle, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function InteractiveContainerDemo() {
  const [focused, setFocused] = createSignal(false)
  const [hoverWithin, setHoverWithin] = createSignal(false)
  const [count, setCount] = createSignal(0)
  const cardFocus = createFocusHandle()

  return (
    <Col maxWidth={440} class="gap-3">
      <Row class="items-center justify-between gap-2">
        <Button size="sm" variant="outline" onPress={() => cardFocus.focus()}>Focus Card</Button>
        <Row class="gap-1.5">
          <Row
            class="h-5 px-2 items-center rounded-full"
            classList={{
              "bg-success/12 border border-success": focused(),
              "border border-control-border": !focused(),
            }}
          >
            <Text text={focused() ? "Focused" : "Blurred"} class="text-xs font-medium leading-none text-text" />
          </Row>
          <Row
            class="h-5 px-2 items-center rounded-full"
            classList={{
              "bg-panel border border-border": hoverWithin(),
              "border border-control-border": !hoverWithin(),
            }}
          >
            <Text text={hoverWithin() ? "Hover Within" : "Idle"} class="text-xs font-medium leading-none text-text" />
          </Row>
        </Row>
      </Row>

      <Col
        focusRef={cardFocus}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPointerEnter={() => setHoverWithin(true)}
        onPointerLeave={() => setHoverWithin(false)}
        onClick={() => setCount(c => c + 1)}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            setCount(c => c + 1)
          }
        }}
        accessibility={() => ({
          role: "button",
          label: `Interactive Col surface, count ${count()}`,
          onPress: () => setCount(c => c + 1),
        })}
        class="p-4 gap-1.5 rounded-xl bg-surface border border-border cursor-pointer focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <Row class="items-center justify-between">
          <Text text="Direct Container InteractionProps" class="text-sm font-semibold text-text" />
          <Rect width={24} height={24} accessibility={false} class="rounded-md bg-accent" />
        </Row>
        <Text text={`Activated ${count()} time(s) via click, Space/Enter, or accessibility.`} class="text-xs text-muted-text" />
      </Col>
    </Col>
  )
}
