import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, CommandDialog, Kbd, type CommandItem } from "@sunglint/components"

const COMMANDS: readonly CommandItem[] = [
  { id: "new-file", label: "New File", description: "Create an untitled TSX view", group: "File", shortcut: ["⌘", "N"] },
  { id: "open-file", label: "Quick Open File…", group: "File", shortcut: ["⌘", "P"], keywords: ["search", "find"] },
  { id: "save-all", label: "Save All Files", group: "File", shortcut: ["⌥", "⌘", "S"] },
  { id: "toggle-theme", label: "Toggle Color Theme", description: "Switch between Light and Dark mode", group: "Preferences", shortcut: ["⌘", "T"], keywords: ["dark", "light"] },
  { id: "shortcuts", label: "Keyboard Shortcuts", group: "Preferences", shortcut: ["⌘", "K"] },
  { id: "reload-shaders", label: "Recompile GPU Shaders", description: "Flush WebGPU pipeline cache", group: "Developer", keywords: ["wgsl", "pipeline"] },
  { id: "profiler", label: "Frame Time Profiler", group: "Developer", disabled: true },
]

export default function CommandDialogDemo() {
  const [open, setOpen] = createSignal(false)
  const [lastRun, setLastRun] = createSignal("Click Open Palette to launch")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-4">
        <Row class="items-center gap-2">
          <Button size="sm" variant="outline" onPress={() => setOpen(true)}>Open Command Palette</Button>
          <Kbd size="sm" keys={["⌘", "K"]} />
        </Row>
        <Text text={`Last run: ${lastRun()}`} class="text-xs text-muted-text" />
      </Row>

      <CommandDialog
        open={open()}
        onOpenChange={setOpen}
        items={COMMANDS}
        onSelect={item => setLastRun(item.label)}
      />
    </Col>
  )
}
