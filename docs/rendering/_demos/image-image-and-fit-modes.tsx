import { Col, Image, Row, Text, createSignal, type ImageFit } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const FITS: readonly ImageFit[] = ["contain", "cover", "fill"]

const INLINE_BANNER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 100">` +
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0ea5e9"/><stop offset="100%" stop-color="#6366f1"/></linearGradient></defs>` +
    `<rect width="240" height="100" rx="14" fill="url(#bg)"/>` +
    `<circle cx="60" cy="50" r="24" fill="#ffffff" fill-opacity="0.22"/>` +
    `<rect x="102" y="34" width="104" height="12" rx="6" fill="#ffffff" fill-opacity="0.9"/>` +
    `<rect x="102" y="54" width="70" height="10" rx="5" fill="#ffffff" fill-opacity="0.6"/>` +
    `</svg>`,
  )

export default function MediaImageDemo() {
  const [fit, setFit] = createSignal<ImageFit>("contain")
  const [useAppIcon, setUseAppIcon] = createSignal(true)

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between gap-2 flex-wrap">
        <Row class="items-center gap-1.5">
          <Text class="text-xs font-mono text-muted-text">fit:</Text>
          {FITS.map(mode => (
            <Button size="sm" variant={fit() === mode ? "default" : "outline"} onPress={() => setFit(mode)}>{mode}</Button>
          ))}
        </Row>
        <Button size="sm" variant="outline" onPress={() => setUseAppIcon(v => !v)}>{useAppIcon() ? "Source: PNG (/icon-512.png)" : "Source: Data URL"}</Button>
      </Row>

      <Row class="gap-3 items-center">
        <Row clip class="p-2 rounded-xl bg-panel border border-border">
          <Image
            src={useAppIcon() ? "/icon-512.png" : INLINE_BANNER}
            fit={fit()}
            width={168}
            height={88}
            maxPixelSize={512}
            alt="Sunglint sample artwork"
          />
        </Row>
        <Col grow={1} class="gap-1">
          <Text class="text-sm font-semibold text-text">GPU Texture Cache</Text>
          <Text class="text-xs leading-relaxed text-muted-text">
            Images decode off the layout pass, cap resolution via maxPixelSize, and expose alt as role='img'.
          </Text>
        </Col>
      </Row>
    </Col>
  )
}
