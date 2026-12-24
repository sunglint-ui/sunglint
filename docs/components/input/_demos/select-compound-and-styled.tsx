import { Col, For, Row, Text, createSignal } from "@sunglint/ui"
import {
  Select, SelectGroup, SelectItem, SelectLabel, SelectOverlay, SelectSeparator, SelectTrigger, SelectValue,
} from "@sunglint/components"

const SURFACE_TYPES = [
  { value: "solid", label: "Solid Surface", description: "Zero offscreen backdrop cost." },
  { value: "glass", label: "Liquid Glass", description: "Snell refraction and vibrancy." },
  { value: "shader", label: "WGSL Shader", description: "Custom fragment fill." },
] as const

export default function SelectCompoundDemo() {
  const [selected, setSelected] = createSignal<string | undefined>(undefined)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Select value={selected()} onChange={setSelected} width={260} ariaLabel="Surface Type">
        <SelectTrigger class="rounded-full">
          <SelectValue placeholder="Which Type you like?" />
        </SelectTrigger>
        <SelectOverlay class="bg-surface/85 border border-border/70 rounded-2xl">
          <SelectGroup>
            <SelectLabel>Materials</SelectLabel>
            <For each={SURFACE_TYPES} itemKey={item => item.value}>
              {item => (
                <SelectItem value={item.value} ariaLabel={item.label}>
                  <Col grow={1} class="gap-0.5">
                    <Text text={item.label} accessibility={false} class="text-sm text-text" />
                    <Text text={item.description} accessibility={false} class="text-xs leading-snug text-muted-text" />
                  </Col>
                </SelectItem>
              )}
            </For>
          </SelectGroup>
          <SelectSeparator />
          <SelectItem value="custom">Custom Preset</SelectItem>
        </SelectOverlay>
      </Select>
      <Row class="items-center gap-1.5">
        <Text text="Selected:" class="text-xs text-muted-text" />
        <Text text={selected() ?? "none"} class="text-xs font-mono text-text" />
      </Row>
    </Col>
  )
}
