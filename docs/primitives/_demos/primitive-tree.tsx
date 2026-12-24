import { Show, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveTreeDemo() {
  const [expanded, setExpanded] = createSignal<readonly string[]>(["src"])
  const [selected, setSelected] = createSignal<readonly string[]>(["app.tsx"])

  return (
    <Primitive.Tree
      ariaLabel="Workspace Files"
      expandedIds={expanded()}
      onExpandedChange={setExpanded}
      selectedIds={selected()}
      onSelectedChange={setSelected}
      class="p-2 gap-0.5 rounded-lg bg-surface border border-border"
    >
      <Primitive.Tree.Item
        id="src"
        ariaLabel="src"
        hasChildren
        expandOnClick
        level={1}
        class="px-2 py-1 rounded-md"
      >
        {s => (
          <Text
            text={`${s.expanded ? "▼" : "▶"} src/`}
            accessibility={false}
            class={cn("text-xs font-mono", s.selected ? "font-semibold text-accent" : "text-text")}
          />
        )}
      </Primitive.Tree.Item>

      <Show when={expanded().includes("src")}>
        <Primitive.Tree.Item id="app.tsx" parentId="src" ariaLabel="app.tsx" level={2} class="pl-6 pr-2 py-1 rounded-md">
          {s => (
            <Text
              text="app.tsx"
              accessibility={false}
              class={cn("text-xs font-mono", s.selected ? "font-semibold text-accent" : "text-text")}
            />
          )}
        </Primitive.Tree.Item>
      </Show>

      <Primitive.Tree.Item id="README.md" ariaLabel="README.md" level={1} class="px-2 py-1 rounded-md">
        {s => (
          <Text
            text="README.md"
            accessibility={false}
            class={cn("text-xs font-mono", s.selected ? "font-semibold text-accent" : "text-text")}
          />
        )}
      </Primitive.Tree.Item>
    </Primitive.Tree>
  )
}
