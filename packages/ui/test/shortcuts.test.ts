import { expect, test } from "bun:test"
import { Overlay, Rect, signal, type KeyInputEvent, type Shortcut } from "../src"
import { SceneFocus, FineTree, dispatchShortcuts, layoutChildren } from "../src/host"

function key(key: string, modifiers: Partial<KeyInputEvent> = {}): KeyInputEvent {
  return Object.assign(new Event("keydown", { cancelable: true }), {
    key, repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers,
  })
}

for (const primary of ["meta", "ctrl"] as const) {
  test(`shortcuts match exact modifiers with ${primary} as primary`, async () => {
    const modifier = primary === "meta" ? { metaKey: true } : { ctrlKey: true }
    const other = primary === "meta" ? { ctrlKey: true } : { metaKey: true }
    const calls: string[] = []
    const errors: unknown[] = []
    const enabled = signal(false)
    const failure = new Error("Shortcut failed")
    const source = signal<readonly Shortcut[]>([
      { key: "k", primary: true, when: () => enabled.get(), onTrigger: () => { calls.push("k") } },
      { key: "ArrowDown", primary: true, repeat: true, onTrigger: () => { calls.push("down") } },
      { key: "F2", alt: true, async onTrigger() { throw failure } },
    ])
    const press = (event: KeyInputEvent) => dispatchShortcuts(source,
      { event, inTextInput: false, inModal: false }, primary, error => errors.push(error))

    expect(press(key("k", modifier))).toBe(false)
    enabled.set(true)
    expect(press(key("K", other))).toBe(false)
    expect(press(key("K", { ...modifier, ...other }))).toBe(false)
    expect(press(key("K", { ...modifier, shiftKey: true }))).toBe(false)
    const repeating = key("K", { ...modifier, repeat: true })
    expect(press(repeating)).toBe(true)
    expect(repeating.defaultPrevented).toBe(true)
    expect(calls).toEqual([])
    expect(press(key("K", modifier))).toBe(true)
    expect(press(key("ArrowDown", { ...modifier, repeat: true }))).toBe(true)
    expect(calls).toEqual(["k", "down"])
    expect(press(key("F2", { altKey: true }))).toBe(true)
    await Promise.resolve()
    expect(errors).toEqual([failure])
  })
}

test("scene shortcuts yield to focused controls and IME and run before Tab traversal", () => {
  const noop = () => {}
  const tree = new FineTree(noop, noop)
  tree.mount(() => [Rect({}), Rect({}), Overlay({ open: signal(true), modal: true, placement: { kind: "center" } })])
  const nodes = layoutChildren(tree.root)
  const calls: string[] = []
  let composing = false
  let surfaceFocused = true
  let overlayHandles = false
  let textHandles = false
  const shortcuts: readonly Shortcut[] = [
    { key: "k", ctrl: true, onTrigger: () => { calls.push("k") } },
    { key: "j", ctrl: true, allowInTextInput: true, onTrigger: () => { calls.push("j") } },
    { key: "é", allowInTextInput: true, onTrigger: () => { calls.push("é") } },
    { key: "F2", allowInModal: true, onTrigger: () => { calls.push("F2") } },
    { key: "Tab", ctrl: true, allowInTextInput: true, onTrigger: () => { calls.push("tab") } },
  ]
  const focus = new SceneFocus({ isFocused: () => surfaceFocused, focus: noop, blur: noop }, {
    focusOrder: () => nodes, focusAllowed: () => true, overlayBlur: noop, contextMenuFor: () => false,
    overlayKeyDown: event => { if (overlayHandles) event.preventDefault() },
  }, scope => { dispatchShortcuts(shortcuts, scope, "ctrl", error => { throw error }) })
  const editor = focus.register(nodes[0], {
    textInput: true, setFocused: noop, isComposing: () => composing,
    onKeyDown: event => { if (textHandles) event.preventDefault() },
  })
  const button = focus.register(nodes[1], { setFocused: noop })
  const ctrl = { ctrlKey: true }
  try {
    editor.focus()
    focus.keyDown(key("k", ctrl))
    focus.keyDown(key("é"))
    composing = true
    focus.keyDown(key("j", ctrl))
    composing = false
    focus.keyDown(key("j", { ...ctrl, isComposing: true }))
    textHandles = true
    focus.keyDown(key("j", ctrl))
    textHandles = false
    expect(calls).toEqual([])
    focus.keyDown(key("j", ctrl))
    focus.keyDown(key("Tab", ctrl))
    expect(focus.focusedNode()).toBe(nodes[0])
    focus.keyDown(key("Tab"))
    expect(focus.focusedNode()).toBe(nodes[1])
    focus.keyDown(key("k", ctrl))
    expect(calls).toEqual(["j", "tab", "k"])

    focus.reconcile([...tree.overlays])
    button.focus()
    focus.keyDown(key("k", ctrl))
    overlayHandles = true
    focus.keyDown(key("F2"))
    overlayHandles = false
    focus.keyDown(key("F2"))
    surfaceFocused = false
    focus.keyDown(key("F2"))
    expect(calls).toEqual(["j", "tab", "k", "F2"])
  } finally {
    editor.dispose()
    button.dispose()
    focus.dispose()
    tree.dispose()
  }
})
