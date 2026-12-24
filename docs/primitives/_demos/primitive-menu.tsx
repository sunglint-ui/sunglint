import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveMenuDemo() {
  const [lastAction, setLastAction] = createSignal("none")
  const [wrap, setWrap] = createSignal(true)

  return (
    <Col gap={8}>
      <Primitive.Menu>
        <Primitive.Menu.Trigger
          as={Row}
          ariaLabel="Editor Menu"
          class="px-3 py-1.5 rounded-md bg-panel border border-border"
        >
          {s => (
            <Text
              text={s.open ? "Editor Menu ▲" : "Editor Menu ▼"}
              accessibility={false}
              class="text-xs font-medium text-text"
            />
          )}
        </Primitive.Menu.Trigger>

        <Primitive.Menu.Content
          as={Col}
          width={180}
          class="p-1 gap-0.5 rounded-lg bg-surface border border-border shadow-lg"
        >
          <Primitive.Menu.Item
            as={Row}
            label="Format Document"
            onSelect={() => setLastAction("format")}
            class="px-2.5 py-1.5 rounded-md"
          >
            {s => (
              <Text
                text="Format Document"
                accessibility={false}
                class={cn("text-xs", s.highlighted ? "font-medium text-accent" : "text-text")}
              />
            )}
          </Primitive.Menu.Item>
          <Primitive.Menu.CheckboxItem
            as={Row}
            label="Word Wrap"
            checked={wrap()}
            onChange={setWrap}
            class="px-2.5 py-1.5 rounded-md"
          >
            {s => (
              <Text
                text={s.checked ? "✓ Word Wrap" : "  Word Wrap"}
                accessibility={false}
                class={cn("text-xs", s.highlighted ? "font-medium text-accent" : "text-text")}
              />
            )}
          </Primitive.Menu.CheckboxItem>
        </Primitive.Menu.Content>
      </Primitive.Menu>

      <Text text={`Last: ${lastAction()} · Wrap: ${wrap() ? "on" : "off"}`} class="text-xs font-mono text-muted-text" />
    </Col>
  )
}
