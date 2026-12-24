import type { Bounds, DragPayloadItem, DropEffect, DroppedFile, InputModifiers, Point, Size, WheelSampleMeta } from "@sunglint/ui"
import {
  bindTextInputHost, PointerSession, readPointerState, SceneFocus, textInputTab, type DragOverPayload, type DropPayload,
  type EditorTextServices, type FocusConnection,
  type HostNode, type SceneInput, type SceneInteraction, type TextEditorTarget,
  type TextInputConnection, type TextInputTarget, type ViewHost,
} from "@sunglint/ui/host"

type Modifiers = Partial<InputModifiers>
export type KeyOptions = Modifiers & { repeat?: boolean }

export interface TestDragOverOptions {
  readonly types?: readonly string[]
  readonly items?: readonly DragPayloadItem[]
}

export interface TestDropOptions {
  readonly types?: readonly string[]
  readonly files?: readonly DroppedFile[]
  readonly text?: string
  readonly data?: Readonly<Record<string, string>>
}

export class HeadlessInput implements SceneInput {
  readonly focus: SceneFocus
  readonly pointer: PointerSession
  private activeText?: { target: TextInputTarget; commit(text: string): void }

  constructor(
    private readonly interaction: SceneInteraction,
    private readonly size: () => Size,
    private readonly text: EditorTextServices,
    readonly openLink: (url: string) => void,
  ) {
    this.focus = new SceneFocus({ isFocused: () => true, focus() {}, blur() {}, wrapTab: true }, interaction)
    this.pointer = new PointerSession(interaction, {
      contains: point => this.inside(point),
      clearFocus: () => this.focus.clearFocus(),
    })
  }

  viewHost(node: HostNode, bounds: () => Bounds, transformBounds?: (bounds: Bounds) => Bounds): ViewHost {
    return {
      text: this.text,
      clientBounds: bounds,
      toClientBounds: transformBounds,
      isFocused: () => true,
      registerFocus: target => this.focus.register(node, target),
      textInput: bindTextInputHost(
        target => this.connectEditor(node, target),
        target => ({ ...this.registerText(node, target, text => target.onCommit(text)), reposition() {} }),
      ),
    }
  }

  hover(point?: Point, modifiers?: Modifiers): void {
    if (point) this.pointer.move({ pointerId: 1, point, state: readPointerState(modifiers ?? {}) })
    else this.pointer.leave()
  }

  click(point: Point, modifiers?: Modifiers): boolean {
    const state = readPointerState(modifiers ?? {})
    const sample = { pointerId: 1, point, state }
    const handled = this.pointer.down({ ...sample, state: { ...state, buttons: 1 } }, 0)
    if (handled) this.pointer.up(sample, 0)
    return handled
  }

  drag(from: Point, to: Point, modifiers?: Modifiers): boolean {
    const state = readPointerState(modifiers ?? {})
    const pressed = { pointerId: 1, point: from, state: { ...state, buttons: 1 } }
    const handled = this.pointer.down(pressed, 0)
    if (this.pointer.capturedId === pressed.pointerId) {
      this.pointer.move({ ...pressed, point: to })
      this.pointer.up({ pointerId: pressed.pointerId, point: to, state }, 0)
    }
    return handled
  }

  scroll(point: Point, delta: number | Point, modifiers?: Modifiers, meta?: WheelSampleMeta): boolean {
    return this.inside(point) && this.interaction.scroll(point, delta, "pixel", readPointerState(modifiers ?? {}), meta)
  }

  contextMenu(point: Point): boolean {
    return this.inside(point) && this.interaction.contextMenuAt(point)
  }

  dragOver(point: Point, options: TestDragOverOptions = {}, modifiers?: Modifiers): DropEffect {
    if (!this.inside(point) || !this.interaction.dragOver) return "none"
    const payload: DragOverPayload = {
      types: options.types ?? [],
      items: options.items ?? [],
    }
    return this.interaction.dragOver(point, payload, readPointerState(modifiers ?? {}))
  }

  dragLeave(): void {
    this.interaction.dragLeave?.()
  }

  drop(point: Point, options: TestDropOptions = {}, modifiers?: Modifiers): boolean {
    if (!this.inside(point) || !this.interaction.dropAt) return false
    const files = options.files ?? []
    const data = options.data ?? {}
    const types = options.types ?? [
      ...(files.length > 0 ? ["Files"] : []),
      ...(options.text !== undefined ? ["text/plain"] : []),
      ...Object.keys(data),
    ]
    const payload: DropPayload = {
      types,
      files,
      text: options.text,
      getData: type => (type === "text/plain" && options.text !== undefined ? options.text : data[type] ?? ""),
    }
    return this.interaction.dropAt(point, payload, readPointerState(modifiers ?? {}))
  }

  pressKey(key: string, options: KeyOptions = {}): boolean {
    let prevented = false
    const state = readPointerState(options)
    this.focus.keyDown({
      ...state, key, repeat: options.repeat ?? false,
      get defaultPrevented() { return prevented },
      preventDefault() { prevented = true },
    })
    let upPrevented = false
    if (!options.repeat) {
      this.focus.keyUp({
        ...state, key, repeat: false,
        get defaultPrevented() { return upPrevented },
        preventDefault() { upPrevented = true },
      })
    }
    if (prevented) return true
    const target = this.activeText?.target
    if (!target || target.mode === "stream" || target.isComposing() || state.altKey || state.ctrlKey || state.metaKey) return false
    const command = key === "Backspace" ? "deleteBackward" : key === "Delete" ? "deleteForward" : undefined
    return command !== undefined && (target.command?.(command) ?? false)
  }

  typeText(text: string): boolean {
    if (!text || !this.activeText) return false
    const { target, commit } = this.activeText
    if (target.mode !== "stream" && target.isComposing()) return false
    commit(text)
    return true
  }

  private inside({ x, y }: Point): boolean {
    const { width, height } = this.size()
    return x >= 0 && y >= 0 && x < width && y < height
  }

  private registerText(node: HostNode, target: TextInputTarget, commit: (text: string) => void): FocusConnection {
    const field = { target, commit }
    return this.focus.register(node, {
      textInput: true,
      setFocused: focused => {
        if (focused) this.activeText = field
        else if (this.activeText === field) this.activeText = undefined
        target.setFocused?.(focused)
      },
      onTab: (reverse, event) => textInputTab(target, reverse, event),
      onKeyDown: event => target.keyDown?.(event),
      onCopy: () => target.copy?.(),
      isComposing: () => target.mode !== "stream" && target.isComposing(),
    })
  }

  private connectEditor(node: HostNode, target: TextEditorTarget): TextInputConnection {
    let text = ""
    let selectionStart = 0
    let selectionEnd = 0
    const connection = this.registerText(node, target, inserted => {
      const start = selectionStart
      text = text.slice(0, start) + inserted + text.slice(selectionEnd)
      selectionStart = selectionEnd = start + inserted.length
      target.textUpdate({ updateRangeStart: start, text: inserted, selectionStart, selectionEnd })
    })
    return {
      ...connection,
      get text() { return text },
      get selectionStart() { return selectionStart },
      get selectionEnd() { return selectionEnd },
      updateText(start, end, value) { text = text.slice(0, start) + value + text.slice(end) },
      updateSelection(start, end) {
        selectionStart = start
        selectionEnd = end
      },
      updateControlBounds() {},
      updateSelectionBounds() {},
      updateCharacterBounds() {},
    }
  }
}
