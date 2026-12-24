import { Col, Text, createSignal } from "@sunglint/ui"
import { Command, type CommandItem } from "@sunglint/components"

const QUICK_ACTIONS: readonly CommandItem[] = [
  { id: "calendar", label: "Schedule Meeting", group: "Suggestions", shortcut: ["G", "C"] },
  { id: "emoji", label: "Insert Icon", group: "Suggestions", keywords: ["symbol", "vector"] },
  { id: "billing", label: "Manage Billing", group: "Settings", shortcut: ["⌘", "B"] },
  { id: "profile", label: "Edit Profile", group: "Settings" },
  { id: "tokens", label: "API Access Tokens", group: "Settings", keywords: ["key", "secret"] },
]

export default function CommandInlineDemo() {
  const [picked, setPicked] = createSignal("Type to filter or use ↑↓ + Enter")

  return (
    <Col class="gap-2.5" maxWidth={460}>
      <Command
        items={QUICK_ACTIONS}
        autoFocus={false}
        maxHeight={220}
        onSelect={item => setPicked(`Executed: ${item.label}`)}
      />
      <Text text={picked()} class="text-xs text-muted-text" />
    </Col>
  )
}
