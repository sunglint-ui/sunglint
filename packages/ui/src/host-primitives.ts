/** Public JSX bindings backed directly by a host. The compiler reads this without loading the runtime. */
export const hostPrimitives = Object.freeze({
  Col: "col",
  Row: "row",
  Layers: "layers",
  Grid: "grid",
  GridCell: "grid-cell",
  Layout: "layout",
  Rect: "rect",
  Text: "text",
  Paragraph: "paragraph",
  Spacer: "spacer",
  ScrollView: "scroll",
} as const)

export type HostKind = (typeof hostPrimitives)[keyof typeof hostPrimitives]

/** Inline Text uses the styling and link fields of a paragraph run. */
export const inlineTextFields: ReadonlySet<string> = new Set(["font", "color", "href", "underline", "strikethrough"])

/** These hosts own text content as a property. They never mount child views. */
export function isTextHost(kind: unknown): kind is "text" | "paragraph" {
  return kind === "text" || kind === "paragraph"
}

/**
 * Axiom A2 (Monotonic Capability Lattice): 6-bit capability mask per host node.
 * Guaranteed invariant: `ActualUsedChannels(node) ⊆ node.cap`, monotonically widened on write.
 */
export const CAP_NONE = 0
export const CAP_HOVER = 1 << 0
export const CAP_CLICK = 1 << 1
export const CAP_GEOMETRY_OBS = 1 << 2
export const CAP_COLD_PAINT = 1 << 3
export const CAP_PRESENTATION = 1 << 4
export const CAP_ISLAND = 1 << 5

export function capOfHostKind(kind: HostKind): number {
  switch (kind) {
    case "text":
      return CAP_GEOMETRY_OBS | CAP_ISLAND
    case "paragraph":
      return CAP_GEOMETRY_OBS | CAP_ISLAND | CAP_CLICK | CAP_PRESENTATION
    case "scroll":
      return CAP_GEOMETRY_OBS | CAP_PRESENTATION | CAP_CLICK
    case "layout":
      return CAP_GEOMETRY_OBS | CAP_PRESENTATION
    default:
      return CAP_NONE
  }
}

export function capOfStyleKey(field: string, isScalarSolid?: boolean): number {
  switch (field) {
    case "fill":
      return isScalarSolid ? CAP_NONE : CAP_COLD_PAINT
    case "radius":
      return isScalarSolid ? CAP_NONE : CAP_COLD_PAINT
    case "border":
      return CAP_NONE
    case "shadow":
    case "ring":
    case "backdropEffect":
    case "paintEffect":
    case "borderTop":
    case "borderRight":
    case "borderBottom":
    case "borderLeft":
    case "spotlight":
      return CAP_COLD_PAINT
    case "hover":
    case "pressed":
    case "active":
    case "focused":
    case "focus":
    case "focusVisible":
    case "disabled":
      return CAP_HOVER | CAP_COLD_PAINT | CAP_PRESENTATION
    case "transform":
    case "origin":
      return CAP_PRESENTATION | CAP_GEOMETRY_OBS
    case "opacity":
    case "visibility":
      return CAP_PRESENTATION
    default:
      return CAP_COLD_PAINT
  }
}

export function capOfHostPropKey(kind: HostKind, key: string): number {
  switch (key) {
    case "hoverGroup":
      return CAP_HOVER
    case "groupHover":
    case "groupFocusWithin":
    case "groupActive":
    case "groupDisabled":
      return CAP_HOVER | CAP_COLD_PAINT | CAP_PRESENTATION
    case "onPointerEnter":
    case "onPointerLeave":
    case "cursor":
      return CAP_HOVER | CAP_CLICK | CAP_PRESENTATION
    case "onClick":
    case "onContextMenu":
    case "onKeyDown":
    case "onKeyUp":
    case "onFocus":
    case "onBlur":
    case "onWheel":
    case "onDragOver":
    case "onDrop":
    case "interact":
    case "tabIndex":
    case "focusRef":
      return CAP_CLICK | CAP_PRESENTATION
    case "connect":
      return CAP_CLICK | CAP_PRESENTATION | CAP_GEOMETRY_OBS
    case "pointerEvents":
      return CAP_CLICK | CAP_PRESENTATION
    case "clip":
    case "overflow":
      return CAP_PRESENTATION | CAP_GEOMETRY_OBS
    case "transform":
      return CAP_PRESENTATION | CAP_GEOMETRY_OBS
    case "sticky":
    case "stickyOffset":
    case "opacity":
    case "visibility":
    case "zIndex":
    case "contentOffset":
      return CAP_PRESENTATION
    case "transition":
      return CAP_COLD_PAINT | CAP_PRESENTATION | CAP_GEOMETRY_OBS
    case "layoutTransition":
    case "layoutId":
    case "anchorRef":
    case "accessibility":
    case "windowDragRegion":
      return CAP_PRESENTATION | CAP_GEOMETRY_OBS
    case "draw":
      return CAP_PRESENTATION | CAP_GEOMETRY_OBS | CAP_CLICK
    case "onLayout":
      return CAP_GEOMETRY_OBS
    case "measureWidth":
    case "measureHeight":
      return kind === "rect" ? (CAP_GEOMETRY_OBS | CAP_ISLAND) : CAP_NONE
    case "layout":
      return (kind === "layout" || kind === "scroll") ? (CAP_GEOMETRY_OBS | CAP_ISLAND | CAP_PRESENTATION) : CAP_NONE
    case "offset":
    case "offsetX":
    case "onScroll":
    case "onScrollX":
    case "bounces":
      return kind === "scroll" ? (CAP_GEOMETRY_OBS | CAP_PRESENTATION) : CAP_NONE
    case "selectable":
    case "runs":
      return (kind === "text" || kind === "paragraph") ? (CAP_CLICK | CAP_PRESENTATION) : CAP_NONE
    default:
      return CAP_NONE
  }
}

/**
 * Compile-time known integer host prop/style slot IDs for zero-string-dispatch runtime updates (Phase C5).
 */
export const PROP_SLOT_TEXT = 0
export const PROP_SLOT_RUNS = 1
export const PROP_SLOT_TEXT_COLOR = 2
export const PROP_SLOT_FILL = 3
export const PROP_SLOT_RADIUS = 4
export const PROP_SLOT_OPACITY = 5
export const PROP_SLOT_WIDTH = 6
export const PROP_SLOT_HEIGHT = 7
export const PROP_SLOT_GAP = 8
export const PROP_SLOT_GROW = 9
export const PROP_SLOT_SHRINK = 10
export const PROP_SLOT_PADDING = 11

export const BORDER_EDGE_IDS: Readonly<Record<string, number>> = Object.freeze({
  border: 0,
  borderTop: 1,
  borderRight: 2,
  borderBottom: 3,
  borderLeft: 4,
})

export const STATE_STYLE_IDS: Readonly<Record<string, number>> = Object.freeze({
  hover: 0,
  pressed: 1,
  active: 2,
  focused: 3,
  focus: 4,
  focusVisible: 5,
  disabled: 6,
})

export function isContainerHostKind(kind: HostKind): boolean {
  return kind === "col" || kind === "row" || kind === "layers" || kind === "grid" ||
    kind === "grid-cell" || kind === "layout" || kind === "scroll"
}

export function slotOfHostProp(kind: HostKind, key: string): number | undefined {
  if (kind === "text" || kind === "paragraph") {
    if (key === "text") return PROP_SLOT_TEXT
    if (key === "runs") return PROP_SLOT_RUNS
    if (key === "color") return PROP_SLOT_TEXT_COLOR
  }
  switch (key) {
    case "opacity": return PROP_SLOT_OPACITY
    case "width": return PROP_SLOT_WIDTH
    case "height": return PROP_SLOT_HEIGHT
    case "grow": return PROP_SLOT_GROW
    case "shrink": return PROP_SLOT_SHRINK
    case "gap": return isContainerHostKind(kind) ? PROP_SLOT_GAP : undefined
    case "padding": return isContainerHostKind(kind) ? PROP_SLOT_PADDING : undefined
    default: return undefined
  }
}

export function slotOfStyleField(kind: HostKind, field: string): number | undefined {
  if (isTextHost(kind)) return undefined
  if (field === "fill") return PROP_SLOT_FILL
  if (field === "radius") return PROP_SLOT_RADIUS
  return undefined
}
