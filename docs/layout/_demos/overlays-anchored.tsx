import {
  Col, Overlay, Row, Text, createGeometry, createOverlayAnchor, createSignal,
} from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function OverlaysAnchoredDemo() {
  const anchor = createOverlayAnchor()
  const geo = createGeometry(anchor, { mode: "layout" })
  const [open, setOpen] = createSignal(false)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-4">
        <Col class="gap-0.5">
          <Text text="Scene-level Overlay Layer" class="text-sm font-medium text-text" />
          <Text text="Breaks outside clipped cards & auto-flips at viewport edges." class="text-xs text-muted-text" />
        </Col>
        <Row anchorRef={anchor}>
          <Button size="sm" variant={open() ? "default" : "outline"} onPress={() => setOpen(v => !v)}>{open() ? "Close Popover" : "Open Popover"}</Button>
        </Row>
      </Row>

      <Overlay
        open={open()}
        placement={{ kind: "anchor", anchor, side: "bottom", align: "end", gap: 6 }}
        width={Math.max(geo()?.size.width ?? 220, 220)}
        dismissOnBackdrop
        dismissOnBlur
        onDismiss={() => setOpen(false)}
        style={{
          fill: "surface",
          border: { width: 1, color: "border" },
          radius: 10,
          shadow: [
            { color: "shadow/12", offsetY: 8, blur: 20 },
            { color: "shadow/6", offsetY: 2, blur: 6 },
          ],
        }}
        transition={{
          enter: { opacity: 0, translateY: -4, scale: 0.97 },
          exit: { opacity: 0, translateY: -4, scale: 0.97 },
          origin: { x: 0.5, y: 0 },
          enterAnimation: { durationMs: 140, easing: "ease-out" },
          exitAnimation: { durationMs: 100, easing: "ease-in-out" },
        }}
      >
        <Col class="p-3 gap-2">
          <Text text="Out-painted Overlay" class="text-sm font-semibold text-text" />
          <Text
            text="Notice how this popup renders cleanly beyond the preview card's canvas bounds. Press Escape or click outside to dismiss."
            class="text-xs leading-relaxed text-muted-text"
          />
        </Col>
      </Overlay>
    </Col>
  )
}
