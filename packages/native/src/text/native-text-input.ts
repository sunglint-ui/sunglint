import type { Bounds } from "@sunglint/ui"
import {
  bindTextInputHost, textInputCaretBounds, textInputPaste, textInputTab, type FocusConnection, type HostNode, type SceneFocus,
  type TextInputConnection, type TextInputHost, type TextInputStreamTarget, type TextInputTarget,
} from "@sunglint/ui/host"
import type { WindowCommands, WindowKeyEvent, WindowTextEvent } from "../gpu/addon"

interface Field {
  readonly target: TextInputTarget
  readonly bounds: () => Bounds
  readonly transformBounds?: (bounds: Bounds) => Bounds
  text: string
  selectionStart: number
  selectionEnd: number
  controlBounds?: Bounds
  selectionBounds?: Bounds
  characterBoundsStart: number
  characterBounds: readonly Bounds[]
}

interface Activation {
  readonly id: number
  readonly field: Field
  revision: number
  composition?: { id: number; start: number; length: number }
}

function sameBounds(left: Bounds | undefined, right: Bounds): boolean {
  return left !== undefined && left.x === right.x && left.y === right.y &&
    left.width === right.width && left.height === right.height
}

function isComposing({ field, composition }: Activation): boolean {
  return field.target.mode === "stream" ? composition !== undefined || field.text.length > 0 : field.target.isComposing()
}

function setText(field: Field, text: string): void {
  if (field.text === text) return
  field.text = text
  field.characterBoundsStart = 0
  field.characterBounds = []
}

/** Bridges the shared edit model and native UTF-16 input events. */
export class NativeTextInput {
  private active?: Activation
  private nextId = 1
  private scheduled = false
  private disposed = false

  constructor(
    private readonly addon: Pick<WindowCommands, "setWindowTextInput" | "writeWindowClipboard">,
    private readonly focus: SceneFocus,
    private readonly fail: (error: unknown) => void,
  ) {}

  forView(node: HostNode, bounds: () => Bounds, transformBounds?: (bounds: Bounds) => Bounds): TextInputHost {
    const field = (target: TextInputTarget): Field => ({
      target, bounds, transformBounds, text: "", selectionStart: 0, selectionEnd: 0, characterBoundsStart: 0, characterBounds: [],
    })
    return bindTextInputHost(target => this.connectEditor(node, field(target)), target => {
      const stream = field(target)
      return { ...this.registerFocus(node, stream), reposition: () => this.positionStream(stream, target) }
    })
  }

  isComposing(): boolean {
    return this.active !== undefined && isComposing(this.active)
  }

  dispatch(event: Pick<WindowKeyEvent, "textInputId" | "textInputRevision">, handle: () => void): void {
    if (event.textInputId === undefined ||
        (event.textInputRevision !== undefined && this.acknowledge(event.textInputId, event.textInputRevision))) handle()
  }

  handle(event: WindowTextEvent): void {
    if (event.type === "textinput") {
      this.handleTextInput(event)
      return
    }
    if (event.type === "textbounds") {
      if (this.active?.id !== event.id) return
      const field = this.active.field
      const start = Math.max(0, Math.min(event.start, field.text.length))
      const end = Math.min(field.text.length, start + 256, Math.max(start + 1, event.end))
      if (field.target.mode === "stream") {
        if (end > start && field.selectionBounds) {
          field.characterBoundsStart = start
          field.characterBounds = new Array<Bounds>(end - start).fill(field.selectionBounds)
          this.scheduleSnapshot()
        }
      } else field.target.characterBounds(start, end)
      return
    }

    const active = event.id === undefined ? this.active
      : event.revision === undefined ? undefined : this.acknowledge(event.id, event.revision)
    if (!active) return
    const { field } = active
    const { target } = field
    if (event.type === "textcommand") {
      if (target.mode === "stream" && isComposing(active)) return
      if (event.command === "paste") {
        if (event.text !== undefined) textInputPaste(target, event.text)
      } else if (event.command === "copy" || event.command === "cut") {
        const copied = target.copy?.()
        if (copied !== undefined) {
          const copiedToClipboard = this.addon.writeWindowClipboard(copied)
          if (event.command === "cut" && copiedToClipboard !== false) target.cut?.()
        }
      } else target.command?.(event.command)
      return
    }

    if (target.mode === "stream") {
      if (event.phase === "marked") {
        setText(field, event.text)
        field.selectionStart = event.selectionStart
        field.selectionEnd = event.selectionEnd
        target.onPreedit?.({ text: event.text, selectionStart: event.selectionStart, selectionEnd: event.selectionEnd })
      } else {
        const wasComposing = field.text.length > 0
        setText(field, "")
        field.selectionStart = field.selectionEnd = 0
        if (wasComposing) target.onPreedit?.(undefined)
        if (event.phase === "commit" && event.inserted) target.onCommit(event.inserted)
      }
      this.positionStream(field, target)
      return
    }

    if (event.phase === "marked" && !target.isComposing()) target.compositionStart()
    setText(field, event.text)
    field.selectionStart = event.selectionStart
    field.selectionEnd = event.selectionEnd
    if (event.phase === "marked" || event.phase === "commit") {
      target.textUpdate({
        updateRangeStart: event.updateRangeStart, text: event.inserted,
        selectionStart: event.selectionStart, selectionEnd: event.selectionEnd,
      })
    }
    if (event.phase !== "marked" && target.isComposing()) target.compositionEnd(event.phase === "cancel")
  }

  private handleTextInput(event: Extract<WindowTextEvent, { type: "textinput" }>): void {
    const active = this.active
    if (!active) return
    const { field } = active
    const { target } = field
    if (event.phase === "start") {
      const wasComposing = isComposing(active)
      active.composition = {
        id: event.composition, start: field.selectionStart, length: field.selectionEnd - field.selectionStart,
      }
      if (target.mode === "stream") {
        if (wasComposing) target.onPreedit?.(undefined)
      } else {
        if (wasComposing) target.compositionEnd(true)
        target.compositionStart()
      }
      return
    }
    const composition = active.composition
    if (event.composition !== composition?.id) return
    if (target.mode === "stream") {
      if (event.phase === "marked") {
        const caret = Math.max(0, Math.min(event.cursor, event.text.length))
        target.onPreedit?.({ text: event.text, selectionStart: caret, selectionEnd: caret })
      } else {
        active.composition = undefined
        if (composition) target.onPreedit?.(undefined)
        if (event.phase === "commit" && event.text) target.onCommit(event.text)
      }
      this.positionStream(field, target)
      return
    }
    if (event.phase === "cancel") {
      active.composition = undefined
      target.compositionEnd(true)
      return
    }
    if (event.phase === "marked" || event.phase === "commit") {
      const start = composition?.start ?? field.selectionStart
      const end = composition ? start + composition.length : field.selectionEnd
      const cursor = event.phase === "marked" ? Math.max(0, Math.min(event.cursor, event.text.length)) : event.text.length
      field.text = field.text.slice(0, start) + event.text + field.text.slice(end)
      field.selectionStart = field.selectionEnd = start + cursor
      field.characterBoundsStart = 0
      field.characterBounds = []
      target.textUpdate({ updateRangeStart: start, text: event.text,
        selectionStart: field.selectionStart, selectionEnd: field.selectionEnd })
      if (composition) {
        composition.length = event.text.length
        if (event.phase === "commit") {
          active.composition = undefined
          target.compositionEnd(false)
        }
      }
      this.scheduleSnapshot()
    }
  }

  dispose(): void {
    if (this.disposed) return
    const active = this.active
    this.disposed = true
    this.active = undefined
    if (active || this.scheduled) this.addon.setWindowTextInput(null)
    if (active) this.deactivate(active)
  }

  private registerFocus(node: HostNode, field: Field): FocusConnection {
    const { target } = field
    return this.focus.register(node, {
      textInput: true,
      setFocused: focused => {
        if (focused) this.setActive(field)
        else if (this.active?.field === field) this.setActive(undefined)
      },
      onTab: (reverse, event) => textInputTab(target, reverse, event),
      onKeyDown: event => target.keyDown?.(event),
      onCopy: () => target.mode === "stream" && this.isComposing() ? undefined : target.copy?.(),
      isComposing: () => this.isComposing(),
    })
  }

  private connectEditor(node: HostNode, field: Field): TextInputConnection {
    const connection = this.registerFocus(node, field)
    const changed = () => { if (this.active?.field === field) this.scheduleSnapshot() }
    return {
      get text() { return field.text },
      get selectionStart() { return field.selectionStart },
      get selectionEnd() { return field.selectionEnd },
      updateText(start, end, text) {
        field.text = field.text.slice(0, start) + text + field.text.slice(end)
        field.characterBoundsStart = 0
        field.characterBounds = []
        changed()
      },
      updateSelection(start, end) {
        if (field.selectionStart === start && field.selectionEnd === end) return
        field.selectionStart = start
        field.selectionEnd = end
        changed()
      },
      updateControlBounds(box) {
        if (sameBounds(field.controlBounds, box)) return
        field.controlBounds = box
        changed()
      },
      updateSelectionBounds(box) {
        if (sameBounds(field.selectionBounds, box)) return
        field.selectionBounds = box
        changed()
      },
      updateCharacterBounds(start, boxes) {
        if (field.characterBoundsStart === start && boxes.length === field.characterBounds.length &&
            boxes.every((box, index) => sameBounds(field.characterBounds[index], box))) return
        field.characterBoundsStart = start
        field.characterBounds = boxes
        changed()
      },
      focus: connection.focus,
      blur: connection.blur,
      dispose: connection.dispose,
    }
  }

  private positionStream(field: Field, target: TextInputStreamTarget): void {
    if (this.active?.field !== field) return
    const control = field.bounds()
    const caret = textInputCaretBounds(target, control, field.transformBounds)
    if (sameBounds(field.controlBounds, control) && sameBounds(field.selectionBounds, caret)) return
    field.controlBounds = control
    field.selectionBounds = caret
    if (field.characterBounds.length > 0) field.characterBounds = new Array<Bounds>(field.characterBounds.length).fill(caret)
    this.scheduleSnapshot()
  }

  private deactivate(active: Activation): void {
    const { field } = active
    const { target } = field
    if (isComposing(active)) {
      if (target.mode === "stream") {
        setText(field, "")
        field.selectionStart = field.selectionEnd = 0
        target.onPreedit?.(undefined)
      } else target.compositionEnd(true)
    }
    target.setFocused?.(false)
  }

  private setActive(field: Field | undefined): void {
    if (this.disposed || this.active?.field === field) return
    const previous = this.active
    const next = field ? { id: this.nextId++, field, revision: 0 } : undefined
    this.active = next
    if (previous) this.deactivate(previous)
    if (next && this.active === next) {
      next.field.controlBounds = next.field.bounds()
      next.field.selectionBounds = undefined
      next.field.characterBoundsStart = 0
      next.field.characterBounds = []
      const { target } = next.field
      target.setFocused?.(true)
      if (target.mode === "stream") this.positionStream(next.field, target)
    }
    this.scheduleSnapshot()
  }

  private acknowledge(id: number, revision: number): Activation | undefined {
    const active = this.active
    if (!active || active.id !== id || revision <= active.revision) return
    active.revision = revision
    this.scheduleSnapshot()
    return active
  }

  private scheduleSnapshot(): void {
    if (this.scheduled || this.disposed) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (this.disposed) return
      try {
        const active = this.active
        if (!active) {
          this.addon.setWindowTextInput(null)
          return
        }
        const { field } = active
        this.addon.setWindowTextInput({
          id: active.id, revision: active.revision,
          stream: field.target.mode === "stream",
          text: field.text, selectionStart: field.selectionStart, selectionEnd: field.selectionEnd,
          controlBounds: field.controlBounds, selectionBounds: field.selectionBounds,
          characterBoundsStart: field.characterBoundsStart, characterBounds: field.characterBounds,
        })
      } catch (error) {
        this.fail(error)
      }
    })
  }
}
