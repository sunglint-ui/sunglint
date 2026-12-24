import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveSwitchDemo() {
  const [sync, setSync] = createSignal(true)
  const [turbo, setTurbo] = createSignal(false)

  return (
    <Col gap={10}>
      <Primitive.Switch
        as={Row}
        ariaLabel="Background Sync"
        checked={sync()}
        onChange={setSync}
        class={cn(
          "px-3 py-2 gap-2 items-center rounded-lg",
          sync() ? "bg-accent border border-accent" : "bg-panel border border-border",
        )}
      >
        {state => (
          <>
            <Rect width={8} height={8} class="rounded-full" style={{ fill: state.checked ? "onAccent" : "mutedText" }} />
            <Text
              text={state.checked ? "Sync enabled" : "Sync paused"}
              accessibility={false}
              class={state.checked ? "text-xs font-medium text-on-accent" : "text-xs font-medium text-text"}
            />
          </>
        )}
      </Primitive.Switch>

      <Row gap={10} class="items-center">
        <Primitive.Switch
          as={Rect}
          ariaLabel="Turbo Mode"
          checked={turbo()}
          onChange={setTurbo}
          width={44}
          height={24}
          class={cn(
            "rounded-full",
            turbo() ? "bg-accent" : "bg-panel border border-border",
          )}
          draw={(canvas, { width, height }) => {
            const r = 8
            const cx = turbo() ? width - r - 4 : r + 4
            canvas.fillRect(cx - r, height / 2 - r, r * 2, r * 2, turbo() ? "onAccent" : "text", r)
          }}
        />
        <Text text={`Click or drag track: ${turbo() ? "ON" : "OFF"}`} class="text-xs font-mono text-muted-text" />
      </Row>
    </Col>
  )
}
