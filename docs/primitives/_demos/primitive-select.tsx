import { Col, Row, Show, Text, createSignal } from "@sunglint/ui"
import { Icon, Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"
import { Check, ChevronDown, ChevronUp } from "lucide"

export default function PrimitiveSelectDemo() {
  const [model, setModel] = createSignal("flash")

  return (
    <Primitive.Select value={model()} onChange={setModel} ariaLabel="Model">
      <Primitive.Select.Trigger
        as={Row}
        width={190}
        class="px-3 py-1.5 justify-between items-center rounded-lg bg-surface border border-border"
      >
        {state => (
          <>
            <Primitive.Select.Value class="text-xs font-medium text-text" />
            <Icon icon={state.open ? ChevronUp : ChevronDown} size="xs" color="mutedText" />
          </>
        )}
      </Primitive.Select.Trigger>

      <Primitive.Select.Content
        as={Col}
        width={190}
        class="p-1 gap-0.5 rounded-lg bg-surface border border-border shadow-lg"
      >
        {[
          { value: "flash", label: "Gemini Flash" },
          { value: "pro", label: "Gemini Pro" },
          { value: "ultra", label: "Gemini Ultra (Soon)", disabled: true },
        ].map(opt => (
          <Primitive.Select.Item
            as={Row}
            value={opt.value}
            label={opt.label}
            disabled={opt.disabled}
            class="px-2.5 py-1.5 rounded-md justify-between items-center"
          >
            {s => (
              <>
                <Text
                  text={opt.label}
                  accessibility={false}
                  class={cn(
                    "text-xs",
                    s.disabled ? "text-disabled-text" : s.highlighted ? "font-medium text-accent" : "text-text",
                  )}
                />
                <Show when={s.selected}>
                  <Icon icon={Check} size="xs" color="accent" />
                </Show>
              </>
            )}
          </Primitive.Select.Item>
        ))}
      </Primitive.Select.Content>
    </Primitive.Select>
  )
}
