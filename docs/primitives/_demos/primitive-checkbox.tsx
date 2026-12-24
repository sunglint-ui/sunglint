import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveCheckboxDemo() {
  const [checked, setChecked] = createSignal<boolean | "indeterminate">("indeterminate")
  const [maps, setMaps] = createSignal(true)

  return (
    <Col gap={10}>
      <Row gap={10} class="items-center">
        <Primitive.Checkbox
          as={Rect}
          ariaLabel="Select All"
          checked={checked()}
          onChange={setChecked}
          width={20}
          height={20}
          class={cn(
            "rounded-sm",
            checked() ? "bg-accent border border-accent" : "bg-panel border border-border",
          )}
          draw={(canvas, { width, height }) => {
            if (checked() === "indeterminate") {
              canvas.fillRect(4, height / 2 - 1, width - 8, 2, "onAccent", 1)
            } else if (checked() === true) {
              canvas.fillRect(5, 5, width - 10, height - 10, "onAccent", 2)
            }
          }}
        />
        <Text
          text={`Self-drawn Rect state: ${String(checked())}`}
          class="text-xs font-mono text-muted-text"
        />
      </Row>

      <Primitive.Checkbox
        as={Row}
        ariaLabel="Include Source Maps"
        checked={maps()}
        onChange={setMaps}
        class={cn(
          "px-3 py-1.5 gap-2 items-center rounded-md",
          maps() ? "bg-selection border border-accent" : "bg-surface border border-border",
        )}
      >
        {state => (
          <Text
            text={state.checked ? "✓ Include Source Maps" : "+ Include Source Maps"}
            accessibility={false}
            class="text-xs font-medium text-text"
          />
        )}
      </Primitive.Checkbox>
    </Col>
  )
}
