/** @jsxImportSource @sunglint/ui */
import {
  Row, createSignal, withAlpha,
  type Child, type ClassList, type ClassValue, type ContainerProps, type DrawCanvas,
  type KeyInputEvent, type PaintColor, type PointerInputEvent, type Size, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, defaultFontFamily, resolveClassProps } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { type ControlHandle } from "./primitive/label"
import { TextBox, type TextBoxHandle } from "./text-box"
import type { TextFieldCore } from "./text-field-core"

export type TextareaResize = "none" | "vertical" | "horizontal" | "both"

/** Reusable `<Textarea>` recessed container box variants compiled at build time via `cva`. */
export const textareaVariants = cva("rounded-md transition-all duration-150", {
  variants: {
    focused: {
      true: "",
      false: "",
    },
    invalid: {
      true: "",
      false: "",
    },
    disabled: {
      true: "bg-panel border border-border cursor-default",
      false: "bg-control dark:bg-s0 cursor-text",
    },
  },
  compoundVariants: [
    {
      disabled: false,
      invalid: true,
      focused: true,
      class: "border border-danger ring-2 ring-danger/25 shadow-xs",
    },
    {
      disabled: false,
      invalid: true,
      focused: false,
      class: "border border-danger shadow-xs",
    },
    {
      disabled: false,
      invalid: false,
      focused: true,
      class: "border border-accent ring-2 ring-focus-ring/25 shadow-xs",
    },
    {
      disabled: false,
      invalid: false,
      focused: false,
      class: "border border-control-border hover:border-muted-text shadow-xs",
    },
  ],
  defaultVariants: {
    focused: false,
    invalid: false,
    disabled: false,
  },
})

export interface TextareaProps {
  id?: ViewId
  /** Controlled multi-line text value. */
  value: string
  /** Invoked whenever the text changes. */
  onChange?: (value: string) => void
  /** Invoked when pressing `Cmd+Enter` or `Ctrl+Enter`. */
  onSubmit?: (value: string) => void
  /** Invoked before built-in key handling; return `true` to suppress default behavior. */
  onKeyDown?: (event: KeyInputEvent) => boolean | void
  /** Invoked whenever focus enters or leaves the textarea. */
  onFocusChange?: (focused: boolean) => void
  /** Placeholder text shown when `value` is empty. */
  placeholder?: string
  /** Visible line count used for default height (or minimum height with `autoResize`). Defaults to `4`. */
  rows?: number
  /** Automatically grow height with wrapped content up to `maxRows`. */
  autoResize?: boolean
  /** Maximum visible rows when `autoResize` is enabled (also caps vertical drag resize when specified). Defaults to `10` for `autoResize`. */
  maxRows?: number
  /** Interactive corner drag resize mode. Defaults to `"none"`. */
  resize?: TextareaResize
  /** Disable pointer and keyboard interaction. */
  disabled?: boolean
  /** Allow focusing, selecting, and copying while preventing edits. */
  readOnly?: boolean
  /** Highlight the control in the theme's danger state. */
  invalid?: boolean
  /** Optional maximum UTF-16 character length. */
  maxLength?: number
  /** Accessible name when not inside a `<Field>` or `<Label>`. */
  ariaLabel?: string
  /** Optional handle for `<Label for={handle}>` or `<Primitive.Label for={handle}>` linking. */
  controlRef?: ControlHandle
  /** Imperative `TextBoxHandle` receiver. */
  ref?: (handle: TextBoxHandle) => void
  /** Compile-time Tailwind classes overriding the textarea box surface and text font/color. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  height?: ContainerProps["height"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

const FONT_SIZE = 14
const LINE_HEIGHT = 20
const PAD_X = 10
const PAD_Y = 8
const SCROLLBAR_RAIL = 10
const SCROLLBAR_INSET = 4
const RESIZE_HIT = 16
const MIN_THUMB = 22
const MIN_RESIZE_WIDTH = 140
const MAX_RESIZE_HEIGHT = 640

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

export function Textarea(props: TextareaProps): Child {
  const field = useFieldContext()
  const [focused, setFocused] = createSignal(false)
  const [sbHovered, setSbHovered] = createSignal(false)
  const [sbDragging, setSbDragging] = createSignal(false)
  const [resizeHovered, setResizeHovered] = createSignal(false)
  const [resizing, setResizing] = createSignal(false)
  const [dragHeight, setDragHeight] = createSignal<number | undefined>(undefined)
  const [dragWidth, setDragWidth] = createSignal<number | undefined>(undefined)
  let sbGrabOffset = 0
  let resizeStartW = 0
  let resizeStartH = 0
  let boxHandle: TextBoxHandle | undefined

  const isDisabled = () => Boolean(props.disabled || field?.disabled())
  const isReadOnly = () => Boolean(props.readOnly || field?.readOnly())
  const isInvalid = () => Boolean(props.invalid || field?.invalid())
  const rows = () => Math.max(1, Math.round(props.rows ?? 4))
  const maxRows = () => Math.max(rows(), Math.round(props.maxRows ?? 10))
  const minHeight = () => rows() * LINE_HEIGHT + PAD_Y * 2
  const maxHeight = () => maxRows() * LINE_HEIGHT + PAD_Y * 2
  const resizeMode = (): TextareaResize => props.resize ?? "none"
  const canResizeY = () => !isDisabled() && (resizeMode() === "vertical" || resizeMode() === "both")
  const canResizeX = () => !isDisabled() && (resizeMode() === "horizontal" || resizeMode() === "both")
  const canResize = () => canResizeX() || canResizeY()
  const minResizeHeight = () => Math.min(minHeight(), 2 * LINE_HEIGHT + PAD_Y * 2)
  const maxResizeHeight = () => props.maxRows !== undefined ? maxHeight() : MAX_RESIZE_HEIGHT
  const resizeCursor = () => {
    const mode = resizeMode()
    return mode === "both" ? "nwse-resize" : mode === "horizontal" ? "ew-resize" : "ns-resize"
  }
  const boxOverrides = () => resolveClassProps(props.class, "box")
  const effectiveHeight = () =>
    dragHeight() ?? props.height ?? (props.autoResize || boxOverrides().height !== undefined ? undefined : minHeight())
  const textOverrides = () => resolveClassProps(props.class, "text")
  const font = () => {
    const customFont = textOverrides().font
    return typeof customFont === "string" ? customFont : `${FONT_SIZE}px ${defaultFontFamily}`
  }
  const textColor = (): PaintColor => {
    const custom = textOverrides().color
    if (custom !== undefined) return custom as PaintColor
    return isDisabled() ? "disabledText" : "text"
  }

  const onResizeGrip = (x: number, y: number, width: number, height: number): boolean =>
    canResize() && x >= width - RESIZE_HIT && y >= height - RESIZE_HIT

  const sbGeometry = (railH: number, core: TextFieldCore) => {
    const m = core.scrollMetrics()
    const bottomInset = canResize() ? RESIZE_HIT : SCROLLBAR_INSET
    const trackLen = Math.max(1, railH - SCROLLBAR_INSET - bottomInset)
    const ratio = m.contentHeight > 0 ? m.viewportHeight / m.contentHeight : 1
    const thumbLen = Math.min(trackLen, Math.max(MIN_THUMB, ratio * trackLen))
    const travel = Math.max(0, trackLen - thumbLen)
    const frac = m.maxOffset > 0 ? clamp(m.offset / m.maxOffset, 0, 1) : 0
    return { ...m, thumbLen, travel, thumbY: SCROLLBAR_INSET + frac * travel }
  }

  const scrollToThumbTop = (top: number, railH: number, core: TextFieldCore): void => {
    const g = sbGeometry(railH, core)
    if (g.maxOffset <= 0.5) return
    const next = g.travel > 0 ? clamp((top - SCROLLBAR_INSET) / g.travel, 0, 1) * g.maxOffset : 0
    core.setScrollY(next)
  }

  const handlePointer = (event: PointerInputEvent, core: TextFieldCore): boolean => {
    if (isDisabled() || event.button !== 0) return false

    if (resizing()) {
      if (event.type === "move") {
        if (canResizeY()) {
          setDragHeight(clamp(Math.round(resizeStartH + event.translation.y), minResizeHeight(), maxResizeHeight()))
        }
        if (canResizeX()) {
          setDragWidth(Math.max(MIN_RESIZE_WIDTH, Math.round(resizeStartW + event.translation.x)))
        }
      } else if (event.type === "up" || event.type === "cancel") {
        setResizing(false)
      }
      return true
    }

    if (event.type === "down" && onResizeGrip(event.position.x, event.position.y, event.size.width, event.size.height)) {
      event.preventDefault()
      resizeStartW = event.size.width
      resizeStartH = event.size.height
      setResizing(true)
      return true
    }

    const g = sbGeometry(event.size.height, core)
    const onRail = g.maxOffset > 0.5 && event.position.x >= event.size.width - SCROLLBAR_RAIL

    if (event.type === "down" && onRail) {
      event.preventDefault()
      const y = event.position.y
      if (y >= g.thumbY && y <= g.thumbY + g.thumbLen) {
        sbGrabOffset = y - g.thumbY
      } else {
        sbGrabOffset = g.thumbLen / 2
        scrollToThumbTop(y - sbGrabOffset, event.size.height, core)
      }
      setSbDragging(true)
      return true
    }
    if (sbDragging()) {
      if (event.type === "move") {
        scrollToThumbTop(event.position.y - sbGrabOffset, event.size.height, core)
      } else if (event.type === "up" || event.type === "cancel") {
        setSbDragging(false)
      }
      return true
    }
    return false
  }

  const renderChromeOverlay = (canvas: DrawCanvas, { width, height }: Readonly<Size>, core: TextFieldCore): void => {
    const g = sbGeometry(height, core)
    if (g.maxOffset > 0.5) {
      const isDrag = sbDragging()
      const isHover = sbHovered()
      const w = canvas.animated("sb-w", isDrag || isHover ? 6 : 4.5, { durationMs: 120, easing: "ease-out" })
      const a = canvas.animated("sb-a", isDrag ? 0.68 : isHover ? 0.52 : 0.34, { durationMs: 120, easing: "ease-out" })
      canvas.fillRect(width - w - 2, g.thumbY, w, g.thumbLen, withAlpha(canvas.theme.colors.mutedText, a), w / 2)
    }

    if (canResize()) {
      const gripAlpha = canvas.animated(
        "rz-a",
        resizing() ? 0.88 : resizeHovered() ? 0.72 : 0.42,
        { durationMs: 120, easing: "ease-out" },
      )
      const gripColor = withAlpha(canvas.theme.colors.mutedText, gripAlpha)
      canvas.fillRect(width - 11, height - 7.125, 9, 1.25, gripColor, 0.625, -Math.PI / 4)
      canvas.fillRect(width - 6.5, height - 4.825, 4.6, 1.25, gripColor, 0.625, -Math.PI / 4)
    }
  }

  return (
    <Row
      id={props.id}
      clip
      class={textareaVariants({
        focused: focused(),
        invalid: isInvalid(),
        disabled: isDisabled(),
        class: props.class,
      })}
      vars={props.vars}
      width={dragWidth() ?? props.width}
      height={effectiveHeight()}
      minWidth={props.minWidth ?? MIN_RESIZE_WIDTH}
      maxWidth={props.maxWidth}
      grow={dragWidth() !== undefined ? undefined : props.grow}
      alignSelf={dragWidth() !== undefined ? "start" : props.alignSelf}
    >
      <TextBox
        ref={h => {
          boxHandle = h
          props.ref?.(h)
        }}
        controlRef={props.controlRef}
        grow={1}
        height={effectiveHeight() !== undefined ? "100%" : undefined}
        multiline={true}
        value={props.value}
        onChange={props.onChange}
        onSubmit={props.onSubmit}
        onKeyDown={props.onKeyDown}
        onFocusChange={next => {
          setFocused(next)
          props.onFocusChange?.(next)
        }}
        disabled={isDisabled()}
        readOnly={isReadOnly()}
        invalid={isInvalid()}
        maxLength={props.maxLength}
        placeholder={props.placeholder}
        ariaLabel={props.ariaLabel}
        font={font()}
        fontSize={FONT_SIZE}
        lineHeight={LINE_HEIGHT}
        paddingX={PAD_X}
        paddingY={PAD_Y}
        textColor={textColor()}
        measureHeight={props.autoResize && dragHeight() === undefined && props.height === undefined
          ? (w, ctx) => clamp(boxHandle ? boxHandle.measureContentHeight(w, ctx.text) : minHeight(), minHeight(), maxHeight())
          : undefined}
        cursor={
          isDisabled()
            ? "default"
            : resizing() || resizeHovered()
              ? resizeCursor()
              : sbDragging()
                ? "grabbing"
                : sbHovered()
                  ? "pointer"
                  : "text"
        }
        onPointerOverride={handlePointer}
        onHover={(e, core) => {
          const onGrip = onResizeGrip(e.position.x, e.position.y, e.size.width, e.size.height)
          setResizeHovered(onGrip)
          const g = sbGeometry(e.size.height, core)
          setSbHovered(!onGrip && g.maxOffset > 0.5 && e.position.x >= e.size.width - SCROLLBAR_RAIL)
        }}
        onHoverChange={inside => {
          if (!inside) {
            setResizeHovered(false)
            setSbHovered(false)
          }
        }}
        renderOverlay={renderChromeOverlay}
      />
    </Row>
  )
}
