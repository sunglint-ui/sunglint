import { Col, Row, Text, createSignal, type Justify } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const TAGS = [
  "WebGPU", "WebGL2", "Setup-once TSX", "Tailwind v4",
  "Virtualization", "SafeArea", "Resizer", "Row Wrap", "Native macOS", "Windows 11",
]
const WIDTHS: readonly { label: string; value: number | "100%" }[] = [
  { label: "260px", value: 260 },
  { label: "380px", value: 380 },
  { label: "100%", value: "100%" },
]
const JUSTIFY_OPTIONS: readonly Justify[] = ["start", "center", "between"]

export default function WrapDemo() {
  const [boxWidth, setBoxWidth] = createSignal<number | "100%">(380)
  const [justify, setJustify] = createSignal<Justify>("start")
  const [selected, setSelected] = createSignal<readonly string[]>(["WebGPU", "Row Wrap"])

  const toggle = (tag: string) =>
    setSelected(prev => (prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]))

  return (
    <Col class="gap-3">
      <Row class="flex-wrap items-center gap-x-4 gap-y-1.5">
        <Row class="items-center gap-1.5">
          <Text text="width:" class="text-xs font-mono text-muted-text" />
          {WIDTHS.map(opt => (
            <Button size="sm" variant={boxWidth() === opt.value ? "default" : "outline"} onPress={() => setBoxWidth(opt.value)}>{opt.label}</Button>
          ))}
        </Row>
        <Row class="items-center gap-1.5">
          <Text text="justify:" class="text-xs font-mono text-muted-text" />
          {JUSTIFY_OPTIONS.map(opt => (
            <Button size="sm" variant={justify() === opt ? "default" : "outline"} onPress={() => setJustify(opt)}>{opt}</Button>
          ))}
        </Row>
      </Row>

      <Row
        width={boxWidth()}
        justify={justify()}
        class="flex-wrap p-3 gap-x-2 gap-y-2.5 rounded-xl bg-surface border border-border"
      >
        {TAGS.map(tag => {
          const active = () => selected().includes(tag)
          return (
            <Row
              cursor="pointer"
              onClick={() => toggle(tag)}
              accessibility={() => ({
                role: "button",
                label: tag,
                checked: active(),
                onPress: () => toggle(tag),
              })}
              class={active()
                ? "px-2.5 py-1 rounded-full transition-colors duration-100 bg-highlight border border-accent"
                : "px-2.5 py-1 rounded-full transition-colors duration-100 bg-panel border border-border hover:bg-s2"}
            >
              <Text
                text={tag}
                accessibility={false}
                class={active() ? "text-xs font-medium text-accent" : "text-xs font-medium text-text"}
              />
            </Row>
          )
        })}
      </Row>
    </Col>
  )
}
