import type { HostKind } from "../host-primitives"
import { sizeLimitKeys } from "../layout/values"
import { isContainerKind } from "./views"

/**
 * Join-Semilattice of engine channels invalidated by mutating a single host property.
 * Centralizes host prop key classification so `host-props.ts` and formal differential tests
 * share one authoritative specification.
 */
export const PropEffect = {
  None: 0,
  Layout: 1 << 0,
  TextLayout: 1 << 1,
  Paint: 1 << 2,
  PaintScope: 1 << 3,
  Presentation: 1 << 4,
  HostInput: 1 << 5,
  Accessibility: 1 << 6,
  DragRegion: 1 << 7,
  OverlayDirty: 1 << 8,
} as const

export type PropEffect = number

export function joinPropEffect(a: PropEffect, b: PropEffect): PropEffect {
  return a | b
}

const sizeLimitSet: ReadonlySet<string> = new Set<string>(sizeLimitKeys)
const { None, Layout, TextLayout, Paint, PaintScope, Presentation, HostInput, Accessibility, DragRegion, OverlayDirty } = PropEffect
const paintOrScope = Paint | PaintScope
const textContent = TextLayout | Paint | Accessibility

// One action per input. The bound describes possible direct invalidations before
// value comparisons, text projection and the engine's downstream propagation.
const effects = {
  ignore: None, store: None, windowRef: None, scroll: HostInput, customLayout: Layout,
  expand: Layout | textContent | PaintScope | Presentation | HostInput | OverlayDirty | DragRegion,
  style: Layout | paintOrScope | Presentation,
  presentation: Presentation, transition: Presentation | paintOrScope,
  content: textContent, metrics: TextLayout,
  richMetrics: textContent, richPaint: textContent,
  drag: DragRegion, measure: Layout, size: Layout, limit: Layout, padding: Layout, layout: Layout,
  opacity: Presentation | PaintScope, zIndex: PaintScope, scope: PaintScope, input: HostInput,
  scopedInput: HostInput | PaintScope, hoverGroup: paintOrScope, group: paintOrScope,
  anchor: PaintScope | OverlayDirty, accessibility: Accessibility | paintOrScope,
  interact: paintOrScope, listener: paintOrScope, focus: paintOrScope, paint: Paint,
} as const

export function hostPropAction(kind: HostKind, key: string): keyof typeof effects {
  if (kind === "scroll" && (key === "offset" || key === "offsetX" || key === "onScroll" || key === "onScrollX")) return "scroll"
  if (kind === "layout" || kind === "scroll") {
    if (key === "layout") return "customLayout"
    if (key === "onLayout") return "store"
    if (key === "windowRef") return "windowRef"
  }
  if (kind === "text" || kind === "paragraph") {
    switch (key) {
      case "text": case "children": case "runs": return "content"
      case "font": case "lineHeight": case "maxLines": return "metrics"
      case "measureInsetLeft": case "whiteSpace": case "direction": case "overflow": case "letterSpacing": case "tabularNums": case "textTransform":
        return "richMetrics"
      case "drawBackground": case "align": case "selectable": case "underline": case "strikethrough":
        return "richPaint"
      case "color": case "rendering": return "paint"
    }
  }
  if (kind === "rect") {
    if (key === "windowDragRegion") return "drag"
    if (key === "measureWidth" || key === "measureHeight") return "measure"
  }
  switch (key) {
    case "classList": case "vars": return "ignore"
    case "class": case "className": return "expand"
    case "style": return "style"
    case "transition": return "transition"
    case "transform": case "layoutTransition": case "layoutId": return "presentation"
    case "opacity": return "opacity"
    case "zIndex": return "zIndex"
    case "visibility": case "sticky": return "scope"
    case "stickyOffset": case "bounces": return "input"
    case "contentOffset": case "pointerEvents": return "scopedInput"
    case "hoverGroup": return "hoverGroup"
    case "groupHover": case "groupFocusWithin": case "groupActive": case "groupDisabled": return "group"
    case "anchorRef": return "anchor"
    case "accessibility": return "accessibility"
    case "interact": return "interact"
    case "cursor": case "onClick": case "onContextMenu": case "onKeyDown": case "onKeyUp":
    case "onFocus": case "onBlur": case "onPointerEnter": case "onPointerLeave": case "onWheel":
    case "onDragOver": case "onDrop": return "listener"
    case "focusRef": case "tabIndex": return "focus"
    case "draw": case "connect": return "paint"
    case "width": case "height": return "size"
    case "alignSelf": case "justifySelf": case "sizing": case "grow": case "shrink": case "basis":
    case "id": case "layoutRole": case "layoutData": return "layout"
    case "padding": case "paddingX": case "paddingY": return isContainerKind(kind) ? "padding" : "store"
  }
  if (sizeLimitSet.has(key)) return "limit"
  return isContainerKind(kind) || (kind === "spacer" && key === "minLength") ? "layout" : "store"
}

export function classifyHostProp(kind: HostKind, key: string): PropEffect {
  return effects[hostPropAction(kind, key)]
}

/** A container may gain or lose its own paint chunk only for these actions. */
export function mayFlipPaint(action: keyof typeof effects): boolean {
  return (effects[action] & paintOrScope) === paintOrScope
}
