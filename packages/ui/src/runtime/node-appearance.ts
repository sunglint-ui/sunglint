import { Observation, signal, untracked, type ReadonlySignal, type Signal } from "./reactive"
import type { HostNode } from "./tree-nodes"
import {
  focusedStateOf, hasStatePresentation, pressedStateOf, viewStatesOf,
  type GroupHover, type ViewStateStyle,
} from "./views"

export interface DirectResolvedAppearance {
  readonly activeStyle?: ViewStateStyle
  readonly groupedDisabled?: GroupHover
  readonly groupedActive?: GroupHover
  readonly groupedHover?: GroupHover
  readonly groupedFocus?: GroupHover
  readonly effectiveVisibility?: "visible" | "hidden"
}

export interface NodeAppearanceState {
  readonly node: HostNode
  isFocused: boolean
  isPressed: boolean
  wasPressed: boolean
  tracksHover: boolean
  hoverState?: Signal<boolean>
  pressedState?: Signal<boolean>
  focusState?: Signal<boolean>
  focusVisibleState?: Signal<boolean>
  focusWithinState?: Signal<boolean>
  disabledRevision?: Signal<number>
  disabledSignal?: ReadonlySignal<boolean>
  hoverSources?: readonly ReadonlySignal<boolean>[]
  focusWithinSources?: readonly ReadonlySignal<boolean>[]
  activeSources?: readonly ReadonlySignal<boolean>[]
  disabledSources?: readonly ReadonlySignal<boolean>[]
  groupObs?: Observation
}

export interface NodeAppearanceHost {
  readonly getState: (node: HostNode) => NodeAppearanceState | undefined
  readonly getOrCreateState: (node: HostNode) => NodeAppearanceState
  readonly getParent: (node: HostNode) => HostNode | undefined
  readonly isHovered: (node: HostNode) => boolean
  readonly ensureFocusWithinGroup: (parent: HostNode, pState: NodeAppearanceState) => ReadonlySignal<boolean>
  readonly focusedNode: () => HostNode | undefined
  readonly focusVisibleNode: () => HostNode | undefined
  readonly markPaintDirty: (node: HostNode) => void
  readonly markFocusOrderDirty: () => void
  readonly promoteStatePresentation?: (
    node: HostNode, transform: ViewStateStyle["transform"], opacity: number | undefined, snap: boolean,
  ) => void
  readonly wake: () => void
}

type DirectGroupStateKey = "hoverState" | "focusWithinState" | "pressedState" | "disabledState"
const defaultAppearance: DirectResolvedAppearance = {}

export const hoverGroupOf = (node: HostNode): true | string | undefined =>
  "hoverGroup" in node.spec.props ? node.spec.props.hoverGroup : undefined

export const hasGroupAppearanceRule = (rule?: GroupHover): rule is GroupHover =>
  Boolean(rule && (rule.opacity !== undefined || rule.visibility !== undefined || rule.transform !== undefined))

export const hasGroupPaintRule = (rule?: GroupHover): rule is GroupHover =>
  Boolean(rule && (rule.fill !== undefined || rule.borderColor !== undefined || rule.color !== undefined || rule.ring !== undefined || rule.shadow !== undefined))

export const hasAnyAppearanceOverride = (node: HostNode): boolean => {
  const p = node.spec.props
  return hasGroupAppearanceRule(p.groupHover) || hasGroupAppearanceRule(p.groupFocusWithin) ||
    hasGroupAppearanceRule(p.groupActive) || hasGroupAppearanceRule(p.groupDisabled) || hasStatePresentation(node.spec)
}

export function isNodeDisabled(node: HostNode): boolean {
  const { spec } = node
  const source = "accessibility" in spec.props ? (spec.props.accessibility ?? node.interactAria) : node.interactAria
  const desc = typeof source === "function" ? source(node.bounds) : source
  return Boolean(desc && "disabled" in desc && desc.disabled)
}

const isGroupSignalActive = (sources?: readonly ReadonlySignal<boolean>[]): boolean => sources?.some(s => s.get()) ?? false
const mergeStateTransforms = (a: ViewStateStyle["transform"], b: ViewStateStyle["transform"]): ViewStateStyle["transform"] =>
  a && b ? { ...a, ...b } : b ?? a

/** Pure interactive state-style and `group-*` appearance evaluator decoupled from pointer/BVH dispatch. */
export function createNodeAppearanceResolver(host: NodeAppearanceHost) {
  function groupSources(node: HostNode, rule: GroupHover, key: DirectGroupStateKey): readonly ReadonlySignal<boolean>[] {
    const sources: ReadonlySignal<boolean>[] = [], name = rule.name ?? true
    for (let parent = host.getParent(node); parent; parent = host.getParent(parent)) {
      if (hoverGroupOf(parent) !== name) continue
      const pState = host.getOrCreateState(parent)
      if (key === "focusWithinState") {
        sources.push(host.ensureFocusWithinGroup(parent, pState))
      } else if (key === "pressedState") {
        sources.push(pState.pressedState ??= signal(pState.isPressed))
      } else if (key === "disabledState") {
        const rev = pState.disabledRevision ??= signal(0), capturedParent = parent
        sources.push(pState.disabledSignal ??= { get: () => { rev.get(); return isNodeDisabled(capturedParent) } })
      } else {
        pState.tracksHover = true
        sources.push(pState.hoverState ??= signal(host.isHovered(parent)))
      }
    }
    return sources
  }

  function syncGroupRule(
    st: NodeAppearanceState, rule: GroupHover | undefined,
    key: "hoverSources" | "focusWithinSources" | "activeSources" | "disabledSources",
    stateKey: DirectGroupStateKey,
  ): void {
    const previous = st[key]
    if (rule && (hasGroupPaintRule(rule) || hasGroupAppearanceRule(rule))) {
      const sources = groupSources(st.node, rule, stateKey)
      if (previous?.length === sources.length && sources.every((s, i) => s === previous[i])) return
      st[key] = sources
    } else if (previous) st[key] = undefined
  }

  function syncGroupRules(st: NodeAppearanceState): void {
    const props = st.node.spec.props
    if (props.groupHover || st.hoverSources) syncGroupRule(st, props.groupHover, "hoverSources", "hoverState")
    if (props.groupFocusWithin || st.focusWithinSources) syncGroupRule(st, props.groupFocusWithin, "focusWithinSources", "focusWithinState")
    if (props.groupActive || st.activeSources) syncGroupRule(st, props.groupActive, "activeSources", "pressedState")
    if (props.groupDisabled || st.disabledSources) syncGroupRule(st, props.groupDisabled, "disabledSources", "disabledState")
  }

  function computeActiveStyle(node: HostNode, st: NodeAppearanceState | undefined): ViewStateStyle | undefined {
    const styles = viewStatesOf(node.spec), pressedStyle = pressedStateOf(styles), focusedStyle = focusedStateOf(styles)
    if (!styles || !(styles.hover || pressedStyle || focusedStyle || styles.focusVisible || styles.disabled)) return undefined
    if (isNodeDisabled(node)) return styles.disabled
    let active: ViewStateStyle | undefined
    const merge = (s: ViewStateStyle): ViewStateStyle => !active ? s : {
      ...active, ...s, transform: mergeStateTransforms(active.transform, s.transform),
      ring: active.ring && s.ring ? { ...active.ring, ...s.ring } : s.ring ?? active.ring,
    }
    if (styles.hover && (st?.hoverState ? st.hoverState.get() : host.isHovered(node))) active = styles.hover
    if (focusedStyle && (st?.focusState ? st.focusState.get() : (st?.isFocused ?? host.focusedNode() === node))) active = merge(focusedStyle)
    if (styles.focusVisible && (st?.focusVisibleState ? st.focusVisibleState.get() : host.focusVisibleNode() === node)) active = merge(styles.focusVisible)
    if (pressedStyle && (st?.pressedState ? st.pressedState.get() : Boolean(st?.isPressed))) active = merge(pressedStyle)
    return active
  }

  function activeStatePresentation(node: HostNode): ViewStateStyle | undefined {
    const active = untracked(() => computeActiveStyle(node, host.getState(node)))
    return active && (active.transform !== undefined || active.opacity !== undefined) ? active : undefined
  }

  function promoteDirtyStatePresentations(dirtyNodes: Iterable<HostNode>): boolean {
    if (!host.promoteStatePresentation) return false
    let promoted = false
    for (const node of dirtyNodes) {
      if (node.transition || !hasStatePresentation(node.spec)) continue
      const active = activeStatePresentation(node)
      if (!active) continue
      host.promoteStatePresentation(node, active.transform, active.opacity, Boolean(host.getState(node)?.isPressed))
      promoted = true
    }
    return promoted
  }

  function resolveNodeAppearance(node: HostNode): DirectResolvedAppearance {
    const { visibility, groupHover, groupFocusWithin, groupActive, groupDisabled } = node.spec.props
    const styles = viewStatesOf(node.spec)
    const hasStateStyle = Boolean(styles && (styles.hover || pressedStateOf(styles) || focusedStateOf(styles) || styles.focusVisible || styles.disabled))
    const hasGroupRules = Boolean(groupHover || groupFocusWithin || groupActive || groupDisabled)
    if (!hasStateStyle && !hasGroupRules) {
      if (node.presentationOverride !== undefined) { node.presentationOverride = undefined; node.transition?.setOverride(undefined, false) }
      return visibility === undefined ? defaultAppearance : { effectiveVisibility: visibility }
    }
    // Fast path for plain hover/pressed rows without group rules, reactive accessibility closures,
    // focus state styles, or transform/opacity state overrides: `updateDirectHoverStates` and
    // `setNodePressed` already mark paint dirty directly, avoiding a per-row `Observation` + closure.
    const a11yProp = "accessibility" in node.spec.props ? node.spec.props.accessibility : undefined
    const needsGroupObs = hasGroupRules
      || typeof a11yProp === "function"
      || typeof node.interactAria === "function"
      || hasAnyAppearanceOverride(node)
      || Boolean(focusedStateOf(styles) || styles?.focusVisible)
    if (!needsGroupObs) {
      const active = computeActiveStyle(node, host.getState(node))
      if (active === undefined && visibility === undefined) return defaultAppearance
      return { activeStyle: active, effectiveVisibility: visibility }
    }
    const st = host.getOrCreateState(node)
    st.groupObs ??= new Observation(() => {
      if (hasAnyAppearanceOverride(node)) { resolveNodeAppearance(node); host.markFocusOrderDirty() }
      host.markPaintDirty(node); host.wake()
    })
    const result = st.groupObs.run((): DirectResolvedAppearance => {
      const active = hasStateStyle ? computeActiveStyle(node, st) : undefined
      const groupedDisabled = groupDisabled && isGroupSignalActive(st.disabledSources) ? groupDisabled : undefined
      const groupedActive = !groupedDisabled && groupActive && isGroupSignalActive(st.activeSources) ? groupActive : undefined
      const groupedHover = !groupedDisabled && groupHover && isGroupSignalActive(st.hoverSources) ? groupHover : undefined
      const groupedFocus = !groupedDisabled && groupFocusWithin && isGroupSignalActive(st.focusWithinSources) ? groupFocusWithin : undefined
      const effectiveVisibility = groupedDisabled?.visibility ?? groupedActive?.visibility ?? groupedFocus?.visibility ?? groupedHover?.visibility ?? visibility
      return { activeStyle: active, groupedDisabled, groupedActive, groupedHover, groupedFocus, effectiveVisibility }
    })
    const { activeStyle: active, groupedDisabled, groupedActive, groupedHover, groupedFocus, effectiveVisibility } = result
    if (hasAnyAppearanceOverride(node)) {
      const ovOpacity = active?.opacity ?? groupedDisabled?.opacity ?? groupedActive?.opacity ?? groupedFocus?.opacity ?? groupedHover?.opacity
      const ovTransform = mergeStateTransforms(
        mergeStateTransforms(mergeStateTransforms(groupedHover?.transform, groupedFocus?.transform), groupedActive?.transform ?? groupedDisabled?.transform),
        active?.transform,
      )
      const pressSnap = st.isPressed && !st.wasPressed
      st.wasPressed = st.isPressed
      if ((ovOpacity !== undefined || ovTransform !== undefined) && !node.transition && hasStatePresentation(node.spec)) {
        host.promoteStatePresentation?.(node, ovTransform, ovOpacity, pressSnap)
      }
      const prevVis = node.presentationOverride?.visibility
      const nextOverride = ovOpacity !== undefined || ovTransform !== undefined || effectiveVisibility !== visibility
        ? { opacity: ovOpacity, transform: ovTransform, visibility: effectiveVisibility !== visibility ? effectiveVisibility : undefined } : undefined
      node.presentationOverride = nextOverride
      if (prevVis !== nextOverride?.visibility) host.markFocusOrderDirty()
      node.transition?.setOverride(ovOpacity !== undefined || ovTransform !== undefined ? { opacity: ovOpacity, transform: ovTransform } : undefined, pressSnap)
    } else if (node.presentationOverride !== undefined) {
      if (node.presentationOverride.visibility !== undefined) host.markFocusOrderDirty()
      node.presentationOverride = undefined; node.transition?.setOverride(undefined, false)
    }
    return result
  }

  return { syncGroupRules, activeStatePresentation, promoteDirtyStatePresentations, resolveNodeAppearance }
}
