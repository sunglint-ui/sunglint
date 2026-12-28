import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, MathBlock, MathView } from "@sunglint/components"

const FORMULAS = [
  {
    name: "Gaussian Integral",
    tex: "\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}",
  },
  {
    name: "Augmented Matrix",
    tex: "A \\overset{\\text{def}}{=} \\left[\\begin{array}{cc|c} 1 & 2 & 5 \\\\ \\hline 3 & \\cancel{0} & 7 \\end{array}\\right] \\tag{2}",
  },
  {
    name: "Piecewise Cases",
    tex: "f(x) = \\begin{cases} x^2 & \\text{if } x \\ge 0 \\\\ -x & \\text{otherwise} \\end{cases}",
  },
]

export default function MarkdownMathBlockDemo() {
  const [idx, setIdx] = createSignal(0)
  const current = () => FORMULAS[idx()]!

  return (
    <Col class="gap-3">
      <Row class="gap-1.5 flex-wrap">
        {FORMULAS.map((f, i) => (
          <Button size="sm" variant={idx() === i ? "default" : "outline"} onPress={() => setIdx(i)}>
            {f.name}
          </Button>
        ))}
      </Row>

      <MathBlock tex={current().tex} />

      <Row class="items-center gap-2 rounded-md border border-border bg-panel px-3 py-2">
        <Text text="Standalone inline MathView:" class="text-xs text-muted-text" />
        <MathView tex="\\hat{f}(\\xi) = \\int f(x) e^{-2\\pi i x \\xi}\\,dx" fontSize={14} />
      </Row>
    </Col>
  )
}
