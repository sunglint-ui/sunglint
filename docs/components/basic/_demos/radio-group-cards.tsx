import { Col, Text, createSignal } from "@sunglint/ui"
import { Radio, RadioGroup } from "@sunglint/components"

const PLANS = [
  {
    value: "starter",
    title: "Starter",
    description: "Core GPU scene runtime and static web builds.",
  },
  {
    value: "pro",
    title: "Pro",
    description: "Single-binary Bun AOT desktop packaging for macOS and Windows.",
  },
  {
    value: "enterprise",
    title: "Enterprise",
    description: "Signed auto-updates, custom shaders, and priority support.",
  },
] as const

export default function RadioCards() {
  const [plan, setPlan] = createSignal("pro")

  return (
    <RadioGroup value={plan()} onChange={setPlan} gap={10}>
      {PLANS.map(item => (
        <Radio
          value={item.value}
          ariaLabel={item.title}
          class="group items-start gap-3 p-3.5 rounded-xl border transition-colors duration-150 cursor-pointer"
          classList={{
            "bg-accent/8 border-accent": plan() === item.value,
            "bg-surface border-border hover:bg-s2": plan() !== item.value,
          }}
        >
          <Col class="gap-0.5 flex-1">
            <Text text={item.title} class="text-sm font-medium text-text" />
            <Text text={item.description} class="text-xs text-muted-text" />
          </Col>
        </Radio>
      ))}
    </RadioGroup>
  )
}
