/** @jsxImportSource @sunglint/ui */
import {
  Rect, createRenderEffect, createSignal,
  type AccessibilityProps, type Child, type ClassList, type ClassValue, type ContainerProps,
  type InteractSubscriber, type KeyInputEvent, type PaintColor, type RectProps, type StyleVars, type ViewId,
  type WheelInputEvent,
} from "@sunglint/ui"
import { defaultFontFamily, resolveClassProps } from "@sunglint/tailwind"
import { useFieldContext } from "../field"
import { pointerSessionInteract } from "../interact-hooks"
import { useReducedMotion } from "../motion"
import { drawTextFieldSurface } from "../text-box"
import { TextFieldCore } from "../text-field-core"
import { attachControlRegistration, type ControlHandle } from "./label"

const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i

function decimalPlaces(value: number): number {
  if (!Number.isFinite(value)) return 0
  const text = value.toString().toLowerCase()
  const expIdx = text.indexOf("e")
  const base = expIdx >= 0 ? text.slice(0, expIdx) : text
  const exp = expIdx >= 0 ? Number(text.slice(expIdx + 1)) : 0
  const dot = base.indexOf(".")
  const frac = dot >= 0 ? base.length - dot - 1 : 0
  return Math.max(0, frac - exp)
}

function roundTo(value: number, decimals: number): number {
  const digits = Math.max(0, Math.min(12, Math.round(decimals)))
  const rounded = Number(value.toFixed(digits))
  return Object.is(rounded, -0) ? 0 : rounded
}

function clampNumber(value: number, min: number | undefined, max: number | undefined): number {
  let out = value
  if (min !== undefined && Number.isFinite(min) && out < min) out = min
  if (max !== undefined && Number.isFinite(max) && out > max) out = max
  return Object.is(out, -0) ? 0 : out
}

function defaultParse(raw: string, prefix?: string, suffix?: string): number | undefined {
  let text = raw.trim()
  if (prefix && text.startsWith(prefix)) text = text.slice(prefix.length).trim()
  if (suffix && text.endsWith(suffix)) text = text.slice(0, -suffix.length).trim()
  text = text.replace(/[,_\s]/g, "")
  if (text.length === 0 || !NUMERIC_RE.test(text)) return undefined
  const parsed = Number(text)
  return Number.isFinite(parsed) ? (Object.is(parsed, -0) ? 0 : parsed) : undefined
}

export interface UseNumberInputOptions {
  readonly value: () => number | undefined
  readonly onChange?: (value: number | undefined) => void
  readonly onSubmit?: (value: number | undefined) => void
  readonly onFocusChange?: (focused: boolean) => void
  readonly min?: () => number | undefined
  readonly max?: () => number | undefined
  readonly step?: () => number | undefined
  readonly shiftStep?: () => number | undefined
  readonly precision?: () => number | undefined
  readonly prefix?: () => string | undefined
  readonly suffix?: () => string | undefined
  readonly format?: (value: number) => string
  readonly parse?: (raw: string) => number | undefined
  readonly clampOnBlur?: () => boolean
  readonly allowEmpty?: () => boolean
  readonly wheelStep?: () => boolean
  readonly disabled?: () => boolean
  readonly readOnly?: () => boolean
  readonly invalid?: () => boolean
  readonly label?: () => string
  readonly font: () => string
  readonly lineHeight: () => number
  readonly padX?: () => number
  readonly padY?: () => number
}

export interface NumberInputHandle {
  /** Step value up by `step` (or `step * shiftStep` when `shifted` is true). */
  increment(shifted?: boolean): void
  /** Step value down by `step` (or `step * shiftStep` when `shifted` is true). */
  decrement(shifted?: boolean): void
  /** Commit and normalize the current text draft. */
  commit(notifySubmit?: boolean): number | undefined
  /** Focus the underlying text field. */
  focus(origin?: "pointer" | "keyboard"): boolean
  /** Select all characters in the text field. */
  selectAll(): void
  /** Current normalized numeric value. */
  value(): number | undefined
  /** Whether the field is currently focused. */
  focused(): boolean
  /** Whether incrementing is currently allowed (enabled, writable, and below `max`). */
  canIncrement(): boolean
  /** Whether decrementing is currently allowed (enabled, writable, and above `min`). */
  canDecrement(): boolean
}

export interface NumberInputController extends NumberInputHandle {
  readonly core: TextFieldCore
  readonly draft: () => string
  readonly disabled: () => boolean
  readonly readOnly: () => boolean
  readonly invalid: () => boolean
  readonly atMin: () => boolean
  readonly atMax: () => boolean
  readonly step: () => number
  readonly stepBy: (direction: 1 | -1, shifted?: boolean) => void
  readonly handleWheel: (event: WheelInputEvent) => number
  readonly accessibility: () => AccessibilityProps
  readonly connect: NonNullable<RectProps["connect"]>
  readonly interact: InteractSubscriber
}

/**
 * Headless numeric spinbutton controller (`role="spinbutton"`) owning drift-free decimal stepping,
 * draft editing, blur clamping, wheel stepping, and `onAdjust` / `onSetValue` accessibility actions.
 * Shared by `<Primitive.NumberInput>` and styled `<NumberInput>`.
 */
export function useNumberInput(options: UseNumberInputOptions): NumberInputController {
  const isDisabled = () => Boolean(options.disabled?.())
  const isReadOnly = () => Boolean(options.readOnly?.())
  const isInvalid = () => Boolean(options.invalid?.())
  const minVal = () => options.min?.()
  const maxVal = () => options.max?.()
  const precisionVal = () => options.precision?.()
  const stepValue = () => {
    const raw = options.step?.() ?? 1
    return Number.isFinite(raw) && raw > 0 ? raw : 1
  }
  const shiftMultiplier = () => {
    const raw = options.shiftStep?.() ?? 10
    return Number.isFinite(raw) && raw > 0 ? raw : 10
  }
  const shouldClampOnBlur = () => options.clampOnBlur ? options.clampOnBlur() : true
  const shouldAllowEmpty = () => Boolean(options.allowEmpty?.())
  const shouldWheelStep = () => (options.wheelStep ? options.wheelStep() : true)
  const accessibleLabel = () => options.label?.() ?? "Number input"

  const formatNumber = (value: number | undefined): string => {
    if (value === undefined || !Number.isFinite(value)) return ""
    const normalized = Object.is(value, -0) ? 0 : value
    if (options.format) return options.format(normalized)
    const prec = precisionVal()
    if (prec !== undefined) {
      return normalized.toFixed(Math.max(0, Math.min(12, Math.round(prec))))
    }
    return String(normalized)
  }

  const parseText = (raw: string): number | undefined => {
    if (options.parse) {
      const parsed = options.parse(raw)
      return parsed !== undefined && Number.isFinite(parsed) ? (Object.is(parsed, -0) ? 0 : parsed) : undefined
    }
    return defaultParse(raw, options.prefix?.(), options.suffix?.())
  }

  const [draft, setDraft] = createSignal(formatNumber(options.value()))
  let lastEmitted: number | undefined = options.value()

  const currentNumeric = (): number | undefined => {
    const val = options.value()
    return val !== undefined && Number.isFinite(val) ? val : undefined
  }

  const atMin = () => {
    const lo = minVal()
    const cur = currentNumeric()
    return lo !== undefined && cur !== undefined && cur <= lo
  }

  const atMax = () => {
    const hi = maxVal()
    const cur = currentNumeric()
    return hi !== undefined && cur !== undefined && cur >= hi
  }

  const canIncrement = () => !isDisabled() && !isReadOnly() && !atMax()
  const canDecrement = () => !isDisabled() && !isReadOnly() && !atMin()

  const emit = (next: number | undefined): void => {
    lastEmitted = next
    if (!Object.is(next, options.value())) {
      options.onChange?.(next)
    }
  }

  const commit = (notifySubmit = false): number | undefined => {
    const raw = draft().trim()
    let resolved: number | undefined
    if (raw.length === 0) {
      if (shouldAllowEmpty()) {
        resolved = undefined
        setDraft("")
        emit(undefined)
      } else {
        resolved = currentNumeric()
        setDraft(formatNumber(resolved))
      }
    } else {
      const parsed = parseText(raw)
      if (parsed === undefined) {
        resolved = currentNumeric()
        setDraft(formatNumber(resolved))
      } else {
        const prec = precisionVal()
        const rounded = prec !== undefined ? roundTo(parsed, prec) : parsed
        resolved = shouldClampOnBlur() ? clampNumber(rounded, minVal(), maxVal()) : rounded
        setDraft(formatNumber(resolved))
        emit(resolved)
      }
    }
    if (notifySubmit) options.onSubmit?.(resolved)
    return resolved
  }

  const stepBy = (direction: 1 | -1, shifted = false): void => {
    if (isDisabled() || isReadOnly()) return
    const parsedDraft = parseText(draft())
    const base = parsedDraft ?? currentNumeric()
    const st = stepValue()
    const delta = direction * st * (shifted ? shiftMultiplier() : 1)
    const lo = minVal()
    const hi = maxVal()
    let next: number
    if (base === undefined) {
      const seed = lo !== undefined && Number.isFinite(lo) ? lo : 0
      next = clampNumber(seed, lo, hi)
    } else {
      const decimals = Math.max(precisionVal() ?? 0, decimalPlaces(st), decimalPlaces(base))
      next = clampNumber(roundTo(base + delta, decimals), lo, hi)
    }
    const formatted = formatNumber(next)
    setDraft(formatted)
    emit(next)
    core.setSelection(formatted.length, formatted.length)
  }

  const handleDraftChange = (nextRaw: string): void => {
    setDraft(nextRaw)
    if (nextRaw.trim().length === 0) {
      if (shouldAllowEmpty()) emit(undefined)
      return
    }
    const parsed = parseText(nextRaw)
    if (parsed !== undefined) {
      emit(parsed)
    }
  }

  const handleSpecialKey = (event: KeyInputEvent): boolean => {
    if (event.metaKey || event.ctrlKey || event.altKey) return false
    if (event.key === "ArrowUp") {
      event.preventDefault()
      stepBy(1, event.shiftKey)
      return true
    }
    if (event.key === "ArrowDown") {
      event.preventDefault()
      stepBy(-1, event.shiftKey)
      return true
    }
    if (event.key === "PageUp") {
      event.preventDefault()
      stepBy(1, true)
      return true
    }
    if (event.key === "PageDown") {
      event.preventDefault()
      stepBy(-1, true)
      return true
    }
    return false
  }

  const core = new TextFieldCore({
    multiline: false,
    value: draft,
    onChange: handleDraftChange,
    onSubmit: () => { commit(true) },
    onKeyDown: handleSpecialKey,
    onFocusChange: active => {
      if (!active) commit(false)
      options.onFocusChange?.(active)
    },
    disabled: isDisabled,
    readOnly: isReadOnly,
    label: accessibleLabel,
    font: options.font,
    lineHeight: options.lineHeight,
    padX: options.padX ?? (() => 2),
    padY: options.padY ?? (() => 0),
  })

  createRenderEffect(() => {
    const external = options.value()
    const formatted = formatNumber(external)
    if (!core.focused || !Object.is(external, lastEmitted)) {
      lastEmitted = external
      if (draft() !== formatted) setDraft(formatted)
    }
  })

  const handleWheel = (e: WheelInputEvent): number => {
    if (!shouldWheelStep() || !core.focused || isDisabled() || isReadOnly() || e.ctrlKey || e.metaKey || e.deltaY === 0) {
      return 0
    }
    stepBy(e.deltaY < 0 ? 1 : -1, e.shiftKey)
    return e.deltaY
  }

  const accessibility = (): AccessibilityProps => ({
    role: "spinbutton",
    label: accessibleLabel(),
    value: currentNumeric() ?? "",
    min: minVal(),
    max: maxVal(),
    step: stepValue(),
    disabled: isDisabled(),
    onAdjust: direction => stepBy(direction, false),
    onSetValue: next => {
      if (isDisabled() || isReadOnly()) return
      if (typeof next === "number" && Number.isFinite(next)) {
        const prec = precisionVal()
        const rounded = prec !== undefined ? roundTo(next, prec) : next
        const clamped = clampNumber(rounded, minVal(), maxVal())
        setDraft(formatNumber(clamped))
        emit(clamped)
      } else if (typeof next === "string") {
        setDraft(next)
        commit(false)
      }
    },
  })

  const pointerInteract = pointerSessionInteract(event => core.handlePointer(event))

  return {
    core,
    draft,
    value: currentNumeric,
    focused: () => core.focused,
    disabled: isDisabled,
    readOnly: isReadOnly,
    invalid: isInvalid,
    atMin,
    atMax,
    canIncrement,
    canDecrement,
    step: stepValue,
    stepBy,
    increment: (shifted = false) => stepBy(1, shifted),
    decrement: (shifted = false) => stepBy(-1, shifted),
    commit,
    focus: (origin = "keyboard") => {
      core.focusField(origin === "pointer" ? "pointer" : undefined)
      return core.focused
    },
    selectAll: () => core.setSelection(0, draft().length),
    handleWheel,
    accessibility,
    connect: host => core.connect(host),
    interact: pointerInteract,
  }
}

export interface PrimitiveNumberInputProps {
  readonly id?: ViewId
  /** Controlled numeric value (`undefined` or `NaN` renders empty / placeholder). */
  readonly value: number | undefined
  /** Invoked whenever the numeric value changes. */
  readonly onChange?: (value: number | undefined) => void
  /** Invoked when pressing Enter while focused (after committing/clamping). */
  readonly onSubmit?: (value: number | undefined) => void
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly shiftStep?: number
  readonly precision?: number
  readonly format?: (value: number) => string
  readonly parse?: (raw: string) => number | undefined
  readonly clampOnBlur?: boolean
  readonly allowEmpty?: boolean
  readonly wheelStep?: boolean
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly readOnly?: boolean
  readonly invalid?: boolean
  readonly ariaLabel?: string
  readonly accessibility?: RectProps["accessibility"]
  readonly font?: string
  readonly lineHeight?: number
  readonly textColor?: PaintColor
  readonly placeholderColor?: PaintColor
  readonly caretColor?: PaintColor
  readonly paddingX?: number
  /** Imperative handle for custom external stepper buttons or programmatic focus/commit. */
  readonly ref?: (handle: NumberInputHandle) => void
  /** Optional handle for `<Primitive.Label for={handle}>` linking. */
  readonly controlRef?: ControlHandle
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
  readonly width?: ContainerProps["width"]
  readonly height?: ContainerProps["height"]
  readonly minWidth?: ContainerProps["minWidth"]
  readonly maxWidth?: ContainerProps["maxWidth"]
  readonly grow?: ContainerProps["grow"]
  readonly alignSelf?: ContainerProps["alignSelf"]
}

/**
 * Zero-chrome numeric spinbutton primitive (`role="spinbutton"`).
 * Mounts a single borderless `<Rect>` backed by `useNumberInput()` with `onAdjust` (`increment`/`decrement`),
 * `onSetValue`, keyboard/wheel stepping, and `Primitive.Label` linking.
 */
export function PrimitiveNumberInput(props: PrimitiveNumberInputProps): Child {
  const field = useFieldContext()
  const reduced = useReducedMotion()

  const isDisabled = () => Boolean(props.disabled || field?.disabled())
  const isReadOnly = () => Boolean(props.readOnly || field?.readOnly())
  const isInvalid = () => Boolean(props.invalid || field?.invalid())
  const textOverrides = () => resolveClassProps(props.class, "text")
  const font = () => {
    if (props.font) return props.font
    const customFont = textOverrides().font
    return typeof customFont === "string" ? customFont : `14px ${defaultFontFamily}`
  }
  const lineHeight = () => props.lineHeight ?? 20
  const padX = () => props.paddingX ?? 2
  const textColor = (): PaintColor => {
    if (props.textColor) return props.textColor
    const custom = textOverrides().color
    if (custom !== undefined) return custom as PaintColor
    return isDisabled() ? "disabledText" : "text"
  }

  const ctrl = useNumberInput({
    value: () => props.value,
    onChange: next => props.onChange?.(next),
    onSubmit: next => props.onSubmit?.(next),
    min: () => props.min,
    max: () => props.max,
    step: () => props.step,
    shiftStep: () => props.shiftStep,
    precision: () => props.precision,
    format: props.format,
    parse: props.parse,
    clampOnBlur: () => props.clampOnBlur !== false,
    allowEmpty: () => Boolean(props.allowEmpty),
    wheelStep: () => props.wheelStep !== false,
    disabled: isDisabled,
    readOnly: isReadOnly,
    invalid: isInvalid,
    label: () => props.ariaLabel ?? labelCtx?.label() ?? field?.label() ?? props.placeholder ?? "Number input",
    font,
    lineHeight,
    padX,
  })

  const { labelCtx, labelGuard } = attachControlRegistration(
    props.controlRef ?? field?.controlHandle,
    { focus: () => ctrl.focus("pointer") },
  )

  if (props.ref) {
    props.ref({
      increment: ctrl.increment,
      decrement: ctrl.decrement,
      commit: ctrl.commit,
      focus: ctrl.focus,
      selectAll: ctrl.selectAll,
      value: ctrl.value,
      focused: ctrl.focused,
      canIncrement: ctrl.canIncrement,
      canDecrement: ctrl.canDecrement,
    })
  }

  return (
    <Rect
      id={props.id}
      class={props.class}
      vars={props.vars}
      width={props.width}
      height={props.height ?? 28}
      minWidth={props.minWidth}
      maxWidth={props.maxWidth}
      grow={props.grow}
      alignSelf={props.alignSelf}
      cursor={isDisabled() ? "default" : "text"}
      accessibility={props.accessibility !== undefined ? props.accessibility : ctrl.accessibility}
      connect={ctrl.connect}
      interact={labelGuard ? [ctrl.interact, labelGuard] : ctrl.interact}
      onWheel={ctrl.handleWheel}
      draw={(canvas, { width, height }) => {
        drawTextFieldSurface(canvas, {
          core: ctrl.core,
          width,
          height,
          font: font(),
          fontSize: 14,
          lineHeight: lineHeight(),
          padX: padX(),
          padY: 0,
          multiline: false,
          placeholder: props.placeholder,
          textColor: textColor(),
          placeholderColor: props.placeholderColor ?? "mutedText",
          caretColor: props.caretColor ?? (isInvalid() ? "danger" : "accent"),
          disabled: isDisabled(),
          reducedMotion: reduced(),
        })
      }}
    />
  )
}
