import {
  Col, Row, Text, createSignal,
  type KeyInputEvent, type Shortcut, type ShortcutContext,
} from "@sunglint/ui"
import { Input, Label, Switch } from "@sunglint/components"

function matchShortcut(shortcut: Shortcut, ctx: ShortcutContext, primaryMod: "meta" | "ctrl"): boolean {
  const { event, inTextInput, inModal } = ctx
  if (event.defaultPrevented || shortcut.key.toLowerCase() !== event.key.toLowerCase()) return false
  const needCtrl = (shortcut.primary && primaryMod === "ctrl") || Boolean(shortcut.ctrl)
  const needMeta = (shortcut.primary && primaryMod === "meta") || Boolean(shortcut.meta)
  if (needCtrl !== event.ctrlKey || needMeta !== event.metaKey) return false
  if (Boolean(shortcut.alt) !== event.altKey || Boolean(shortcut.shift) !== event.shiftKey) return false
  if (inTextInput && !shortcut.allowInTextInput) return false
  if (inModal && !shortcut.allowInModal) return false
  return shortcut.when?.(ctx) !== false
}

export default function ShortcutsDemo() {
  const [text, setText] = createSignal("")
  const [allowInInput, setAllowInInput] = createSignal(true)
  const [lastTrigger, setLastTrigger] = createSignal("Focus box or input and press ⌘/Ctrl+K or ⌘/Ctrl+Shift+L")

  const shortcuts: readonly Shortcut[] = [
    {
      key: "k",
      primary: true,
      get allowInTextInput() { return allowInInput() },
      onTrigger: ({ inTextInput }) => { setLastTrigger(`Triggered Primary+K (inTextInput=${inTextInput})`) },
    },
    {
      key: "l",
      primary: true,
      shift: true,
      allowInTextInput: false,
      onTrigger: () => { setLastTrigger("Triggered Primary+Shift+L (blocked inside text input)") },
    },
  ]

  const dispatchKey = (event: KeyInputEvent, inTextInput: boolean) => {
    const ctx: ShortcutContext = { event, inTextInput, inModal: false }
    const primaryMod = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "meta" : "ctrl"
    for (const s of shortcuts) {
      if (matchShortcut(s, ctx, primaryMod)) {
        event.preventDefault()
        void s.onTrigger(ctx)
        return
      }
    }
  }

  return (
    <Col
      onKeyDown={e => dispatchKey(e, false)}
      accessibility={{ role: "button", label: "Shortcut scope container" }}
      class="p-4 gap-3 rounded-xl bg-surface border border-border focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      <Row class="items-center justify-between gap-2 flex-wrap">
        <Text class="text-xs font-semibold text-text">App Shortcut Table Simulation</Text>
        <Label text="allowInTextInput (K)" class="gap-2">
          <Switch checked={allowInInput()} onChange={setAllowInInput} />
          <Text text="allowInTextInput (K)" accessibility={false} class="text-xs font-medium text-text" />
        </Label>
      </Row>

      <Input
        placeholder="Type here and test ⌘/Ctrl+K vs ⌘/Ctrl+Shift+L…"
        value={text()}
        onChange={setText}
        onKeyDown={e => dispatchKey(e, true)}
      />

      <Row class="px-3 py-1.5 rounded-lg bg-panel border border-border">
        <Text class="text-xs font-mono text-accent">{lastTrigger()}</Text>
      </Row>
    </Col>
  )
}
