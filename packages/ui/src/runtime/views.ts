import { hostPrimitives, type HostKind } from "../host-primitives"
export { hostPrimitives, type HostKind }
import type {
  ClickInputEvent, ContextMenuEvent, DragOverEvent, DropEvent, FocusInputEvent, HoverInputEvent, KeyInputEvent,
  PointerCursor, ViewInteraction, WheelInputEvent,
} from "../input/events"
import type { InteractInput } from "../input/interact"
import type { AnimatedValue, AnimationOptions } from "../render/animation"
import type { Paint } from "../render/shader-paint"
import type { EffectSpec } from "../render/effects"
import type { CustomPassHandle } from "../render/presenter"
import type { ImageFit, ImageOptions, ImageSource, ImageStatus } from "./image-view"
import type { VideoFit, VideoPlayer } from "./video"
import type { ViewConnection, ViewHost } from "./host"
import type { EditorTextServices, ParagraphLine } from "../text/layout"
import type { ReadonlySignal, Signal } from "./reactive"
import type { PaintColor, RawColor, Theme } from "../render/theme"
import type { VectorCanvas } from "../render/vector/canvas"
import type { Child } from "./tree-nodes"
import { needsBidi, type TextDirection } from "../text/bidi"
import type { Accessibility } from "./accessibility"
import type { ScrollController } from "./scroll"
import type { SizeConstraintProps } from "../layout/values"
import type { LayoutWindowHandle } from "../layout/custom"
import type { LayoutProtocol } from "../layout/protocol"
import { colorTransitionOf, type LayoutTransitionProp, type ViewTransitionProp } from "./transition"
import type { TransformSource } from "./presentation"

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Bounds extends Point, Size {}

export type Key = string | number
export type ViewId = string | number

export interface TextPaint {
  font?: string
  lineHeight?: number
  color?: PaintColor
  fill?: Paint
  /** Horizontal alignment relative to the x coordinate. */
  align?: Exclude<Alignment, "stretch">
  /** Maximum line width in CSS px. Omit it to draw at full width. */
  maxWidth?: number
  /** With maxWidth, scale the line horizontally (default) or end it with an ellipsis. */
  overflow?: "scale" | "ellipsis"
  /** Rotation in radians about the text box's center. Positive angles turn clockwise. */
  rotation?: number
}

export interface DrawCanvas {
  readonly textRevision: number
  readonly theme: Theme
  readonly text: EditorTextServices
  resolveColor(color: PaintColor): RawColor
  /** Rotation in radians about the rectangle's center. Positive angles turn clockwise. */
  fillRect(x: number, y: number, width: number, height: number, fill: Paint, radius?: number, rotation?: number): void
  fillText(text: string, x: number, y: number, paint?: TextPaint): void
  drawImage(source: ImageSource, x: number, y: number, width: number, height: number, fit?: ImageFit, options?: ImageOptions): ImageStatus
  drawVideo(player: VideoPlayer, x: number, y: number, width: number, height: number, fit?: VideoFit): ImageStatus
  drawSvg(markup: string, x: number, y: number, width: number, height: number, fit?: ImageFit): ImageStatus
  /** Paint into an offscreen texture using local CSS pixels within the given box. */
  drawVector(x: number, y: number, width: number, height: number, draw: (vector: VectorCanvas) => void): ImageStatus
  /** Embed an opaque GPU custom pass (e.g. GPU plot) within the given local box in strict Z-order. */
  drawCustom?(x: number, y: number, width: number, height: number, pass: CustomPassHandle): void
  animated(key: Key, target: number, options?: AnimationOptions): number
}

export interface BoxBorder<Source = PaintColor> {
  /** Stroke width in CSS px. An omitted side width inherits `border.width` (default 0). Zero disables that edge. */
  width?: number
  /** An omitted side color inherits `border.color` (default `"border"`). */
  color?: Source
}

/** A shadow in local CSS pixels. Multiple shadows are listed front to back. */
export interface BoxShadow<Source = PaintColor> {
  /** Paints inside the box edge, above the fill and below the content, like CSS `inset`. */
  inset?: boolean
  color: Source
  offsetX?: number
  offsetY?: number
  blur?: number
  spread?: number
}

export type BoxRadius = number | Readonly<{
  topLeft?: number
  topRight?: number
  bottomRight?: number
  bottomLeft?: number
}>

export interface BoxRing<Source = PaintColor> {
  width?: number
  color?: Source
  offsetWidth?: number
  offsetColor?: Source
}

export type GradientDirection = "top" | "topRight" | "right" | "bottomRight" | "bottom" | "bottomLeft" | "left" | "topLeft"
export interface LinearGradient<Source = PaintColor> {
  readonly kind: "linear-gradient"
  readonly direction: GradientDirection
  readonly from: Source
  readonly via?: Source
  readonly to: Source
  /** Fractional stop positions along the gradient line. */
  readonly fromAt?: number
  readonly viaAt?: number
  readonly toAt?: number
}

export interface BoxStyle<Source = PaintColor> {
  fill?: Paint | LinearGradient<Source>
  radius?: BoxRadius
  ring?: BoxRing<Source>
  border?: BoxBorder<Source>
  borderTop?: BoxBorder<Source>
  borderRight?: BoxBorder<Source>
  borderBottom?: BoxBorder<Source>
  borderLeft?: BoxBorder<Source>
  shadow?: BoxShadow<Source> | readonly BoxShadow<Source>[]
  /** Surface paint shader effect bound via Tailwind `--sunglint-paint` (`stage: "paint"`). */
  paintEffect?: EffectSpec
  /** Optical backdrop shader effect bound via Tailwind `--sunglint-backdrop` (`stage: "backdrop"`). */
  backdropEffect?: EffectSpec
}

const noShadows = [] as const

export function boxShadows<Source>(value: BoxStyle<Source>["shadow"]): readonly BoxShadow<Source>[] {
  return value === undefined ? noShadows : "color" in value ? [value] : value
}

export type ColorSource = PaintColor | ReadonlySignal<PaintColor>

type StateColors = { fill?: ColorSource; borderColor?: ColorSource }

/** Presentation overrides while a matching ancestor hover group is under the pointer. */
export interface GroupHover extends ViewStateStyle {
  name?: string
  visibility?: "visible" | "hidden"
}

/** Presentation overrides while a matching ancestor group or any of its descendants has focus. */
export type GroupFocusWithin = GroupHover

/** Presentation overrides while a matching ancestor group is actively pressed. */
export type GroupActive = GroupHover

/** Presentation overrides while a matching ancestor group is disabled. */
export type GroupDisabled = GroupHover

export type NumberSource = number | ReadonlySignal<number> | AnimatedValue | {
  readonly source: ReadonlySignal<number> | AnimatedValue
  /** Map the interpolated value to the displayed value. */
  readonly map: (value: number) => number
}

export interface ViewStateStyle extends StateColors {
  paintEffect?: EffectSpec
  backdropEffect?: EffectSpec
  color?: PaintColor
  opacity?: number
  transform?: Readonly<import("./presentation").TransformTarget>
  ring?: BoxRing<ColorSource>
  shadow?: BoxShadow<ColorSource> | readonly BoxShadow<ColorSource>[]
}

export interface ViewStateStyles {
  hover?: ViewStateStyle
  pressed?: ViewStateStyle
  /** Web/CSS alias for `pressed`. */
  active?: ViewStateStyle
  focused?: ViewStateStyle
  /** Web/CSS alias for `focused`. */
  focus?: ViewStateStyle
  focusVisible?: ViewStateStyle
  disabled?: ViewStateStyle
}

/** Text style supporting base `color` / `font` alongside interactive state overrides. */
export interface TextStyle extends ViewStateStyles {
  color?: PaintColor
  font?: string
}

/** @internal Resolve the effective pressed/active state style (`pressed` takes precedence over `active`). */
export function pressedStateOf(style: ViewStateStyles | undefined): ViewStateStyle | undefined {
  if (!style) return undefined
  if (style.pressed && style.active) return { ...style.active, ...style.pressed }
  return style.pressed ?? style.active
}

/** @internal Resolve the effective focused/focus state style (`focused` takes precedence over `focus`). */
export function focusedStateOf(style: ViewStateStyles | undefined): ViewStateStyle | undefined {
  if (!style) return undefined
  if (style.focused && style.focus) return { ...style.focus, ...style.focused }
  return style.focused ?? style.focus
}

export interface RectStyle extends Omit<BoxStyle<ColorSource>, "fill">, ViewStateStyles {
  fill?: BoxStyle<ColorSource>["fill"] | ReadonlySignal<PaintColor>
}

interface AnchorProps {
  /** Identify this view as a target for geometry queries and anchored overlays. */
  anchorRef?: OverlayAnchor
}

export type PointerEventsMode = "auto" | "none" | "box-none"

export type PointerEventsSource =
  | PointerEventsMode
  | ReadonlySignal<PointerEventsMode>
  | (() => PointerEventsMode)

export function resolvePointerEvents(source: PointerEventsSource | undefined): PointerEventsMode {
  if (source === undefined) return "auto"
  if (typeof source === "string") return source
  return typeof source === "function" ? source() : source.get()
}

export type TabIndex = 0 | -1

export type TabIndexSource =
  | TabIndex
  | ReadonlySignal<TabIndex>
  | (() => TabIndex)

export function resolveTabIndex(source: TabIndexSource | undefined): TabIndex | undefined {
  if (source === undefined) return undefined
  if (typeof source === "number") return source
  return typeof source === "function" ? source() : source.get()
}

export interface FocusHandle {
  /** Move logical keyboard focus to the bound view. Returns true if focus moved to it. */
  focus(): boolean
  /** Remove logical focus from the bound view if it is currently focused. */
  blur(): void
  /** Whether the bound view currently holds logical focus. */
  readonly focused: boolean
}

export interface FocusHandleBinding {
  focus(): boolean
  blur(): void
  isFocused(): boolean
}

const focusHandleBindings = new WeakMap<FocusHandle, (binding: FocusHandleBinding | undefined) => void>()

export function createFocusHandle(): FocusHandle {
  let current: FocusHandleBinding | undefined
  const handle: FocusHandle = {
    focus() { return current?.focus() ?? false },
    blur() { current?.blur() },
    get focused() { return current?.isFocused() ?? false },
  }
  focusHandleBindings.set(handle, binding => { current = binding })
  return handle
}

/** @internal Attach or detach a mounted view's focus connection to a `FocusHandle`. */
export function attachFocusHandle(handle: FocusHandle, binding: FocusHandleBinding | undefined): void {
  focusHandleBindings.get(handle)?.(binding)
}

export type StickyEdge = "top" | "bottom"

/**
 * A Tailwind utility class list (or compiled class token produced by `@sunglint/tailwind` / `cn(...)`).
 * Compatible with SolidJS `class` prop semantics and compiled at build time with zero CSS runtime.
 */
export type ClassValue =
  | string
  | false
  | null
  | undefined
  | {
      readonly __sunglintTw: true
      readonly box?: object | (() => object) | undefined
      readonly text?: object | (() => object) | undefined
      readonly parts?: readonly ClassValue[] | undefined
    }
  | readonly ClassValue[]

/** SolidJS-style conditional class map (`{ "bg-accent border border-accent": active() }`). */
export type ClassList = Readonly<Record<string, boolean | undefined>>

/**
 * Runtime custom CSS variable value passed via `vars` on views or `cva({ vars })`.
 * Supports continuous `AnimatedValue` / `ReadonlySignal<number>` / `{ source, map }` for zero-re-render
 * GPU transforms and opacity, as well as `PaintColor` / `ReadonlySignal<PaintColor>` for dynamic colors.
 */
export type StyleVarValue = NumberSource | PaintColor | ReadonlySignal<PaintColor>

/** Map of custom `--*` variable names to runtime values (`AnimatedValue`, signal, number, or color). */
export type StyleVars = Readonly<Record<`--${string}`, StyleVarValue | undefined>>

/** A size in CSS pixels or a percentage of a stack's padded content box. */
export type ViewSize = NumberSource | `${number}%`
/** Initial main-axis flex base size (`0` / `"0%"` for equal `flex-1` distribution, px, `%`, or `"auto"`). */
export type FlexBasis = ViewSize | "auto"

export interface ViewLayoutProps extends AnchorProps, LayerChildProps, SizeConstraintProps {
  /** Compile-time Tailwind utility classes (compatible with SolidJS `class` and `cn(...)`). */
  class?: ClassValue
  /** Compile-time JSX alias for `class`. */
  className?: ClassValue
  /** SolidJS-style conditional Tailwind class map (`{ "bg-accent": active() }`). */
  classList?: ClassList
  /** Runtime custom CSS variables (`--*`) driving `var(--*)` utilities in `class` / `cva` (supports `AnimatedValue`, signals, numbers, and colors). */
  vars?: StyleVars
  width?: ViewSize
  height?: ViewSize
  grow?: number
  /** How much this view shrinks when a parent stack overflows on the main axis (defaults to `1`, `0` prevents shrinking). */
  shrink?: number
  /** Initial main-axis base size before flex grow/shrink distribution (defaults to `"auto"`). */
  basis?: FlexBasis
  /** Subtree opacity (0..1). Zero keeps layout, pointer hit testing, focus, and accessibility intact. */
  opacity?: NumberSource
  /** Visual transform in local coordinates, independent of layout size. Applied immediately unless `transition` animates it. */
  transform?: TransformSource
  /** Paint and pointer hit-testing order among siblings. Higher values paint on top without changing keyboard focus or accessibility order. */
  zIndex?: number
  /** Pin this view within its enclosing `ScrollView` viewport via zero-layout GPU anchor clamping. */
  sticky?: StickyEdge
  /** Distance in CSS px from the sticky edge (defaults to `0`). */
  stickyOffset?: number
  /** A hidden view keeps its layout space. */
  visibility?: "visible" | "hidden"
  /** Controls pointer, hover, wheel, and gesture hit-testing without affecting visual rendering. */
  pointerEvents?: PointerEventsSource
  groupHover?: GroupHover
  groupFocusWithin?: GroupFocusWithin
  groupActive?: GroupActive
  groupDisabled?: GroupDisabled
  /** Stable identifier for looking up this view within a scope. */
  id?: ViewId
  /** Semantic role for a parent custom layout protocol (for example `"header"`, `"overlay"`, or `"item"`). */
  layoutRole?: string
  /** Arbitrary metadata attached to this view for a parent custom layout protocol. */
  layoutData?: unknown
  /** Animate enter/exit lifecycle and/or mounted changes to `transform`, `opacity`, and `style` colors. */
  transition?: ViewTransitionProp
  /** Animate layout position and size changes via GPU-anchored FLIP interpolation (zero extra layout passes). */
  layoutTransition?: LayoutTransitionProp
  /** Shared-element key: hands off the outgoing node's scene-space bounds to a newly mounted node with the same `layoutId`. */
  layoutId?: string
}

/** Input and semantics shared by Rect and the Row, Col, Grid, GridCell, Layers, and Layout containers. */
export interface InteractionProps extends AnchorProps {
  /** Composable event or controller subscription(s) attached to this host view. */
  interact?: InteractInput
  accessibility?: Accessibility
  /** Cursor over this view. Descendants can override it. */
  cursor?: PointerCursor
  /** Control Tab traversal participation: `0` includes the view in Tab order, `-1` allows programmatic/pointer focus only. */
  tabIndex?: TabIndexSource
  /** Programmatic focus handle created via `createFocusHandle()`. */
  focusRef?: FocusHandle
  /** A primary click on this view or a descendant. */
  onClick?: (event: ClickInputEvent) => void
  /** Handles a context menu request and replaces the native menu at this view. */
  onContextMenu?: (event: ContextMenuEvent) => void
  /** Key press while this view holds logical focus (opts the view into logical focus order). */
  onKeyDown?: (event: KeyInputEvent) => void
  /** Key release while this view holds logical focus. */
  onKeyUp?: (event: KeyInputEvent) => void
  /** Logical focus gained on this view (carries authoritative `focusVisible` modality). */
  onFocus?: (event: FocusInputEvent) => void
  /** Logical focus lost on this view. */
  onBlur?: (event: FocusInputEvent) => void
  /** Pointer entered this view or any of its descendants (subtree-inclusive Web `pointerenter` semantics). */
  onPointerEnter?: (event: HoverInputEvent) => void
  /** Pointer left this view and all of its descendants (subtree-inclusive Web `pointerleave` semantics). */
  onPointerLeave?: (event: HoverInputEvent) => void
  /** Consumed wheel distance in CSS px (`number` consumes vertical delta; `Point` consumes X and Y). */
  onWheel?: (event: WheelInputEvent) => number | Point | void
  /** External drag entering, moving over, or leaving this view. */
  onDragOver?: (event: DragOverEvent) => void
  /** External file or data drop onto this view. Providing `onDrop` accepts drops by default (`"copy"`). */
  onDrop?: (event: DropEvent) => void
}

export interface RectProps extends ViewLayoutProps, InteractionProps {
  /** @internal A blank region that can start a native window drag. */
  windowDragRegion?: boolean
  style?: RectStyle
  /** Preferred width before parent allocation when width is omitted. Signal reads invalidate layout. */
  measureWidth?: (context: Pick<DrawCanvas, "text" | "textRevision">) => number
  /** Resolve the height from the assigned width when height is omitted. Signal reads invalidate layout. */
  measureHeight?: (width: number, context: Pick<DrawCanvas, "text" | "textRevision">) => number
  draw?: (canvas: DrawCanvas, size: Readonly<Size>, interaction: ViewInteraction) => void
  connect?: (host: ViewHost) => ViewConnection
}

export interface InlineBoxSize {
  readonly width: number
  /** Extent above and below the line's baseline. */
  readonly ascent: number
  readonly descent: number
}

/** A drawing that stands in a line of text like a word. The line grows to its height. */
export interface InlineBox {
  measure(context: Pick<DrawCanvas, "text" | "textRevision">): InlineBoxSize
  /** Paint with the left edge at `x` and the text baseline at `baseline`, in the paragraph's coordinates. */
  draw(canvas: DrawCanvas, x: number, baseline: number, color: PaintColor): void
}

export interface TextRun {
  readonly text: string
  /**
   * Draw this in place of the text, which is still what is copied and read out.
   * A box wider than the paragraph shows the text instead. Keep the object: a new one lays the paragraph out again.
   */
  readonly box?: InlineBox
  /** Canvas font shorthand. Defaults to the paragraph font. */
  readonly font?: string
  readonly color?: PaintColor
  /** Link destination. Links use the theme's accent and an underline by default. */
  readonly href?: string
  readonly underline?: boolean
  readonly strikethrough?: boolean
}

export type TextAlignment = "start" | "center" | "end" | "left" | "right"

interface TextLayoutProps extends ViewLayoutProps {
  /** Override the accessible text or pass false to hide decorative text. */
  accessibility?: Accessibility
  font?: string
  color?: PaintColor
  /** Paint and presentation overrides for interactive text (also accepts base `color` and `font`). */
  style?: TextStyle
  /** Enable selection and copy. Paragraph enables this by default. */
  selectable?: boolean
  /** Minimum line height in CSS px. Larger runs can grow a line. Defaults to 20. */
  lineHeight?: number
  /** Paragraph direction. Defaults to auto. */
  direction?: TextDirection
  /** start and end follow the resolved paragraph direction. */
  align?: TextAlignment
  /** pre-wrap preserves spaces, tabs, and hard line breaks. Defaults to normal. */
  whiteSpace?: "normal" | "pre-wrap"
  /** Maximum number of visual lines, as a positive integer or Infinity. */
  maxLines?: number
  /** How to display truncated lines. Defaults to clip. */
  overflow?: "clip" | "ellipsis"
  /** CSS px or an em length resolved against this view's font. */
  letterSpacing?: number | `${number}em`
  /** Lay out decimal digits at a common advance. */
  tabularNums?: boolean
  /** Change the display casing. Accessible names and selection use the source text. */
  textTransform?: "uppercase" | "lowercase" | "capitalize" | "none"
  /** Draw a single underline. An individual run can override it. */
  underline?: boolean
  /** Draw a horizontal strikethrough line. An individual run can override it. */
  strikethrough?: boolean
  /** Handles an activated inline link in place. */
  onLink?(href: string): void
}

export type TextChildren = string | number | boolean | null | undefined | readonly TextChildren[]

type ParagraphChildren = string | number | Child | readonly ParagraphChildren[]

type TextContentProps<Children = TextChildren> =
  | { text: string; runs?: never; children?: never }
  | { runs: readonly TextRun[]; text?: never; children?: never }
  | { children: Children; text?: never; runs?: never }

type PlainTextProps = TextLayoutProps & { text: string; runs?: never }
/** In a Paragraph body, href sets the inline run's link destination. */
export type TextProps = TextLayoutProps & TextContentProps & Pick<TextRun, "href">

interface ParagraphLayoutProps extends TextLayoutProps {
  /** Reserve space to the left of the text, in CSS pixels. */
  measureInsetLeft?(context: Pick<DrawCanvas, "text" | "textRevision">): number
  /** Paint behind the selection and text using the paragraph's measured visual lines. */
  drawBackground?(
    canvas: Pick<DrawCanvas, "fillRect" | "fillText">, size: Readonly<Size>, lines: readonly Readonly<ParagraphLine>[], insetLeft: number,
  ): void
}

export type ParagraphProps = ParagraphLayoutProps & TextContentProps<ParagraphChildren>
export type ParagraphSpecProps = ParagraphLayoutProps & { runs: readonly TextRun[] }
type TextSeed = ParagraphLayoutProps & { text?: string; runs?: readonly TextRun[] }

/** Resolve a textual JSX body to its single host value, including lazy fragment parts from a forwarding component. */
export function textFromChildren(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number") return String(value)
  if (value == null || typeof value === "boolean") return ""
  if (typeof value === "function") return textFromChildren(value())
  if (Array.isArray(value)) {
    let text = ""
    for (const part of value) text += textFromChildren(part)
    return text
  }
  throw new TypeError("Text and Paragraph expect text children. Use runs for styled text and links.")
}

/** Every snapshot contains exactly one content field, even when a spread drops its last source. */
export function resolveTextInput(props: Record<string, unknown>): void {
  if (props.runs === undefined) {
    props.text = textFromChildren(props.text ?? props.children)
    if (props.runs !== undefined || "runs" in props) props.runs = undefined
  } else if (props.text !== undefined || "text" in props) {
    props.text = undefined
  }
  if (props.children !== undefined || "children" in props) props.children = undefined
}

export interface SpacerProps extends Pick<ViewLayoutProps, "id" | "layoutRole" | "layoutData" | "anchorRef">, LayerChildProps, SizeConstraintProps {
  /** Minimum length on the parent stack's main axis, in CSS px. */
  minLength?: number
  /** Share of the remaining space. Defaults to 1. */
  grow?: number
}

export type Alignment = "start" | "center" | "end" | "stretch"
export type Justify = "start" | "center" | "end" | "between" | "around" | "evenly"

export interface EdgeInsets {
  readonly top?: number
  readonly right?: number
  readonly bottom?: number
  readonly left?: number
}

/** A container's box and color overrides for interaction states. */
export type ContainerStyle = RectStyle

export interface ContainerProps extends ViewLayoutProps, InteractionProps {
  children?: Child
  gap?: number
  /** Horizontal spacing between items on Row and Grid. Defaults to `gap`. */
  columnGap?: number
  /** Vertical spacing between wrapped lines on Row, items on Col, and tracks on Grid. Defaults to `gap`. */
  rowGap?: number
  /** Use one inset for every edge or override individual edges. */
  padding?: number | EdgeInsets
  /** Horizontal insets, with left and right overrides from padding. */
  paddingX?: number
  /** Vertical insets, with top and bottom overrides from padding. */
  paddingY?: number
  align?: Alignment
  /** Main-axis child distribution on Row and Col when spare space remains. */
  justify?: Justify
  clip?: boolean
  /** Allow selecting and copying across descendant selectable paragraphs in document order. */
  selectionScope?: boolean
  /** @internal Mark this container as a group for compiled Tailwind `group-hover:` / `group-focus-within:` styles. */
  hoverGroup?: true | string
  /** Paints the container's fill and border behind its children. */
  style?: ContainerStyle
  /** Reactive translation of this container's contents in CSS px. */
  contentOffset?: () => Point
}

export type LayersAlignment =
  | "topStart" | "topCenter" | "topEnd"
  | "centerStart" | "center" | "centerEnd"
  | "bottomStart" | "bottomCenter" | "bottomEnd"

/** Placement of a direct child within a Layers container's padded content area. */
export interface LayerChildProps {
  /** Size after the ordinary children establish the container's size. */
  sizing?: "overlay" | "matchParent"
  /** Cross-axis / vertical alignment, defaulting to the parent container's alignment. */
  alignSelf?: Alignment
  /** Horizontal alignment within Layers, defaulting to the container's horizontal alignment. */
  justifySelf?: Alignment
}

export interface RowProps extends ContainerProps {
  /** Wrap overflowing children onto subsequent horizontal lines (CSS `flex-wrap: wrap`). */
  wrap?: boolean
}

export interface LayersProps extends Omit<ContainerProps, "align" | "gap" | "columnGap" | "rowGap"> {
  /** Alignment within the padded content area. Defaults to center. */
  alignment?: LayersAlignment
}

export interface LayoutProps<Result = any> extends Omit<ContainerProps, "align" | "gap" | "columnGap" | "rowGap"> {
  layout: LayoutProtocol<Result>
  /** Supply a visible rectangle in content coordinates, for example from a canvas camera. */
  viewport?: () => Readonly<Bounds>
  /** Optional reactive window handle created with `createLayoutWindow()`. */
  windowRef?: LayoutWindowHandle
  /** Called after layout settles with the result of the layout placement. */
  onLayout?(result: Result): void
}

export type Track = number | Readonly<{ fraction: number }>

export interface GridProps extends ContainerProps {
  /** Defaults to one flexible column. */
  columns?: readonly Track[]
  /** Rows beyond this list are sized to their contents. */
  rows?: readonly (Track | "auto")[]
}

export interface GridCellProps extends ContainerProps {
  columnSpan?: number
  rowSpan?: number
}

export type ScrollAxis = "vertical" | "horizontal" | "both"

export interface ScrollViewProps<Result = any> extends Omit<ContainerProps, "clip" | "contentOffset" | keyof InteractionProps>, AnchorProps {
  style?: Omit<BoxStyle<ColorSource>, "fill"> & { fill?: RectStyle["fill"] }
  /** Defaults to vertical. Children are stacked like a Col on every axis. */
  axis?: ScrollAxis
  /** Requested vertical scroll offset in CSS px. Pair it with `onScroll` to follow user scrolling. */
  offset?: number
  /** Requested horizontal scroll offset in CSS px from the left edge. Pair it with `onScrollX`. */
  offsetX?: number
  /** Reports the vertical offset after wheel, drag, keyboard or controller scrolling. */
  onScroll?(offset: number): void
  /** Reports the horizontal offset after the user scrolls. */
  onScrollX?(offset: number): void
  controller?: ScrollController
  /** Follow the end of the vertical axis, or the horizontal axis when it is the only one enabled. */
  anchor?: "start" | "end"
  /** Enable elastic rubber-band overscroll past scroll boundaries and spring-back on release (defaults to `false`). */
  bounces?: boolean
  /** Optional custom layout for this scroll view. */
  layout?: LayoutProtocol<Result>
  /** Optional reactive window handle created with `createLayoutWindow()`. */
  windowRef?: LayoutWindowHandle
  /** Called after layout settles with the result of the layout placement. */
  onLayout?(result: Result): void
}

/** The scroll props the engine reads: requested offsets are bridged into signals the scroll manager can write. */
export interface ScrollSpecProps extends Omit<ScrollViewProps<any>, "offset" | "offsetX" | "onScroll" | "onScrollX"> {
  offset?: Signal<number>
  offsetX?: Signal<number>
}

export interface LazyListProps<T> extends Omit<ScrollViewProps, "children" | "layout" | "onLayout"> {
  /** Horizontal lists virtualize columns. Vertical and two-axis lists virtualize rows. */
  axis?: ScrollAxis
  /** Supply a new array when the list changes. */
  items: readonly T[]
  /** Stable, unique item ID. The scroll controller can reveal this ID before the item mounts. */
  itemKey(item: T): Key
  /** Runs once per mounted row under its own owner. `index` follows the row when the list is reordered. */
  renderItem(item: T, index: () => number): Child
  /** Height estimate in CSS px for vertical and two-axis lists, excluding the gap. Defaults to 64. */
  estimatedItemHeight?: number | ((item: T, index: number) => number)
  /** Width estimate in CSS px for horizontal lists, excluding the gap. Defaults to 64. */
  estimatedItemWidth?: number | ((item: T, index: number) => number)
  /** Extra CSS px to mount on each side along the list axis. Defaults to half that viewport dimension. */
  overscan?: number
}

export interface CollapseProps extends Pick<
  ContainerProps,
  "children" | "class" | "className" | "classList" | "style" | "padding" | "paddingX" | "paddingY" | "gap" |
  "width" | "grow" | "shrink" | "basis" | "opacity" | "transition" | "id" | "layoutRole" | "layoutData" | "anchorRef"
>, LayerChildProps, SizeConstraintProps {
  expanded: boolean
  animation?: AnimationOptions
}

export type OverlayAnchor = symbol
export type OverlaySide = "top" | "bottom" | "left" | "right"
export type OverlayPlacement =
  | { kind: "absolute"; x: number; y: number }
  | { kind: "point"; x: number; y: number }
  | { kind: "center" }
  | {
    /** Aligns the panel inside the overlay viewport (after `margin`). Use for edge drawers and corner toasts. */
    kind: "viewport"
    horizontal?: Exclude<Alignment, "stretch">
    vertical?: Exclude<Alignment, "stretch">
  }
  | {
    kind: "anchor"
    anchor: OverlayAnchor
    side?: OverlaySide
    align?: Exclude<Alignment, "stretch">
    gap?: number
    /** Positions the measured panel relative to its anchor, within the viewport. */
    position?(anchor: Readonly<Bounds>, panel: Readonly<Size>): Point
  }

export type OverlayDismissReason = "outside" | "escape" | "anchor-hidden"

export interface OverlayProps {
  /** The overlay mounts its children while this is true and keeps them until its exit transition ends. */
  open: boolean
  /** Compile-time Tailwind utility classes (overrides panel style, dimensions, padding, gap, opacity, and transform). */
  class?: ClassValue
  /** Compile-time JSX alias for `class`. */
  className?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  /** Runtime custom CSS variables (`--*`) driving `var(--*)` utilities in `class` / `cva`. */
  vars?: StyleVars
  opacity?: NumberSource
  transform?: TransformSource
  transition?: ViewTransitionProp
  /** Shared-element key: hands off scene-space bounds between a resting host and this overlay panel. */
  layoutId?: string
  /** FLIP layout transition for `layoutId` handoffs and panel bounds updates. */
  layoutTransition?: LayoutTransitionProp
  placement: OverlayPlacement | (() => OverlayPlacement)
  width?: number
  maxHeight?: number
  /**
   * Make the panel take all the available width or height, inside the margin and `maxHeight`, instead of its content
   * size. Growing children share the extra height. Use it for sheets and drawers that span an edge of the window.
   */
  fill?: "width" | "height" | "both"
  margin?: number
  style?: BoxStyle
  /** Set false for a visual overlay that passes pointer and keyboard input through. */
  interactive?: boolean
  modal?: boolean
  backdrop?: PaintColor
  /** Compile-time Tailwind classes applied to the overlay's internal backdrop rect (e.g. `"bg-backdrop backdrop-blur-[2px]"`). */
  backdropClass?: ClassValue
  /** Keep this overlay inside the content viewport even when the host provides a larger out-paint overlay surface. */
  clipToContent?: boolean
  dismissOnBackdrop?: boolean
  /** Set false to disable Escape dismissal (a modal without interactive children still allows Escape for deadlock freedom). */
  dismissOnEscape?: boolean
  /** Dismisses the overlay when the canvas loses focus. */
  dismissOnBlur?: boolean
  onDismiss?(reason: OverlayDismissReason): void
  onKeyDown?(event: KeyInputEvent, size: Readonly<Size>): void
  /** Handles context menu requests in this layer without a matching Rect handler. */
  onContextMenu?(point: Readonly<Point>): void
  children?: Child
}

export interface OverlaySpec {
  kind: "overlay"
  props: OverlayProps
}

interface HostPropsByKind {
  rect: RectProps
  text: PlainTextProps
  paragraph: ParagraphSpecProps
  spacer: SpacerProps & ViewLayoutProps
  row: RowProps
  col: ContainerProps
  layout: LayoutProps
  layers: LayersProps
  grid: GridProps
  "grid-cell": GridCellProps
  scroll: ScrollSpecProps
}

type TextDeclaration = "text" | "paragraph"
type TextSource = string | readonly TextRun[]
export type HostSpec = { [K in HostKind]: { kind: K; props: HostPropsByKind[K] } &
  (K extends TextDeclaration ? { readonly declaration: TextDeclaration; textSource: TextSource } : {}) }[HostKind]
export type TextSpec = Extract<HostSpec, { kind: "text" | "paragraph" }>

type ContainerSpec = Extract<HostSpec, { kind: "row" | "col" | "layout" | "layers" | "grid" | "grid-cell" | "scroll" }>

export type { Child }

export function validateMaxLines(value: unknown): void {
  if (value !== undefined && value !== Infinity && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)) {
    throw new RangeError("Text maxLines must be a positive integer or Infinity.")
  }
}

export function validateGridSpan(value: unknown): void {
  const span = value ?? 1
  if (typeof span !== "number" || !Number.isSafeInteger(span) || span < 1) throw new RangeError("GridCell spans must be positive integers")
}

/**
 * Build the engine spec for a host kind. Setup-once hosts call this once at creation; later prop writes mutate
 * `spec.props` in place.
 */
export function createSpec(kind: HostKind, props: Record<string, unknown>): HostSpec {
  switch (kind) {
    case "col": return { kind: "col", props: props as ContainerProps }
    case "row": return { kind: "row", props: props as RowProps }
    case "layers": return { kind: "layers", props: props as LayersProps }
    case "grid": {
      // A reactive `columns` binds after creation, so layout checks that the tracks exist.
      return { kind: "grid", props: props as unknown as GridProps }
    }
    case "grid-cell": {
      const cell = props as GridCellProps
      validateGridSpan(cell.columnSpan)
      validateGridSpan(cell.rowSpan)
      return { kind: "grid-cell", props: cell }
    }
    case "layout": return { kind: "layout", props: props as unknown as LayoutProps }
    case "rect": return { kind: "rect", props: props as RectProps }
    case "text":
    case "paragraph": {
      resolveTextInput(props)
      validateMaxLines(props.maxLines)
      normalizeTextProps(kind, props)
      return projectText(kind, (props.runs ?? props.text) as TextSource, props)
    }
    case "spacer": return { kind: "spacer", props: { ...(props as SpacerProps), grow: (props as SpacerProps).grow ?? 1 } }
    case "scroll": return { kind: "scroll", props: props as ScrollSpecProps }
  }
}

/** Erase only defaults that stay equivalent under future edits (including a switch to RTL). */
export function normalizeTextProps(declaration: TextDeclaration, props: TextSeed): void {
  props.selectable ??= declaration === "paragraph"
  if (props.align === "start") props.align = undefined
  if (props.direction === "auto") props.direction = undefined
  if (props.whiteSpace === "normal") props.whiteSpace = undefined
  if (props.overflow === "clip") props.overflow = undefined
  if (props.textTransform === "none") props.textTransform = undefined
  const spacing = props.letterSpacing
  if (spacing === 0 || (typeof spacing === "string" && Number.parseFloat(spacing) === 0)) props.letterSpacing = undefined
  if (props.tabularNums === false) props.tabularNums = undefined
  // Preserve underline=false. A future link would otherwise acquire its default underline.
  if (props.strikethrough === false) props.strikethrough = undefined
}

function compactText(source: TextSource, props: TextSeed): string | undefined {
  if (props.selectable || props.measureInsetLeft || props.drawBackground || props.whiteSpace ||
      props.overflow || props.letterSpacing || props.tabularNums || props.textTransform ||
      (props.align && props.align !== "left") || props.direction === "rtl") return
  let run: TextRun | undefined
  if (typeof source !== "string") {
    if (source.length !== 1) return
    run = source[0]
    if (run.font !== undefined || run.color !== undefined || run.href !== undefined || run.box !== undefined) return
    source = run.text
  }
  if ((run?.underline ?? props.underline) || (run?.strikethrough ?? props.strikethrough)) return
  // Only in the proven LTR subset do physical left and explicit ltr coincide with the defaults.
  return needsBidi(source) ? undefined : source
}

/** The declaration determines defaults. The source owns the original value, even when
 * a string is materialized as a run or a single run is stored as compact text. */
export function projectText(declaration: TextDeclaration, source: TextSource, props: TextSeed, previous?: TextSpec): TextSpec {
  const text = compactText(source, props)
  if (text !== undefined) {
    props.text = text
    if (props.runs !== undefined) props.runs = undefined
    if (previous?.kind === "text") {
      previous.textSource = source
      return previous
    }
    return { kind: "text", declaration, textSource: source, props: props as PlainTextProps }
  }
  if (previous?.kind !== "paragraph" || previous.textSource !== source) {
    props.runs = typeof source === "string" ? [{ text: source }] : source
  }
  if (props.text !== undefined) props.text = undefined
  if (previous?.kind === "paragraph") {
    previous.textSource = source
    return previous
  }
  return { kind: "paragraph", declaration, textSource: source, props: props as ParagraphSpecProps }
}

export function createOverlayAnchor(): OverlayAnchor {
  return Symbol("overlay anchor")
}

export function fr(fraction: number): Track {
  if (!(fraction > 0 && Number.isFinite(fraction))) throw new RangeError("fr() requires a positive weight")
  return { fraction }
}

/** The implicit paint rank of a sticky host is above its ordinary siblings. */
export function resolvedZIndex(value: unknown, edge: StickyEdge | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : edge === undefined ? 0 : 1
}

export function dimension(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, value) : 0
}

export function hasBoxPaint(style: RectStyle | BoxStyle | undefined): boolean {
  return style !== undefined && (style.fill !== undefined ||
    style.paintEffect !== undefined || style.backdropEffect !== undefined ||
    boxShadows(style.shadow).length > 0 || dimension(style.ring?.width) > 0 || dimension(style.ring?.offsetWidth) > 0 ||
    dimension(style.borderTop?.width ?? style.border?.width) > 0 ||
    dimension(style.borderRight?.width ?? style.border?.width) > 0 ||
    dimension(style.borderBottom?.width ?? style.border?.width) > 0 ||
    dimension(style.borderLeft?.width ?? style.border?.width) > 0)
}

/** The interaction props of a Rect or container that accepts them. */
export function interactionOf(spec: HostSpec): InteractionProps | undefined {
  return spec.kind === "rect" || (isContainer(spec) && spec.kind !== "scroll") ? spec.props : undefined
}

/** The box style of a Rect or container, including its interaction colors. */
export function boxStyleOf(spec: HostSpec): RectStyle | undefined {
  return spec.kind === "rect" || isContainer(spec) ? spec.props.style : undefined
}

export function viewStatesOf(spec: HostSpec): ViewStateStyles | undefined {
  return spec.kind === "text" || spec.kind === "paragraph" ? spec.props.style : boxStyleOf(spec)
}

export function hasStatePresentation(spec: HostSpec, channel?: "opacity" | "transform"): boolean {
  const style = viewStatesOf(spec)
  if (!style) return false
  return affectsPresentation(style.hover, channel) || affectsPresentation(pressedStateOf(style), channel) ||
    affectsPresentation(focusedStateOf(style), channel) || affectsPresentation(style.focusVisible, channel) ||
    affectsPresentation(style.disabled, channel)
}

function affectsPresentation(state: ViewStateStyle | undefined, channel?: "opacity" | "transform"): boolean {
  if (state === undefined) return false
  return channel === undefined ? state.opacity !== undefined || state.transform !== undefined : state[channel] !== undefined
}

/** Whether a container needs its own paint record, for its box or to receive input. */
export function containerPaints(spec: ContainerSpec): boolean {
  const style: ContainerStyle | undefined = spec.props.style
  if (hasBoxPaint(style) || style?.hover || style?.pressed || style?.active || style?.focused || style?.focus ||
      style?.focusVisible || style?.disabled ||
      colorTransitionOf(spec.props.transition) !== undefined ||
      spec.props.groupHover?.fill !== undefined || spec.props.groupHover?.ring !== undefined || spec.props.groupHover?.shadow !== undefined ||
      spec.props.groupFocusWithin?.fill !== undefined || spec.props.groupFocusWithin?.ring !== undefined || spec.props.groupFocusWithin?.shadow !== undefined ||
      spec.props.groupActive?.fill !== undefined || spec.props.groupActive?.ring !== undefined || spec.props.groupActive?.shadow !== undefined ||
      spec.props.groupDisabled?.fill !== undefined || spec.props.groupDisabled?.ring !== undefined || spec.props.groupDisabled?.shadow !== undefined ||
      ("hoverGroup" in spec.props && spec.props.hoverGroup !== undefined)) return true
  const input = interactionOf(spec)
  return Boolean(input && (input.interact || input.cursor || input.onClick || input.onContextMenu ||
    input.onKeyDown || input.onKeyUp || input.onFocus || input.onBlur || input.onPointerEnter || input.onPointerLeave ||
    input.onWheel || input.onDragOver || input.onDrop || input.accessibility !== undefined ||
    input.tabIndex !== undefined || input.focusRef !== undefined))
}

export function isContainerKind(kind: HostKind): kind is ContainerSpec["kind"] {
  return kind === "row" || kind === "col" || kind === "layout" || kind === "layers" || kind === "grid" ||
    kind === "grid-cell" || kind === "scroll"
}

export function isContainer(spec: HostSpec): spec is ContainerSpec {
  return isContainerKind(spec.kind)
}
