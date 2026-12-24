import { Col, Row, Text, createAnimatedValue, createSignal, keyframes, spring } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function AnimatedValueDemo() {
  const x = createAnimatedValue(0)
  const scale = createAnimatedValue(1)
  const [atEnd, setAtEnd] = createSignal(false)

  const toggleSpring = () => {
    const next = !atEnd()
    setAtEnd(next)
    x.animateTo(next ? 220 : 0, spring({ responseMs: 360, dampingRatio: 0.65 }))
  }

  const playBounce = () => {
    scale.play(keyframes([1, 1.24, 0.88, 1.08, 1], { durationMs: 520, easing: "ease-in-out" }))
  }

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between gap-2">
        <Row class="gap-1.5">
          <Button size="sm" onPress={toggleSpring}>{atEnd() ? "Spring Left" : "Spring Right"}</Button>
          <Button size="sm" variant="outline" onPress={playBounce}>Keyframe Pulse</Button>
          <Button size="sm" variant="ghost" onPress={() => x.pause()}>Pause</Button>
          <Button size="sm" variant="ghost" onPress={() => x.resume()}>Resume</Button>
        </Row>
        <Row class="h-5 px-2 items-center rounded-full border border-control-border">
          <Text text={`state: ${x.state.get()}`} class="text-xs font-medium font-mono leading-none text-text" />
        </Row>
      </Row>

      <Row
        height={88}
        align="center"
        class="px-4 rounded-xl bg-surface border border-border"
      >
        <Row
          width={64}
          height={44}
          transform={{ translateX: x, scale }}
          class="items-center justify-center rounded-lg bg-accent shadow-md"
        >
          <Text text="GPU" class="text-xs font-bold text-on-accent" />
        </Row>
      </Row>
    </Col>
  )
}
