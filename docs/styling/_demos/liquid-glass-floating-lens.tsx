import { Col, Layers, Row, Text, createSignal, interact, spring } from "@sunglint/ui"

export default function FloatingLiquidGlassDemo() {
  const [pos, setPos] = createSignal({ x: 0, y: 0 })
  const [dragging, setDragging] = createSignal(false)

  let originX = 0
  let originY = 0

  return (
    <Layers
      alignment="center"
      height={240}
      clip
      class="surface-card rounded-2xl"
    >
      {/* Crisp editorial typography background behind the floating Liquid Glass lens */}
      <Col sizing="matchParent" padding={22} gap={10} pointerEvents="none">
        <Row align="center" justify="between">
          <Text text="Optical Surface · 01" class="text-xs font-mono text-accent" />
          <Text text="IOR 1.50 · Superellipse Dome" class="text-xs font-mono text-muted-text" />
        </Row>
        <Text
          text="Liquid Glass refracts live typography in real time."
          class="text-lg font-bold text-text"
        />
        <Text
          text="Sunglint styles surfaces with compile-time Tailwind utilities and reactive GPU states. Most screens stay solid for maximum legibility and zero offscreen cost; when a floating lens enters the scene, Snell refraction and chromatic dispersion bend underlying strokes along the curved bezel."
          class="text-sm text-muted-text leading-relaxed"
        />
        <Row gap={14} align="center">
          <Text text="region-* / surface-*" class="text-xs font-semibold text-sky-500" />
          <Text text="backdrop-* Modifiers" class="text-xs font-semibold text-emerald-500" />
          <Text text="Reactive zIndex" class="text-xs font-semibold text-violet-500" />
          <Text text="Zero Idle Backdrop" class="text-xs font-semibold text-amber-500" />
        </Row>
      </Col>

      {/* Draggable floating Liquid Glass box — pure Tailwind backdrop-* directly on <Row> */}
      <Row
        class="w-[216px] h-[116px] backdrop-glass-floating backdrop-blur-[2px] backdrop-refract-22 backdrop-vibrancy-135 backdrop-rim-100 backdrop-tint-[#ffffff14] border border-glass-border rounded-[26px] shadow-lg p-3 items-end justify-center"
        zIndex={dragging() ? 40 : 30}
        cursor={dragging() ? "grabbing" : "grab"}
        transform={{
          translateX: pos().x,
          translateY: pos().y,
          scale: dragging() ? 1.03 : 1,
        }}
        transition={{
          transform: dragging()
            ? { durationMs: 0 }
            : spring({ responseMs: 220, dampingRatio: 0.85 }),
        }}
        interact={interact(target => target.on("pointerdown", down => {
          if (down.button !== 0) return
          down.preventDefault()
          originX = pos().x
          originY = pos().y
          setDragging(true)
          const offMove = target.on("pointermove", mv => {
            if (!dragging()) return
            setPos({
              x: Math.max(-190, Math.min(190, originX + mv.translation.x)),
              y: Math.max(-60, Math.min(60, originY + mv.translation.y)),
            })
          })
          const finish = () => {
            offMove()
            offUp()
            offCancel()
            setDragging(false)
          }
          const offUp = target.on("pointerup", finish)
          const offCancel = target.on("pointercancel", finish)
        }))}
      >
        <Text text="drag me" pointerEvents="none" class="text-[11px] font-medium text-text/60" />
      </Row>
    </Layers>
  )
}
