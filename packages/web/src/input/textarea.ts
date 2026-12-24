import type { Bounds } from "@sunglint/ui"
import {
  bindTextInputHost, textInputCaretBounds, textInputPaste, textInputTab, type FocusConnection,
  type TextInputConnection, type TextInputHost, type TextInputStreamConnection, type TextInputTarget,
} from "@sunglint/ui/host"
import type { CanvasFocus } from "./focus"
import { commandFor, handleTextClipboard, type InputCoordinates, type RegisterFocus } from "./text-input-events"

interface TextState {
  readonly text: string
  readonly selectionStart: number
  readonly selectionEnd: number
}

interface Composition {
  readonly before: TextState
  committed?: string
}

const empty: TextState = { text: "", selectionStart: 0, selectionEnd: 0 }

function readInput(input: HTMLTextAreaElement): TextState {
  const { selectionStart, selectionEnd, selectionDirection, value: text } = input
  return selectionDirection === "backward"
    ? { text, selectionStart: selectionEnd, selectionEnd: selectionStart }
    : { text, selectionStart, selectionEnd }
}

function sameSelection(a: TextState, b: TextState): boolean {
  return a.selectionStart === b.selectionStart && a.selectionEnd === b.selectionEnd
}

function replacement(before: TextState, after: string) {
  const original = before.text
  const start = Math.min(before.selectionStart, before.selectionEnd)
  const end = Math.max(before.selectionStart, before.selectionEnd)
  const tailLength = original.length - end
  // Prefer the original selection when the same characters occur at several possible edit offsets.
  if (after.length >= start + tailLength && after.startsWith(original.slice(0, start)) && after.endsWith(original.slice(end))) {
    return { updateRangeStart: start, text: after.slice(start, after.length - tailLength) }
  }
  let from = 0
  let oldEnd = original.length
  let newEnd = after.length
  while (from < oldEnd && from < newEnd && original.charCodeAt(from) === after.charCodeAt(from)) from++
  while (oldEnd > from && newEnd > from && original.charCodeAt(oldEnd - 1) === after.charCodeAt(newEnd - 1)) {
    oldEnd--
    newEnd--
  }
  return { updateRangeStart: from, text: after.slice(from, newEnd) }
}

/** Give the browser a native IME client while the scene retains its edit state and draws the editor. */
class TextareaInput {
  private input?: HTMLTextAreaElement
  private listeners?: AbortController
  private composition?: Composition
  private state = empty

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly focus: CanvasFocus,
    private readonly target: TextInputTarget,
    private readonly coordinates: InputCoordinates,
    private readonly fail: (error: unknown) => void,
  ) {}

  connectEditor(registerFocus: RegisterFocus): TextInputConnection {
    const field = this
    return {
      ...this.connect(registerFocus),
      get text() { return field.state.text },
      get selectionStart() { return field.state.selectionStart },
      get selectionEnd() { return field.state.selectionEnd },
      updateText(start, end, inserted) {
        const current = field.state
        const text = current.text.slice(0, start) + inserted + current.text.slice(end)
        field.state = { text, selectionStart: Math.min(current.selectionStart, text.length),
          selectionEnd: Math.min(current.selectionEnd, text.length) }
        field.syncInput()
      },
      updateSelection(selectionStart, selectionEnd) {
        field.state = { ...field.state, selectionStart, selectionEnd }
        field.syncInput()
      },
      updateControlBounds() {},
      updateSelectionBounds: bounds => field.place(bounds),
      updateCharacterBounds() {},
    }
  }

  connectStream(registerFocus: RegisterFocus): TextInputStreamConnection {
    return { ...this.connect(registerFocus), reposition: this.reposition }
  }

  private connect(registerFocus: RegisterFocus): FocusConnection {
    const { target } = this
    const connection = registerFocus({
      textInput: true,
      setFocused: (focused, fromSurfaceBlur) => {
        if (focused) {
          if (!this.input) this.attach()
          target.setFocused?.(true)
          if (this.input) {
            this.reposition()
            this.focus.setTextInput(this.input)
          }
        } else {
          if (!fromSurfaceBlur) this.detach()
          target.setFocused?.(false)
        }
      },
      onTab: (reverse, event) => textInputTab(target, reverse, event),
      onKeyDown: event => target.keyDown?.(event),
      isComposing: () => this.composition !== undefined,
    })
    return {
      ...connection,
      dispose: () => {
        try { connection.dispose() } finally { this.detach() }
      },
    }
  }

  private attach(): void {
    const document = this.canvas.ownerDocument
    const input = this.input = document.createElement("textarea")
    input.dataset.sunglintTextInput = ""
    input.tabIndex = -1
    input.autocomplete = "off"
    input.autocapitalize = "off"
    input.spellcheck = false
    input.setAttribute("aria-label", this.target.label)
    input.style.cssText = "position:fixed;left:0;top:0;width:1px;height:16px;opacity:0;pointer-events:none;" +
      "font:16px system-ui;border:0;margin:0;padding:0;resize:none;overflow:hidden;white-space:pre"
    const listeners = this.listeners = new AbortController()
    function on<T extends keyof HTMLElementEventMap>(type: T, handler: (event: HTMLElementEventMap[T]) => void) {
      input.addEventListener(type, handler, { signal: listeners.signal })
    }
    on("beforeinput", event => this.run(() => this.beforeInput(event as InputEvent)))
    on("input", event => this.run(() => this.inputChanged(event as InputEvent)))
    on("select", () => this.run(() => this.selectionChanged()))
    on("compositionstart", () => this.run(() => {
      if (this.composition?.committed !== undefined) this.finishComposition(this.composition.committed)
      if (!this.input || this.composition) return
      this.composition = { before: this.state }
      if (this.target.mode !== "stream") this.target.compositionStart()
    }))
    on("compositionend", event => {
      const composition = this.composition
      if (!composition) return
      composition.committed = event.data
      queueMicrotask(() => {
        if (this.composition === composition) this.run(() => this.finishComposition(event.data))
      })
    })
    for (const type of ["copy", "cut", "paste"] as const) {
      on(type, event => this.run(() => {
        if (!this.composition && handleTextClipboard(event, this.target) && type === "paste") this.reposition()
      }))
    }
    const reposition = () => this.run(this.reposition)
    const window = document.defaultView
    window?.addEventListener("scroll", reposition, { signal: listeners.signal, capture: true, passive: true })
    window?.addEventListener("resize", reposition, { signal: listeners.signal })
    this.syncInput()
  }

  private detach(): void {
    const input = this.input
    if (!input) return
    this.input = undefined
    this.listeners?.abort()
    this.listeners = undefined
    this.focus.clearTextInput(input)
    this.finishComposition(this.composition?.committed ?? "")
  }

  private run(action: () => void): void {
    try { action() } catch (error) { this.fail(error) }
  }

  private syncInput(): void {
    const input = this.input
    if (!input || this.composition) return
    const { text, selectionStart, selectionEnd } = this.state
    if (input.value !== text) input.value = text
    if (!sameSelection(this.state, readInput(input))) {
      input.setSelectionRange(Math.min(selectionStart, selectionEnd), Math.max(selectionStart, selectionEnd),
        selectionStart > selectionEnd ? "backward" : "forward")
    }
  }

  private beforeInput(event: InputEvent): void {
    if (event.defaultPrevented || !event.cancelable || event.isComposing || this.composition) return
    const command = commandFor(event.inputType, this.target.mode === "stream")
    if (command && this.target.command?.(command)) {
      event.preventDefault()
      this.reposition()
    }
  }

  private inputChanged(event: InputEvent): void {
    const input = this.input
    if (!input) return
    const before = this.state
    const next = readInput(input)
    const { target, composition } = this
    if (!composition && (event.isComposing || event.inputType === "insertCompositionText" || event.inputType === "insertFromComposition")) {
      this.syncInput()
      return
    }
    if (target.mode === "stream") {
      if (composition) {
        this.state = next
        target.onPreedit?.({ ...next, selectionStart: Math.min(next.selectionStart, next.selectionEnd),
          selectionEnd: Math.max(next.selectionStart, next.selectionEnd) })
      } else {
        this.state = empty
        this.syncInput()
        if (next.text) {
          if (event.inputType === "insertFromPaste") textInputPaste(target, next.text)
          else target.onCommit(next.text)
        }
      }
      this.reposition()
    } else if (composition || next.text !== before.text || !sameSelection(next, before)) {
      this.state = next
      target.textUpdate({ ...replacement(composition?.before ?? before, next.text),
        selectionStart: next.selectionStart, selectionEnd: next.selectionEnd })
    }
  }

  private selectionChanged(): void {
    if (!this.input || this.composition || this.target.mode === "stream") return
    const next = readInput(this.input)
    if (next.text === this.state.text && !sameSelection(next, this.state)) {
      this.state = next
      this.target.textUpdate({ ...next, text: "", updateRangeStart: Math.min(next.selectionStart, next.selectionEnd) })
    }
  }

  private finishComposition(committed: string): void {
    const composition = this.composition
    if (!composition) return
    this.composition = undefined
    const { target } = this
    if (target.mode === "stream") {
      this.state = empty
      this.syncInput()
      target.onPreedit?.(undefined)
      if (committed) target.onCommit(committed)
      this.reposition()
      return
    }
    if (committed) {
      const native = this.input ? readInput(this.input) : this.state
      const change = replacement(composition.before, native.text)
      const start = change.updateRangeStart
      const text = native.text.slice(0, start) + committed + native.text.slice(start + change.text.length)
      const caret = start + committed.length
      this.state = text === native.text ? native : { text, selectionStart: caret, selectionEnd: caret }
      target.textUpdate({ ...this.state, updateRangeStart: start, text: committed })
    } else this.state = composition.before
    target.compositionEnd(!committed)
    this.syncInput()
  }

  private readonly reposition = (): void => {
    if (!this.input) return
    const { target, coordinates } = this
    if (target.mode === "stream") this.place(textInputCaretBounds(target, coordinates.clientBounds(), coordinates.toClientBounds))
    else target.reposition()
  }

  private place({ x, y, height }: Bounds): void {
    if (!this.input) return
    const { style } = this.input
    const left = `${x}px`
    const top = `${y}px`
    const size = `${Math.max(1, height)}px`
    if (style.left !== left) style.left = left
    if (style.top !== top) style.top = top
    if (style.height !== size) style.height = size
  }
}

export function createTextareaHost(canvas: HTMLCanvasElement, focus: CanvasFocus, registerFocus: RegisterFocus,
  coordinates: InputCoordinates, fail: (error: unknown) => void): TextInputHost {
  return bindTextInputHost(
    target => new TextareaInput(canvas, focus, target, coordinates, fail).connectEditor(registerFocus),
    target => new TextareaInput(canvas, focus, target, coordinates, fail).connectStream(registerFocus),
  )
}
