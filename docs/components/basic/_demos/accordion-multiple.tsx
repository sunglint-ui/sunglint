import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger, Button } from "@sunglint/components"

const ALL_KEYS = ["webgpu", "metal", "wasm"] as const

export default function AccordionMultipleDemo() {
  const [open, setOpen] = createSignal<readonly string[]>(["webgpu", "metal"])

  return (
    <Col minHeight={340} class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-2">
        <Button size="sm" variant="outline" onPress={() => setOpen([...ALL_KEYS])}>Expand All</Button>
        <Button size="sm" variant="ghost" onPress={() => setOpen([])}>Collapse All</Button>
      </Row>

      <Accordion type="multiple" variant="bordered" value={open()} onChange={setOpen}>
        <AccordionItem value="webgpu">
          <AccordionTrigger>WebGPU Backend</AccordionTrigger>
          <AccordionContent>
            <Text
              text="Hardware-accelerated instanced quads, SDF borders, and custom vector paths in modern browsers."
              class="text-sm text-muted-text"
            />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="metal">
          <AccordionTrigger>Native Metal Host</AccordionTrigger>
          <AccordionContent>
            <Text
              text="Direct macOS rendering with native window integration, 120 Hz ProMotion pacing, and system IME."
              class="text-sm text-muted-text"
            />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="wasm">
          <AccordionTrigger>Headless Test Scene</AccordionTrigger>
          <AccordionContent>
            <Text
              text="Deterministic layout, focus, and virtual clock execution for sub-millisecond component testing."
              class="text-sm text-muted-text"
            />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </Col>
  )
}
