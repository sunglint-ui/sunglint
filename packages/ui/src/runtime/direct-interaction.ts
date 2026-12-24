/**
 * Full DirectDraw `SceneInteraction` controller over Rust's 2D BVH (`SharedSceneBackend`).
 */
import { monotonicNow } from "../input/clock"
import {
  readPointerState,
  type ClickTarget, type ContextMenuEvent, type DragOverEvent, type DropEffect, type DropEvent,
  type HoverInputEvent, type InputModifiers, type KeyInputEvent, type PointerButton, type PointerCursor,
  type PointerInputEvent, type PointerState, type ScrollUnit, type ViewInteraction, type WheelInputEvent,
  type WheelSampleMeta,
} from "../input/events"
import type { FocusConnection, FocusTarget } from "../input/focus"
import {
  connectInteract, EVENT_SUB_BIT,
  SUB_BLUR, SUB_CLICK, SUB_CONTEXT_MENU, SUB_DRAG_OVER, SUB_DROP, SUB_FOCUS, SUB_FOCUS_IN, SUB_FOCUS_OUT, SUB_GESTURE,
  SUB_KEY_DOWN, SUB_KEY_UP, SUB_POINTER_CANCEL, SUB_POINTER_DOWN, SUB_POINTER_ENTER, SUB_POINTER_LEAVE,
  SUB_POINTER_MOVE, SUB_POINTER_UP, SUB_WHEEL,
  type InteractAriaSpec, type InteractGestureEvent, type InteractInput, type InteractionEventMap,
  type InteractionEventType, type InteractionTarget, type SubscribePointerOptions,
} from "../input/interact"
import type { DragOverPayload, DropPayload, HitPathEntry, PointerTarget, SceneInteraction } from "../input/interaction"
import type { AccessibilityInteraction, AccessibilityProps, AccessibilityRole } from "./accessibility"
import { TrackpadGestureSession, type TrackpadGestureSample } from "../input/trackpad-gesture-session"
import type { DirectScrollCoordinator } from "../render/direct-scroll"
import type { DirectParagraphSelectionCoordinator } from "../render/direct-selection"
import {
  computeDirectWindowDragRegions, directAccessibilityBounds, directFocusAllowed,
  directFocusSequence, directOverlayBlur, directOverlayHasInteractiveContent, directOverlayKeyDown,
  directOverlayLayerAt, directOutsidePointerDown, directSpatialWorldBounds, isDirectNodeHitBlocked,
  queryDirectSpatial, type DirectOverlayStackState,
} from "../render/direct-spatial"
import type { ViewHost } from "./host"
import { batch, signal, untracked, type ReadonlySignal, type Signal } from "./reactive"
import {
  createNodeAppearanceResolver, hoverGroupOf, type DirectResolvedAppearance, type NodeAppearanceState,
} from "./node-appearance"
import { createViewConnectionManager } from "./view-connections"
import { remainingScroll, wheelDistance } from "./scroll"
import { HG_BOUNDS_H, HG_BOUNDS_W, SOA_GEO_STRIDE, soaHandleChunk, soaHandleSlot } from "./soa-store"
import {
  HIT_FILTER_ANY, HIT_FILTER_CONTEXT_MENU, HIT_FILTER_POINTER, HIT_FILTER_SCROLL, LOCATE_OUT_WORDS,
  PRES_FLAG_HIT_CONTEXT_MENU, PRES_FLAG_HIT_POINTER, PRES_FLAG_HIT_SURFACE, SPATIAL_OUT_WORDS, WORLD_BOUNDS_OUT_WORDS,
  type SharedSceneBackend,
} from "./shared-scene-bridge"
import type { SharedCutoverState } from "./shared-layout-cutover"
import type { HostNode, OverlayNode } from "./tree-nodes"
import {
  attachFocusHandle, focusedStateOf, interactionOf, pressedStateOf, viewStatesOf,
  type Bounds, type InteractionProps, type Point, type Size, type ViewStateStyle,
} from "./views"

export type { DirectResolvedAppearance }

const unmodifiedPointer = readPointerState({})
const ignoreDefault = () => {}
const alwaysFalseSignal: ReadonlySignal<boolean> = { get: () => false }
const emptyLocateResult = Object.freeze({ position: Object.freeze({ x: 0, y: 0 }), size: Object.freeze({ width: 0, height: 0 }), inside: false })
const emptyOverlayStack: DirectOverlayStackState = { ordered: [], interactive: [], modalOverlays: [], topModal: undefined }

const validRoles = new Set<string>([
  "text", "heading", "img", "button", "link", "switch", "checkbox", "radio", "slider", "progressbar",
  "textbox", "spinbutton", "combobox", "option", "tab", "menuitem", "tree", "treeitem",
  "navigation", "menu", "tablist", "tabpanel", "listbox", "radiogroup", "dialog",
])

interface DirectNodeInteract {
  input: InteractInput
  cleanup?: () => void
  mask: number
  pointerButtonsMask: number
  capturedButton?: PointerButton
  listeners: Map<InteractionEventType, Set<(event: any) => void>>
  cursor?: PointerCursor
  ariaSpec?: InteractAriaSpec
}

interface DirectNodeState extends NodeAppearanceState {
  interact?: DirectNodeInteract
  pointer?: PointerTarget
  hasPointerTarget?: boolean
  focusConnection?: FocusConnection
  focusRef?: InteractionProps["focusRef"]
  cursor?: PointerCursor
}

const clickTargetOf = (node: HostNode): ClickTarget => ({ id: node.spec.props.id, anchor: node.registeredAnchor })
const drawNeedsViewInteraction = (node: HostNode): boolean =>
  node.spec.kind === "rect" && typeof node.spec.props.draw === "function" && node.spec.props.draw.length >= 3

function sugarSubMask(input: InteractionProps | undefined): number {
  if (!input) return 0
  let mask = 0
  if (input.onClick) mask |= SUB_CLICK
  if (input.onContextMenu) mask |= SUB_CONTEXT_MENU
  if (input.onKeyDown) mask |= SUB_KEY_DOWN
  if (input.onKeyUp) mask |= SUB_KEY_UP
  if (input.onFocus) mask |= SUB_FOCUS
  if (input.onBlur) mask |= SUB_BLUR
  if (input.onPointerEnter) mask |= SUB_POINTER_ENTER
  if (input.onPointerLeave) mask |= SUB_POINTER_LEAVE
  if (input.onWheel) mask |= SUB_WHEEL
  if (input.onDragOver) mask |= SUB_DRAG_OVER
  if (input.onDrop) mask |= SUB_DROP
  return mask
}

function buttonsToBitmask(buttons: readonly (PointerButton | 2)[] | undefined): number {
  if (!buttons || buttons.length === 0) return 1
  let mask = 0
  for (const b of buttons) mask |= 1 << b
  return mask
}

function hasStaticPointerProps(node: HostNode, input = interactionOf(node.spec), states = viewStatesOf(node.spec)): boolean {
  if (node.spec.kind === "paragraph") {
    if (node.spec.props.selectable !== false) return true
    const runs = node.spec.props.runs
    if (runs) for (let i = 0; i < runs.length; i++) if (runs[i].href) return true
  }
  return Boolean(input?.cursor || input?.onClick || states?.hover || pressedStateOf(states) || drawNeedsViewInteraction(node))
}

/** True iff `node` statically declares a pointer target without needing `DirectNodeState`. */
export function nodeHasDirectPointerTarget(node: HostNode): boolean {
  const input = interactionOf(node.spec)
  return Boolean(input?.interact) || hasStaticPointerProps(node, input)
}

export interface DirectInteractionHost {
  readonly getBackend: () => SharedSceneBackend
  readonly getRoot: () => HostNode
  readonly getViewport: () => Readonly<Size>
  readonly getOverlayBounds: () => Readonly<Bounds> | undefined
  readonly getCutover: () => SharedCutoverState | undefined
  readonly removePointerTarget: (target: PointerTarget) => void
  readonly focus: {
    register(node: HostNode, target: FocusTarget): FocusConnection
    hasTarget(node: HostNode): boolean
    remove(node: HostNode): void
    focusedNode?(): HostNode | undefined
    focusVisibleNode?(): HostNode | undefined
  }
  readonly viewHost: (node: HostNode, bounds: () => Bounds, transformBounds?: (bounds: Bounds) => Bounds) => ViewHost
  readonly promoteStatePresentation?: (
    node: HostNode, transform: ViewStateStyle["transform"], opacity: number | undefined, snap: boolean,
  ) => void
  readonly hasFocusTarget?: (node: HostNode) => boolean
  readonly getDirectScroll: () => DirectScrollCoordinator
  readonly getDirectSelection: () => DirectParagraphSelectionCoordinator
  readonly wake: () => void
}

export interface DirectInteractionController extends Omit<SceneInteraction, "focusSequence">, AccessibilityInteraction {
  syncNode(node: HostNode): boolean
  disconnect(node: HostNode): void
  refreshNodeInteract(node: HostNode): boolean
  nodeHitFlags(node: HostNode): number
  isNodeHovered(node: HostNode): boolean
  isNodePressed(node: HostNode): boolean
  resolveNodeAppearance(node: HostNode): DirectResolvedAppearance
  getNodeViewInteraction(node: HostNode): ViewInteraction
  activeStatePresentation(node: HostNode): ViewStateStyle | undefined
  promoteDirtyStatePresentations(dirtyNodes: Iterable<HostNode>): boolean
  prepareDirectConnections(): boolean
  publishDirectConnections(
    surfaceChanged: boolean, geometryChanged: boolean, movedNodes?: readonly HostNode[], movedOverlays?: readonly OverlayNode[],
  ): void
  setOverlayStack(stack: DirectOverlayStackState): void
  invalidateDirectFocusOrder(): void
  takeOrderChanged(): boolean
  clearDirectState(emitLeave?: boolean): void
  removeDirectNode(node: HostNode): void
  locateDirectNode(node: HostNode, point: Point): { readonly position: Point; readonly size: { width: number; height: number }; readonly inside: boolean }
  windowDragRegions(): readonly Bounds[]
}

export function createDirectInteraction(host: DirectInteractionHost): DirectInteractionController {
  let hitOut = new Uint32Array(64)
  const locateOut = new Float32Array(LOCATE_OUT_WORDS)
  const boundsOut = new Float32Array(WORLD_BOUNDS_OUT_WORDS)
  const spatialOut = new Float64Array(SPATIAL_OUT_WORDS)

  const liveBackend = (): SharedSceneBackend | undefined => {
    const b = host.getBackend()
    return b.disposed ? undefined : b
  }

  function runHitTest(backend: SharedSceneBackend, x: number, y: number, filterMask: number): number {
    let count = backend.hitTest(x, y, filterMask, hitOut)
    while (count >= hitOut.length && hitOut.length < 4096) {
      hitOut = new Uint32Array(hitOut.length * 2)
      count = backend.hitTest(x, y, filterMask, hitOut)
    }
    return count
  }

  const nodeStates = new Map<HostNode, DirectNodeState>()
  const targetToNode = new WeakMap<PointerTarget, HostNode>()
  const downButtonMasks = new WeakMap<(event: any) => void, number>()
  const mainVpBox: Bounds = { x: 0, y: 0, width: 0, height: 0 }
  const trackpadGestures = new TrackpadGestureSession()

  const hoveredNodes = new Set<HostNode>(), pressedNodes = new Set<HostNode>(), focusedGroups = new Set<HostNode>()
  const nextHoverList: HostNode[] = [], nextHoverSet = new Set<HostNode>()
  const leftHoverList: HostNode[] = [], enteredHoverList: HostNode[] = []

  let hoverMoveCount = 0, focusGroupCount = 0
  let focusGroupsDirty = false, pointerTargetsChanged = false
  let activeDrag: { node: HostNode; point: Point; payload: DragOverPayload; modifiers: InputModifiers } | undefined
  let lastHoverPoint: Point | undefined, lastHoverState: PointerState = unmodifiedPointer
  let overlayStack: DirectOverlayStackState = emptyOverlayStack
  let directSequence: readonly HostNode[] | undefined, directOrderDirty = true, directOrderChanged = false

  const markNodePaintDirty = (node: HostNode): void => { host.getCutover()?.markPaintDirty(node) }
  const getParentForNode = (node: HostNode): HostNode | undefined =>
    (node.sharedHandle ? host.getCutover()?.handleToParent.get(node.sharedHandle) : undefined) ?? node.layoutParent

  function viewportForNode(ov: OverlayNode | undefined): Readonly<Bounds> {
    const vp = host.getViewport()
    mainVpBox.width = vp.width; mainVpBox.height = vp.height
    if (!ov) return mainVpBox
    const ovBounds = host.getOverlayBounds()
    return !ov.spec.props.clipToContent && ovBounds ? ovBounds : mainVpBox
  }

  function getOrCreateState(node: HostNode): DirectNodeState {
    let st = nodeStates.get(node)
    if (!st) {
      st = { node, isFocused: host.focus.focusedNode?.() === node, isPressed: pressedNodes.has(node), wasPressed: false, tracksHover: false }
      nodeStates.set(node, st)
    }
    return st
  }

  function ensureInteractiveState(node: HostNode): DirectNodeState | undefined {
    const existing = nodeStates.get(node)
    if (existing) return existing
    const input = interactionOf(node.spec), states = viewStatesOf(node.spec), props = node.spec.props
    const needsState =
      hasStaticPointerProps(node, input, states) || (node.spec.kind === "rect" && node.spec.props.connect !== undefined) ||
      hoverGroupOf(node) !== undefined || props.groupHover !== undefined || props.groupFocusWithin !== undefined ||
      props.groupActive !== undefined || props.groupDisabled !== undefined ||
      Boolean(input && (input.interact !== undefined || input.tabIndex !== undefined || input.focusRef !== undefined || sugarSubMask(input) !== 0)) ||
      Boolean(states && (focusedStateOf(states) || states.focusVisible || states.disabled))
    return needsState ? getOrCreateState(node) : undefined
  }

  const effectiveSubMask = (node: HostNode, st?: DirectNodeState, input = interactionOf(node.spec)): number =>
    ((st ?? nodeStates.get(node))?.interact?.mask ?? 0) | sugarSubMask(input)

  function nodeHasPointerTarget(node: HostNode, st = nodeStates.get(node)): boolean {
    if (hasStaticPointerProps(node) || st?.cursor || st?.interact?.cursor) return true
    return ((st?.interact?.mask ?? 0) & (SUB_POINTER_DOWN | SUB_POINTER_MOVE | SUB_POINTER_UP | SUB_POINTER_CANCEL | SUB_CLICK)) !== 0
  }

  function nodeTracksHover(node: HostNode, st = nodeStates.get(node)): boolean {
    if (st?.tracksHover) return true
    return Boolean(hoverGroupOf(node) !== undefined || viewStatesOf(node.spec)?.hover || drawNeedsViewInteraction(node) ||
      (effectiveSubMask(node, st) & (SUB_POINTER_ENTER | SUB_POINTER_LEAVE)) !== 0)
  }

  function computeWorldBounds(node: HostNode, local?: Bounds): Bounds {
    const repo = viewConnections.repositioningBounds(node, local)
    if (repo) return repo
    const backend = liveBackend()
    if (backend && queryDirectSpatial(node, backend, spatialOut)) {
      return directSpatialWorldBounds(node, spatialOut, local)
    }
    const b = node.bounds
    return local ? { x: b.x + local.x, y: b.y + local.y, width: local.width, height: local.height } : { x: b.x, y: b.y, width: b.width, height: b.height }
  }

  function emitInteract<K extends InteractionEventType>(st: DirectNodeState | undefined, type: K, event: InteractionEventMap[K]): boolean {
    const subs = st?.interact?.listeners.get(type)
    if (!subs || subs.size === 0) return false
    const btnBit = type === "pointerdown" ? (1 << (event as PointerInputEvent).button) : 0
    const list = subs.size === 1 ? subs : [...subs]
    let delivered = false
    for (const fn of list) {
      if (btnBit && ((downButtonMasks.get(fn) ?? 1) & btnBit) === 0) continue
      delivered = true
      fn(event)
    }
    return delivered
  }

  function notifyInteractDisabledChanged(st: DirectNodeState): void {
    if (st.disabledRevision) st.disabledRevision.set(untracked(() => st.disabledRevision!.get()) + 1)
    markNodePaintDirty(st.node)
    if (!st.node.exiting) syncFocus(st)
    host.wake()
  }

  function syncInteractAria(st: DirectNodeState, ci: DirectNodeInteract): void {
    const spec = ci.ariaSpec, prevDisabled = Boolean(st.node.interactAria?.disabled)
    if (!spec || !spec.role || !validRoles.has(spec.role)) {
      if (st.node.interactAria !== undefined) {
        st.node.interactAria = undefined
        st.node.accessibilityObservation?.invalidate()
        if (prevDisabled) notifyInteractDisabledChanged(st)
      }
      return
    }
    const onPress = spec.onPress ?? ((ci.mask & (SUB_CLICK | SUB_POINTER_DOWN)) !== 0 ? () => {
      const { width, height } = st.node.bounds, center: Point = { x: width / 2, y: height / 2 }, wb = computeWorldBounds(st.node)
      emitInteract(st, "click", {
        target: clickTargetOf(st.node), currentTarget: clickTargetOf(st.node), position: center,
        canvasPosition: { x: wb.x + center.x, y: wb.y + center.y }, size: { width, height },
        altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, stopPropagation: ignoreDefault, preventDefault: ignoreDefault,
      })
    } : undefined)
    const a11y: AccessibilityProps = {
      role: spec.role as AccessibilityRole, label: spec.label ?? "", disabled: spec.disabled, checked: spec.checked,
      selected: spec.selected, expanded: spec.expanded, current: spec.current, level: spec.level,
      min: spec.valuemin, max: spec.valuemax, step: spec.step, value: spec.valuetext ?? spec.valuenow,
      liveRegion: spec.liveRegion, onPress, onExpand: spec.onExpand, onSetValue: spec.onSetValue, onAdjust: spec.onAdjust,
    }
    st.node.interactAria = a11y
    st.node.accessibilityObservation?.invalidate()
    if (prevDisabled !== Boolean(a11y.disabled)) notifyInteractDisabledChanged(st)
  }

  function teardownInteract(st: DirectNodeState): void {
    const ci = st.interact
    if (!ci) return
    if (st.isPressed && st.pointer) host.removePointerTarget(st.pointer)
    const hadMove = (ci.mask & SUB_POINTER_MOVE) !== 0
    st.interact = undefined
    if (st.node.interactAria) { st.node.interactAria = undefined; st.node.accessibilityObservation?.invalidate() }
    const cleanup = ci.cleanup
    ci.cleanup = undefined
    cleanup?.()
    if (hadMove && (ci.mask & SUB_POINTER_MOVE) !== 0) { hoverMoveCount--; ci.mask &= ~SUB_POINTER_MOVE }
    ci.listeners.clear()
  }

  function syncInteract(st: DirectNodeState): void {
    const nextInteract = interactionOf(st.node.spec)?.interact
    if (st.interact?.input === nextInteract) return
    teardownInteract(st)
    if (!nextInteract) return
    const ci: DirectNodeInteract = { input: nextInteract, mask: 0, pointerButtonsMask: 0, listeners: new Map() }
    st.interact = ci

    let syncingMount = true
    const onListenersChanged = (reconcile: boolean): void => {
      const prevMove = (ci.mask & SUB_POINTER_MOVE) !== 0
      let mask = 0, btnMask = 0
      for (const [type, set] of ci.listeners) {
        if (set.size === 0) continue
        mask |= EVENT_SUB_BIT[type]
        if (type === "pointerdown") for (const fn of set) btnMask |= downButtonMasks.get(fn) ?? 1
      }
      ci.mask = mask; ci.pointerButtonsMask = btnMask
      const nextMove = (mask & SUB_POINTER_MOVE) !== 0
      if (prevMove !== nextMove) hoverMoveCount += nextMove ? 1 : -1
      if (ci.ariaSpec) syncInteractAria(st, ci)
      if (reconcile && st.interact === ci && !st.node.exiting) {
        reconcileNodeState(st, false); markNodePaintDirty(st.node); host.wake()
      }
    }

    const target: InteractionTarget = {
      on: <K extends InteractionEventType>(type: K, listener: (event: InteractionEventMap[K]) => void, options?: K extends "pointerdown" ? SubscribePointerOptions : undefined) => {
        let set = ci.listeners.get(type)
        if (!set) ci.listeners.set(type, set = new Set())
        const fn = listener as (event: any) => void
        if (type === "pointerdown") downButtonMasks.set(fn, buttonsToBitmask((options as SubscribePointerOptions | undefined)?.buttons))
        set.add(fn)
        if (!syncingMount) onListenersChanged(true)
        let active = true
        return () => {
          if (!active) return
          active = false
          const cur = ci.listeners.get(type)
          if (!cur) return
          cur.delete(fn)
          if (cur.size === 0) ci.listeners.delete(type)
          onListenersChanged(!syncingMount)
        }
      },
      focus: (origin = "keyboard") => {
        if (st.node.exiting) return false
        if (!st.focusConnection && !host.focus.hasTarget(st.node)) syncFocus(st, true)
        st.focusConnection?.focus(origin)
        return host.focus.focusedNode?.() === st.node
      },
      blur: () => { st.focusConnection?.blur() },
      bounds: () => computeWorldBounds(st.node),
      setCursor: cursor => {
        ci.cursor = cursor
        const resolved = interactionOf(st.node.spec)?.cursor ?? cursor
        if (st.cursor !== resolved) { st.cursor = resolved; pointerTargetsChanged = true }
      },
      setAria: spec => { ci.ariaSpec = spec; syncInteractAria(st, ci) },
    }
    ci.cleanup = connectInteract(target, nextInteract)
    syncingMount = false
    onListenersChanged(false)
  }

  function isAncestorOrSelfNode(ancestor: HostNode, descendant: HostNode | undefined): boolean {
    for (let cur = descendant; cur && cur.overlay === ancestor.overlay; cur = getParentForNode(cur)) if (cur === ancestor) return true
    return false
  }

  const appearanceResolver = createNodeAppearanceResolver({
    getState: node => nodeStates.get(node),
    getOrCreateState,
    getParent: getParentForNode,
    isHovered: node => hoveredNodes.has(node),
    ensureFocusWithinGroup: (parent, pState) => {
      if (!pState.focusWithinState) {
        const initialFocused = isAncestorOrSelfNode(parent, untracked(() => host.focus.focusedNode?.()))
        pState.focusWithinState = signal(initialFocused)
        if (initialFocused) focusedGroups.add(parent)
        focusGroupCount++; focusGroupsDirty = true
      }
      return pState.focusWithinState
    },
    focusedNode: () => host.focus.focusedNode?.(),
    focusVisibleNode: () => host.focus.focusVisibleNode?.(),
    markPaintDirty: markNodePaintDirty,
    markFocusOrderDirty: () => { directOrderDirty = true },
    promoteStatePresentation: host.promoteStatePresentation,
    wake: host.wake,
  })

  const viewConnections = createViewConnectionManager({
    getRoot: host.getRoot,
    getBackend: liveBackend,
    viewHost: host.viewHost,
    computeWorldBounds,
    onConnectAttached: node => { const st = nodeStates.get(node); if (st) disposeFocus(st) },
  })

  function disposeFocus(st: DirectNodeState): boolean {
    if (st.focusRef) { attachFocusHandle(st.focusRef, undefined); st.focusRef = undefined }
    if (!st.focusConnection) return false
    st.focusConnection.dispose()
    st.focusConnection = undefined
    return true
  }

  function syncFocus(st: DirectNodeState, forceRegister = false): void {
    const { node } = st, input = interactionOf(node.spec), mask = effectiveSubMask(node, st, input)
    const wantsFocus = forceRegister || Boolean(host.getDirectSelection().wantsFocus(node) ||
      (mask & (SUB_KEY_DOWN | SUB_KEY_UP | SUB_FOCUS | SUB_BLUR | SUB_CONTEXT_MENU)) !== 0 ||
      input?.tabIndex !== undefined || input?.focusRef !== undefined)
    if (!wantsFocus) { disposeFocus(st); return }
    if (!st.focusConnection && !host.focus.hasTarget(node)) {
      st.focusConnection = host.focus.register(node, {
        setFocused: (focused, _fromBlur, reverseTab) => host.getDirectSelection().onFocusChange(node, focused, reverseTab),
        onTab: reverse => host.getDirectSelection().onTab(node, reverse),
        onKeyDown: event => {
          const latestInput = interactionOf(node.spec)
          if ((effectiveSubMask(node, st, latestInput) & SUB_KEY_DOWN) !== 0) { latestInput?.onKeyDown?.(event); emitInteract(st, "keydown", event) }
          else host.getDirectSelection().onKeyDown(node, event)
        },
        onKeyUp: event => { interactionOf(node.spec)?.onKeyUp?.(event); emitInteract(st, "keyup", event) },
        onCopy: () => host.getDirectSelection().onCopy(node),
      })
    }
    const nextRef = input?.focusRef
    if (!st.focusConnection || !nextRef) { if (st.focusRef) { attachFocusHandle(st.focusRef, undefined); st.focusRef = undefined }; return }
    if (st.focusRef === nextRef) return
    if (st.focusRef) attachFocusHandle(st.focusRef, undefined)
    st.focusRef = nextRef
    const conn = st.focusConnection
    attachFocusHandle(nextRef, {
      focus: () => { conn.focus("keyboard"); return host.focus.focusedNode?.() === node },
      blur: () => conn.blur(),
      isFocused: () => st.isFocused,
    })
  }

  function setNodePressed(node: HostNode, st: DirectNodeState, pressed: boolean): void {
    if (st.isPressed === pressed) return
    st.isPressed = pressed
    st.pressedState?.set(pressed)
    if (pressed) pressedNodes.add(node)
    else pressedNodes.delete(node)
    const cut = host.getCutover(), h = node.sharedHandle
    if (cut && h && (pressedStateOf(viewStatesOf(node.spec)) || drawNeedsViewInteraction(node))) {
      cut.markPaintDirty(node); host.wake()
    }
  }

  function getOrCreatePointerTarget(node: HostNode, st?: DirectNodeState): PointerTarget {
    const state = st ?? getOrCreateState(node)
    if (state.pointer) return state.pointer
    let lazyInteraction: ViewInteraction | undefined
    const dispatchPointerStream = (event: PointerInputEvent) => {
      const ci = state.interact
      if (ci) {
        if (event.type === "down") ci.capturedButton = event.button
        else if (event.type === "up" || event.type === "cancel") ci.capturedButton = undefined
      }
      emitInteract(state, event.type === "down" ? "pointerdown" : event.type === "move" ? "pointermove" : event.type === "up" ? "pointerup" : "pointercancel", event)
    }
    const target: PointerTarget = {
      get id() { return node.spec.props.id },
      get anchor() { return node.registeredAnchor },
      get interaction(): ViewInteraction {
        return lazyInteraction ??= {
          get hovered() { return (state.hoverState ??= signal(hoveredNodes.has(node))) },
          get pressed() { return (state.pressedState ??= signal(state.isPressed)) },
          get focused() { return (state.focusState ??= signal(state.isFocused)) },
          get focusVisible() { return (state.focusVisibleState ??= signal(state.isFocused && untracked(() => host.focus.focusVisibleNode?.() === node))) },
        }
      },
      cursorAt(point: Point) {
        const own = state.cursor ?? interactionOf(node.spec)?.cursor ?? state.interact?.cursor
        if (own) return own
        const sel = host.getDirectSelection()
        if (sel.linksAt(node, locateNode(node, point).position)) return "pointer"
        if (sel.hasSelection(node)) return "text"
        for (let p = node.layoutParent; p; p = p.layoutParent) {
          const pSt = nodeStates.get(p), cur = pSt?.cursor ?? interactionOf(p.spec)?.cursor ?? pSt?.interact?.cursor
          if (cur) return cur
        }
        return undefined
      },
      setPressed: pressed => setNodePressed(node, state, pressed),
      acceptsButton(button: PointerButton): boolean {
        if (state.pointer !== target) return false
        const sel = host.getDirectSelection()
        if (button === 0 && Boolean(sel.hasSelection(node) || sel.hasVisibleLinks(node) ||
            pressedStateOf(viewStatesOf(node.spec)) || (effectiveSubMask(node, state) & SUB_CLICK) !== 0)) return true
        const ci = state.interact
        return Boolean(ci && (ci.mask & SUB_POINTER_DOWN) !== 0 && (ci.pointerButtonsMask & (1 << button)) !== 0)
      },
      pointerHandler(button: PointerButton) {
        if (state.pointer !== target) return undefined
        const ci = state.interact
        if (ci && (((ci.mask & SUB_POINTER_DOWN) !== 0 && (ci.pointerButtonsMask & (1 << button)) !== 0) ||
            (ci.capturedButton === button && (ci.mask & (SUB_POINTER_MOVE | SUB_POINTER_UP | SUB_POINTER_CANCEL)) !== 0))) return dispatchPointerStream
        if (button === 0) {
          const sel = host.getDirectSelection()
          if (sel.hasSelection(node) || sel.hasVisibleLinks(node)) return event => sel.handlePointer(node, event)
        }
        return undefined
      },
      focusOnPress: () => { if (!state.focusConnection) return false; state.focusConnection.focus("pointer"); return true },
      prepareClick(point: Point) {
        let path: HostNode[] | undefined
        for (let cur: HostNode | undefined = node; cur && cur.overlay === node.overlay; cur = cur.layoutParent) {
          if ((effectiveSubMask(cur) & SUB_CLICK) !== 0) (path ??= []).push(cur)
        }
        if (!path) return undefined
        const sourceTarget = clickTargetOf(node), clickPath = path
        return (ptrState: PointerState) => {
          const { altKey, ctrlKey, metaKey, shiftKey } = ptrState
          let stopped = false
          const stopPropagation = () => { stopped = true }
          for (let i = 0; i < clickPath.length; i++) {
            const cur = clickPath[i], cut = host.getCutover(), h = cur.sharedHandle
            if (!cut || !h || cut.handleToNode.get(h) !== cur) continue
            if (cur === node ? isDirectNodeHitBlocked(cur, liveBackend(), false, getParentForNode) : cur.exiting) continue
            const curInput = interactionOf(cur.spec), curSt = nodeStates.get(cur)
            if ((effectiveSubMask(cur, curSt, curInput) & SUB_CLICK) === 0) continue
            const { position, size } = locateNode(cur, point)
            const ev = {
              target: sourceTarget, currentTarget: cur === node ? sourceTarget : clickTargetOf(cur),
              position, size, canvasPosition: point, altKey, ctrlKey, metaKey, shiftKey, stopPropagation, preventDefault: ignoreDefault,
            }
            curInput?.onClick?.(ev)
            emitInteract(curSt, "click", ev)
            if (stopped) break
          }
        }
      },
      allowed(): boolean {
        const backend = liveBackend(), cut = host.getCutover(), h = node.sharedHandle
        if (state.pointer !== target || !backend || !cut || !h || cut.handleToNode.get(h) !== node || !nodeHasPointerTarget(node, state)) return false
        if (isDirectNodeHitBlocked(node, backend, true, getParentForNode)) return false
        return directFocusAllowed(node, backend, overlayStack, getParentForNode)
      },
      locate(point: Point) {
        const hit = locateNode(node, point), sel = host.getDirectSelection()
        return hit.inside && !sel.hasSelection(node) && sel.hasVisibleLinks(node) ? { ...hit, inside: sel.linksAt(node, hit.position) } : hit
      },
    }
    state.pointer = target
    targetToNode.set(target, node)
    return target
  }

  function disposePointerTarget(st: DirectNodeState, markChanged: boolean): void {
    const old = st.pointer
    if (!old) return
    st.pointer = undefined; st.isPressed = false; st.pressedState?.set(false); pressedNodes.delete(st.node)
    host.removePointerTarget(old)
    if (markChanged) pointerTargetsChanged = true
  }

  function reconcileNodeState(st: DirectNodeState, includeInteractMount: boolean): void {
    if (includeInteractMount) syncInteract(st)
    const { node } = st, states = viewStatesOf(node.spec)
    const needsDrawSignals = drawNeedsViewInteraction(node)
    const needsEagerHoverSignal = Boolean(hoverGroupOf(node) !== undefined || needsDrawSignals)
    const mask = effectiveSubMask(node, st)
    const needsHoverTracking = needsEagerHoverSignal || Boolean(states?.hover) || (mask & (SUB_POINTER_ENTER | SUB_POINTER_LEAVE)) !== 0
    if (needsEagerHoverSignal) st.hoverState ??= signal(hoveredNodes.has(node))
    else if (!states?.hover && st.hoverState) { const prev = st.hoverState; st.hoverState = undefined; prev.set(false) }
    if (needsHoverTracking !== st.tracksHover) {
      st.tracksHover = needsHoverTracking
      if (!needsHoverTracking) hoveredNodes.delete(node)
      pointerTargetsChanged = true
    }
    if (pressedStateOf(states) || needsDrawSignals) st.pressedState ??= signal(st.isPressed)
    if (focusedStateOf(states) || needsDrawSignals) st.focusState ??= signal(st.isFocused)
    if (states?.focusVisible || needsDrawSignals) {
      st.focusVisibleState ??= signal(st.isFocused && untracked(() => host.focus.focusVisibleNode?.() === node))
    }
    if (((st.interact?.mask ?? 0) & (SUB_FOCUS_IN | SUB_FOCUS_OUT)) !== 0) {
      if (!st.focusWithinState) { st.focusWithinState = signal(false); focusGroupCount++; focusGroupsDirty = true }
    } else if (hoverGroupOf(node) === undefined && st.focusWithinState) {
      const prev = st.focusWithinState; st.focusWithinState = undefined; focusGroupCount--; focusedGroups.delete(node); prev.set(false)
    }
    appearanceResolver.syncGroupRules(st)
    if (st.disabledRevision) st.disabledRevision.set(untracked(() => st.disabledRevision!.get()) + 1)
    const resolvedCursor = interactionOf(node.spec)?.cursor ?? st.interact?.cursor
    if (st.cursor !== resolvedCursor) { st.cursor = resolvedCursor; pointerTargetsChanged = true }
    if (activeDrag?.node === node && (mask & (SUB_DRAG_OVER | SUB_DROP)) === 0) activeDrag = undefined
    const hasPointer = nodeHasPointerTarget(node, st)
    if (hasPointer !== Boolean(st.hasPointerTarget)) {
      st.hasPointerTarget = hasPointer
      pointerTargetsChanged = true
    }
    if (!hasPointer) disposePointerTarget(st, true)
    viewConnections.sync(node)
    syncFocus(st)
  }

  function syncNode(node: HostNode): boolean {
    if (node.exiting || node.overlay?.exiting) return false
    const st = ensureInteractiveState(node)
    if (!st) return false
    reconcileNodeState(st, true)
    return true
  }

  function disconnect(node: HostNode): void {
    const st = nodeStates.get(node)
    if (st) {
      teardownInteract(st); disposePointerTarget(st, true)
      if (hoveredNodes.delete(node)) st.hoverState?.set(false)
      if (disposeFocus(st)) directOrderDirty = true
    }
    viewConnections.disconnect(node)
  }

  function refreshNodeInteract(node: HostNode): boolean {
    if (node.exiting) return false
    const st = nodeStates.get(node) ?? (interactionOf(node.spec)?.interact ? getOrCreateState(node) : undefined)
    if (!st) return false
    reconcileNodeState(st, true); markNodePaintDirty(node)
    return true
  }

  function nodeHitFlags(node: HostNode): number {
    const st = nodeStates.get(node), mask = effectiveSubMask(node, st)
    let flags = 0
    if (nodeHasPointerTarget(node, st)) flags |= PRES_FLAG_HIT_POINTER
    if ((mask & SUB_CONTEXT_MENU) !== 0) flags |= PRES_FLAG_HIT_CONTEXT_MENU
    if ((mask & (SUB_POINTER_ENTER | SUB_POINTER_LEAVE | SUB_POINTER_MOVE | SUB_WHEEL | SUB_DRAG_OVER | SUB_DROP | SUB_GESTURE)) !== 0 ||
        hoverGroupOf(node) !== undefined || drawNeedsViewInteraction(node)) flags |= PRES_FLAG_HIT_SURFACE
    return flags
  }

  function setOverlayStack(stack: DirectOverlayStackState): void {
    const prev = overlayStack
    overlayStack = stack
    if (prev.ordered.length !== stack.ordered.length || prev.modalOverlays.length !== stack.modalOverlays.length ||
        prev.topModal !== stack.topModal || prev.ordered.some((p, i) => p.overlay !== stack.ordered[i].overlay)) {
      directOrderDirty = true
    }
  }

  function directFocusSequenceCached(): readonly HostNode[] {
    if (directSequence && !directOrderDirty) return directSequence
    const next = directFocusSequence(host.getRoot(), overlayStack)
    directOrderDirty = false
    if (directSequence && directSequence.length === next.length && next.every((n, i) => n === directSequence![i])) return directSequence
    if (directSequence !== undefined) directOrderChanged = true
    return directSequence = next
  }

  function takeOrderChanged(): boolean {
    if (directOrderDirty) directFocusSequenceCached()
    const changed = directOrderChanged
    directOrderChanged = false
    return changed
  }

  function resolveHandleOwner(handle: number): { readonly node: HostNode; readonly overlay: OverlayNode | undefined } | undefined {
    const node = host.getCutover()?.handleToNode.get(handle)
    return node ? { node, overlay: node.overlay } : undefined
  }

  const layerAt = (point: Point): OverlayNode | undefined =>
    overlayStack.interactive.length === 0 ? undefined : directOverlayLayerAt(overlayStack, point)?.overlay

  function visitHitsInLayer(point: Point, filterMask: number, activeOverlay: OverlayNode | undefined, visit: (node: HostNode) => boolean | void): void {
    const backend = liveBackend()
    if (!backend) return
    const count = runHitTest(backend, point.x, point.y, filterMask)
    for (let i = 0; i < count; i++) {
      const owned = resolveHandleOwner(hitOut[i])
      if (!owned) continue
      if (owned.overlay !== activeOverlay) { if (activeOverlay !== undefined && owned.overlay === undefined) break; continue }
      if (visit(owned.node)) break
    }
  }

  function topHitInLayer(point: Point, filterMask: number, activeOverlay: OverlayNode | undefined, skipBlocked = false): HostNode | undefined {
    let found: HostNode | undefined
    visitHitsInLayer(point, filterMask, activeOverlay, node => {
      if (skipBlocked && isDirectNodeHitBlocked(node, liveBackend(), true, getParentForNode)) return false
      found = node; return true
    })
    return found
  }

  function directContainsHitAt(target: HostNode, point: Point): boolean {
    const activeOverlay = layerAt(point)
    if (target.overlay !== activeOverlay) return false
    const leaf = topHitInLayer(point, HIT_FILTER_ANY, activeOverlay)
    if (!leaf) return false
    if (activeOverlay && target === activeOverlay.panel && leaf.overlay === activeOverlay) return true
    for (let cur: HostNode | undefined = leaf; cur && cur.overlay === leaf.overlay; cur = cur.layoutParent) if (cur === target) return true
    return false
  }

  function locateNode(node: HostNode, point: Point): { readonly position: Point; readonly size: { width: number; height: number }; readonly inside: boolean } {
    const backend = liveBackend(), h = node.sharedHandle
    if (backend && h && backend.locateNodePoint(h, point.x, point.y, locateOut)) {
      return { position: { x: locateOut[0], y: locateOut[1] }, size: { width: locateOut[2], height: locateOut[3] }, inside: locateOut[4] !== 0 }
    }
    return emptyLocateResult
  }

  function emitHoverEdge(node: HostNode, entering: boolean, point: Point | undefined, state: PointerState): void {
    const st = nodeStates.get(node), input = interactionOf(node.spec)
    if ((effectiveSubMask(node, st, input) & (entering ? SUB_POINTER_ENTER : SUB_POINTER_LEAVE)) === 0) return
    const pt = point ?? lastHoverPoint ?? { x: 0, y: 0 }, { position, size } = locateNode(node, pt)
    const ev: HoverInputEvent = { ...state, position, canvasPosition: pt, size }
    if (entering) input?.onPointerEnter?.(ev)
    else input?.onPointerLeave?.(ev)
    emitInteract(st, entering ? "pointerenter" : "pointerleave", ev)
  }

  function dispatchUnpressedHoverMove(leaf: HostNode, point: Point, state: PointerState): void {
    let stopped = false
    const stopPropagation = () => { stopped = true }, ts = monotonicNow()
    for (let node: HostNode | undefined = leaf; node && node.overlay === leaf.overlay; node = node.layoutParent) {
      const st = nodeStates.get(node)
      if (!st || ((st.interact?.mask ?? 0) & SUB_POINTER_MOVE) === 0 || isDirectNodeHitBlocked(node, liveBackend(), true, getParentForNode)) continue
      const { position, size, inside } = locateNode(node, point)
      emitInteract(st, "pointermove", {
        ...state, type: "move", pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, timestamp: ts,
        pressure: 0, tiltX: 0, tiltY: 0, inside, dragThresholdReached: false, position, canvasPosition: point, size,
        translation: { x: 0, y: 0 }, delta: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, preventDefault: ignoreDefault, stopPropagation,
      })
      if (stopped) break
    }
  }

  function updateDirectHoverStates(leaf: HostNode | undefined, point: Point | undefined, state: PointerState): void {
    nextHoverList.length = 0; nextHoverSet.clear()
    if (leaf) {
      for (let cur: HostNode | undefined = leaf; cur && cur.overlay === leaf.overlay; cur = getParentForNode(cur)) {
        if (nodeTracksHover(cur) && !nextHoverSet.has(cur)) { nextHoverSet.add(cur); nextHoverList.push(cur) }
      }
    }
    if (nextHoverList.length === 0 && hoveredNodes.size === 0) return
    leftHoverList.length = 0; enteredHoverList.length = 0
    let needWake = false
    const setHovered = (n: HostNode, active: boolean): void => {
      if (active) hoveredNodes.add(n)
      else hoveredNodes.delete(n)
      nodeStates.get(n)?.hoverState?.set(active)
      const cut = host.getCutover(), h = n.sharedHandle
      if (cut && h && (viewStatesOf(n.spec)?.hover || drawNeedsViewInteraction(n))) {
        cut.markPaintDirty(n); needWake = true
      }
    }
    batch(() => {
      for (const prev of hoveredNodes) if (!nextHoverSet.has(prev)) { setHovered(prev, false); leftHoverList.push(prev) }
      for (let i = nextHoverList.length - 1; i >= 0; i--) {
        const cur = nextHoverList[i]
        if (!hoveredNodes.has(cur)) { setHovered(cur, true); enteredHoverList.push(cur) }
      }
    })
    if (needWake) host.wake()
    for (let i = leftHoverList.length - 1; i >= 0; i--) emitHoverEdge(leftHoverList[i], false, point, state)
    for (let i = 0; i < enteredHoverList.length; i++) emitHoverEdge(enteredHoverList[i], true, point, state)
  }

  function updateFocusGroupStates(focusedNode: HostNode | undefined): void {
    const nextList: HostNode[] = [], nextSet = new Set<HostNode>()
    for (let cur = focusedNode; cur; cur = getParentForNode(cur)) {
      if (nodeStates.get(cur)?.focusWithinState && !nextSet.has(cur)) { nextSet.add(cur); nextList.push(cur) }
    }
    const left: HostNode[] = [], entered: HostNode[] = []
    batch(() => {
      for (const prev of focusedGroups) if (!nextSet.has(prev)) { focusedGroups.delete(prev); nodeStates.get(prev)?.focusWithinState?.set(false); left.push(prev) }
      for (let i = nextList.length - 1; i >= 0; i--) {
        const cur = nextList[i]
        if (!focusedGroups.has(cur)) { focusedGroups.add(cur); nodeStates.get(cur)?.focusWithinState?.set(true); entered.push(cur) }
      }
    })
    for (let i = left.length - 1; i >= 0; i--) {
      const st = nodeStates.get(left[i])
      if (st && ((st.interact?.mask ?? 0) & SUB_FOCUS_OUT) !== 0) emitInteract(st, "focusout", { focused: false, focusVisible: false })
    }
    const visNode = host.focus.focusVisibleNode?.()
    for (let i = 0; i < entered.length; i++) {
      const st = nodeStates.get(entered[i])
      if (st && ((st.interact?.mask ?? 0) & SUB_FOCUS_IN) !== 0) emitInteract(st, "focusin", { focused: true, focusVisible: visNode !== undefined })
    }
  }

  function directOnNodeFocusChange(node: HostNode, focused: boolean, focusVisible: boolean): void {
    const st = nodeStates.get(node), wasFocused = Boolean(st?.isFocused)
    if (st) { st.isFocused = focused; st.focusState?.set(focused); st.focusVisibleState?.set(focusVisible) }
    const states = viewStatesOf(node.spec)
    if (focusedStateOf(states) || states?.focusVisible || drawNeedsViewInteraction(node)) { markNodePaintDirty(node); host.wake() }
    const input = interactionOf(node.spec), ev = { focused, focusVisible }
    if (focused) { if (!wasFocused) input?.onFocus?.(ev); emitInteract(st, "focus", ev) }
    else if (wasFocused) { input?.onBlur?.(ev); emitInteract(st, "blur", ev) }
    if (focusGroupCount > 0) { focusGroupsDirty = false; updateFocusGroupStates(untracked(() => host.focus.focusedNode?.())) }
  }

  function prepareDirectConnections(): boolean {
    if (focusGroupsDirty) { focusGroupsDirty = false; if (focusGroupCount > 0) updateFocusGroupStates(untracked(() => host.focus.focusedNode?.())) }
    const changed = pointerTargetsChanged
    pointerTargetsChanged = false
    return changed
  }

  function directPointerAcceptsPoint(node: HostNode, point: Point): boolean {
    if (!nodeHasPointerTarget(node) || isDirectNodeHitBlocked(node, liveBackend(), true, getParentForNode)) return false
    if (node.spec.kind === "paragraph" && node.spec.props.selectable === false) {
      const sel = host.getDirectSelection()
      if (!sel.hasVisibleLinks(node)) return false
      const hit = locateNode(node, point)
      return hit.inside && sel.linksAt(node, hit.position)
    }
    return true
  }

  function directHitTest(point: Point, mode: "press" | "hover" = "press", button: PointerButton = 0): PointerTarget | undefined {
    let matched: PointerTarget | undefined
    visitHitsInLayer(point, HIT_FILTER_POINTER, layerAt(point), node => {
      if (!directPointerAcceptsPoint(node, point)) return false
      const target = getOrCreatePointerTarget(node)
      if (mode === "hover" || target.acceptsButton(button)) { matched = target; return true }
    })
    return matched
  }

  function directResolveHover(point?: Point, state: PointerState = lastHoverState, captured?: PointerTarget, emitMove = false): PointerTarget | undefined {
    if (point) lastHoverPoint = point
    lastHoverState = state
    if (captured) {
      const inside = Boolean(point && captured.locate(point).inside)
      updateDirectHoverStates(inside ? targetToNode.get(captured) : undefined, point, state)
      return inside ? captured : undefined
    }
    if (!point) { updateDirectHoverStates(undefined, undefined, state); return undefined }
    let leaf: HostNode | undefined, pointerNode: HostNode | undefined
    visitHitsInLayer(point, HIT_FILTER_ANY, layerAt(point), node => {
      if (isDirectNodeHitBlocked(node, liveBackend(), true, getParentForNode)) return false
      if (!leaf) leaf = node
      if (!pointerNode && directPointerAcceptsPoint(node, point)) { pointerNode = node; return true }
    })
    updateDirectHoverStates(leaf, point, state)
    if (emitMove && hoverMoveCount > 0 && state.buttons === 0 && leaf) dispatchUnpressedHoverMove(leaf, point, state)
    return pointerNode ? getOrCreatePointerTarget(pointerNode) : undefined
  }

  function dispatchContextMenu(node: HostNode, point: Point, source: ContextMenuEvent["source"]): boolean {
    const st = nodeStates.get(node), input = interactionOf(node.spec)
    if ((effectiveSubMask(node, st, input) & SUB_CONTEXT_MENU) === 0) return false
    const { position, size, inside } = locateNode(node, point)
    if (source === "pointer" && !inside) return false
    const ev: ContextMenuEvent = { source, canvasPosition: point, position, size, preventDefault: ignoreDefault, stopPropagation: ignoreDefault }
    input?.onContextMenu?.(ev)
    emitInteract(st, "contextmenu", ev)
    return true
  }

  function directContextMenuAt(point: Point): boolean {
    if (!liveBackend()) return false
    const activeOverlay = layerAt(point)
    let handled = false
    visitHitsInLayer(point, HIT_FILTER_CONTEXT_MENU, activeOverlay, node => {
      if (dispatchContextMenu(node, point, "pointer")) { handled = true; return true }
    })
    if (handled) return true
    if (activeOverlay?.spec.props.onContextMenu) { activeOverlay.spec.props.onContextMenu(point); return true }
    return false
  }

  function directContextMenuFor(node: HostNode): boolean {
    const backend = liveBackend()
    if ((effectiveSubMask(node) & SUB_CONTEXT_MENU) === 0 || !backend) return false
    const visible = directAccessibilityBounds(node, backend, overlayStack, viewportForNode)
    return Boolean(visible && dispatchContextMenu(node, { x: visible.x, y: visible.y + visible.height }, "keyboard"))
  }

  function directHitPath(point: Point, button: PointerButton = 0): readonly HitPathEntry[] {
    const leaf = topHitInLayer(point, HIT_FILTER_ANY, layerAt(point), true)
    if (!leaf) return []
    const entries: HitPathEntry[] = []
    for (let cur: HostNode | undefined = leaf; cur && cur.overlay === leaf.overlay; cur = getParentForNode(cur)) {
      if (isDirectNodeHitBlocked(cur, liveBackend(), false, getParentForNode)) continue
      const st = nodeStates.get(cur), selfBlocked = (cur.spec.props as Record<string, unknown>).pointerEvents === "box-none"
      const ciMask = !selfBlocked ? (st?.interact?.mask ?? 0) : 0
      const hasPointer = !selfBlocked && nodeHasPointerTarget(cur, st)
      const hasPointerCapture = !selfBlocked && (ciMask & SUB_POINTER_DOWN) !== 0 && ((st?.interact?.pointerButtonsMask ?? 0) & (1 << button)) !== 0
      const isScroll = cur.spec.kind === "scroll"
      const scrollAxis: HitPathEntry["scrollAxis"] = cur.spec.kind === "scroll" ? (cur.spec.props.axis ?? "vertical") : undefined
      if (!hasPointer && !scrollAxis && (ciMask & SUB_GESTURE) === 0) continue
      const capturedNode = cur
      entries.push({
        node: capturedNode,
        isSelection: Boolean(!selfBlocked && host.getDirectSelection().hasSelection(cur) && !hasPointerCapture),
        scrollAxis,
        scrollBy: isScroll ? (dx, dy) => host.getDirectScroll().scrollBy(capturedNode, dx, dy) : undefined,
        dispatchGesture: (ciMask & SUB_GESTURE) !== 0 ? (ev: InteractGestureEvent) => { const latest = nodeStates.get(capturedNode); if (latest) emitInteract(latest, "gesture", ev) } : undefined,
        locate: pt => locateNode(capturedNode, pt),
        allowed: () => {
          const b = liveBackend(), h = capturedNode.sharedHandle
          if (!b || !h || isDirectNodeHitBlocked(capturedNode, b, !isScroll, getParentForNode)) return false
          return b.queryNodeWorldBounds(h, boundsOut)
        },
      })
    }
    return entries
  }

  function directScroll(point: Point, delta: number | Point, mode: ScrollUnit, state: PointerState = unmodifiedPointer, meta?: WheelSampleMeta): boolean {
    const requested = typeof delta === "number" ? { x: 0, y: delta } : delta
    const pixelDeltaY = requested.y * (mode === "line" ? 16 : 1)
    if (state.ctrlKey && pixelDeltaY !== 0 && trackpadGestures.handle({
      kind: "pinch", point, delta: -pixelDeltaY * 0.01, phase: "changed", timestamp: meta?.timestamp ?? monotonicNow(), state, source: "wheel",
    }, () => directHitPath(point, 0))) return true
    const hasPhaseEdge = meta?.phase !== undefined || meta?.momentumPhase !== undefined
    if ((!Number.isFinite(requested.x) || requested.x === 0) && (!Number.isFinite(requested.y) || requested.y === 0) && !hasPhaseEdge) return false
    const backend = liveBackend()
    if (!backend) return false
    const activeOverlay = layerAt(point)
    const leaf = topHitInLayer(point, HIT_FILTER_ANY, activeOverlay) ?? topHitInLayer(point, HIT_FILTER_SCROLL, activeOverlay)
    const blocksDefault = activeOverlay !== undefined && !state.ctrlKey
    if (!leaf) return blocksDefault

    let targetNode: HostNode | undefined
    for (let cur: HostNode | undefined = leaf; cur && cur.overlay === leaf.overlay; cur = getParentForNode(cur)) {
      if (((effectiveSubMask(cur) & SUB_WHEEL) !== 0 && !isDirectNodeHitBlocked(cur, liveBackend(), true, getParentForNode) && locateNode(cur, point).inside) ||
          (cur.spec.kind === "scroll" && !isDirectNodeHitBlocked(cur, liveBackend(), false, getParentForNode))) {
        targetNode = cur; break
      }
    }
    if (!targetNode) return blocksDefault
    let targetW = targetNode.bounds.width, targetH = targetNode.bounds.height
    if (targetNode.sharedHandle) {
      const g = backend.chunkViews(soaHandleChunk(targetNode.sharedHandle)).geoF32, tb = soaHandleSlot(targetNode.sharedHandle) * SOA_GEO_STRIDE
      targetW = g[tb + HG_BOUNDS_W]; targetH = g[tb + HG_BOUNDS_H]
    }
    let rx = wheelDistance(requested.x, mode, targetW), ry = wheelDistance(requested.y, mode, targetH)
    if (rx === 0 && ry === 0 && !hasPhaseEdge) return false

    const timestamp = meta?.timestamp ?? monotonicNow(), precise = meta?.precise ?? (mode === "pixel")
    const inverted = meta?.inverted ?? false, directScrollCoord = host.getDirectScroll()
    return batch(() => {
      let consumed = false
      for (let cur: HostNode | undefined = targetNode; cur && cur.overlay === targetNode.overlay; cur = cur.layoutParent) {
        let usedX = 0, usedY = 0
        if (cur.spec.kind === "scroll") {
          if (state.ctrlKey || !cur.sharedHandle) continue
          const g = backend.chunkViews(soaHandleChunk(cur.sharedHandle)).geoF32, gb = soaHandleSlot(cur.sharedHandle) * SOA_GEO_STRIDE
          const used = directScrollCoord.consumeWheel(cur, rx, ry, "pixel", g[gb + HG_BOUNDS_W], g[gb + HG_BOUNDS_H], meta)
          usedX = used.consumedX; usedY = used.consumedY
        } else {
          const st = nodeStates.get(cur), input = interactionOf(cur.spec)
          if ((effectiveSubMask(cur, st, input) & SUB_WHEEL) === 0) continue
          const { position, size } = locateNode(cur, point)
          let stopped = false
          const wheelEv: WheelInputEvent = {
            ...state, position, canvasPosition: point, size, deltaX: rx, deltaY: ry, timestamp, precise, inverted,
            phase: meta?.phase, momentumPhase: meta?.momentumPhase,
            consume(amount) { if (typeof amount === "number") usedY = amount; else { usedX = amount.x; usedY = amount.y } },
            preventDefault() { usedX = rx; usedY = ry },
            stopPropagation() { stopped = true },
          }
          if (input?.onWheel) {
            const ret = input.onWheel(wheelEv)
            if (typeof ret === "number") usedY = ret
            else if (ret && typeof ret === "object") { usedX = ret.x; usedY = ret.y }
          }
          emitInteract(st, "wheel", wheelEv)
          if (stopped) return true
        }
        const nextX = remainingScroll(rx, usedX), nextY = remainingScroll(ry, usedY)
        if (nextX === 0 && nextY === 0 && !hasPhaseEdge) return true
        consumed ||= nextX !== rx || nextY !== ry
        rx = nextX; ry = nextY
      }
      return consumed || blocksDefault
    })
  }

  function dropTargetAt(point: Point): HostNode | undefined {
    const leaf = topHitInLayer(point, HIT_FILTER_ANY, layerAt(point))
    if (!leaf) return undefined
    for (let cur: HostNode | undefined = leaf; cur && cur.overlay === leaf.overlay; cur = cur.layoutParent) {
      if ((effectiveSubMask(cur) & (SUB_DRAG_OVER | SUB_DROP)) !== 0 && !isDirectNodeHitBlocked(cur, liveBackend(), true, getParentForNode) && locateNode(cur, point).inside) return cur
    }
    return undefined
  }

  function dispatchDragOver(node: HostNode, phase: DragOverEvent["phase"], point: Point, payload: DragOverPayload, modifiers: InputModifiers): DropEffect {
    const st = nodeStates.get(node), input = interactionOf(node.spec), mask = effectiveSubMask(node, st, input)
    if ((mask & (SUB_DRAG_OVER | SUB_DROP)) === 0) return "none"
    let effect: DropEffect = phase === "leave" ? "none" : ((mask & SUB_DROP) !== 0 ? "copy" : "none")
    if ((mask & SUB_DRAG_OVER) !== 0) {
      const { position, size } = locateNode(node, point)
      const ev: DragOverEvent = {
        ...modifiers, phase, position, canvasPosition: point, size, types: payload.types, items: payload.items,
        accept(next = "copy") { effect = next }, reject() { effect = "none" },
      }
      input?.onDragOver?.(ev); emitInteract(st, "dragover", ev)
    }
    return phase === "leave" ? "none" : effect
  }

  function directDragOver(point: Point, payload: DragOverPayload, modifiers: InputModifiers = unmodifiedPointer): DropEffect {
    const hit = dropTargetAt(point), previous = activeDrag?.node
    if (previous && previous !== hit) { activeDrag = undefined; dispatchDragOver(previous, "leave", point, payload, modifiers) }
    activeDrag = hit ? { node: hit, point, payload, modifiers } : undefined
    return hit ? dispatchDragOver(hit, previous === hit ? "over" : "enter", point, payload, modifiers) : "none"
  }

  function directDragLeave(): void {
    if (!activeDrag) return
    const active = activeDrag
    activeDrag = undefined
    dispatchDragOver(active.node, "leave", active.point, active.payload, active.modifiers)
  }

  function directDropAt(point: Point, payload: DropPayload, modifiers: InputModifiers = unmodifiedPointer): boolean {
    const hit = dropTargetAt(point)
    if (activeDrag) { const active = activeDrag; activeDrag = undefined; dispatchDragOver(active.node, "leave", point, active.payload, modifiers) }
    if (!hit) return false
    const st = nodeStates.get(hit), input = interactionOf(hit.spec)
    if ((effectiveSubMask(hit, st, input) & SUB_DROP) === 0) return false
    const { position, size } = locateNode(hit, point)
    const ev: DropEvent = {
      ...modifiers, position, canvasPosition: point, size, types: payload.types, files: payload.files,
      text: payload.text, getData: payload.getData, preventDefault: ignoreDefault,
    }
    input?.onDrop?.(ev); emitInteract(st, "drop", ev)
    return true
  }

  function teardownNodeState(st: DirectNodeState, decrementFocusGroups: boolean): void {
    st.groupObs?.clear(); st.groupObs = undefined
    if (st.focusWithinState) {
      if (decrementFocusGroups) { focusGroupCount--; focusedGroups.delete(st.node) }
      st.focusWithinState.set(false); st.focusWithinState = undefined
    }
    teardownInteract(st)
    if (st.pointer) { st.hoverState?.set(false); disposePointerTarget(st, false) }
    disposeFocus(st)
  }

  function clearDirectState(emitLeave = false): void {
    let leftToNotify: HostNode[] | undefined
    const leavePoint = lastHoverPoint ?? { x: 0, y: 0 }
    if (hoveredNodes.size > 0) {
      if (emitLeave) leftToNotify = []
      for (const n of hoveredNodes) { nodeStates.get(n)?.hoverState?.set(false); leftToNotify?.push(n) }
      hoveredNodes.clear()
    }
    if (leftToNotify) for (let i = leftToNotify.length - 1; i >= 0; i--) emitHoverEdge(leftToNotify[i], false, leavePoint, unmodifiedPointer)
    if (pressedNodes.size > 0) {
      for (const n of pressedNodes) {
        const st = nodeStates.get(n)
        if (st) { st.isPressed = false; st.pressedState?.set(false); if (st.pointer) host.removePointerTarget(st.pointer) }
      }
      pressedNodes.clear()
    }
    for (const st of Array.from(nodeStates.values())) teardownNodeState(st, false)
    nodeStates.clear(); viewConnections.clear(); focusedGroups.clear()
    focusGroupCount = hoverMoveCount = 0; focusGroupsDirty = pointerTargetsChanged = false
    activeDrag = lastHoverPoint = directSequence = undefined
    trackpadGestures.dispose()
    host.getCutover()?.clearInteractiveStates()
    overlayStack = emptyOverlayStack; directOrderDirty = true
  }

  function removeDirectNode(node: HostNode): void {
    hoveredNodes.delete(node); pressedNodes.delete(node)
    if (activeDrag?.node === node) activeDrag = undefined
    viewConnections.disconnect(node)
    const st = nodeStates.get(node)
    if (st) { nodeStates.delete(node); teardownNodeState(st, true); host.focus.remove(node) }
  }

  return {
    focusOrder: () => [...directFocusSequenceCached()],
    focusSequence: directFocusSequenceCached,
    focusAllowed: node => { const b = liveBackend(); return Boolean(b && directFocusAllowed(node, b, overlayStack, getParentForNode)) },
    observeAccessibility: () => undefined,
    accessibilityBounds: (node, local) => { const b = liveBackend(); return b ? directAccessibilityBounds(node, b, overlayStack, viewportForNode, local) : undefined },
    containsHitAt: directContainsHitAt,
    windowDragRegions: () => { const b = liveBackend(); return b ? computeDirectWindowDragRegions(b, host.getViewport(), overlayStack) : [] },
    overlayKeyDown: event => directOverlayKeyDown(overlayStack, event, ov =>
      directOverlayHasInteractiveContent(ov, n => nodeHasPointerTarget(n), n => host.hasFocusTarget?.(n) ?? host.focus.hasTarget(n))),
    overlayBlur: () => directOverlayBlur(overlayStack),
    onNodeFocusChange: directOnNodeFocusChange,
    hitTest: directHitTest,
    hitPath: directHitPath,
    resolveHover: directResolveHover,
    outsidePointerDown: point => directOutsidePointerDown(overlayStack, point),
    contextMenuAt: directContextMenuAt,
    contextMenuFor: directContextMenuFor,
    scroll: directScroll,
    trackpadGesture: sample => trackpadGestures.handle(sample, () => directHitPath(sample.point, 0)),
    dragOver: directDragOver,
    dragLeave: directDragLeave,
    dropAt: directDropAt,
    syncNode, disconnect, refreshNodeInteract, nodeHitFlags,
    isNodeHovered: node => hoveredNodes.has(node),
    isNodePressed: node => pressedNodes.has(node),
    resolveNodeAppearance: appearanceResolver.resolveNodeAppearance,
    getNodeViewInteraction: node => getOrCreatePointerTarget(node, getOrCreateState(node)).interaction,
    activeStatePresentation: appearanceResolver.activeStatePresentation,
    promoteDirtyStatePresentations: appearanceResolver.promoteDirtyStatePresentations,
    prepareDirectConnections,
    publishDirectConnections: viewConnections.publish,
    setOverlayStack,
    invalidateDirectFocusOrder() { directOrderDirty = true },
    takeOrderChanged, clearDirectState, removeDirectNode, locateDirectNode: locateNode,
  }
}
