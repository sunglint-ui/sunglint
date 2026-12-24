import { Col, Spacer, Text, createSignal } from "@sunglint/ui"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@sunglint/components"

export default function AccordionDisabledDemo() {
  const [open, setOpen] = createSignal<string | undefined>("general")

  return (
    <Col minHeight={240} class="p-4 rounded-xl bg-surface border border-border">
      <Accordion variant="bordered" value={open()} onChange={setOpen}>
        <AccordionItem value="general">
          <AccordionTrigger>General Preferences</AccordionTrigger>
          <AccordionContent>
            <Text text="Configure workspace language, startup view, and telemetry opt-in." class="text-sm text-muted-text" />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="audit" disabled>
          <AccordionTrigger ariaLabel="Audit Log Export">
            Audit Log Export
            <Spacer />
            <Text text="Admin only" accessibility={false} class="text-xs text-disabled-text" />
          </AccordionTrigger>
          <AccordionContent>
            <Text text="Restricted to organization administrators." class="text-sm text-muted-text" />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="notifications">
          <AccordionTrigger>Notifications</AccordionTrigger>
          <AccordionContent>
            <Text text="Choose desktop alerts and weekly digest delivery times." class="text-sm text-muted-text" />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </Col>
  )
}
