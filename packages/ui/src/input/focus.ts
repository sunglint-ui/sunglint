import { signal, untracked } from "../runtime/reactive"
import type { HostNode, OverlayNode } from "../runtime/tree-nodes"
import { interactionOf, resolveTabIndex } from "../runtime/views"
import type { KeyInputEvent } from "./events"
import { initialFocusModelState, publishedFocus, stepFocusModel, type FocusModelEvent, type FocusModelState } from "./focus-state"
import type { ShortcutContext } from "./shortcuts"

export interface FocusTarget {
  /** The focused view receives editing or terminal input. */
  readonly textInput?: boolean
  setFocused(focused: boolean, fromSurfaceBlur: boolean, reverseTab?: boolean): void
  /** Move between focus stops inside a target. Return true to handle Tab. */
  onTab?(reverse: boolean, event?: KeyInputEvent): boolean
  onKeyDown?(event: KeyInputEvent): void
  onKeyUp?(event: KeyInputEvent): void
  onCopy?(): string | undefined
  isComposing?(): boolean
}

export interface FocusConnection {
  focus(origin?: "pointer" | "keyboard"): void
  blur(): void
  dispose(): void
}

interface FocusSurface {
  isFocused(): boolean
  focus(): void
  blur(): void
  wrapTab?: boolean
}

export interface FocusInteraction {
  focusOrder(): readonly HostNode[]
  /** Stable logical order until scene membership or order changes. */
  focusSequence?(): readonly HostNode[]
  focusAllowed(node: HostNode): boolean
  overlayKeyDown(event: KeyInputEvent): void
  overlayBlur(): void
  contextMenuFor(node: HostNode): boolean
  onNodeFocusChange?(node: HostNode, focused: boolean, focusVisible: boolean): void
}

interface Entry {
  node: HostNode
  target: FocusTarget
}

export class SceneFocus {
  private readonly entries = new Map<HostNode, Entry>()
  private orders?: WeakMap<readonly HostNode[], { targets: Entry[]; indices: Map<Entry, number> }>
  private state: FocusModelState<OverlayNode, Entry> = initialFocusModelState
  private readonly surfaceFocusedNow = () => this.surface.isFocused()
  private readonly candidates = { canFocus: (entry: Entry) => this.canFocus(entry), first: () => this.nextTarget(false) }
  private readonly focused = signal<HostNode | undefined>(undefined)
  private readonly keyboard = signal(true)
  // Target callbacks can interrupt a transition between losing A and acquiring B.
  // Only a delivered gain owes a loss, even if the logical decision already names B.
  private notified?: Entry
  private pointerFocus = false
  private get active(): Entry | undefined { return this.state.active }
  private get disposed(): boolean { return this.state.kind === "disposed" }

  constructor(
    private readonly surface: FocusSurface,
    private readonly interaction: FocusInteraction,
    private readonly onShortcut?: (context: ShortcutContext) => void,
  ) {}

  register(node: HostNode, target: FocusTarget): FocusConnection {
    if (this.disposed) {
      return { focus: () => {}, blur: () => {}, dispose: () => {} }
    }
    if (this.entries.has(node)) throw new Error("A Rect can register one focus target.")
    const entry = { node, target }
    this.entries.set(node, entry)
    this.orders = undefined
    node.accessibilityObservation?.invalidate()
    return {
      focus: origin => {
        if (this.disposed || !this.canFocus(entry)) return
        this.dispatch({ type: "focus", entry, origin })
      },
      blur: () => this.dispatch({ type: "blur", entry }),
      dispose: () => { if (this.entries.get(node) === entry) this.remove(node) },
    }
  }

  hasTarget(node: HostNode): boolean {
    return this.entries.has(node)
  }

  focusedNode(): HostNode | undefined {
    return this.focused.get()
  }

  focusVisibleNode(): HostNode | undefined {
    const focused = this.focused.get()
    return this.keyboard.get() || this.active?.target.textInput ? focused : undefined
  }

  focusNode(node: HostNode): boolean {
    if (this.disposed) return false
    const entry = this.entries.get(node)
    if (!this.canFocus(entry)) return false
    this.dispatch({ type: "focus", entry })
    return this.active === entry
  }

  remove(node: HostNode): void {
    const entry = this.entries.get(node)
    if (!entry) return
    this.entries.delete(node)
    this.orders = undefined
    this.dispatch({ type: "remove", entry })
    node.accessibilityObservation?.invalidate()
  }

  reconcile(modals: readonly OverlayNode[]): void {
    this.dispatch({ type: "reconcile", modals, candidates: this.candidates, surfaceFocused: this.surfaceFocusedNow })
  }

  clearFocus(): void {
    this.dispatch({ type: "focus" })
  }

  surfaceFocused(reverse = false, suppressDefault = false): void {
    const candidates = reverse ? { ...this.candidates, first: () => this.nextTarget(true) } : this.candidates
    this.dispatch({ type: "surface-focus", candidates, suppressDefault: suppressDefault || this.pointerFocus }, reverse)
  }

  surfaceBlur(deferDeactivate?: (callback: () => void) => void): void {
    if (this.disposed) return
    const old = publishedFocus(this.state, true)
    this.dispatch({ type: "surface-blur" })
    if (this.disposed) return
    if (old) deferDeactivate?.(() => {
      if (this.state.kind === "active" && this.state.blurred && this.active === old && !this.surface.isFocused()) {
        this.dispatch({ type: "activate" })
      }
    })
    this.interaction.overlayBlur()
  }

  copyText(): string | undefined {
    if (!this.disposed && this.surface.isFocused() && this.canFocus(this.active)) return this.active.target.onCopy?.()
  }

  keyDown(event: KeyInputEvent): void {
    if (this.disposed || event.defaultPrevented || event.isComposing || this.active?.target.isComposing?.()) return
    this.dispatch({ type: "keyboard" })
    if (this.disposed) return
    this.interaction.overlayKeyDown(event)
    if (this.disposed || event.defaultPrevented) return
    if ((event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) &&
        this.canFocus(this.active) && this.interaction.contextMenuFor(this.active.node)) {
      event.preventDefault()
      return
    }
    if (event.key === "Tab") {
      if (this.canFocus(this.active) && this.active.target.onTab?.(event.shiftKey, event)) {
        event.preventDefault()
        return
      }
      if (this.shortcut(event)) return
      const modal = this.state.modals.length > 0
      const target = this.nextTarget(event.shiftKey, this.active, modal || this.surface.wrapTab)
      if (target || modal) {
        event.preventDefault()
        this.dispatch({ type: "activate", entry: target }, event.shiftKey)
      }
    } else {
      if (this.canFocus(this.active)) this.active.target.onKeyDown?.(event)
      this.shortcut(event)
    }
  }

  keyUp(event: KeyInputEvent): void {
    if (this.disposed || event.defaultPrevented || event.isComposing || this.active?.target.isComposing?.()) return
    if (this.canFocus(this.active)) this.active.target.onKeyUp?.(event)
  }

  private shortcut(event: KeyInputEvent): boolean {
    if (!event.defaultPrevented && this.onShortcut && this.surface.isFocused()) {
      this.onShortcut({
        event,
        inTextInput: this.canFocus(this.active) && this.active.target.textInput === true,
        inModal: this.state.modals.length > 0,
      })
    }
    return event.defaultPrevented
  }

  dispose(): void {
    if (this.disposed) return
    this.dispatch({ type: "dispose" })
    for (const node of this.entries.keys()) node.accessibilityObservation?.invalidate()
    this.entries.clear()
    this.orders = undefined
  }

  private canFocus(entry: Entry | undefined): entry is Entry {
    return entry !== undefined && this.entries.get(entry.node) === entry && this.interaction.focusAllowed(entry.node)
  }

  private isTabbable(entry: Entry): boolean {
    return untracked(() => resolveTabIndex(interactionOf(entry.node.spec)?.tabIndex)) !== -1
  }

  private nextTarget(reverse: boolean, from?: Entry, wrap = false): Entry | undefined {
    const sequence = this.interaction.focusSequence?.()
    let order = sequence && this.orders?.get(sequence)
    if (!order) {
      const targets: Entry[] = []
      const indices = new Map<Entry, number>()
      for (const node of sequence ?? this.interaction.focusOrder()) {
        const entry = this.entries.get(node)
        if (entry) { indices.set(entry, targets.length); targets.push(entry) }
      }
      order = { targets, indices }
      if (sequence) (this.orders ??= new WeakMap()).set(sequence, order)
    }
    const { targets, indices } = order
    const step = reverse ? -1 : 1
    const start = from && this.canFocus(from) ? indices.get(from) : undefined
    let index = start ?? (reverse ? targets.length : -1)
    for (let n = 0; n < targets.length; n++) {
      index += step
      if (index < 0 || index >= targets.length) {
        if (!wrap) break
        index = reverse ? targets.length - 1 : 0
      }
      const entry = targets[index]
      if (this.canFocus(entry) && this.isTabbable(entry)) return entry
    }
  }

  /** Publish the decision first. A reentrant transition supersedes the rest of this delivery. */
  private dispatch(event: FocusModelEvent<OverlayNode, Entry>, reverseTab?: boolean): void {
    const previous = this.state
    if (previous.kind === "disposed") return
    const { state, effects } = stepFocusModel(previous, event)
    if (this.state !== previous || (state === previous && !effects.length && event.type !== "surface-focus")) return
    this.state = state
    const before = this.notified
    const after = publishedFocus(state, true)
    const changedOrigin = state.kind === "active" && previous.keyboard !== state.keyboard
    if (changedOrigin) this.keyboard.set(state.keyboard)
    if (this.state !== state) return
    if (event.type === "surface-blur") {
      this.publishFocused(undefined)
      if (this.state !== state) return
    }
    if (before !== after) {
      this.notified = undefined
      before?.target.setFocused(false, event.type === "surface-blur")
      if (this.state !== state) return
      if (after) {
        this.notified = after
        after.target.setFocused(true, false, reverseTab)
        if (this.state !== state) return
      }
    }
    const published = after && publishedFocus(state, this.surface.isFocused())
    this.publishFocused(published?.node)
    if (this.state !== state) return
    if (changedOrigin && before === after && published && !published.target.textInput) {
      this.notifyNodeFocus(published.node, true)
      if (this.state !== state) return
    }
    if (effects[0] === "blur-surface") this.surface.blur()
    if (effects[0] !== "focus-surface") return
    const pointerFocus = this.pointerFocus
    this.pointerFocus = !after
    try {
      this.surface.focus()
    } finally {
      this.pointerFocus = pointerFocus
    }
    if (this.state !== state) return
    if (!this.surface.isFocused()) this.dispatch({ type: "activate" })
    else this.publishFocused(after?.node)
  }

  private isNodeFocusVisible(node: HostNode): boolean {
    return Boolean(this.keyboard.get() || this.entries.get(node)?.target.textInput)
  }

  private notifyNodeFocus(node: HostNode, focused: boolean): void {
    const focusVisible = focused ? this.isNodeFocusVisible(node) : false
    this.interaction.onNodeFocusChange?.(node, focused, focusVisible)
  }

  private publishFocused(next: HostNode | undefined): void {
    const previous = untracked(() => this.focused.get())
    if (previous === next) return
    this.focused.set(next)
    if (previous) this.notifyNodeFocus(previous, false)
    if (next && untracked(() => this.focused.get()) === next) this.notifyNodeFocus(next, true)
  }
}
