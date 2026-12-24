import {
  For, Layers, Rect, Row, ScrollView, Text,
  createScrollController, createSignal, interact, withAlpha,
} from "@sunglint/ui"

const ROWS = Array.from({ length: 20 }, (_, i) => `Option ${i + 1} — GPU SDF Scrollbar`)

export default function ScrollViewWithScrollbar() {
  const controller = createScrollController()
  const [hovered, setHovered] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  let grabOffset = 0

  const isScrollable = () => controller.metrics.get().maxOffset > 0.5

  const thumbOf = (railH: number) => {
    const m = controller.metrics.get()
    const pad = 4
    const trackLen = Math.max(1, railH - pad * 2)
    const thumbLen = Math.min(trackLen, Math.max(24, (m.viewportHeight / Math.max(1, m.contentHeight)) * trackLen))
    const travel = Math.max(0, trackLen - thumbLen)
    const frac = m.maxOffset > 0 ? Math.max(0, Math.min(1, m.offset / m.maxOffset)) : 0
    return { pad, thumbLen, travel, thumbY: pad + frac * travel, maxOffset: m.maxOffset }
  }

  return (
    <Layers alignment="topStart" height={180} class="rounded-xl bg-surface border border-border">
      <ScrollView controller={controller} width="100%" height="100%" class="p-1.5 gap-1">
        <For each={ROWS}>
          {label => (
            <Row class="pl-2.5 pr-4 py-1.5 rounded-md hover:bg-s2">
              <Text text={label} class="text-sm text-text" />
            </Row>
          )}
        </For>
      </ScrollView>

      <Rect
        sizing="overlay"
        justifySelf="end"
        alignSelf="start"
        width={10}
        height="100%"
        accessibility={false}
        pointerEvents={() => (isScrollable() ? "auto" : "none")}
        class={dragging() ? "cursor-grabbing" : "cursor-pointer"}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        interact={interact(target => target.on("pointerdown", down => {
          if (down.button !== 0 || !isScrollable()) return
          down.preventDefault()
          const g = thumbOf(down.size.height)
          const jump = (top: number) => {
            const next = g.travel > 0 ? Math.max(0, Math.min(1, (top - g.pad) / g.travel)) * g.maxOffset : 0
            controller.scrollToOffset({ y: next })
          }
          grabOffset = down.position.y >= g.thumbY && down.position.y <= g.thumbY + g.thumbLen
            ? down.position.y - g.thumbY
            : g.thumbLen / 2
          if (down.position.y < g.thumbY || down.position.y > g.thumbY + g.thumbLen) jump(down.position.y - grabOffset)
          setDragging(true)
          const offMove = target.on("pointermove", mv => {
            if (dragging()) jump(mv.position.y - grabOffset)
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
        draw={(canvas, { width, height }) => {
          const g = thumbOf(height)
          if (g.maxOffset <= 0.5) return
          const w = canvas.animated("w", dragging() || hovered() ? 6 : 4.5, { durationMs: 120, easing: "ease-out" })
          const a = canvas.animated("a", dragging() ? 0.68 : hovered() ? 0.52 : 0.34, { durationMs: 120, easing: "ease-out" })
          canvas.fillRect(width - w - 2, g.thumbY, w, g.thumbLen, withAlpha(canvas.theme.colors.mutedText, a), w / 2)
        }}
      />
    </Layers>
  )
}
