import { Row, Text, type ClassValue } from "@sunglint/ui"
import { cn } from "@sunglint/tailwind"

export function Chip(props: { label: string; active?: boolean; class?: ClassValue }) {
  return (
    <Row
      class={cn(
        "h-7 px-3 rounded-full items-center bg-s1 border border-border",
        props.active && "bg-accent border-accent",
        props.class,
      )}
    >
      <Text
        text={props.label}
        class={cn("text-xs font-medium text-text", props.active && "text-on-accent", props.class)}
      />
    </Row>
  )
}
