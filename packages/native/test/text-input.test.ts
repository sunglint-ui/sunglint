import { expect, test } from "bun:test"
import { Rect, createSignal, type TextInputPreedit, type ViewHost } from "@sunglint/ui"
import { FineTree, SceneFocus, layoutChildren, type EditorTextServices } from "@sunglint/ui/host"
import { createInput } from "../../components/src/input-model"
import type { WindowTextSnapshot } from "../src/gpu/addon"
import { NativeTextInput } from "../src/text/native-text-input"

function editorHarness() {
  const noop = () => {}
  const tree = new FineTree(noop, noop)
  const size = { width: 260, height: 50 }
  tree.mount(() => [Rect(size), Rect(size), Rect(size)])
  const nodes = layoutChildren(tree.root)
  const focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop }, {
    focusOrder: () => nodes, focusAllowed: () => true, overlayBlur: noop, overlayKeyDown: noop, contextMenuFor: () => false,
  })
  const snapshots: (WindowTextSnapshot | null)[] = []
  const copied: string[] = []
  let clipboardAvailable = true
  const editor = new NativeTextInput({
    setWindowTextInput: snapshot => snapshots.push(snapshot),
    writeWindowClipboard(text) {
      if (!clipboardAvailable) return false
      copied.push(text)
      return true
    },
  }, focus, error => { throw error })
  const family = "👨‍👩‍👧‍👦"
  const initial = `A${family}B`
  const [firstValue, setFirstValue] = createSignal(initial)
  const [secondValue, setSecondValue] = createSignal("")
  const changes: string[] = []
  const first = createInput({ label: "Name", value: firstValue, onChange: text => { changes.push(text); setFirstValue(text) } })
  const second = createInput({ label: "Notes", value: secondValue, onChange: setSecondValue, multiline: true })
  const text: EditorTextServices = {
    measureText: (_, value) => value.length * 7,
    wrapEditorText: value => [{ end: value.length, hyphen: false }],
  }
  const viewHost = (index: number): ViewHost => {
    const node = nodes[index]
    const bounds = () => ({ ...size, x: 12, y: 30 + index * 50 })
    return {
      text, clientBounds: bounds, isFocused: () => true,
      registerFocus: target => focus.register(node, target), textInput: editor.forView(node, bounds),
    }
  }
  const connections = [first, second].map((model, index) => {
    const connection = model.connect(viewHost(index))
    model.paintState(size, 0)
    return connection
  })
  const current = () => {
    const snapshot = snapshots.at(-1)
    if (!snapshot) throw new Error("Expected an active text snapshot")
    return snapshot
  }
  function dispose() {
    editor.dispose()
    for (const connection of connections) connection.dispose()
    focus.dispose()
    tree.dispose()
  }
  return { editor, focus, first, second, initial, family, firstValue, secondValue, snapshots, copied, changes, current, dispose, viewHost,
    disableClipboard: () => { clipboardAvailable = false } }
}

test("AppKit snapshots preserve preedit, revisions, UTF-16 edits and focus changes", async () => {
  const { editor, focus, first, second, initial, family, firstValue, secondValue,
    snapshots, copied, changes, current, dispose } = editorHarness()
  try {
    first.focus()
    first.select(1)
    await Promise.resolve()
    const { id } = current()
    expect(current()).toMatchObject({ revision: 0, text: initial, selectionStart: 1, selectionEnd: 1 })
    expect(current().selectionBounds?.y).toBeGreaterThanOrEqual(30)

    editor.handle({ type: "textedit", id, revision: 1, phase: "marked", text: `An${family}B`,
      selectionStart: 2, selectionEnd: 2, updateRangeStart: 1, inserted: "n" })
    editor.handle({ type: "textedit", id, revision: 2, phase: "marked", text: `Ani${family}B`,
      selectionStart: 3, selectionEnd: 3, updateRangeStart: 1, inserted: "ni" })
    expect(firstValue()).toBe(initial)
    expect(first.state.get().composition).toEqual({ start: 1, end: 3 })
    await Promise.resolve()
    expect(current()).toMatchObject({ revision: 2, text: `Ani${family}B` })

    const committed = `A你${family}B`
    editor.handle({ type: "textedit", id, revision: 3, phase: "commit", text: committed,
      selectionStart: 2, selectionEnd: 2, updateRangeStart: 1, inserted: "你" })
    expect(changes).toEqual([committed])
    expect(first.state.get().composition).toBeUndefined()

    editor.handle({ type: "textedit", id, revision: 4, phase: "marked", text: `A你hao${family}B`,
      selectionStart: 5, selectionEnd: 5, updateRangeStart: 2, inserted: "hao" })
    editor.handle({ type: "textedit", id, revision: 5, phase: "cancel", text: committed,
      selectionStart: 2, selectionEnd: 2, updateRangeStart: 2, inserted: "" })
    expect(changes).toEqual([committed])
    expect(first.state.get()).toMatchObject({ text: committed, selection: { start: 2, end: 2 } })

    editor.handle({ type: "textcommand", id, revision: 6, command: "undo" })
    expect(firstValue()).toBe(initial)
    editor.handle({ type: "textcommand", id, revision: 7, command: "redo" })
    expect(firstValue()).toBe(committed)
    first.select(2 + family.length)
    editor.handle({ type: "textcommand", id, revision: 8, command: "deleteBackward" })
    expect(firstValue()).toBe("A你B")

    editor.handle({ type: "textbounds", id, start: 1, end: 2 })
    await Promise.resolve()
    expect(current()).toMatchObject({ revision: 8, text: "A你B", characterBoundsStart: 1 })
    expect(current().characterBounds).toHaveLength(1)
    expect(current().characterBounds[0].height).toBeGreaterThan(0)

    editor.dispatch({ textInputId: id, textInputRevision: 9 }, () => second.focus())
    await Promise.resolve()
    const secondId = current().id
    expect(secondId).not.toBe(id)
    editor.dispatch({ textInputId: id, textInputRevision: 10 }, () => { throw new Error("Stale key was delivered") })
    editor.handle({ type: "textcommand", id: secondId, revision: 1, command: "paste", text: "一\r\n二" })
    editor.handle({ type: "textcommand", id: secondId, revision: 2, command: "insertLineBreak" })
    expect(secondValue()).toBe("一\n二\n")
    second.select(0, 1)
    editor.handle({ type: "textcommand", id: secondId, revision: 3, command: "cut" })
    expect(copied).toEqual(["一"])
    expect(secondValue()).toBe("\n二\n")

    editor.handle({ type: "textedit", id: secondId, revision: 4, phase: "marked", text: "preedit\n二\n",
      selectionStart: 7, selectionEnd: 7, updateRangeStart: 0, inserted: "preedit" })
    focus.surfaceBlur()
    await Promise.resolve()
    expect(snapshots.at(-1)).toBeNull()
    expect(second.state.get()).toMatchObject({ text: "\n二\n", focused: false })
  } finally {
    dispose()
  }
})

test("terminal input streams native commits and keeps only the active preedit in the host", async () => {
  const { editor, first, focus, copied, current, viewHost, dispose } = editorHarness()
  const committed: string[] = []
  const pasted: string[] = []
  const compositions: (TextInputPreedit | undefined)[] = []
  const keys: { key: string; shift: boolean; ctrl: boolean }[] = []
  const position = { x: 6, y: 9, width: 8, height: 18 }
  const caret = { ...position, x: 18, y: 139 }
  const terminal = viewHost(2).textInput!.connect({
    mode: "stream", label: "Terminal", caretBounds: () => position,
    onCommit: text => committed.push(text),
    paste: text => pasted.push(text),
    copy: () => "selected output",
    onPreedit: value => compositions.push(value),
    keyDown(event) {
      keys.push({ key: event.key, shift: event.shiftKey, ctrl: event.ctrlKey })
      event.preventDefault()
    },
  })
  const key = (key: string, shiftKey = false, ctrlKey = false) => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key, shiftKey, ctrlKey, altKey: false, metaKey: false, repeat: false,
    })
    focus.keyDown(event)
    return event.defaultPrevented
  }
  try {
    terminal.focus()
    await Promise.resolve()
    const { id } = current()
    expect(current()).toMatchObject({ stream: true, text: "", selectionBounds: caret })
    expect(key("Tab", true, true)).toBe(true)
    expect(key("c", false, true)).toBe(true)
    expect(keys).toEqual([{ key: "Tab", shift: true, ctrl: true }, { key: "c", shift: false, ctrl: true }])
    editor.handle({ type: "textedit", id, revision: 1, phase: "commit", text: "a", selectionStart: 1, selectionEnd: 1,
      updateRangeStart: 0, inserted: "a" })
    await Promise.resolve()
    expect(current()).toMatchObject({ revision: 1, text: "", selectionStart: 0, selectionEnd: 0 })

    editor.handle({ type: "textedit", id, revision: 2, phase: "marked", text: "ni", selectionStart: 2, selectionEnd: 2,
      updateRangeStart: 0, inserted: "ni" })
    editor.handle({ type: "textedit", id, revision: 3, phase: "marked", text: "nǐ", selectionStart: 1, selectionEnd: 2,
      updateRangeStart: 1, inserted: "ǐ" })
    editor.handle({ type: "textbounds", id, start: 0, end: 2 })
    await Promise.resolve()
    expect(compositions.at(-1)).toEqual({ text: "nǐ", selectionStart: 1, selectionEnd: 2 })
    expect(current()).toMatchObject({ text: "nǐ", characterBounds: [caret, caret] })
    expect(key("Enter")).toBe(false)
    expect(committed).toEqual(["a"])
    editor.handle({ type: "textedit", id, revision: 4, phase: "unmark", text: "nǐ", selectionStart: 2, selectionEnd: 2,
      updateRangeStart: 0, inserted: "" })
    expect(compositions.at(-1)).toBeUndefined()
    expect(committed).toEqual(["a"])
    editor.handle({ type: "textedit", id, revision: 5, phase: "commit", text: "你🙂", selectionStart: 3, selectionEnd: 3,
      updateRangeStart: 0, inserted: "你🙂" })
    expect(committed).toEqual(["a", "你🙂"])
    expect(key("Enter")).toBe(true)
    expect(keys.filter(event => event.key === "Enter")).toHaveLength(1)

    editor.handle({ type: "textcommand", id, revision: 6, command: "paste", text: "一\r\n二" })
    editor.handle({ type: "textcommand", id, revision: 7, command: "copy" })
    expect(pasted).toEqual(["一\r\n二"])
    expect(copied).toEqual(["selected output"])

    editor.handle({ type: "textinput", phase: "start", composition: 1 })
    editor.handle({ type: "textinput", phase: "marked", composition: 1, text: "hao", cursor: 3 })
    await Promise.resolve()
    expect(current()).toMatchObject({ text: "", selectionStart: 0, selectionEnd: 0 })
    expect(compositions.at(-1)).toEqual({ text: "hao", selectionStart: 3, selectionEnd: 3 })
    editor.handle({ type: "textinput", phase: "cancel", composition: 1 })
    editor.handle({ type: "textinput", phase: "start", composition: 2 })
    editor.handle({ type: "textinput", phase: "marked", composition: 2, text: "ma", cursor: 2 })
    editor.handle({ type: "textinput", phase: "commit", composition: 2, text: "吗" })
    await Promise.resolve()
    expect(committed).toEqual(["a", "你🙂", "吗"])
    expect(current()).toMatchObject({ text: "", selectionStart: 0, selectionEnd: 0 })

    editor.handle({ type: "textinput", phase: "start", composition: 3 })
    editor.handle({ type: "textinput", phase: "marked", composition: 3, text: "discard", cursor: 7 })
    first.focus()
    editor.handle({ type: "textinput", phase: "commit", composition: 3, text: "discard" })
    expect(compositions.at(-1)).toBeUndefined()
    expect(committed).toEqual(["a", "你🙂", "吗"])
  } finally {
    terminal.dispose()
    dispose()
  }
})

test("Win32 composition replaces the selection once and stale edits cannot cross a focus change", async () => {
  const { editor, first, second, family, initial, firstValue, secondValue, changes,
    current, disableClipboard, dispose } = editorHarness()
  try {
    first.focus()
    first.select(1, 1 + family.length)
    editor.handle({ type: "textinput", phase: "start", composition: 1 })
    editor.handle({ type: "textinput", phase: "marked", composition: 1, text: "ni", cursor: 1 })
    expect(firstValue()).toBe(initial)
    expect(first.state.get()).toMatchObject({ text: "AniB", selection: { start: 2, end: 2 },
      composition: { start: 1, end: 3 } })
    await Promise.resolve()
    expect(current()).toMatchObject({ text: "AniB", selectionStart: 2 })
    editor.handle({ type: "textinput", phase: "commit", composition: 1, text: "你" })
    editor.handle({ type: "textinput", phase: "cancel", composition: 1 })
    expect(changes).toEqual(["A你B"])

    editor.handle({ type: "textinput", phase: "start", composition: 2 })
    editor.handle({ type: "textinput", phase: "marked", composition: 2, text: "hao", cursor: 3 })
    editor.handle({ type: "textinput", phase: "cancel", composition: 2 })
    expect(first.state.get().text).toBe("A你B")

    editor.handle({ type: "textinput", phase: "start", composition: 3 })
    editor.handle({ type: "textinput", phase: "marked", composition: 3, text: "shi", cursor: 3 })
    second.focus()
    editor.handle({ type: "textinput", phase: "commit", composition: 3, text: "是" })
    expect(first.state.get().text).toBe("A你B")
    expect(secondValue()).toBe("")
    editor.handle({ type: "textcommand", command: "paste", text: "一\r\n二" })
    editor.handle({ type: "textinput", phase: "commit", text: family })
    expect(secondValue()).toBe("一\n二" + family)
    editor.handle({ type: "textcommand", command: "deleteBackward" })
    expect(secondValue()).toBe("一\n二")

    disableClipboard()
    second.select(0, 1)
    editor.handle({ type: "textcommand", command: "cut" })
    expect(secondValue()).toBe("一\n二")
  } finally {
    dispose()
  }
})
