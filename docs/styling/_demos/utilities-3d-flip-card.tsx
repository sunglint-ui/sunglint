import { Col, Layers, Row, Text, createSignal, rawColor, spring } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const FLIP_SPRING = spring({ responseMs: 420, dampingRatio: 0.78 })

export default function SurfaceFlipCardDemo() {
  const [flipped, setFlipped] = createSignal(false)
  const [count, setCount] = createSignal(0)

  return (
    <Row width="100%" padding={24} align="center" justify="center">
      <Layers width={320} height={184}>
        {/* Front Face (0° → 180°, automatically culled & non-interactive past 90°) */}
        <Col
          class="surface-card w-[320px] h-[184px] rounded-[20px] p-5 justify-between shadow-lg hover:bg-s2 cursor-pointer backface-hidden"
          transform={{
            rotateY: flipped() ? Math.PI : 0,
            perspective: 900,
          }}
          transition={{ transform: FLIP_SPRING }}
          onClick={() => setFlipped(true)}
        >
          <Row align="center" justify="between">
            <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
              <Text text="Front Surface" class="text-xs font-medium leading-none text-text" />
            </Row>
            <Text text="0° · GPU 3D" class="text-xs font-mono text-muted-text" />
          </Row>
          <Col gap={4}>
            <Text text="Sunglint GPU Surface" class="text-base font-semibold text-text" />
            <Text
              text="Captured once on flip start and projected with perspective-correct UV mapping."
              class="text-xs text-muted-text"
            />
          </Col>
          <Row align="center" justify="between">
            <Text text="Click card to flip →" class="text-xs font-medium text-accent" />
            <Text text={`Flips: ${count()}`} class="text-xs font-mono text-muted-text" />
          </Row>
        </Col>

        {/* Back Face (-180° → 0°, appears seamlessly past 90° and receives live clicks) */}
        <Col
          class="surface-raised w-[320px] h-[184px] rounded-[20px] p-5 justify-between shadow-lg backface-hidden"
          style={{
            fill: rawColor("#0f172a"),
            border: { width: 1, color: rawColor("#334155") },
          }}
          transform={{
            rotateY: flipped() ? 0 : -Math.PI,
            perspective: 900,
          }}
          transition={{ transform: FLIP_SPRING }}
        >
          <Row align="center" justify="between">
            <Row
              padding={{ top: 2, bottom: 2, left: 8, right: 8 }}
              style={{ fill: rawColor("#1e293b"), radius: 999, border: { width: 1, color: rawColor("#475569") } }}
            >
              <Text text="Back Surface" class="text-[11px] font-medium text-slate-200" />
            </Row>
            <Text text="180° · Active" class="text-xs font-mono text-sky-400" />
          </Row>
          <Col gap={4}>
            <Text text="Interactive Back Side" class="text-base font-semibold" color={rawColor("#ffffff")} />
            <Text
              text="Hidden backfaces skip capture, skip draw calls, and stop intercepting pointer events."
              class="text-xs text-slate-300"
            />
          </Col>
          <Row align="center" justify="between">
            <Button size="sm" variant="secondary" onPress={() => {
                setCount(c => c + 1)
                setFlipped(false)
              }}>Flip Back</Button>
            <Text text="0 capture at rest" class="text-xs font-mono text-emerald-400" />
          </Row>
        </Col>
      </Layers>
    </Row>
  )
}
