import type { Bounds } from "../runtime/views"
import type { KeyInputEvent } from "./events"
import type { FocusConnection } from "./focus"

/** Text positions are UTF-16 offsets. Bounds are in host client coordinates. */
export interface TextInputConnection extends FocusConnection {
  readonly text: string
  readonly selectionStart: number
  readonly selectionEnd: number
  updateText(start: number, end: number, text: string): void
  updateSelection(start: number, end: number): void
  updateControlBounds(bounds: Bounds): void
  updateSelectionBounds(bounds: Bounds): void
  updateCharacterBounds(start: number, bounds: readonly Bounds[]): void
}

export interface TextInputUpdate {
  readonly updateRangeStart: number
  readonly text: string
  readonly selectionStart: number
  readonly selectionEnd: number
}

export type TextInputCommand = "insertLineBreak" | "undo" | "redo" |
  "deleteBackward" | "deleteForward" | "deleteWordBackward" | "deleteWordForward"

interface TextInputHandlers {
  readonly label: string
  setFocused?(focused: boolean): void
  /** Return true to handle Tab or Shift+Tab before focus traversal. */
  onTab?(reverse: boolean, event?: KeyInputEvent): boolean
  keyDown?(event: KeyInputEvent): void
  command?(command: TextInputCommand): boolean
  copy?(): string | undefined
  cut?(): void
  paste?(text: string): void
}

export interface TextEditorTarget extends TextInputHandlers {
  readonly mode?: "editor"
  isComposing(): boolean
  textUpdate(update: TextInputUpdate): void
  compositionStart(): void
  compositionEnd(canceled: boolean): void
  characterBounds(start: number, end: number): void
  reposition(): void
}

export interface TextInputPreedit {
  readonly text: string
  /** Selection offsets in the preedit, counted in UTF-16 code units. */
  readonly selectionStart: number
  readonly selectionEnd: number
}

export interface TextInputStreamTarget extends TextInputHandlers {
  readonly mode: "stream"
  onCommit(text: string): void
  /** Receives undefined when preedit ends, independently of whether text was committed. */
  onPreedit?(preedit: TextInputPreedit | undefined): void
  /** The IME caret in the view's local coordinates. */
  caretBounds?(): Bounds | undefined
}

export type TextInputTarget = TextEditorTarget | TextInputStreamTarget

export interface TextInputStreamConnection extends FocusConnection {
  reposition(): void
}

export interface TextInputHost {
  connect(target: TextEditorTarget): TextInputConnection | undefined
  connect(target: TextInputStreamTarget): TextInputStreamConnection
  connect(target: TextInputTarget): TextInputConnection | TextInputStreamConnection | undefined
}

/** @internal Share the connection overloads across host adapters. */
export function bindTextInputHost(
  editor: (target: TextEditorTarget) => TextInputConnection | undefined,
  stream: (target: TextInputStreamTarget) => TextInputStreamConnection,
): TextInputHost {
  function connect(target: TextEditorTarget): TextInputConnection | undefined
  function connect(target: TextInputStreamTarget): TextInputStreamConnection
  function connect(target: TextInputTarget): TextInputConnection | TextInputStreamConnection | undefined
  function connect(target: TextInputTarget) {
    return target.mode === "stream" ? stream(target) : editor(target)
  }
  return { connect }
}

/** @internal Route Tab through an explicit handler or a stream's normal key handler. */
export function textInputTab(target: TextInputTarget, reverse: boolean, event?: KeyInputEvent): boolean {
  if (target.onTab) return target.onTab(reverse, event)
  if (target.mode !== "stream" || !event) return false
  target.keyDown?.(event)
  return event.defaultPrevented
}

/** @internal Preserve the distinction between committed input and clipboard paste. */
export function textInputPaste(target: TextInputTarget, text: string): void {
  if (target.mode === "stream" && !text) return
  if (target.paste) target.paste(text)
  else if (target.mode === "stream") target.onCommit(text)
}

/** @internal Transform a stream's caret to host client coordinates. */
export function textInputCaretBounds(target: TextInputStreamTarget, control: Bounds, transform?: (bounds: Bounds) => Bounds): Bounds {
  const local = target.caretBounds?.()
  if (!local) return control
  return transform?.(local) ?? { ...local, x: control.x + local.x, y: control.y + local.y }
}
