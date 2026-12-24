import { Col, Overlay, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

type Mode = "center" | "viewport" | null

export default function OverlaysModalViewportDemo() {
  const [mode, setMode] = createSignal<Mode>(null)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Col class="gap-0.5">
        <Text text="Modal & Viewport Placements" class="text-sm font-medium text-text" />
        <Text
          text="Scene-level modal sheets and edge panels share the same <Overlay> primitive."
          class="text-xs text-muted-text"
        />
      </Col>

      <Row class="gap-2">
        <Button size="sm" variant="outline" onPress={() => setMode("center")}>Open Centered Modal</Button>
        <Button size="sm" variant="outline" onPress={() => setMode("viewport")}>Open Bottom Banner</Button>
      </Row>

      <Overlay
        open={mode() === "center"}
        placement={{ kind: "center" }}
        width={300}
        modal
        backdrop="backdrop"
        backdropClass="backdrop-blur-[2px]"
        dismissOnBackdrop
        dismissOnEscape
        onDismiss={() => setMode(null)}
        class="rounded-xl bg-surface border border-border shadow-lg"
        transition={{
          enter: { opacity: 0, scale: 0.96, translateY: 6 },
          exit: { opacity: 0, scale: 0.96, translateY: 6 },
          origin: { x: 0.5, y: 0.5 },
          enterAnimation: { durationMs: 150, easing: "ease-out" },
          exitAnimation: { durationMs: 110, easing: "ease-in-out" },
        }}
      >
        <Col class="p-4 gap-3">
          <Col class="gap-1">
            <Text text="Centered Modal Overlay" class="text-sm font-semibold text-text" />
            <Text
              text="Isolates focus and renders a blurred backdrop scrim. Press Escape or click outside to dismiss."
              class="text-xs leading-relaxed text-muted-text"
            />
          </Col>
          <Row class="justify-end">
            <Button size="sm" onPress={() => setMode(null)}>Done</Button>
          </Row>
        </Col>
      </Overlay>

      <Overlay
        open={mode() === "viewport"}
        placement={{ kind: "viewport", horizontal: "center", vertical: "end" }}
        width={320}
        margin={12}
        dismissOnBackdrop
        dismissOnEscape
        onDismiss={() => setMode(null)}
        class="rounded-xl bg-surface border border-border shadow-lg"
        transition={{
          enter: { opacity: 0, translateY: 12 },
          exit: { opacity: 0, translateY: 12 },
          enterAnimation: { durationMs: 160, easing: "ease-out" },
          exitAnimation: { durationMs: 110, easing: "ease-in-out" },
        }}
      >
        <Row class="p-3 items-center justify-between gap-3">
          <Text text="Viewport-aligned bottom sheet" class="text-xs font-medium text-text" />
          <Button size="sm" variant="ghost" onPress={() => setMode(null)}>Close</Button>
        </Row>
      </Overlay>
    </Col>
  )
}
