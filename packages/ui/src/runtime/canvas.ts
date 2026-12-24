import type { ViewInteraction } from "../input/events"
import { runCanvasDraw, type CanvasContext } from "../render/canvas-context"
import type { CustomPassHandle } from "../render/presenter"
import type { ShaderPaint } from "../render/shader-paint"
import { append, insert, mountHost } from "./fine-tree"
import { createMemo, mergeProps, splitProps, untracked } from "./reactive"
import type { HostNode } from "./tree-nodes"
import {
  type Child,
  type EdgeInsets,
  type InteractionProps,
  type NumberSource,
  type RectProps,
  type Size,
  type LayersProps,
} from "./views"

export type CanvasDraw = (ctx: CanvasContext, size: Readonly<Size>, interaction: ViewInteraction) => void

export interface CanvasLayerProps extends Pick<
  RectProps,
  "class" | "className" | "classList" | "style" | "transform" | "groupHover" | "groupFocusWithin" | "groupActive" | "groupDisabled" |
  "id" | "layoutRole" | "layoutData" | "opacity" | "visibility" | "pointerEvents" | "transition" | "interact" | "cursor" |
  "tabIndex" | "focusRef" | "onClick" | "onContextMenu" | "onKeyDown" | "onKeyUp" | "onFocus" | "onBlur" |
  "onPointerEnter" | "onPointerLeave" | "onWheel" | "onDragOver" | "onDrop" | "accessibility"
> {
  /** Functional 2D drawing callback for this layer. Reactive Signal reads invalidate only this layer. */
  draw?: CanvasDraw
  /** Portable GPU `ShaderPaint` filling this layer (WebGPU, Metal, D3D12) with automatic partial-redraw tracking. */
  shader?: ShaderPaint
  /** Portable custom GPU pass handle embedded in this layer with automatic bounds, scissor, and Z-order. */
  customPass?: CustomPassHandle
  /** Optional corner radius applied when filling this layer with `shader`. */
  radius?: number
  /** Responsive inset from the parent `<Canvas>` edges (ideal for clipped chart plot areas). */
  inset?: number | EdgeInsets
  /** Optional explicit X offset inside the parent `<Canvas>`. */
  x?: number
  /** Optional explicit Y offset inside the parent `<Canvas>`. */
  y?: number
  /** Optional explicit width (defaults to stretching to the parent `<Canvas>` or inset area). */
  width?: NumberSource
  /** Optional explicit height (defaults to stretching to the parent `<Canvas>` or inset area). */
  height?: NumberSource
  /** Hardware-scissor clip this layer to its bounds/inset area. */
  clip?: boolean
}

export interface CanvasProps extends Omit<LayersProps, "children"> {
  /** Optional base 2D drawing layer for simple single-layer canvases. */
  draw?: CanvasDraw
  /** Optional base portable `ShaderPaint` layer filling the canvas behind any `draw` or `children`. */
  shader?: ShaderPaint
  /** Optional base custom GPU pass layer filling the canvas behind any `draw` or `children`. */
  customPass?: CustomPassHandle
  /** Additional `<CanvasLayer>` components and/or declarative UI overlays (e.g. Tooltips, legends). */
  children?: Child
}

const adaptedDraws = new WeakMap<CanvasDraw, NonNullable<RectProps["draw"]>>()
const adaptedCustomPasses = new WeakMap<CustomPassHandle, NonNullable<RectProps["draw"]>>()

function adaptDraw(draw: CanvasDraw): NonNullable<RectProps["draw"]> {
  let adapted = adaptedDraws.get(draw)
  if (!adapted) {
    adapted = draw.length >= 3
      ? (canvas, size, interaction) => {
          runCanvasDraw(canvas, size.width, size.height, ctx => draw(ctx, size, interaction))
        }
      : (canvas, size) => {
          runCanvasDraw(canvas, size.width, size.height, ctx => (draw as (c: CanvasContext, s: Readonly<Size>) => void)(ctx, size))
        }
    adaptedDraws.set(draw, adapted)
  }
  return adapted
}

function adaptCustomPass(customPass: CustomPassHandle): NonNullable<RectProps["draw"]> {
  let adapted = adaptedCustomPasses.get(customPass)
  if (!adapted) {
    adapted = (canvas, size) => {
      canvas.drawCustom?.(0, 0, size.width, size.height, customPass)
    }
    adaptedCustomPasses.set(customPass, adapted)
  }
  return adapted
}

function adaptLayerDraw(draw: CanvasDraw | undefined, customPass: CustomPassHandle | undefined): RectProps["draw"] {
  if (customPass && draw) {
    return draw.length >= 3
      ? (canvas, size, interaction) => {
          canvas.drawCustom?.(0, 0, size.width, size.height, customPass)
          runCanvasDraw(canvas, size.width, size.height, ctx => draw(ctx, size, interaction))
        }
      : (canvas, size) => {
          canvas.drawCustom?.(0, 0, size.width, size.height, customPass)
          runCanvasDraw(canvas, size.width, size.height, ctx => (draw as (c: CanvasContext, s: Readonly<Size>) => void)(ctx, size))
        }
  }
  if (customPass) return adaptCustomPass(customPass)
  if (draw) return adaptDraw(draw)
  return undefined
}

/**
 * An independently invalidated drawing layer inside `<Canvas>`.
 * Each layer owns its own reactive `Observation`, so high-frequency layers (e.g. crosshairs, hover markers)
 * redraw without re-recording static grids or heavy data series layers underneath.
 *
 * `inset`, `x`, `y`, `width`, `height` and `clip` choose the layer's wrapper structure once, when it is created; their
 * values stay reactive. `draw`, `shader`, `customPass` and `radius` update the layer in place.
 */
export function CanvasLayer(props: CanvasLayerProps & Partial<InteractionProps>): HostNode {
  const [layoutMeta, rest] = splitProps(props, ["layoutRole", "layoutData", "draw", "shader", "customPass", "radius", "inset", "x", "y", "width", "height", "clip"])
  const paint = {
    get draw() { return adaptLayerDraw(props.draw, props.customPass) },
    get style() {
      const base = (rest as { style?: RectProps["style"] }).style
      if (!props.shader) return base
      return {
        ...base,
        fill: props.shader,
        ...(props.radius !== undefined ? { radius: props.radius } : {}),
      }
    },
  }
  const outerMeta = {
    get layoutRole() { return layoutMeta.layoutRole },
    get layoutData() { return layoutMeta.layoutData },
  }
  const { inset, x, y, width, height, clip = false } = untracked(() => ({
    inset: props.inset, x: props.x, y: props.y, width: props.width, height: props.height, clip: props.clip,
  }))
  const hasExplicitBox = x !== undefined || y !== undefined || width !== undefined || height !== undefined

  if (inset === undefined && !hasExplicitBox) {
    if (clip) {
      return mountHost("col", mergeProps({
        sizing: "matchParent" as const,
        clip: true,
        children: mountHost("rect", mergeProps({ grow: 1 }, rest, paint)),
      }, outerMeta))
    }
    return mountHost("rect", mergeProps({ sizing: "matchParent" as const }, outerMeta, rest, paint))
  }
  if (inset !== undefined) {
    const rect = mountHost("rect", mergeProps({ grow: 1 }, rest, paint))
    return mountHost("col", mergeProps({
      sizing: "matchParent" as const,
      get padding() { return props.inset },
      children: clip ? mountHost("col", { grow: 1, clip: true, children: rect }) : rect,
    }, outerMeta))
  }
  const sizeProps = {
    get width() { return props.width },
    get height() { return props.height },
  }
  const inner = mountHost("rect", mergeProps(
    { ...(width === undefined ? { grow: 1 } : {}), ...(height === undefined ? { grow: 1 } : {}) },
    rest,
    sizeProps,
    paint,
  ))
  return mountHost("col", mergeProps({
    sizing: "matchParent" as const,
    align: width !== undefined ? "start" as const : "stretch" as const,
    get padding(): EdgeInsets { return { left: props.x ?? 0, top: props.y ?? 0 } },
    children: clip
      ? mountHost("col", mergeProps(
        { ...(width === undefined ? { grow: 1 } : {}), ...(height === undefined ? { grow: 1 } : {}) },
        sizeProps,
        { clip: true, children: inner },
      ))
      : inner,
  }, outerMeta))
}

/**
 * Composable, hardware-clipped 2D & shader canvas surface supporting single-layer `draw`/`shader`,
 * multi-layer `<CanvasLayer>`, and declarative UI overlays (tooltips, controls) in strict Z-order.
 */
export function Canvas(props: CanvasProps): HostNode {
  const [, rest] = splitProps(props, ["draw", "shader", "customPass", "children"])
  const hasBaseLayer = untracked(() => Boolean(props.draw || props.shader || props.customPass))
  const node = mountHost("layers", mergeProps({ clip: true, alignment: "topStart" as const }, rest))
  if (hasBaseLayer) {
    append(node, CanvasLayer({
      get draw() { return props.draw },
      get shader() { return props.shader },
      get customPass() { return props.customPass },
    }))
  }
  if ("children" in props) insert(node, () => props.children)
  return node
}
