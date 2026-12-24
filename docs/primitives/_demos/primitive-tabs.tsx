import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveTabsDemo() {
  const [tab, setTab] = createSignal<"code" | "preview" | "console">("code")

  return (
    <Primitive.Tabs as={Col} gap={8} value={tab()} onChange={setTab}>
      <Primitive.Tabs.List as={Row} gap={4} class="p-1 rounded-lg bg-panel border border-border">
        {(["code", "preview", "console"] as const).map(id => (
          <Primitive.Tabs.Tab
            as={Row}
            value={id}
            ariaLabel={id}
            class={cn(
              "px-3 py-1 rounded-md",
              tab() === id ? "bg-accent" : "bg-transparent",
            )}
          >
            {s => (
              <Text
                text={id}
                accessibility={false}
                class={s.selected ? "text-xs font-medium text-on-accent" : "text-xs text-muted-text"}
              />
            )}
          </Primitive.Tabs.Tab>
        ))}
      </Primitive.Tabs.List>

      <Primitive.Tabs.Panel value="code" class="p-3 rounded-lg bg-surface border border-border">
        <Text text="Source code editor panel" class="text-xs font-mono text-text" />
      </Primitive.Tabs.Panel>
      <Primitive.Tabs.Panel value="preview" class="p-3 rounded-lg bg-surface border border-border">
        <Text text="Live GPU preview panel" class="text-xs font-mono text-text" />
      </Primitive.Tabs.Panel>
      <Primitive.Tabs.Panel value="console" class="p-3 rounded-lg bg-surface border border-border">
        <Text text="Output console panel" class="text-xs font-mono text-text" />
      </Primitive.Tabs.Panel>
    </Primitive.Tabs>
  )
}
