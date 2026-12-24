import { Col, Text, createSignal } from "@sunglint/ui"
import { Breadcrumb, BreadcrumbItem, BreadcrumbSeparator } from "@sunglint/components"

export default function BreadcrumbComposableDemo() {
  const [lastClick, setLastClick] = createSignal("Click any segment")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Breadcrumb
        separator="slash"
        size="sm"
        items={[
          { label: "sunglint", onPress: () => setLastClick("sunglint") },
          { label: "packages", onPress: () => setLastClick("packages") },
          { label: "components", onPress: () => setLastClick("components") },
          { label: "breadcrumb.tsx" },
        ]}
      />

      <Breadcrumb>
        <BreadcrumbItem onPress={() => setLastClick("Organization")}>Organization</BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem disabled>Billing (Restricted)</BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem current>Invoices</BreadcrumbItem>
      </Breadcrumb>

      <Text text={`Last clicked: ${lastClick()}`} class="text-xs text-muted-text" />
    </Col>
  )
}
