/** @jsxImportSource @sunglint/ui */
import {
  Rect, createContext, interact, onCleanup, useContext, withAlpha,
  type Child, type ClassList, type ClassValue, type ContainerProps, type DrawCanvas,
  type HoverInputEvent, type KeyInputEvent, type PaintColor, type PointerInputEvent,
  type Size, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { defaultFontFamily, resolveClassProps } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { attachControlRegistration, type ControlHandle } from "./primitive/label"
import { TextFieldCore } from "./text-field-core"

export type InputGroupSize = "sm" | "md" | "lg"

export interface InputGroupContextValue {
  readonly size: () => InputGroupSize
  readonly disabled: () => boolean
  readonly invalid: () => boolean
  readonly setFocused: (focused: boolean) => void
  readonly registerFocus: (focus: () => void) => () => void
}

/** Shared context provided by `<InputGroup>` so nested `<Input>`, `<NumberInput>`, and `<TextBox>` stay borderless and drive the group focus ring. */
export const InputGroupContext = createContext<InputGroupContextValue | undefined>(undefined)

/** Read the enclosing `<InputGroup>` context, if any. */
export function useInputGroup(): InputGroupContextValue | undefined {
  return useContext(InputGroupContext)
}

export interface DrawTextFieldSurfaceOptions {
  readonly core: TextFieldCore
  readonly width: number
  readonly height: number
  readonly font: string
  readonly fontSize: number
  readonly lineHeight: number
  readonly padX: number
  readonly padY: number
  readonly multiline: boolean
  readonly align?: "start" | "center"
  readonly placeholder?: string
  readonly textColor: PaintColor
  readonly placeholderColor: PaintColor
  readonly caretColor: PaintColor
  readonly disabled: boolean
  readonly reducedMotion: boolean
  readonly onOriginX?: (originX: number) => void
}

/** Shared 4-layer GPU text canvas renderer (selection -> text/placeholder -> IME preedit -> SDF caret). */
export function drawTextFieldSurface(canvas: DrawCanvas, opts: DrawTextFieldSurfaceOptions): void {
  const { core, width, height, font, fontSize, lineHeight, padX, padY, multiline } = opts
  const state = core.resolveLayout(canvas.text, width, height)
  const textTop = multiline ? padY : (height - lineHeight) / 2
  const originX = !multiline && opts.align === "center"
    ? (state.scrollX > 0 ? padX : Math.max(padX, (width - (state.displayText.length > 0 ? state.layout.lineWidth(0) : 0)) / 2))
    : padX
  opts.onOriginX?.(originX)

  const firstLine = multiline ? Math.max(0, Math.floor((state.scrollY - padY) / lineHeight)) : 0
  const lastLine = multiline ? Math.min(state.layout.lineCount - 1, Math.ceil((state.scrollY + height) / lineHeight)) : 0

  // 1. Selection highlights
  if (core.focused && state.selStart < state.selEnd) {
    // Rows outside the view are never read: wrapping them would move the rows on screen.
    const boxes = multiline
      ? state.layout.selection(
        Math.max(state.selStart, state.layout.lineAt(firstLine).start), Math.min(state.selEnd, state.layout.lineAt(lastLine).end + 1),
      )
      : state.layout.selection(state.selStart, state.selEnd)
    const selColor = withAlpha(canvas.theme.colors.accent, 0.24)
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]
      if (multiline) {
        const y = textTop + b.y - state.scrollY
        if (y + b.height < 0 || y > height) continue
        canvas.fillRect(originX + b.x, y, b.width, b.height, selColor, 2)
      } else {
        canvas.fillRect(originX + b.x - state.scrollX, textTop + b.y, b.width, b.height, selColor, 2)
      }
    }
  }

  // 2. Placeholder or visible text
  if (state.displayText.length === 0) {
    if (opts.placeholder) {
      canvas.fillText(opts.placeholder, originX, textTop, {
        font,
        lineHeight,
        color: opts.placeholderColor,
        maxWidth: Math.max(0, width - originX * 2),
        overflow: "ellipsis",
      })
    }
  } else if (multiline) {
    for (let i = firstLine; i <= lastLine; i++) {
      const row = state.layout.lineAt(i)
      if (row.text.length === 0) continue
      canvas.fillText(row.text, originX, textTop + i * lineHeight - state.scrollY, {
        font,
        lineHeight,
        color: opts.textColor,
      })
    }
  } else {
    const vis = state.layout.visibleLine(0, state.scrollX, state.scrollX + width)
    canvas.fillText(vis.text, originX + vis.x - state.scrollX, textTop, {
      font,
      lineHeight,
      color: opts.textColor,
    })
  }

  // 3. IME preedit underline
  if (state.preeditStart >= 0 && state.preeditEnd > state.preeditStart) {
    const preBoxes = state.layout.selection(state.preeditStart, state.preeditEnd)
    for (let i = 0; i < preBoxes.length; i++) {
      const b = preBoxes[i]
      const underlineX = multiline ? originX + b.x : originX + b.x - state.scrollX
      const underlineY = (multiline ? textTop + b.y - state.scrollY : textTop + b.y) + lineHeight - 2
      canvas.fillRect(underlineX, underlineY, b.width, 1.5, "accent")
    }
  }

  // 4. Analytical SDF caret when focused
  const caretAlpha = canvas.animated(
    "caret-alpha",
    core.focused && !opts.disabled ? 1 : 0,
    resolveMotion(motionPresets.micro, opts.reducedMotion),
  )
  if (caretAlpha > 0.02) {
    const caretH = Math.min(lineHeight, fontSize + 4)
    const caretY = multiline
      ? textTop + state.caret.y - state.scrollY + (lineHeight - caretH) / 2
      : textTop + (lineHeight - caretH) / 2
    const caretX = multiline ? originX + state.caret.x : originX + state.caret.x - state.scrollX
    if (!multiline || (caretY + caretH >= 0 && caretY <= height)) {
      const baseColor = typeof opts.caretColor === "string" ? canvas.theme.colors[opts.caretColor] : opts.caretColor
      const fill = baseColor ? withAlpha(baseColor, caretAlpha) : opts.caretColor
      canvas.fillRect(caretX, caretY, 1.5, caretH, fill, 0.75)
    }
  }
}

export type TextBoxRole = "textbox" | "spinbutton" | "combobox"

export interface TextBoxHandle {
  readonly core: TextFieldCore
  readonly focused: () => boolean
  readonly focus: (source?: "pointer") => void
  readonly selectAll: () => void
  readonly clear: () => void
  readonly scrollMetrics: () => ReturnType<TextFieldCore["scrollMetrics"]>
  readonly setScrollY: (next: number) => void
  readonly measureContentHeight: (width: number, textCtx: DrawCanvas["text"]) => number
}

export interface TextBoxProps {
  id?: ViewId
  /** Controlled text value. */
  value: string
  /** Invoked whenever the text changes. */
  onChange?: (value: string) => void
  /** Invoked on submit (`Enter` when single-line, `Cmd/Ctrl+Enter` when multiline). */
  onSubmit?: (value: string) => void
  /** Invoked before built-in key handling; return `true` to suppress default key behavior. */
  onKeyDown?: (event: KeyInputEvent) => boolean | void
  /** Invoked whenever focus enters or leaves the text box. */
  onFocusChange?: (focused: boolean) => void
  /** Invoked whenever the selection anchor or focus moves. */
  onSelectionChange?: (selection: { readonly anchor: number; readonly focus: number }) => void
  /** Enables multi-line wrapped editing and vertical scrolling. Defaults to `false`. */
  multiline?: boolean
  /** Wraps lines in multiline mode. Defaults to `true`. */
  wrap?: boolean
  /** Masks visible & accessible text with bullets (`•`) and blocks copy/cut. */
  mask?: boolean
  /** Maximum UTF-16 character length. */
  maxLength?: number
  /** Focus automatically when mounted. */
  autoFocus?: boolean
  /** Select all text automatically on auto-focus. */
  selectOnFocus?: boolean
  /** Disable pointer and keyboard editing. */
  disabled?: boolean
  /** Allow focusing, selecting, and copying while preventing edits. */
  readOnly?: boolean
  /** Uses danger caret tint when invalid. */
  invalid?: boolean
  /** Placeholder copy rendered when `value` is empty. */
  placeholder?: string
  /** Accessible role exposed to screen readers. Defaults to `"textbox"`. */
  role?: TextBoxRole
  /** Accessible name when not inside a `<Field>`. */
  ariaLabel?: string
  /** Horizontal alignment for single-line text (`"start"` or `"center"`). Defaults to `"start"`. */
  align?: "start" | "center"
  /** Font size in px when `font` is omitted. Defaults to `14`. */
  fontSize?: number
  /** Line height in px. Defaults to `20`. */
  lineHeight?: number
  /** Custom canvas font string (overrides `fontSize`). */
  font?: string
  /** Horizontal text padding inside the surface. Defaults to `10` (multiline) or `2` (single-line). */
  paddingX?: number
  /** Vertical text padding inside the surface (multiline only). Defaults to `8`. */
  paddingY?: number
  /** Foreground text paint color. */
  textColor?: PaintColor
  /** Placeholder text paint color. Defaults to `"mutedText"`. */
  placeholderColor?: PaintColor
  /** Caret paint color. Defaults to `"danger"` when `invalid`, otherwise `"accent"`. */
  caretColor?: PaintColor
  /** Optional custom `TextBoxHandle` receiver for host wrappers. */
  ref?: (handle: TextBoxHandle) => void
  /** Optional handle for `<Primitive.Label for={handle}>` linking. */
  controlRef?: ControlHandle
  /** Optional pointer interceptor; return `true` to handle the event instead of `TextFieldCore`. */
  onPointerOverride?: (event: PointerInputEvent, core: TextFieldCore) => boolean | void
  onHover?: (event: HoverInputEvent, core: TextFieldCore) => void
  onHoverChange?: (inside: boolean) => void
  /** Optional post-text Canvas overlay draw hook (e.g. custom scrollbars or resize grips). */
  renderOverlay?: (canvas: DrawCanvas, size: Readonly<Size>, core: TextFieldCore) => void
  /** Optional dynamic content height measurer (used by auto-resizing wrappers). */
  measureHeight?: (width: number, ctx: { readonly text: DrawCanvas["text"] }) => number
  cursor?: ContainerProps["cursor"]
  width?: ContainerProps["width"]
  height?: ContainerProps["height"]
  minWidth?: ContainerProps["minWidth"]
  minHeight?: ContainerProps["minHeight"]
  maxWidth?: ContainerProps["maxWidth"]
  maxHeight?: ContainerProps["maxHeight"]
  grow?: ContainerProps["grow"]
  shrink?: ContainerProps["shrink"]
  alignSelf?: ContainerProps["alignSelf"]
  sizing?: ContainerProps["sizing"]
  style?: ContainerProps["style"]
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
}

/**
 * Unstyled single-line / multi-line text input primitive (`Layer A`):
 * owns `TextFieldCore`, 4-layer GPU text canvas (`selection` -> `text/placeholder` -> `preedit` -> `caret`),
 * IME positioning, and accessibility stream registration with zero visual border/surface presets.
 */
export function TextBox(props: TextBoxProps): Child {
  const field = useFieldContext()
  const group = useInputGroup()
  const reduced = useReducedMotion()
  const isMultiline = () => Boolean(props.multiline)
  const isDisabled = () => Boolean(props.disabled || group?.disabled() || field?.disabled())
  const isReadOnly = () => Boolean(props.readOnly || field?.readOnly())
  const isInvalid = () => Boolean(props.invalid || group?.invalid() || field?.invalid())
  const fontSize = () => props.fontSize ?? 14
  const lineHeight = () => props.lineHeight ?? 20
  const padX = () => props.paddingX ?? (isMultiline() ? 10 : 2)
  const padY = () => props.paddingY ?? (isMultiline() ? 8 : 0)
  const minPadX = () => padX()
  let centeredPadX = minPadX()

  const textOverrides = () => resolveClassProps(props.class, "text")
  const font = () => {
    if (props.font !== undefined) return props.font
    const customFont = textOverrides().font
    return typeof customFont === "string" ? customFont : `${fontSize()}px ${defaultFontFamily}`
  }
  const textColor = (): PaintColor => {
    if (props.textColor !== undefined) return props.textColor
    const custom = textOverrides().color
    if (custom !== undefined) return custom as PaintColor
    return isDisabled() ? "disabledText" : "text"
  }
  const { labelCtx, labelGuard } = attachControlRegistration(
    props.controlRef ?? field?.controlHandle,
    { focus: () => { core.focusField("pointer"); return core.focused } },
  )
  const accessibleLabel = () =>
    props.ariaLabel ?? labelCtx?.label() ?? field?.label() ?? props.placeholder ?? (isMultiline() ? "Text area" : "Text input")

  const sanitizeSetValue = (next: string): string => {
    const normalized = isMultiline()
      ? next.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
      : next.replace(/[\r\n]+/g, " ")
    const limit = props.maxLength
    return limit !== undefined ? normalized.slice(0, limit) : normalized
  }

  const core = new TextFieldCore({
    multiline: Boolean(props.multiline),
    wrap: props.wrap !== undefined ? () => Boolean(props.wrap) : undefined,
    value: () => props.value,
    onChange: next => props.onChange?.(next),
    onSubmit: val => props.onSubmit?.(val),
    onKeyDown: event => props.onKeyDown?.(event),
    onFocusChange: focused => {
      group?.setFocused(focused)
      props.onFocusChange?.(focused)
    },
    onSelectionChange: sel => props.onSelectionChange?.(sel),
    autoFocus: () => Boolean(props.autoFocus),
    selectOnFocus: () => Boolean(props.selectOnFocus),
    disabled: isDisabled,
    readOnly: isReadOnly,
    mask: () => Boolean(props.mask),
    maxLength: () => props.maxLength,
    label: accessibleLabel,
    font,
    lineHeight,
    padX: () => (props.align === "center" && !isMultiline() ? centeredPadX : padX()),
    padY,
  })

  if (group) {
    const unregister = group.registerFocus(() => core.focusField("pointer"))
    onCleanup(unregister)
  }

  const handle: TextBoxHandle = {
    core,
    focused: () => core.focused,
    focus: source => core.focusField(source),
    selectAll: () => core.setSelection(0, props.value.length),
    clear: () => {
      if (isDisabled() || isReadOnly()) return
      props.onChange?.("")
      core.focusField("pointer")
    },
    scrollMetrics: () => core.scrollMetrics(),
    setScrollY: next => core.setScrollY(next),
    measureContentHeight: (width, textCtx) => core.measureContentHeight(width, textCtx),
  }
  props.ref?.(handle)

  const handlePointer = (event: PointerInputEvent): void => {
    if (props.onPointerOverride?.(event, core) === true) return
    core.handlePointer(event)
  }

  const boxInteract = interact((target) => {
    let sessionCleanup: (() => void) | undefined
    const clearSession = () => {
      if (sessionCleanup) {
        const fn = sessionCleanup
        sessionCleanup = undefined
        fn()
      }
    }
    const disposers: Array<() => void> = [
      () => clearSession(),
      target.on("pointerdown", (down) => {
        if (down.button !== 0) return
        clearSession()
        handlePointer(down)
        const offMove = target.on("pointermove", (mv) => handlePointer(mv))
        const offUp = target.on("pointerup", (up) => { clearSession(); handlePointer(up) })
        const offCancel = target.on("pointercancel", (cn) => { clearSession(); handlePointer(cn) })
        sessionCleanup = () => { offMove(); offUp(); offCancel() }
      }),
    ]
    if (props.onHover) {
      disposers.push(
        target.on("pointermove", (ev) => {
          if (ev.buttons === 0) props.onHover?.(ev, core)
        }),
      )
    }
    return disposers
  })

  return (
    <Rect
      id={props.id}
      sizing={props.sizing}
      style={props.style}
      width={props.width}
      height={props.height}
      minWidth={props.minWidth}
      minHeight={props.minHeight}
      maxWidth={props.maxWidth}
      maxHeight={props.maxHeight}
      grow={props.grow}
      shrink={props.shrink}
      alignSelf={props.alignSelf}
      measureHeight={props.measureHeight}
      class={props.class}
      vars={props.vars}
      cursor={props.cursor ?? (isDisabled() ? "default" : "text")}
      accessibility={() => ({
        role: props.role ?? "textbox",
        label: accessibleLabel(),
        value: props.mask ? "•".repeat(props.value.length) : props.value,
        disabled: isDisabled(),
        multiline: isMultiline(),
        onSetValue: next => {
          if (!isDisabled() && !isReadOnly() && typeof next === "string") {
            props.onChange?.(sanitizeSetValue(next))
          }
        },
      })}
      connect={host => core.connect(host)}
      interact={labelGuard ? [boxInteract, labelGuard] : boxInteract}
      onPointerEnter={props.onHoverChange ? () => props.onHoverChange!(true) : undefined}
      onPointerLeave={props.onHoverChange ? () => props.onHoverChange!(false) : undefined}
      onWheel={isMultiline() ? event => (event.ctrlKey || event.metaKey ? 0 : core.handleWheel(event.deltaY)) : undefined}
      draw={(canvas, size) => {
        drawTextFieldSurface(canvas, {
          core,
          width: size.width,
          height: size.height,
          font: font(),
          fontSize: fontSize(),
          lineHeight: lineHeight(),
          padX: padX(),
          padY: padY(),
          multiline: isMultiline(),
          align: props.align,
          placeholder: props.placeholder,
          textColor: textColor(),
          placeholderColor: props.placeholderColor ?? "mutedText",
          caretColor: props.caretColor ?? (isInvalid() ? "danger" : "accent"),
          disabled: isDisabled(),
          reducedMotion: reduced(),
          onOriginX: x => { centeredPadX = x },
        })
        props.renderOverlay?.(canvas, size, core)
      }}
    />
  )
}
