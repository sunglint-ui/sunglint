import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function PrimitiveDisclosureAccordionDemo() {
  const [section, setSection] = createSignal<string | undefined>("gpu")

  return (
    <Col gap={10}>
      <Primitive.Disclosure as={Col} gap={4}>
        <Primitive.Disclosure.Trigger
          as={Row}
          ariaLabel="Advanced Diagnostics"
          class="px-3 py-1.5 rounded-md bg-panel border border-border"
        >
          {s => (
            <Text
              text={`${s.open ? "▼" : "▶"} Advanced Diagnostics (Disclosure)`}
              accessibility={false}
              class="text-xs font-medium text-text"
            />
          )}
        </Primitive.Disclosure.Trigger>
        <Primitive.Disclosure.Content class="px-3 py-2 rounded-md bg-surface border border-border">
          <Text text="Zero-layout frame telemetry enabled." class="text-xs text-muted-text" />
        </Primitive.Disclosure.Content>
      </Primitive.Disclosure>

      <Primitive.Accordion as={Col} gap={4} value={section()} onChange={setSection}>
        {[
          { value: "gpu", title: "GPU Pipeline", body: "Metal / WebGPU / WebGL 2 / D3D12" },
          { value: "a11y", title: "Accessibility", body: "role='button' + expanded + expand/collapse" },
        ].map(item => (
          <Primitive.Accordion.Item as={Col} value={item.value} class="rounded-md border border-border bg-surface">
            <Primitive.Accordion.Trigger as={Row} ariaLabel={item.title} class="px-3 py-1.5">
              {s => (
                <Text
                  text={`${s.open ? "−" : "+"} ${item.title}`}
                  accessibility={false}
                  class="text-xs font-medium text-text"
                />
              )}
            </Primitive.Accordion.Trigger>
            <Primitive.Accordion.Content class="px-3 pb-2">
              <Text text={item.body} class="text-xs text-muted-text" />
            </Primitive.Accordion.Content>
          </Primitive.Accordion.Item>
        ))}
      </Primitive.Accordion>
    </Col>
  )
}
