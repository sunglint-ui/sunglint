import type { Bounds } from "@sunglint/ui"
import {
  bindTextInputHost, textInputCaretBounds, textInputTab, type FocusConnection, type TextEditorTarget,
  type TextInputConnection, type TextInputHost, type TextInputStreamConnection, type TextInputStreamTarget,
  type TextInputTarget, type TextInputUpdate,
} from "@sunglint/ui/host"
import { commandFor, handleTextClipboard, type InputCoordinates, type RegisterFocus } from "./text-input-events"

interface CanvasEditContext extends EventTarget {
  readonly text: string
  readonly selectionStart: number
  readonly selectionEnd: number
  updateText(start: number, end: number, text: string): void
  updateSelection(start: number, end: number): void
  updateControlBounds(bounds: DOMRect): void
  updateSelectionBounds(bounds: DOMRect): void
  updateCharacterBounds(start: number, bounds: DOMRect[]): void
}

interface CharacterBoundsUpdate extends Event {
  readonly rangeStart: number
  readonly rangeEnd: number
}

type EditCanvas = HTMLCanvasElement & { editContext: CanvasEditContext | null }

interface Field {
  readonly target: TextInputTarget
  readonly context: CanvasEditContext
  readonly coordinates?: InputCoordinates
  composition?: object
  characterRange?: { start: number; end: number }
}

const editors = new WeakMap<HTMLCanvasElement, CanvasEditor>()

function toDOMRect({ x, y, width, height }: Bounds): DOMRect {
  return new DOMRect(x, y, width, height)
}

function isComposing(field: Field): boolean {
  return field.target.mode === "stream" ? field.composition !== undefined : field.target.isComposing()
}

function clearStreamBuffer(field: Field): void {
  const { context } = field
  field.characterRange = undefined
  if (context.text.length > 0) context.updateText(0, context.text.length, "")
  if (context.selectionStart !== 0 || context.selectionEnd !== 0) context.updateSelection(0, 0)
}

class CanvasEditor {
  private readonly fields = new Set<Field>()
  private readonly listeners = new AbortController()
  private previousLabel: string | null = null
  private active?: Field

  constructor(private readonly canvas: EditCanvas) {
    const events = { signal: this.listeners.signal }
    canvas.addEventListener("beforeinput", event => {
      const field = this.active
      const input = event as InputEvent
      if (!field || event.defaultPrevented || input.isComposing || isComposing(field)) return
      const { target } = field
      const command = commandFor(input.inputType, target.mode === "stream")
      if (command) {
        event.preventDefault()
        target.command?.(command)
      }
    }, events)
    const doc = canvas.ownerDocument
    for (const type of ["copy", "cut", "paste"] as const) {
      doc.addEventListener(type, event => {
        const field = this.active
        if (!field || !canvas.matches(":focus") || isComposing(field)) return
        if (handleTextClipboard(event, field.target) && type === "paste" && field.target.mode === "stream") this.reposition(field)
      }, events)
    }
    const reposition = () => { if (this.active) this.reposition(this.active) }
    doc.defaultView?.addEventListener("scroll", reposition, { ...events, capture: true, passive: true })
    doc.defaultView?.addEventListener("resize", reposition, events)
  }

  connectEditor(registerFocus: RegisterFocus, target: TextEditorTarget, context: CanvasEditContext): TextInputConnection {
    const focus = this.bind(registerFocus, { target, context })
    return {
      ...focus,
      get text() { return context.text },
      get selectionStart() { return context.selectionStart },
      get selectionEnd() { return context.selectionEnd },
      updateText: (start, end, text) => context.updateText(start, end, text),
      updateSelection: (start, end) => context.updateSelection(start, end),
      updateControlBounds: bounds => context.updateControlBounds(toDOMRect(bounds)),
      updateSelectionBounds: bounds => context.updateSelectionBounds(toDOMRect(bounds)),
      updateCharacterBounds: (start, bounds) => context.updateCharacterBounds(start, bounds.map(toDOMRect)),
    }
  }

  connectStream(registerFocus: RegisterFocus, target: TextInputStreamTarget, context: CanvasEditContext,
    coordinates: InputCoordinates): TextInputStreamConnection {
    const field = { target, context, coordinates }
    return { ...this.bind(registerFocus, field), reposition: () => this.reposition(field) }
  }

  private bind(registerFocus: RegisterFocus, field: Field): FocusConnection {
    const { target, context } = field
    const focus = registerFocus({
      textInput: true,
      setFocused: (focused, fromSurfaceBlur) => {
        if (focused) this.setActive(field)
        else if (this.active === field) {
          if (fromSurfaceBlur) target.setFocused?.(false)
          else this.setActive(undefined)
        }
      },
      onTab: (reverse, event) => textInputTab(target, reverse, event),
      onKeyDown: event => target.keyDown?.(event),
      isComposing: () => isComposing(field),
    })
    const listeners = new AbortController()
    const events = { signal: listeners.signal }
    context.addEventListener("textupdate", event => {
      const update = event as Event & TextInputUpdate
      if (target.mode !== "stream") {
        target.textUpdate(update)
        return
      }
      if (this.active !== field || (!field.composition && !this.canvas.matches(":focus"))) return
      if (field.composition) {
        field.characterRange = undefined
        target.onPreedit?.({ text: context.text, selectionStart: context.selectionStart, selectionEnd: context.selectionEnd })
      } else {
        clearStreamBuffer(field)
        if (update.text) target.onCommit(update.text)
      }
      this.reposition(field)
    }, events)
    context.addEventListener("compositionstart", () => {
      if (target.mode === "stream" && this.active !== field) return
      field.composition = {}
      if (target.mode !== "stream") target.compositionStart()
    }, events)
    context.addEventListener("compositionend", event => {
      const composition = field.composition
      const committed = (event as CompositionEvent).data
      // EditContext owns the range until the browser finishes dispatching this event.
      queueMicrotask(() => {
        if (events.signal.aborted || field.composition !== composition) return
        field.composition = undefined
        if (target.mode !== "stream") target.compositionEnd(committed === "")
        else if (composition && this.active === field) {
          clearStreamBuffer(field)
          target.onPreedit?.(undefined)
          if (committed) target.onCommit(committed)
          this.reposition(field)
        }
      })
    }, events)
    context.addEventListener("characterboundsupdate", event => {
      const { rangeStart, rangeEnd } = event as CharacterBoundsUpdate
      if (target.mode === "stream") {
        field.characterRange = { start: rangeStart, end: rangeEnd }
        this.reposition(field)
      } else target.characterBounds(rangeStart, rangeEnd)
    }, events)
    this.fields.add(field)
    return {
      ...focus,
      dispose: () => {
        if (!this.fields.delete(field)) return
        listeners.abort()
        focus.dispose()
        this.releaseIfEmpty()
      },
    }
  }

  private reposition(field: Field): void {
    if (this.active !== field) return
    const { target, context, coordinates, characterRange } = field
    if (target.mode !== "stream") {
      target.reposition()
      return
    }
    if (!coordinates) return
    const control = coordinates.clientBounds()
    const caret = toDOMRect(textInputCaretBounds(target, control, coordinates.toClientBounds))
    context.updateControlBounds(toDOMRect(control))
    context.updateSelectionBounds(caret)
    if (characterRange) {
      const { start, end } = characterRange
      const length = Math.min(end, context.text.length) - start
      if (length > 0) context.updateCharacterBounds(start, new Array<DOMRect>(length).fill(caret))
    }
  }

  releaseIfEmpty(): void {
    if (this.fields.size !== 0) return
    this.listeners.abort()
    editors.delete(this.canvas)
  }

  private setActive(field: Field | undefined): void {
    const previous = this.active
    if (previous === field) {
      field?.target.setFocused?.(true)
      return
    }
    if (!previous) this.previousLabel = this.canvas.getAttribute("aria-label")
    this.active = field
    if (field?.target.mode === "stream") clearStreamBuffer(field)
    this.canvas.editContext = field?.context ?? null
    const label = field?.target.label ?? this.previousLabel
    if (label === null) this.canvas.removeAttribute("aria-label")
    else this.canvas.setAttribute("aria-label", label)
    if (previous?.target.mode === "stream" && previous.composition) {
      previous.composition = undefined
      clearStreamBuffer(previous)
      previous.target.onPreedit?.(undefined)
    }
    previous?.target.setFocused?.(false)
    if (field && this.active === field) {
      field.target.setFocused?.(true)
      if (field.target.mode === "stream") this.reposition(field)
    }
  }
}

function editorType(canvas: HTMLCanvasElement): (new () => CanvasEditContext) | undefined {
  const view = canvas.ownerDocument.defaultView as (Window & { EditContext?: new () => CanvasEditContext }) | null
  const EditContext = view?.EditContext
  if (typeof EditContext !== "function" || !("editContext" in canvas)) return
  if (!editors.has(canvas) && (canvas as EditCanvas).editContext) return
  return EditContext
}

export function createEditContextHost(canvas: HTMLCanvasElement, registerFocus: RegisterFocus,
  coordinates: InputCoordinates): TextInputHost | undefined {
  const EditContext = editorType(canvas)
  if (!EditContext) return
  const Context = EditContext
  function connect<Result>(attach: (editor: CanvasEditor, context: CanvasEditContext) => Result): Result {
    const context = new Context()
    let editor = editors.get(canvas)
    if (!editor) {
      editor = new CanvasEditor(canvas as EditCanvas)
      editors.set(canvas, editor)
    }
    try {
      return attach(editor, context)
    } catch (error) {
      editor.releaseIfEmpty()
      throw error
    }
  }
  return bindTextInputHost(
    target => connect((editor, context) => editor.connectEditor(registerFocus, target, context)),
    target => connect((editor, context) => editor.connectStream(registerFocus, target, context, coordinates)),
  )
}
