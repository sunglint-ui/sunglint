import { Col, Rect, Row, Text, createSignal, rawColor } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

const SWATCHES = ["#2563eb", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899"] as const

export default function PrimitiveColorPickerDemo() {
  const [hex, setHex] = createSignal("#2563eb")

  return (
    <Primitive.ColorPicker value={hex()} onChange={setHex} ariaLabel="Accent color">
      <Primitive.ColorPicker.Trigger
        as={Row}
        width={170}
        class="px-2.5 py-1.5 gap-2 items-center rounded-lg bg-surface border border-border"
      >
        {state => (
          <>
            <Rect
              width={16}
              height={16}
              style={{ fill: rawColor(state.hex as `#${string}`), radius: 4 }}
              accessibility={false}
            />
            <Text text={state.hex} accessibility={false} class="text-xs font-mono text-text" />
          </>
        )}
      </Primitive.ColorPicker.Trigger>

      <Primitive.ColorPicker.Content
        as={Col}
        width={176}
        class="p-2.5 gap-2 rounded-lg bg-surface border border-border shadow-lg"
      >
        <Text text="Theme Swatches" accessibility={false} class="text-xs font-medium text-muted-text" />
        <Row gap={6} wrap>
          {SWATCHES.map(color => (
            <Primitive.ColorPicker.Swatch
              as={Rect}
              color={color}
              closeOnSelect
              width={22}
              height={22}
              style={{ fill: rawColor(color) }}
              class="rounded-md"
            >
              {s => (
                <Rect
                  width="100%"
                  height="100%"
                  accessibility={false}
                  class={cn("rounded-md", s.selected ? "border-2 border-text" : "border border-border")}
                />
              )}
            </Primitive.ColorPicker.Swatch>
          ))}
        </Row>
      </Primitive.ColorPicker.Content>
    </Primitive.ColorPicker>
  )
}
