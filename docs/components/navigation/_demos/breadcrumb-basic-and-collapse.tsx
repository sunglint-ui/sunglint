import { Col, Text, createSignal } from "@sunglint/ui"
import { Breadcrumb } from "@sunglint/components"

const FULL_PATH = ["Workspace", "Packages", "Components", "Navigation", "Breadcrumb"] as const

export default function BreadcrumbBasicDemo() {
  const [depth, setDepth] = createSignal<number>(FULL_PATH.length)

  const items = () =>
    FULL_PATH.slice(0, depth()).map((label, idx) => ({
      label,
      onPress: idx < depth() - 1 ? () => setDepth(idx + 1) : undefined,
    }))

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text="Click the ellipsis (…) to expand hidden segments, or click any parent link:" class="text-xs text-muted-text" />
      <Breadcrumb items={items()} maxItems={3} />
      <Text text={`Active segment: ${FULL_PATH[depth() - 1]}`} class="text-xs font-mono text-muted-text" />
    </Col>
  )
}
