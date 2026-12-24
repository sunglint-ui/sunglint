import { expect, test } from "bun:test"
import { Rect } from "@sunglint/ui"
import { FineTree, layoutChildren, type FocusTarget, type TextInputConnection, type TextInputPreedit, type TextInputUpdate } from "@sunglint/ui/host"
import { CanvasFocus } from "../src/input/focus"
import { createTextareaHost } from "../src/input/textarea"

class TestTextarea extends EventTarget {
  value = ""
  selectionStart = 0
  selectionEnd = 0
  selectionDirection = "none"
  readonly dataset = {}
  readonly style: Record<string, string> = {}

  setAttribute() {}

  setSelectionRange(start: number, end: number, direction = "none"): void {
    this.selectionStart = start
    this.selectionEnd = end
    this.selectionDirection = direction
  }

  emit(type: string, properties: object = {}): Event {
    const event = Object.assign(new Event(type, { cancelable: true }), properties)
    this.dispatchEvent(event)
    return event
  }

  edit(text: string, caret: number, inputType: string): void {
    this.value = text
    this.setSelectionRange(caret, caret)
    this.emit("input", { inputType, isComposing: inputType === "insertCompositionText" })
  }
}

function harness() {
  let active: TestTextarea | undefined
  let target: FocusTarget | undefined
  const canvas = { ownerDocument: { createElement: () => new TestTextarea() } } as unknown as HTMLCanvasElement
  const focus = {
    setTextInput: (input: TestTextarea) => { active = input },
    clearTextInput: (input: TestTextarea) => { if (active === input) active = undefined },
  } as unknown as CanvasFocus
  const bounds = { x: 100, y: 200, width: 200, height: 80 }
  const host = createTextareaHost(canvas, focus, next => {
    target = next
    return {
      focus: () => next.setFocused(true, false),
      blur: () => next.setFocused(false, false),
      dispose: () => next.setFocused(false, false),
    }
  }, { clientBounds: () => bounds }, error => { throw error })
  return { host, active: () => active!, target: () => target! }
}

test("textarea IME keeps UTF-16 selection and commits or cancels the replacement", async () => {
  const { host, active, target } = harness()
  const states: [string, TextInputUpdate][] = []
  const ended: boolean[] = []
  const commands: string[] = []
  let editor!: TextInputConnection
  editor = host.connect({
    label: "Notes",
    isComposing: () => false,
    textUpdate: update => states.push([editor.text, update]),
    compositionStart() {},
    compositionEnd: canceled => ended.push(canceled),
    characterBounds() {},
    reposition: () => editor.updateSelectionBounds({ x: 120, y: 215, width: 1, height: 20 }),
    command: command => { commands.push(command); return true },
  })!
  editor.updateText(0, 0, "A🧪B")
  editor.updateSelection(3, 1)
  editor.focus()
  const input = active()
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 3, "backward"])
  expect(input.style).toMatchObject({ top: "215px", left: "120px", height: "20px" })
  input.emit("compositionstart")
  input.edit("AniB", 3, "insertCompositionText")
  expect(target().isComposing?.()).toBe(true)
  expect(states.at(-1)).toEqual(["AniB", { updateRangeStart: 1, text: "ni", selectionStart: 3, selectionEnd: 3 }])

  input.emit("compositionend", { data: "你" })
  await Promise.resolve()
  expect(input.value).toBe("A你B")
  expect(states.at(-1)).toEqual(["A你B", { updateRangeStart: 1, text: "你", selectionStart: 2, selectionEnd: 2 }])
  expect(ended).toEqual([false])

  input.emit("compositionstart")
  input.edit("A你haoB", 5, "insertCompositionText")
  input.emit("compositionend", { data: "" })
  await Promise.resolve()
  expect(ended).toEqual([false, true])
  expect(input.value).toBe("A你B")
  expect(input.emit("beforeinput", { inputType: "historyUndo" }).defaultPrevented).toBe(true)
  expect(commands).toEqual(["undo"])
  editor.dispose()
  expect(active()).toBeUndefined()
})

test("stream textarea clears preedit and ignores stale edits after focus switches", async () => {
  const { host, active } = harness()
  const commits: string[] = []
  const preedit: (TextInputPreedit | undefined)[] = []
  const stream = host.connect({
    mode: "stream", label: "Terminal",
    caretBounds: () => ({ x: 24, y: 18, width: 1, height: 17 }),
    onPreedit: update => preedit.push(update),
    onCommit: text => commits.push(text),
  })
  stream.focus()
  const input = active()
  expect(input.style).toMatchObject({ top: "218px", left: "124px" })
  input.edit("x", 1, "insertText")
  expect(input.value).toBe("")
  input.emit("compositionstart")
  input.edit("ni", 2, "insertCompositionText")
  input.emit("compositionend", { data: "你" })
  await Promise.resolve()
  input.edit("你", 1, "insertFromComposition")
  expect(commits).toEqual(["x", "你"])
  expect(preedit).toEqual([{ text: "ni", selectionStart: 2, selectionEnd: 2 }, undefined])

  input.emit("compositionstart")
  input.edit("hao", 3, "insertCompositionText")
  stream.blur()
  stream.focus()
  const next = active()
  expect(next).not.toBe(input)
  input.emit("compositionend", { data: "好" })
  input.edit("stale", 5, "insertText")
  next.edit("y", 1, "insertText")
  await Promise.resolve()
  expect(preedit.at(-1)).toBeUndefined()
  expect(commits).toEqual(["x", "你", "y"])
  stream.dispose()
})

test("CanvasFocus swaps tabindex and keeps surface focus across canvas and textarea", () => {
  class FocusElement extends EventTarget {
    private readonly attrs = new Map<string, string>()
    readonly siblings: FocusElement[] = []
    removed = false
    constructor(readonly ownerDocument: FocusDocument) { super() }
    get tabIndex(): number { return Number(this.attrs.get("tabindex") ?? -1) }
    set tabIndex(value: number) { this.attrs.set("tabindex", String(value)) }
    hasAttribute(name: string): boolean { return this.attrs.has(name) }
    getAttribute(name: string): string | null { return this.attrs.get(name) ?? null }
    setAttribute(name: string, value: string): void { this.attrs.set(name, value) }
    removeAttribute(name: string): void { this.attrs.delete(name) }
    matches(selector: string): boolean { return selector === ":focus" && this.ownerDocument.active === this }
    after(node: FocusElement): void { this.siblings.push(node); node.removed = false }
    remove(): void { this.removed = true }
    focus(): void {
      const previous = this.ownerDocument.active
      if (previous === this) return
      this.ownerDocument.active = this
      previous?.dispatchEvent(Object.assign(new Event("blur"), { relatedTarget: this }))
      this.dispatchEvent(Object.assign(new Event("focus"), { relatedTarget: previous }))
    }
    blur(): void {
      if (this.ownerDocument.active !== this) return
      this.ownerDocument.active = null
      this.dispatchEvent(Object.assign(new Event("blur"), { relatedTarget: null }))
    }
  }
  class FocusDocument extends EventTarget {
    active: FocusElement | null = null
    defaultView = { navigator: { platform: "MacIntel" } }
  }

  const oldElement = globalThis.Element
  globalThis.Element = FocusElement as unknown as typeof Element
  const doc = new FocusDocument()
  const canvas = new FocusElement(doc)
  const textarea = new FocusElement(doc)
  const tree = new FineTree()
  tree.mount(() => Rect({}))
  const [node] = layoutChildren(tree.root)
  const events: [boolean, boolean][] = []
  let overlayBlurs = 0
  const focus = new CanvasFocus(
    canvas as unknown as HTMLCanvasElement,
    { focusOrder: () => [node], focusAllowed: () => true, overlayKeyDown() {},
      overlayBlur() { overlayBlurs++ }, contextMenuFor: () => false },
    error => { throw error },
  )
  try {
    expect(canvas.getAttribute("tabindex")).toBe("0")
    const connection = focus.register(node, {
      textInput: true,
      setFocused(focused, fromSurfaceBlur) { events.push([focused, fromSurfaceBlur]) },
    })
    connection.focus()
    expect(focus.hasSurfaceFocus()).toBe(true)
    expect(doc.active).toBe(canvas)

    focus.setTextInput(textarea as unknown as HTMLTextAreaElement)
    expect(canvas.siblings).toEqual([textarea])
    expect(canvas.getAttribute("tabindex")).toBe("-1")
    expect(doc.active).toBe(textarea)
    expect(focus.hasSurfaceFocus()).toBe(true)
    expect(overlayBlurs).toBe(0)

    // Internal blur back to the canvas must not trigger surface blur.
    textarea.dispatchEvent(Object.assign(new Event("blur"), { relatedTarget: canvas }))
    expect(overlayBlurs).toBe(0)

    focus.clearTextInput(textarea as unknown as HTMLTextAreaElement)
    expect(textarea.removed).toBe(true)
    expect(canvas.getAttribute("tabindex")).toBe("0")
    expect(doc.active).toBe(canvas)
    expect(overlayBlurs).toBe(0)

    focus.setTextInput(textarea as unknown as HTMLTextAreaElement)
    expect(canvas.getAttribute("tabindex")).toBe("-1")
    connection.dispose()
  } finally {
    focus.dispose()
    tree.dispose()
    globalThis.Element = oldElement
  }
  expect(textarea.removed).toBe(true)
  expect(canvas.hasAttribute("tabindex")).toBe(false)
})
