import { Col, EditorTextLayout, Rect, Row, Text, createSignal, interact, withAlpha } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const SAMPLE =
  "EditorTextLayout wraps paragraphs on GPU text services.\nClick or drag anywhere to inspect hit(), selection(), and caret(offset)."
const FONT = '13px ui-monospace, SFMono-Regular, Menlo, monospace'
const LINE_H = 20
const PAD = 12

export default function TextEngineDemo() {
  const [anchor, setAnchor] = createSignal(18)
  const [focus, setFocus] = createSignal(34)
  const [wrap, setWrap] = createSignal(true)
  const [caretInfo, setCaretInfo] = createSignal("offset 34 · line 0")

  let lastLayout: EditorTextLayout | undefined

  const hitAt = (x: number, y: number, extend: boolean) => {
    if (!lastLayout) return
    const caret = lastLayout.hit({ x: x - PAD, y: y - PAD })
    if (!extend) setAnchor(caret.offset)
    setFocus(caret.offset)
    setCaretInfo(`offset ${caret.offset} · line ${caret.line} (${Math.round(caret.x)}px, ${Math.round(caret.y)}px)`)
  }

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between gap-2 flex-wrap">
        <Text class="text-xs font-mono text-muted-text">{caretInfo()}</Text>
        <Row class="gap-1.5">
          <Button size="sm" variant={wrap() ? "default" : "outline"} onPress={() => setWrap(v => !v)}>{wrap() ? "Wrap: On" : "Wrap: Off"}</Button>
          <Button size="sm" variant="ghost" onPress={() => {
              setAnchor(focus())
            }}>Clear Selection</Button>
        </Row>
      </Row>

      <Rect
        height={120}
        cursor="text"
        accessibility={() => ({ role: "textbox", label: "EditorTextLayout surface", value: SAMPLE })}
        class="rounded-xl bg-surface border border-border"
        interact={interact(target => target.on("pointerdown", down => {
          if (down.button !== 0) return
          down.preventDefault()
          hitAt(down.position.x, down.position.y, down.shiftKey)
          const offMove = target.on("pointermove", mv => hitAt(mv.position.x, mv.position.y, true))
          const finish = () => { offMove(); offUp(); offCancel() }
          const offUp = target.on("pointerup", finish)
          const offCancel = target.on("pointercancel", finish)
        }))}
        draw={(canvas, size) => {
          const layout = new EditorTextLayout(
            SAMPLE,
            FONT,
            LINE_H,
            canvas.text,
            wrap() ? Math.max(80, size.width - PAD * 2) : undefined,
            lastLayout,
          )
          lastLayout = layout

          const selStart = Math.min(anchor(), focus())
          const selEnd = Math.max(anchor(), focus())
          const accent = canvas.resolveColor("accent")
          const ink = canvas.resolveColor("text")

          for (const box of layout.selection(selStart, selEnd)) {
            canvas.fillRect(PAD + box.x, PAD + box.y, box.width, box.height, withAlpha(accent, 0.25), 3)
          }

          for (let i = 0; i < layout.lines.length; i++) {
            canvas.fillText(layout.lines[i].text, PAD, PAD + i * LINE_H, {
              font: FONT,
              lineHeight: LINE_H,
              color: ink,
            })
          }

          const caret = layout.caret(focus())
          canvas.fillRect(PAD + caret.x, PAD + caret.y + 2, 1.5, LINE_H - 4, accent)
        }}
      />
    </Col>
  )
}
