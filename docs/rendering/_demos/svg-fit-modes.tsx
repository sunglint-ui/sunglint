import { Col, Row, Svg, Text, createSignal, type ImageFit } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#818cf8"/>
    </linearGradient>
  </defs>
  <rect x="6" y="6" width="108" height="68" rx="16" fill="url(#g)"/>
  <circle cx="42" cy="40" r="16" fill="#ffffff" fill-opacity="0.9"/>
  <path d="M68 26 L94 40 L68 54 Z" fill="#ffffff" fill-opacity="0.9"/>
</svg>`

const FITS: readonly ImageFit[] = ["contain", "cover", "fill"]

export default function MediaSvgDemo() {
  const [fit, setFit] = createSignal<ImageFit>("contain")

  return (
    <Col class="gap-3">
      <Row class="items-center gap-1.5">
        <Text class="text-xs font-mono text-muted-text">fit:</Text>
        {FITS.map(mode => (
          <Button size="sm" variant={fit() === mode ? "default" : "outline"} onPress={() => setFit(mode)}>{mode}</Button>
        ))}
      </Row>

      <Row class="gap-3 items-center">
        <Row class="p-2 rounded-xl bg-panel border border-border">
          <Svg
            markup={LOGO_SVG}
            fit={fit()}
            width={168}
            height={72}
            alt="Sunglint vector emblem"
          />
        </Row>
        <Col grow={1} class="gap-1">
          <Text class="text-sm font-semibold text-text">{"<Svg /> & fit Modes"}</Text>
          <Text class="text-xs leading-relaxed text-muted-text">
            Caches GPU textures automatically, supports contain / cover / fill fit modes, and exposes alt text as accessible role='img' nodes.
          </Text>
        </Col>
      </Row>
    </Col>
  )
}
