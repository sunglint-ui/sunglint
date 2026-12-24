import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Toaster, createToaster, type ToastPosition } from "@sunglint/components"

const POSITIONS: readonly ToastPosition[] = ["top-left", "top-center", "top-right", "bottom-left", "bottom-right"]

export default function ToastPositionsDemo() {
  const toaster = createToaster()
  const [position, setPosition] = createSignal<ToastPosition>("bottom-right")

  const notifyAt = (pos: ToastPosition) => {
    setPosition(pos)
    toaster.success(`Position: ${pos}`, {
      description: "Anchored to the viewport edge via GPU overlay.",
    })
  }

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text="Click any corner or edge to reposition the toast stack:" class="text-xs text-muted-text" />
      <Row class="items-center gap-2">
        {POSITIONS.map(pos => (
          <Button size="sm" variant={position() === pos ? "default" : "outline"} onPress={() => notifyAt(pos)}>{pos}</Button>
        ))}
      </Row>
      <Toaster toaster={toaster} position={position()} />
    </Col>
  )
}
