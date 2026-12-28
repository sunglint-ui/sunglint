import { Col, Row, createSignal } from "@sunglint/ui"
import { Button, Flowchart, SequenceDiagram, StateDiagram } from "@sunglint/components"

export default function DiagramStandaloneDemo() {
  const [kind, setKind] = createSignal<"flowchart" | "sequence" | "state">("flowchart")

  return (
    <Col class="gap-3">
      <Row class="gap-1.5">
        <Button size="sm" variant={kind() === "flowchart" ? "default" : "outline"} onPress={() => setKind("flowchart")}>
          Flowchart
        </Button>
        <Button size="sm" variant={kind() === "sequence" ? "default" : "outline"} onPress={() => setKind("sequence")}>
          SequenceDiagram
        </Button>
        <Button size="sm" variant={kind() === "state" ? "default" : "outline"} onPress={() => setKind("state")}>
          StateDiagram
        </Button>
      </Row>

      {kind() === "flowchart" ? (
        <Flowchart
          direction="LR"
          title="Render Pipeline"
          nodes={[
            { id: "src", label: "TSX Source", shape: "stadium" },
            { id: "ast", label: "Compiler AST", shape: "rect" },
            { id: "layout", label: "Rust Layout", shape: "hexagon" },
            { id: "gpu", label: "DirectDraw GPU", shape: "cylinder" },
          ]}
          edges={[
            { from: "src", to: "ast", label: "parse" },
            { from: "ast", to: "layout", label: "commands" },
            { from: "layout", to: "gpu", label: "batches", style: "thick" },
          ]}
        />
      ) : kind() === "sequence" ? (
        <SequenceDiagram
          title="Worker Frame Handshake"
          participants={[
            { id: "app", label: "JS Worker", kind: "participant" },
            { id: "core", label: "Scene Core", kind: "participant" },
            { id: "gpu", label: "Metal / WGPU", kind: "actor" },
          ]}
          statements={[
            { kind: "message", from: "app", to: "core", lineStyle: "solid", arrowKind: "filled", bidirectional: false, text: "commit(ringBuffer)" },
            { kind: "message", from: "core", to: "gpu", lineStyle: "solid", arrowKind: "filled", bidirectional: false, text: "submitPass()" },
            { kind: "message", from: "gpu", to: "app", lineStyle: "dotted", arrowKind: "filled", bidirectional: false, text: "vsyncFrame()" },
          ]}
        />
      ) : (
        <StateDiagram
          direction="LR"
          states={[
            { id: "__start", label: "", descriptions: [], kind: "start", classes: [] },
            { id: "Idle", label: "Idle", descriptions: ["Zero redraws"], kind: "state", classes: [] },
            { id: "Dirty", label: "Dirty", descriptions: ["Layout + Paint"], kind: "state", classes: [] },
            { id: "Presented", label: "Presented", descriptions: [], kind: "state", classes: [] },
          ]}
          transitions={[
            { id: "t0", from: "__start", to: "Idle" },
            { id: "t1", from: "Idle", to: "Dirty", label: "signal write" },
            { id: "t2", from: "Dirty", to: "Presented", label: "flush()" },
            { id: "t3", from: "Presented", to: "Idle", label: "quiescent" },
          ]}
        />
      )}
    </Col>
  )
}
