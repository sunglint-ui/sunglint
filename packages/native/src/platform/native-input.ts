import type { Bounds, Point, PointerButton, ShortcutContext } from "@sunglint/ui"
import {
  PointerSession, readPointerState, SceneFocus, type EditorTextServices, type HostNode, type PointerCoalescedSample,
  type PointerSample, type PointerState, type SceneInput, type SceneInteraction, type ViewHost, type WheelSampleMeta,
} from "@sunglint/ui/host"
import type { WindowCommands, WindowInputEvent, WindowKeyEvent, WindowMetrics, WindowPointerEvent } from "../gpu/addon"
import { dragItemsFromPaths, droppedFileFromPath } from "./file-drop"
import { NativeTextInput } from "../text/native-text-input"

const buttonBits = [1, 4, 2, 8, 16] as const
const defaultPointerId = 1

function toPointerButton(button: number): PointerButton | undefined {
  return button === 0 || button === 1 || button === 3 || button === 4 ? button : undefined
}

export class NativeInput implements SceneInput {
  readonly focus: SceneFocus
  readonly pointer: SceneInput["pointer"]
  private readonly editor: NativeTextInput
  private readonly session: PointerSession

  constructor(
    private readonly addon: Pick<WindowCommands, "setWindowTextInput" | "writeWindowClipboard" | "setWindowCursor" | "openWindowURL">,
    private readonly interaction: SceneInteraction,
    private readonly metrics: () => WindowMetrics,
    private readonly text: EditorTextServices,
    fail: (error: unknown) => void,
    private readonly dismiss?: () => void,
    onShortcut?: (context: ShortcutContext) => void,
    /** Where overlays take the pointer, which may be beyond the window. */
    private readonly overlays: () => readonly Bounds[] = () => [],
  ) {
    this.focus = new SceneFocus({ isFocused: () => metrics().focused, focus() {}, blur() {}, wrapTab: true }, interaction, onShortcut)
    this.editor = new NativeTextInput(addon, this.focus, fail)
    this.session = new PointerSession(interaction, {
      contains: point => this.inside(point),
      clearFocus: () => this.focus.clearFocus(),
      setCursor: cursor => this.addon.setWindowCursor(cursor ?? "default"),
    })
    this.pointer = {
      reconcile: changed => this.session.reconcile(changed),
      removeTarget: target => this.session.removeTarget(target),
      dispose: () => {
        try { this.session.dispose() } finally { this.editor.dispose() }
      },
    }
  }

  viewHost(node: HostNode, bounds: () => Bounds, transformBounds?: (bounds: Bounds) => Bounds): ViewHost {
    return {
      text: this.text,
      textInput: this.editor.forView(node, bounds, transformBounds),
      isFocused: () => this.metrics().focused,
      registerFocus: target => this.focus.register(node, target),
      clientBounds: bounds,
      toClientBounds: transformBounds,
    }
  }

  openLink(href: string): void {
    this.addon.openWindowURL(href)
  }

  focusChanged(focused: boolean): void {
    if (focused) {
      // Native OS window activation (startup / Cmd+Tab) restores prior focus without
      // auto-focusing the first tabbable control when nothing was focused (`autoFocus={false}`).
      this.focus.surfaceFocused(false, true)
    } else {
      this.session.cancel()
      this.session.leave()
      this.focus.surfaceBlur()
    }
  }

  handle(event: WindowInputEvent): void {
    if (event.type === "keydown" || event.type === "keyup") {
      if (event.type === "keydown") this.editor.dispatch(event, () => this.keyDown(event))
      else this.editor.dispatch(event, () => this.keyUp(event))
      return
    }
    if (event.type === "textcommand" && event.id === undefined && event.command === "copy") this.copySelection()
    else if (event.type === "textedit" || event.type === "textcommand" || event.type === "textbounds" || event.type === "textinput") {
      this.editor.handle(event)
    }
    else if (event.type === "wheel") {
      this.scrollWheel(event.x, event.y, event.deltaX ?? 0, event.deltaY, readPointerState(event), {
        timestamp: event.timestamp,
        precise: event.precise,
        inverted: event.inverted,
        phase: event.phase,
        momentumPhase: event.momentumPhase,
      })
    } else if (event.type === "wheelbatch") {
      const { samples } = event
      const stride = event.sampleStride ?? 4
      const state = readPointerState(event)
      for (let index = 0; index + stride <= samples.length; index += stride) {
        this.scrollWheel(samples[index], samples[index + 1], samples[index + 2], samples[index + 3], state, {
          timestamp: stride === 5 ? samples[index + 4] : undefined,
          precise: event.precise,
          inverted: event.inverted,
          phase: event.phase,
          momentumPhase: event.momentumPhase,
        })
      }
    } else if (event.type === "gesture") {
      const point = { x: event.x, y: event.y }
      if (!this.inside(point)) return
      this.interaction.trackpadGesture?.({
        kind: event.kind,
        point,
        delta: event.delta,
        phase: event.phase,
        timestamp: event.timestamp ?? (typeof performance !== "undefined" ? performance.now() : Date.now()),
        state: readPointerState(event),
        source: "trackpad",
      })
    } else if (event.type === "filedrag") {
      const point = { x: event.x ?? 0, y: event.y ?? 0 }
      if (!this.inside(point)) {
        this.interaction.dragLeave?.()
        return
      }
      const paths = event.paths ?? []
      this.interaction.dragOver?.(point, {
        types: paths.length > 0 ? ["Files"] : [],
        items: dragItemsFromPaths(paths),
      }, readPointerState(event))
    } else if (event.type === "filedragleave") {
      this.interaction.dragLeave?.()
    } else if (event.type === "filedrop") {
      const point = { x: event.x ?? 0, y: event.y ?? 0 }
      const paths = event.paths ?? []
      if (!this.inside(point) || paths.length === 0) {
        this.interaction.dragLeave?.()
        return
      }
      this.interaction.dropAt?.(point, {
        types: ["Files"],
        files: paths.map(droppedFileFromPath),
        getData: () => "",
      }, readPointerState(event))
    } else {
      const pointerEvent = event
      this.editor.dispatch(pointerEvent, () => this.handlePointer(pointerEvent))
    }
  }

  private scrollWheel(
    x: number, y: number, deltaX: number, deltaY: number, state: PointerState, meta?: WheelSampleMeta,
  ): void {
    const point = { x, y }
    if (!this.inside(point)) return
    const delta = state.shiftKey && deltaX === 0 ? { x: deltaY, y: 0 } : { x: deltaX, y: deltaY }
    this.interaction.scroll(point, delta, "pixel", state, meta)
  }

  private keyDown(event: WindowKeyEvent): void {
    let prevented = false
    this.focus.keyDown({
      ...event,
      get defaultPrevented() { return prevented },
      preventDefault() { prevented = true },
    })
    if (!prevented && event.key === "Escape" && !this.editor.isComposing()) this.dismiss?.()
    const copyModifier = process.platform === "darwin" ? event.metaKey : event.ctrlKey && !event.altKey
    if (!prevented && copyModifier && event.key.toLowerCase() === "c") this.copySelection()
  }

  private keyUp(event: WindowKeyEvent): void {
    let prevented = false
    this.focus.keyUp({
      ...event,
      get defaultPrevented() { return prevented },
      preventDefault() { prevented = true },
    })
  }

  private copySelection(): void {
    const text = this.focus.copyText()
    if (text !== undefined) this.addon.writeWindowClipboard(text)
  }

  private handlePointer(event: WindowPointerEvent): void {
    const pointerId = event.pointerId ?? defaultPointerId
    if (event.type === "pointercancel") {
      this.session.cancel(pointerId)
      this.session.leave()
      return
    }
    if (event.type === "pointerleave") {
      this.session.leave()
      return
    }
    const { x, y, button } = event
    const point = { x, y }
    if (event.type === "pointerdown" && button === 2) {
      if (this.inside(point) && this.interaction.contextMenuAt(point)) this.session.cancel()
      return
    }
    const capturedButtons = this.session.buttons
    const buttonBit = buttonBits[button] ?? 0
    const state = readPointerState(event, event.type === "pointerdown" ? capturedButtons | buttonBit :
      event.type === "pointerup" ? capturedButtons & ~buttonBit : capturedButtons)
    let coalesced: PointerCoalescedSample[] | undefined
    if (event.type === "pointermove") {
      if (event.coalescedSamples && event.coalescedSamples.length >= 3) {
        coalesced = []
        for (let i = 0; i + 2 < event.coalescedSamples.length; i += 3) {
          coalesced.push({
            point: { x: event.coalescedSamples[i], y: event.coalescedSamples[i + 1] },
            timestamp: event.coalescedSamples[i + 2],
          })
        }
      } else if (event.coalescedPositions && event.coalescedPositions.length >= 2) {
        for (let i = 0; i + 1 < event.coalescedPositions.length && this.session.trackingDragThreshold; i += 2) {
          this.session.trackMovement(pointerId, { x: event.coalescedPositions[i], y: event.coalescedPositions[i + 1] })
        }
      }
    }
    const pointerType = event.pointerType ?? "mouse"
    const sample: PointerSample = {
      pointerId,
      pointerType,
      isPrimary: pointerId === defaultPointerId,
      timestamp: event.timestamp,
      pressure: event.pressure,
      tiltX: event.tiltX,
      tiltY: event.tiltY,
      coalesced,
      point,
      state,
      hover: pointerType !== "touch",
    }
    if (event.type === "pointerdown") {
      const normalized = toPointerButton(button)
      if (normalized !== undefined) this.session.down(sample, normalized)
    } else if (event.type === "pointermove") {
      this.session.move(sample)
    } else {
      const normalized = toPointerButton(button)
      if (normalized !== undefined) this.session.up(sample, normalized)
    }
  }

  private inside(point: Point): boolean {
    const { width, height, visible } = this.metrics()
    return visible && [{ x: 0, y: 0, width, height }, ...this.overlays()].some(area =>
      point.x >= area.x && point.y >= area.y && point.x < area.x + area.width && point.y < area.y + area.height)
  }
}
