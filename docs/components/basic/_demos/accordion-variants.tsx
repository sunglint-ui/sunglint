import { Col, Spacer, Text, createSignal } from "@sunglint/ui"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@sunglint/components"

export default function AccordionVariantsDemo() {
  const [open, setOpen] = createSignal<string | undefined>("starter")

  return (
    <Col minHeight={290} class="p-4 gap-3 rounded-xl bg-panel border border-border">
      <Text text="Separated cards with collapsible={false} (always keeps one section open):" class="text-xs text-muted-text" />
      <Accordion variant="separated" collapsible={false} value={open()} onChange={setOpen}>
        <AccordionItem value="starter">
          <AccordionTrigger ariaLabel="Starter Plan">
            Starter Plan
            <Spacer />
            <Text text="Free" accessibility={false} class="text-xs text-muted-text" />
          </AccordionTrigger>
          <AccordionContent>
            <Text text="Unlimited local builds, community support, and full MIT-licensed components." class="text-sm text-muted-text" />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="team">
          <AccordionTrigger ariaLabel="Team Plan">
            Team Plan
            <Spacer />
            <Text text="$24 / seat" accessibility={false} class="text-xs text-muted-text" />
          </AccordionTrigger>
          <AccordionContent>
            <Text text="Shared design tokens, desktop signing pipelines, and priority issue triage." class="text-sm text-muted-text" />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="enterprise">
          <AccordionTrigger ariaLabel="Enterprise">
            Enterprise
            <Spacer />
            <Text text="Custom" accessibility={false} class="text-xs text-muted-text" />
          </AccordionTrigger>
          <AccordionContent>
            <Text text="Dedicated rendering support, custom native host bindings, and SLA guarantees." class="text-sm text-muted-text" />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </Col>
  )
}
