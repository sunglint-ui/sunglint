import { Col, For, Row, Text, createSignal } from "@sunglint/ui"
import { Icon, Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide"

export default function PrimitiveDatePickerDemo() {
  const [date, setDate] = createSignal<string | undefined>("2026-06-15")

  return (
    <Primitive.DatePicker value={date()} onChange={setDate} ariaLabel="Ship date">
      <Primitive.DatePicker.Trigger
        as={Row}
        width={210}
        class="px-3 py-1.5 justify-between items-center rounded-lg bg-surface border border-border"
      >
        {state => (
          <>
            <Text
              text={state.displayValue || "Select a date"}
              accessibility={false}
              class={cn("text-xs font-mono", state.displayValue ? "text-text" : "text-muted-text")}
            />
            <Icon icon={state.open ? ChevronUp : ChevronDown} size="xs" color="mutedText" />
          </>
        )}
      </Primitive.DatePicker.Trigger>

      <Primitive.DatePicker.Content
        as={Col}
        width={236}
        class="p-2.5 gap-2 rounded-lg bg-surface border border-border shadow-lg"
      >
        {state => (
          <>
            <Row class="justify-between items-center">
              <Primitive.Button as={Row} ariaLabel="Previous month" onPress={state.prevMonth} class="size-6 items-center justify-center rounded hover:bg-s2">
                <Icon icon={ChevronLeft} size="xs" color="text" />
              </Primitive.Button>
              <Text
                text={`${state.viewYear}-${String(state.viewMonth).padStart(2, "0")}`}
                accessibility={false}
                class="text-xs font-medium text-text"
              />
              <Primitive.Button as={Row} ariaLabel="Next month" onPress={state.nextMonth} class="size-6 items-center justify-center rounded hover:bg-s2">
                <Icon icon={ChevronRight} size="xs" color="text" />
              </Primitive.Button>
            </Row>

            <Row wrap gap={2}>
              <For each={state.cells}>
                {cell => (
                  <Primitive.DatePicker.Cell
                    as={Row}
                    cell={cell}
                    width={28}
                    height={26}
                    class={cn(
                      "justify-center items-center rounded-md",
                      cell.selected ? "bg-accent" : "hover:bg-s2",
                    )}
                  >
                    <Text
                      text={String(cell.day)}
                      accessibility={false}
                      class={cn(
                        "text-xs",
                        cell.selected
                          ? "font-medium text-on-accent"
                          : cell.inMonth
                            ? "text-text"
                            : "text-disabled-text",
                      )}
                    />
                  </Primitive.DatePicker.Cell>
                )}
              </For>
            </Row>
          </>
        )}
      </Primitive.DatePicker.Content>
    </Primitive.DatePicker>
  )
}
