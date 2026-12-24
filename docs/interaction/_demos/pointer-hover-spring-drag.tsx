import {
  Col, Row, Text,
  createAnimatedValue, createSignal, interact, rubberBand, spring,
} from "@sunglint/ui"

export default function PointerSpringDragDemo() {
  const tx = createAnimatedValue(0)
  const ty = createAnimatedValue(0)
  const [dragging, setDragging] = createSignal(false)
  const [status, setStatus] = createSignal("Drag the card anywhere")

  const dragInteract = interact(target =>
    target.on("pointerdown", down => {
      if (down.button !== 0) return
      down.preventDefault()
      const sx = tx.stop()
      const sy = ty.stop()
      setDragging(true)
      setStatus("Dragging…")

      const offMove = target.on("pointermove", mv => {
        const rawX = sx.value + mv.translation.x
        const rawY = sy.value + mv.translation.y
        const clampedX = Math.abs(rawX) > 80 ? Math.sign(rawX) * (80 + rubberBand(Math.abs(rawX) - 80, 70)) : rawX
        const clampedY = Math.abs(rawY) > 40 ? Math.sign(rawY) * (40 + rubberBand(Math.abs(rawY) - 40, 45)) : rawY
        tx.set(clampedX)
        ty.set(clampedY)
      })
      const offUp = target.on("pointerup", up => {
        cleanup()
        setDragging(false)
        setStatus(`Released (${Math.round(up.velocity.x)} px/s) → springing back`)
        tx.animateTo(0, spring({ responseMs: 320, dampingRatio: 0.72, initialVelocity: up.velocity.x }))
        ty.animateTo(0, spring({ responseMs: 320, dampingRatio: 0.72, initialVelocity: up.velocity.y }))
      })
      const offCancel = target.on("pointercancel", () => {
        cleanup()
        setDragging(false)
        setStatus("Cancelled")
        tx.animateTo(0, spring())
        ty.animateTo(0, spring())
      })
      const cleanup = () => {
        offMove()
        offUp()
        offCancel()
      }
    }),
  )

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between">
        <Text text={status()} class="text-xs font-mono text-muted-text" />
        <Row
          class="h-5 px-2 items-center rounded-full"
          classList={{
            "bg-accent border border-accent": dragging(),
            "border border-control-border": !dragging(),
          }}
        >
          <Text
            text={dragging() ? "Active" : "Idle"}
            class="text-xs font-medium leading-none"
            classList={{ "text-on-accent": dragging(), "text-text": !dragging() }}
          />
        </Row>
      </Row>

      <Row
        height={172}
        align="center"
        justify="center"
        class="rounded-xl bg-panel border border-border overflow-hidden"
      >
        <Col
          width={176}
          interact={dragInteract}
          cursor={dragging() ? "grabbing" : "grab"}
          transform={{ translateX: tx, translateY: ty, scale: dragging() ? 1.04 : 1 }}
          transition={{ transform: { durationMs: 120, easing: "ease-out" } }}
          class="p-3.5 gap-1 items-center rounded-xl bg-surface border border-border shadow-md"
        >
          <Text text="Drag Me" class="text-sm font-semibold text-text" />
          <Text text="Velocity hands off to spring" class="text-xs text-muted-text" />
        </Col>
      </Row>
    </Col>
  )
}
