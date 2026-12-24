import { Row, Text, createSignal } from "@sunglint/ui"
import { Primitive, type NumberInputHandle } from "@sunglint/components"

export default function PrimitiveNumberInputDemo() {
  const [val, setVal] = createSignal<number | undefined>(25)
  let handle: NumberInputHandle | undefined

  return (
    <Row class="p-1.5 gap-1.5 items-center rounded-lg bg-control border border-control-border">
      <Primitive.Button
        as={Row}
        ariaLabel="Decrease value"
        preserveFocus
        onPress={() => handle?.decrement()}
        class="px-2 py-1 rounded-md bg-panel hover:bg-s2"
      >
        <Text text="−" accessibility={false} class="text-xs font-mono text-text" />
      </Primitive.Button>

      <Primitive.NumberInput
        ref={h => { handle = h }}
        ariaLabel="Opacity percent"
        value={val()}
        onChange={setVal}
        min={0}
        max={100}
        step={5}
        width={64}
        height={24}
        class="text-sm font-mono text-text"
      />

      <Primitive.Button
        as={Row}
        ariaLabel="Increase value"
        preserveFocus
        onPress={() => handle?.increment()}
        class="px-2 py-1 rounded-md bg-panel hover:bg-s2"
      >
        <Text text="+" accessibility={false} class="text-xs font-mono text-text" />
      </Primitive.Button>
    </Row>
  )
}
