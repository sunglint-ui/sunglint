import { sameBox } from "../render/box"
import { createContext, readScoped, scopedSignal, useContext } from "./context"
import { AnimatedValue } from "../render/animation"
import { Row, Rect, Layers, mountHost, Show } from "./fine-tree"
import { createGeometry } from "./primitives"
import {
  createEffect, createKeyedProjection, createMemo, mergeProps, onCleanup, signal, type Accessor, type ReadonlySignal, type Signal,
} from "./reactive"
import {
  createOverlayAnchor, dimension,
  type Bounds, type Child, type ContainerProps, type NumberSource, type RectProps,
} from "./views"

/** The band along the top edge that window controls share with content that extends under the title bar. */
export interface TitleBarInsets {
  /** Reserved height of the band in CSS pixels, including any height requested by the application. */
  readonly height: number
  /** Space to keep clear at the band's left edge, such as the macOS traffic lights. */
  readonly left: number
  /** Space to keep clear at the band's right edge, such as the Windows caption buttons. */
  readonly right: number
}

/** Areas of the window that content should keep clear of, in CSS pixels. */
export interface SafeAreaInsets {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
  readonly titleBar: TitleBarInsets
  /** The rectangle the window controls occupy, in window coordinates, while they are visible over the content. */
  readonly controls?: Bounds
}

export type SafeAreaEdge = "top" | "right" | "bottom" | "left"

export const emptyTitleBarInsets: TitleBarInsets = Object.freeze({ height: 0, left: 0, right: 0 })
export const emptySafeArea: SafeAreaInsets = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0, titleBar: emptyTitleBarInsets })

/** True when two safe areas describe the same insets and controls. */
export function sameSafeArea(a: SafeAreaInsets, b: SafeAreaInsets): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left &&
    a.titleBar.height === b.titleBar.height && a.titleBar.left === b.titleBar.left &&
    a.titleBar.right === b.titleBar.right && sameBox(a.controls, b.controls)
}

/** Reserve at least the requested title-bar height while preserving the system control bounds. */
export function reserveTitleBarHeight(insets: SafeAreaInsets, height: number | undefined): SafeAreaInsets {
  if (height === undefined || !Number.isFinite(height) || height <= insets.titleBar.height) return insets
  return { ...insets, top: Math.max(insets.top, height), titleBar: { ...insets.titleBar, height } }
}

/** A safe-area signal that a renderer updates and provides through SafeAreaContext. */
export function createSafeArea(initial: SafeAreaInsets = emptySafeArea): ReadonlySignal<SafeAreaInsets> & { update(next: SafeAreaInsets): void } {
  const value: Signal<SafeAreaInsets> = signal(initial)
  let current = initial
  return {
    get: () => value.get(),
    update(next) {
      if (sameSafeArea(current, next)) return
      current = next
      value.set(next)
    },
  }
}

const zero: ReadonlySignal<SafeAreaInsets> = { get: () => emptySafeArea }

/** Renderers provide the window's safe area here. Views read it with useSafeArea(). */
export const SafeAreaContext = createContext<ReadonlySignal<SafeAreaInsets>>(zero)

/** Host hook for vertically centering native window controls (macOS traffic lights) within a custom title bar. */
export interface WindowControlsAlignmentHost {
  setControlsCenterY(owner: object, centerY: number | undefined): void
}

/** Renderers that can reposition native window controls provide this context. */
export const WindowControlsAlignmentContext = createContext<WindowControlsAlignmentHost | undefined>(undefined)

/** Read the current window's safe area. The accessor updates when it changes. */
export function useSafeArea(): Accessor<SafeAreaInsets> {
  return createMemo(() => useContext(SafeAreaContext).get())
}

export type WindowDragRegionProps = Pick<RectProps, "width" | "height" | "grow">

/**
 * An empty area that moves the window when dragged. On desktop, a double click zooms or minimizes the window
 * following the system setting. Renderers without native window dragging ignore it.
 */
export function WindowDragRegion(props: WindowDragRegionProps = {}): Child {
  return Rect(mergeProps({ grow: 1 }, props, { windowDragRegion: true }))
}

export interface WindowControlsSpaceProps {
  /** Which edge's system window controls to reserve space for. */
  side: "left" | "right"
  /** Extra spacing between the system controls and adjacent content, in CSS pixels. Defaults to 0. */
  spacing?: number
  /** Optional explicit height in CSS pixels. Defaults to stretching inside its parent row. */
  height?: number
  /** Whether dragging the space beside the controls moves the window on desktop. Defaults to true. */
  draggable?: boolean
  /** Automatically center native macOS traffic lights vertically to this space. Defaults to true. */
  alignControls?: boolean
}

type Reservation = "left" | "right" | "height" | "controlsHeight"
const reservation = createKeyedProjection(readScoped<SafeAreaInsets>, (area, key: Reservation) =>
  key === "controlsHeight" ? area.controls?.height ?? area.titleBar.height : area.titleBar[key])

const maxAutoCenterBottom = 128

/**
 * A transparent reservation box matching the system window controls on the given edge (macOS traffic lights on the
 * left, Windows caption buttons on the right). Collapses to nothing when no controls appear on that edge, and
 * automatically centers macOS traffic lights vertically within its row unless overridden via `trafficLightPosition`.
 */
export function WindowControlsSpace(props: WindowControlsSpaceProps): Child {
  return windowControlsSpace(props)
}

function windowControlsSpace(props: WindowControlsSpaceProps, inset?: Accessor<NumberSource | undefined>): Child {
  const safeArea = scopedSignal(SafeAreaContext)
  const host = useContext(WindowControlsAlignmentContext)
  const anchor = createOverlayAnchor()
  const owner = {}
  const base = createMemo(() => reservation(safeArea, props.side))
  const width = createMemo((): NumberSource => {
    const requested = inset?.()
    if (requested === undefined) return Math.max(0, base() + (props.spacing ?? 0))
    const reserve = (value: number) => Math.max(0, Math.max(base(), dimension(value)) + (props.spacing ?? 0))
    if (typeof requested === "number") return reserve(requested)
    return requested instanceof AnimatedValue || "get" in requested
      ? { source: requested, map: reserve }
      : { source: requested.source, map: value => reserve(requested.map(value)) }
  })
  const track = createMemo(() => Boolean(host && (props.alignControls ?? true) && base() > 0))
  const geometry = createGeometry(() => track() ? anchor : undefined, { mode: "layout" })
  const minHeight = () => reservation(safeArea, "controlsHeight")

  onCleanup(() => host?.setControlsCenterY(owner, undefined))
  createEffect(() => {
    if (!track() || !host) {
      host?.setControlsCenterY(owner, undefined)
      return
    }
    const frame = geometry()?.frame
    if (!frame || frame.y < 0 || frame.y + frame.height > maxAutoCenterBottom) return
    host.setControlsCenterY(owner, frame.y + frame.height / 2)
  })

  return Show({
    get when() { return base() > 0 || inset?.() !== undefined },
    get children() {
      return mountHost("rect", {
        get anchorRef() { return track() ? anchor : undefined },
        get width() { return width() },
        get height() { return props.height },
        get minHeight() { return props.height === undefined && minHeight() > 0 ? minHeight() : undefined },
        grow: 0,
        get windowDragRegion() { return props.draggable ?? true },
      })
    },
  })
}

export interface TitleBarProps extends Pick<ContainerProps, "gap" | "style" | "children" | "align"> {
  /** Minimum height in CSS pixels. Defaults to 36. macOS traffic lights center vertically within this bar. */
  height?: number
  /** Space between the content and the window controls, or the window edge where there are none. Defaults to 12. */
  controlsSpacing?: number
  /** Minimum edge reservations for leading, trailing and children layout, before adding controlsSpacing. */
  safeArea?: Readonly<{ left?: NumberSource; right?: NumberSource }>
  /** Content placed at the start of the bar (after macOS traffic lights). */
  leading?: Child
  /** Content strictly centered in the bar, independent of asymmetric left/right system controls. */
  center?: Child
  /** Content placed at the end of the bar (before Windows caption buttons). */
  trailing?: Child
  /** Automatically center native macOS traffic lights vertically within the bar. Defaults to true. */
  alignControls?: boolean
}

/**
 * A transparent row along the top of a frameless window that reserves space for the system window controls via
 * `WindowControlsSpace`. Supply `leading`, `center`, and/or `trailing` for automatic drag regions and true centering,
 * or pass `children` with an explicit `WindowDragRegion` for custom layouts. Which of `leading`, `center`,
 * `trailing` and `children` exist is decided once, when the bar is created.
 */
export function TitleBar(props: TitleBarProps): Child {
  const safeArea = scopedSignal(SafeAreaContext)
  const barHeight = createMemo(() => {
    const minHeight = reservation(safeArea, props.alignControls === false ? "height" : "controlsHeight")
    return Math.max(props.height ?? 36, minHeight)
  })
  const spacing = () => props.controlsSpacing ?? 12
  const hasLeading = "leading" in props
  const hasCenter = "center" in props
  const hasTrailing = "trailing" in props
  const hasSlots = hasLeading || hasCenter || hasTrailing
  const align = () => props.align ?? "stretch"

  const edge = (side: "left" | "right"): Child => {
    const inset = () => props.safeArea?.[side]
    return Show({
      get when() { return reservation(safeArea, side) > 0 || inset() !== undefined },
      get children() {
        return windowControlsSpace({
          side,
          get spacing() { return spacing() },
          get height() { return barHeight() },
          get alignControls() { return props.alignControls },
        }, inset)
      },
      get fallback() {
        return Show({
          get when() { return spacing() > 0 },
          get children() { return WindowDragRegion({ get width() { return spacing() }, grow: 0 }) },
        })
      },
    })
  }

  const slot = (content: () => Child): Child => Row({
    get gap() { return props.gap },
    get align() { return align() },
    get children() { return content() },
  })

  const content: Child = hasSlots
    ? [
      hasLeading && slot(() => props.leading),
      WindowDragRegion({ grow: 1 }),
      hasTrailing && slot(() => props.trailing),
    ]
    : Row({
      grow: 1,
      get gap() { return props.gap },
      get align() { return align() },
      get children() { return props.children },
    })

  const bar = Row({
    ...(hasCenter ? { sizing: "matchParent" as const } : { get height() { return barHeight() } }),
    align: "stretch",
    get style() { return hasCenter ? undefined : props.style },
    children: [edge("left"), content, edge("right")],
  })
  if (!hasCenter) return bar
  return Layers({
    get height() { return barHeight() },
    get style() { return props.style },
    children: [
      bar,
      Row({
        alignSelf: "center",
        justifySelf: "center",
        get gap() { return props.gap },
        get align() { return align() },
        children: slot(() => props.center),
      }),
    ],
  })
}
