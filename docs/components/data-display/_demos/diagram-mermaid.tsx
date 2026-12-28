import { Col, Row, createSignal } from "@sunglint/ui"
import { Button, MermaidDiagram } from "@sunglint/components"

const SAMPLES: Record<string, string> = {
  flowchart: [
    "flowchart LR",
    "  A[Markdown] --> B{Mermaid?}",
    "  B -->|Topology| C([diagram/])",
    "  B -->|Quantitative| D[(chart/)]",
  ].join("\n"),
  xychart: [
    "xychart-beta",
    '  title "Streaming Parse Latency (ms)"',
    "  x-axis [Baseline, Incremental, Stream]",
    '  y-axis "ms" 0 --> 12',
    "  bar [10.4, 0.27, 0.12]",
    "  line [10.4, 0.27, 0.12]",
  ].join("\n"),
  gantt: [
    "gantt",
    "  title Release Roadmap",
    "  dateFormat YYYY-MM-DD",
    "  section Core",
    "  Parser & AST :done, p1, 2026-01-01, 5d",
    "  GPU Vector Pass :active, p2, after p1, 6d",
    "  section Polish",
    "  Charts & Docs :crit, p3, after p2, 4d",
  ].join("\n"),
  quadrant: [
    "quadrantChart",
    "  title Rendering Strategy",
    "  x-axis Low Effort --> High Effort",
    "  y-axis Low Impact --> High Impact",
    "  quadrant-1 Strategic Bet",
    "  quadrant-2 Quick Win",
    "  quadrant-3 Defer",
    "  quadrant-4 Optimize Later",
    "  Chart Presets: [0.30, 0.78]",
    "  DirectDraw GPU: [0.80, 0.92]",
    "  SVG Export: [0.42, 0.64]",
  ].join("\n"),
}

export default function DiagramMermaidDemo() {
  const [tab, setTab] = createSignal<"flowchart" | "xychart" | "gantt" | "quadrant">("flowchart")

  return (
    <Col class="gap-3">
      <Row class="gap-1.5 flex-wrap">
        <Button size="sm" variant={tab() === "flowchart" ? "default" : "outline"} onPress={() => setTab("flowchart")}>flowchart</Button>
        <Button size="sm" variant={tab() === "xychart" ? "default" : "outline"} onPress={() => setTab("xychart")}>xychart-beta</Button>
        <Button size="sm" variant={tab() === "gantt" ? "default" : "outline"} onPress={() => setTab("gantt")}>gantt</Button>
        <Button size="sm" variant={tab() === "quadrant" ? "default" : "outline"} onPress={() => setTab("quadrant")}>quadrantChart</Button>
      </Row>
      <MermaidDiagram code={SAMPLES[tab()]} />
    </Col>
  )
}
