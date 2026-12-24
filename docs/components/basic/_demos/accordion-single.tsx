import { Col, Text, createSignal } from "@sunglint/ui"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@sunglint/components"

export default function AccordionSingleDemo() {
  const [open, setOpen] = createSignal<string | undefined>("architecture")

  return (
    <Col minHeight={270} class="p-4 rounded-xl bg-surface border border-border">
      <Accordion value={open()} onChange={setOpen}>
        <AccordionItem value="architecture">
          <AccordionTrigger>How does Setup-once TSX work?</AccordionTrigger>
          <AccordionContent>
            <Text
              text="Components execute once to construct a retained GPU view tree. Reactive props subscribe directly to signals without virtual DOM diffing."
              class="text-sm text-muted-text"
            />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="styling">
          <AccordionTrigger>Can I use Tailwind CSS utilities?</AccordionTrigger>
          <AccordionContent>
            <Text
              text="Yes. Tailwind utility classes compile directly into typed GPU BoxStyle and TextStyle props with zero runtime CSS parsing."
              class="text-sm text-muted-text"
            />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="accessibility">
          <AccordionTrigger>Is keyboard and screen reader access built in?</AccordionTrigger>
          <AccordionContent>
            <Text
              text="Every interactive primitive emits semantic accessibility nodes and supports ArrowUp, ArrowDown, Home, End, Enter, and Space navigation."
              class="text-sm text-muted-text"
            />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </Col>
  )
}
