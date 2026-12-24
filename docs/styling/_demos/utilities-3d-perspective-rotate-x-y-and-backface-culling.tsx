import { Col, Layers, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function PerspectiveDemo() {
  const [depth, setDepth] = createSignal<"dramatic" | "normal" | "distant">("normal")
  const [flipped, setFlipped] = createSignal(false)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-2 flex-wrap">
        <Row class="gap-1.5">
          <Button size="sm" variant={depth() === "dramatic" ? "default" : "outline"} onPress={() => setDepth("dramatic")}>dramatic (100px)</Button>
          <Button size="sm" variant={depth() === "normal" ? "default" : "outline"} onPress={() => setDepth("normal")}>normal (500px)</Button>
          <Button size="sm" variant={depth() === "distant" ? "default" : "outline"} onPress={() => setDepth("distant")}>distant (1200px)</Button>
        </Row>
        <Button size="sm" variant="secondary" onPress={() => setFlipped(v => !v)}>{flipped() ? "Show Front" : "Flip 180°"}</Button>
      </Row>

      <Row class="py-2 justify-center">
        <Layers class="w-[260px] h-[116px]">
          <Col
            class="w-[260px] h-[116px] p-4 rounded-xl bg-panel border border-border justify-between backface-hidden transition-transform duration-300"
            classList={{
              "perspective-dramatic": depth() === "dramatic",
              "perspective-normal": depth() === "normal",
              "perspective-distant": depth() === "distant",
              "rotate-y-180": flipped(),
              "hover:rotate-y-12 hover:-rotate-x-6": !flipped(),
            }}
          >
            <Text class="text-sm font-semibold text-text">Front Face (backface-hidden)</Text>
            <Text class="text-xs text-muted-text">
              Hover to tilt with `perspective-{depth()}` or flip past 90° to cull.
            </Text>
          </Col>

          <Col
            class="w-[260px] h-[116px] p-4 rounded-xl bg-accent justify-between backface-hidden transition-transform duration-300"
            classList={{
              "perspective-dramatic": depth() === "dramatic",
              "perspective-normal": depth() === "normal",
              "perspective-distant": depth() === "distant",
              "rotate-y-0": flipped(),
              "-rotate-y-180": !flipped(),
            }}
          >
            <Text class="text-sm font-semibold text-on-accent">Back Face (180° → 0°)</Text>
            <Text class="text-xs text-on-accent/80">
              Culled at 0 draw calls and blocked from hits while facing away.
            </Text>
          </Col>
        </Layers>
      </Row>
    </Col>
  )
}
