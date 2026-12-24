/** @jsxImportSource @sunglint/ui */
import {
  Col, Overlay, Row, Show,
  createContext, createFocusHandle, createOverlayAnchor, createSignal,
  mergeProps, splitProps, useContext,
  type Child, type ClassValue, type FocusHandle, type KeyInputEvent,
  type OverlayAnchor, type OverlayDismissReason, type OverlayPlacement, type OverlayProps,
  type OverlaySide, type ViewTransitionProp,
} from "@sunglint/ui"
import {
  formatIsoDate, parseIsoDate, todayIsoDate,
  type DateRange,
} from "../date-picker"
import { useFieldContext } from "../field"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"
import { attachControlRegistration, type ControlHandle } from "./label"

export interface DatePickerCellInfo {
  readonly iso: string
  readonly day: number
  readonly inMonth: boolean
  readonly isToday: boolean
  readonly disabled: boolean
  readonly selected: boolean
  readonly inRange: boolean
  readonly isRangeStart: boolean
  readonly isRangeEnd: boolean
  readonly isPreview: boolean
  readonly focused: boolean
}

function addDays(iso: string, delta: number): string {
  const parts = parseIsoDate(iso)
  if (!parts) return iso
  const d = new Date(Date.UTC(parts.year, parts.month, parts.day + delta))
  return formatIsoDate(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

function addMonths1(year: number, month1: number, delta: number): { year: number; month: number } {
  const total = year * 12 + (month1 - 1) + delta
  const nextYear = Math.floor(total / 12)
  const nextMonth = (((total % 12) + 12) % 12) + 1
  return { year: nextYear, month: nextMonth }
}

export interface UseDatePickerOptions {
  readonly mode?: () => "single" | "range"
  readonly value?: () => string | DateRange | undefined
  readonly isValueControlled?: () => boolean
  readonly defaultValue?: string | DateRange
  readonly onChange?: (value: any) => void
  readonly open?: () => boolean
  readonly isOpenControlled?: () => boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly min?: () => string | undefined
  readonly max?: () => string | undefined
  readonly isDateDisabled?: (iso: string) => boolean
  readonly weekStartsOn?: () => 0 | 1
  readonly format?: (iso: string) => string
  readonly disabled?: () => boolean
  readonly invalid?: () => boolean
  readonly placeholder?: () => string
  readonly ariaLabel?: () => string | undefined
}

export interface DatePickerController {
  readonly mode: () => "single" | "range"
  readonly value: () => string | DateRange | undefined
  readonly displayValue: () => string
  readonly open: () => boolean
  readonly disabled: () => boolean
  readonly invalid: () => boolean
  readonly placeholder: () => string
  readonly accessibleLabel: () => string | undefined
  /** Current visible calendar year (e.g. `2026`). */
  readonly viewYear: () => number
  /** Current visible calendar month (1-based `1..12`). */
  readonly viewMonth: () => number
  readonly focusedIso: () => string
  readonly hoveredIso: () => string | undefined
  readonly setHoveredIso: (iso: string | undefined) => void
  readonly cells: () => readonly DatePickerCellInfo[]
  readonly triggerAnchor: OverlayAnchor
  readonly triggerFocus: FocusHandle
  readonly isDateDisabled: (iso: string) => boolean
  readonly openCalendar: () => void
  readonly closeCalendar: (restoreFocus?: boolean) => void
  readonly toggleCalendar: () => void
  readonly stepMonth: (delta: number) => void
  readonly prevMonth: () => void
  readonly nextMonth: () => void
  readonly jumpToToday: () => void
  readonly selectDate: (iso: string, restoreFocus?: boolean) => boolean
  readonly setValueFromText: (raw: string) => boolean
  readonly clear: () => void
  readonly handleTriggerKeyDown: (event: KeyInputEvent) => void
  readonly handleContentKeyDown: (event: KeyInputEvent) => void
}

/**
 * Headless date & date-range picker controller (`role="combobox"` + `onSetValue` + 2D calendar grid math).
 */
export function useDatePicker(options: UseDatePickerOptions = {}): DatePickerController {
  const triggerAnchor = createOverlayAnchor()
  const triggerFocus = createFocusHandle()

  const today = todayIsoDate()
  const todayParts = parseIsoDate(today)!

  const [internalValue, setInternalValue] = createSignal<string | DateRange | undefined>(options.defaultValue)
  const [internalOpen, setInternalOpen] = createSignal(Boolean(options.defaultOpen))
  const [viewYear, setViewYear] = createSignal(todayParts.year)
  const [viewMonth, setViewMonth] = createSignal(todayParts.month + 1)
  const [focusedIso, setFocusedIso] = createSignal(today)
  const [hoveredIso, setHoveredIso] = createSignal<string | undefined>(undefined)

  const mode = (): "single" | "range" => options.mode?.() ?? "single"
  const isDisabled = () => Boolean(options.disabled?.())
  const isInvalid = () => Boolean(options.invalid?.())
  const placeholder = () => options.placeholder?.() ?? ""
  const weekStartsOn = (): 0 | 1 => options.weekStartsOn?.() ?? 0

  const currentValue = (): string | DateRange | undefined => {
    const controlled = options.isValueControlled?.() ?? false
    return controlled ? options.value?.() : internalValue()
  }

  const isOpen = (): boolean => {
    const controlled = options.isOpenControlled?.() ?? false
    return controlled ? Boolean(options.open?.()) : internalOpen()
  }

  const checkDateDisabled = (iso: string): boolean => {
    if (!parseIsoDate(iso)) return true
    const lo = options.min?.()
    if (lo && iso < lo) return true
    const hi = options.max?.()
    if (hi && iso > hi) return true
    if (options.isDateDisabled?.(iso)) return true
    return false
  }

  const fmt = (iso: string): string => (options.format ? options.format(iso) : iso)

  const displayValue = (): string => {
    const val = currentValue()
    if (mode() === "range") {
      const r = val as DateRange | undefined
      if (!r || (!r.start && !r.end)) return ""
      if (r.start && r.end) {
        const [a, b] = r.start <= r.end ? [r.start, r.end] : [r.end, r.start]
        return `${fmt(a)} – ${fmt(b)}`
      }
      if (r.start) return `${fmt(r.start)} – …`
      return r.end ? `… – ${fmt(r.end)}` : ""
    }
    return typeof val === "string" && parseIsoDate(val) ? fmt(val) : ""
  }

  const syncViewToIso = (iso: string): void => {
    const parts = parseIsoDate(iso)
    if (!parts) return
    setViewYear(parts.year)
    setViewMonth(parts.month + 1)
    setFocusedIso(iso)
  }

  const setOpen = (next: boolean): void => {
    if (next && isDisabled()) return
    const controlled = options.isOpenControlled?.() ?? false
    if (!controlled) setInternalOpen(next)
    if (isOpen() !== next || controlled) {
      options.onOpenChange?.(next)
    }
    if (!next) setHoveredIso(undefined)
  }

  const openCalendar = (): void => {
    if (isDisabled()) return
    const val = currentValue()
    const seed = mode() === "range"
      ? ((val as DateRange | undefined)?.start ?? (val as DateRange | undefined)?.end ?? today)
      : (typeof val === "string" && parseIsoDate(val) ? val : today)
    syncViewToIso(seed)
    setHoveredIso(undefined)
    setOpen(true)
  }

  const closeCalendar = (restoreFocus = false): void => {
    if (!isOpen()) return
    setOpen(false)
    if (restoreFocus) triggerFocus.focus()
  }

  const toggleCalendar = (): void => {
    if (isDisabled()) return
    if (isOpen()) closeCalendar(false)
    else openCalendar()
  }

  const stepMonth = (delta: number): void => {
    const next = addMonths1(viewYear(), viewMonth(), delta)
    setViewYear(next.year)
    setViewMonth(next.month)
    const cur = parseIsoDate(focusedIso())
    if (cur) {
      const maxDay = new Date(Date.UTC(next.year, next.month, 0)).getUTCDate()
      setFocusedIso(formatIsoDate(next.year, next.month - 1, Math.min(cur.day, maxDay)))
    }
  }

  const prevMonth = (): void => stepMonth(-1)
  const nextMonth = (): void => stepMonth(1)

  const jumpToToday = (): void => {
    syncViewToIso(today)
    if (!checkDateDisabled(today) && mode() === "single") {
      selectDate(today, true)
    }
  }

  const emitValue = (next: string | DateRange | undefined): void => {
    const controlled = options.isValueControlled?.() ?? false
    if (!controlled) setInternalValue(next)
    options.onChange?.(next)
  }

  const selectDate = (iso: string, restoreFocus = false): boolean => {
    if (isDisabled() || checkDateDisabled(iso)) return false
    syncViewToIso(iso)
    if (mode() === "range") {
      const cur = currentValue() as DateRange | undefined
      if (!cur || !cur.start || cur.end) {
        emitValue({ start: iso, end: undefined })
      } else if (iso < cur.start) {
        emitValue({ start: iso, end: cur.start })
        setHoveredIso(undefined)
        closeCalendar(restoreFocus)
      } else {
        emitValue({ start: cur.start, end: iso })
        setHoveredIso(undefined)
        closeCalendar(restoreFocus)
      }
      return true
    }
    emitValue(iso)
    closeCalendar(restoreFocus)
    return true
  }

  const setValueFromText = (raw: string): boolean => {
    if (isDisabled()) return false
    const trimmed = raw.trim()
    if (trimmed.length === 0) {
      emitValue(undefined)
      return true
    }
    if (mode() === "range") {
      const parts = trimmed.split(/\s*(?:\.\.|–|—|to)\s*/i).map(s => s.trim()).filter(Boolean)
      if (parts.length === 1 && !checkDateDisabled(parts[0])) {
        emitValue({ start: parts[0], end: undefined })
        syncViewToIso(parts[0])
        return true
      }
      if (parts.length === 2 && !checkDateDisabled(parts[0]) && !checkDateDisabled(parts[1])) {
        const [a, b] = parts[0] <= parts[1] ? [parts[0], parts[1]] : [parts[1], parts[0]]
        emitValue({ start: a, end: b })
        syncViewToIso(a)
        return true
      }
      return false
    }
    if (checkDateDisabled(trimmed)) return false
    emitValue(trimmed)
    syncViewToIso(trimmed)
    return true
  }

  const clear = (): void => {
    if (isDisabled()) return
    setHoveredIso(undefined)
    emitValue(undefined)
  }

  const cells = (): readonly DatePickerCellInfo[] => {
    const y = viewYear()
    const m1 = viewMonth()
    const m0 = m1 - 1
    const firstDow = new Date(Date.UTC(y, m0, 1)).getUTCDay()
    const lead = (firstDow - weekStartsOn() + 7) % 7
    const val = currentValue()
    const isRange = mode() === "range"
    const rawRange = isRange ? (val as DateRange | undefined) : undefined
    const single = !isRange && typeof val === "string" ? val : undefined
    const focus = focusedIso()
    const hovered = hoveredIso()

    let effStart: string | undefined
    let effEnd: string | undefined
    let isPreviewRange = false
    if (rawRange) {
      if (rawRange.start && rawRange.end) {
        effStart = rawRange.start <= rawRange.end ? rawRange.start : rawRange.end
        effEnd = rawRange.start <= rawRange.end ? rawRange.end : rawRange.start
      } else if (rawRange.start && hovered && !checkDateDisabled(hovered)) {
        effStart = rawRange.start <= hovered ? rawRange.start : hovered
        effEnd = rawRange.start <= hovered ? hovered : rawRange.start
        isPreviewRange = true
      } else {
        effStart = rawRange.start
        effEnd = rawRange.end
      }
    }

    const out: DatePickerCellInfo[] = []
    for (let i = 0; i < 42; i++) {
      const d = new Date(Date.UTC(y, m0, 1 - lead + i))
      const cy = d.getUTCFullYear()
      const cm0 = d.getUTCMonth()
      const cd = d.getUTCDate()
      const inMonth = cy === y && cm0 === m0
      const iso = formatIsoDate(cy, cm0, cd)
      const isRangeStart = Boolean(effStart && iso === effStart)
      const isRangeEnd = Boolean(effEnd && iso === effEnd)
      const inRange = Boolean(effStart && effEnd && iso >= effStart && iso <= effEnd)
      const selected = isRange ? (isRangeStart || isRangeEnd || inRange) : iso === single
      out.push({
        iso,
        day: cd,
        inMonth,
        isToday: iso === today,
        disabled: checkDateDisabled(iso),
        selected,
        inRange,
        isRangeStart,
        isRangeEnd,
        isPreview: isPreviewRange && inRange,
        focused: iso === focus,
      })
    }
    return out
  }

  const handleTriggerKeyDown = (event: KeyInputEvent): void => {
    if (isDisabled() || isOpen()) return
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault()
      openCalendar()
    }
  }

  const handleContentKeyDown = (event: KeyInputEvent): void => {
    if (event.key === "ArrowRight") {
      event.preventDefault()
      syncViewToIso(addDays(focusedIso(), 1))
    } else if (event.key === "ArrowLeft") {
      event.preventDefault()
      syncViewToIso(addDays(focusedIso(), -1))
    } else if (event.key === "ArrowDown") {
      event.preventDefault()
      syncViewToIso(addDays(focusedIso(), 7))
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      syncViewToIso(addDays(focusedIso(), -7))
    } else if (event.key === "Home") {
      event.preventDefault()
      const cur = parseIsoDate(focusedIso())
      if (cur) {
        const dow = new Date(Date.UTC(cur.year, cur.month, cur.day)).getUTCDay()
        const offset = (dow - weekStartsOn() + 7) % 7
        syncViewToIso(addDays(focusedIso(), -offset))
      }
    } else if (event.key === "End") {
      event.preventDefault()
      const cur = parseIsoDate(focusedIso())
      if (cur) {
        const dow = new Date(Date.UTC(cur.year, cur.month, cur.day)).getUTCDay()
        const offset = 6 - ((dow - weekStartsOn() + 7) % 7)
        syncViewToIso(addDays(focusedIso(), offset))
      }
    } else if (event.key === "PageDown") {
      event.preventDefault()
      stepMonth(event.shiftKey ? 12 : 1)
    } else if (event.key === "PageUp") {
      event.preventDefault()
      stepMonth(event.shiftKey ? -12 : -1)
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      selectDate(focusedIso(), true)
    } else if (event.key === "Escape") {
      event.preventDefault()
      closeCalendar(true)
    }
  }

  return {
    mode,
    value: currentValue,
    displayValue,
    open: isOpen,
    disabled: isDisabled,
    invalid: isInvalid,
    placeholder,
    accessibleLabel: () => options.ariaLabel?.(),
    viewYear,
    viewMonth,
    focusedIso,
    hoveredIso,
    setHoveredIso,
    cells,
    triggerAnchor,
    triggerFocus,
    isDateDisabled: checkDateDisabled,
    openCalendar,
    closeCalendar,
    toggleCalendar,
    stepMonth,
    prevMonth,
    nextMonth,
    jumpToToday,
    selectDate,
    setValueFromText,
    clear,
    handleTriggerKeyDown,
    handleContentKeyDown,
  }
}

const PrimitiveDatePickerContext = createContext<DatePickerController | undefined>(undefined)

export interface PrimitiveDatePickerOwnProps {
  readonly mode?: "single" | "range"
  readonly value?: string | DateRange
  readonly defaultValue?: string | DateRange
  readonly onChange?: (value: any) => void
  readonly open?: boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly min?: string
  readonly max?: string
  readonly isDateDisabled?: (iso: string) => boolean
  readonly weekStartsOn?: 0 | 1
  readonly disabled?: boolean
  readonly invalid?: boolean
  readonly placeholder?: string
  readonly ariaLabel?: string
  readonly as?: InteractiveHostComponent
  readonly children?: Child
}

export type PrimitiveDatePickerProps<As extends InteractiveHostComponent | undefined = undefined> =
  As extends InteractiveHostComponent
    ? PolymorphicPrimitiveProps<Omit<PrimitiveDatePickerOwnProps, "as" | "children">, As>
    : PrimitiveDatePickerOwnProps

function PrimitiveDatePickerRoot<As extends InteractiveHostComponent | undefined = undefined>(
  props: PrimitiveDatePickerProps<As>,
): Child {
  const field = useFieldContext()
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "mode", "value", "defaultValue", "onChange", "open", "defaultOpen", "onOpenChange",
    "min", "max", "isDateDisabled", "weekStartsOn", "disabled", "invalid", "placeholder", "ariaLabel", "children",
  ])

  const ctrl = useDatePicker({
    mode: () => (own.mode as "single" | "range" | undefined) ?? "single",
    value: () => own.value as string | DateRange | undefined,
    isValueControlled: () => "value" in (props as Record<string, unknown>),
    defaultValue: own.defaultValue as string | DateRange | undefined,
    onChange: next => (own.onChange as ((v: any) => void) | undefined)?.(next),
    open: () => Boolean(own.open),
    isOpenControlled: () => "open" in (props as Record<string, unknown>),
    defaultOpen: own.defaultOpen as boolean | undefined,
    onOpenChange: next => (own.onOpenChange as ((v: boolean) => void) | undefined)?.(next),
    min: () => own.min as string | undefined,
    max: () => own.max as string | undefined,
    isDateDisabled: own.isDateDisabled as ((iso: string) => boolean) | undefined,
    weekStartsOn: () => (own.weekStartsOn as 0 | 1 | undefined) ?? 0,
    disabled: () => Boolean(own.disabled || field?.disabled()),
    invalid: () => Boolean(own.invalid || field?.invalid()),
    placeholder: () => (own.placeholder as string | undefined) ?? "",
    ariaLabel: () => (own.ariaLabel as string | undefined) ?? field?.label(),
  })

  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) {
    return (
      <PrimitiveDatePickerContext.Provider value={ctrl}>
        {own.children as Child}
      </PrimitiveDatePickerContext.Provider>
    )
  }

  const Host = asComp as (p: Record<string, unknown>) => Child
  return (
    <PrimitiveDatePickerContext.Provider value={ctrl}>
      {Host(mergeProps(rest, { get children() { return own.children } }))}
    </PrimitiveDatePickerContext.Provider>
  )
}

export interface PrimitiveDatePickerTriggerRenderState {
  readonly open: boolean
  readonly value: string | DateRange | undefined
  readonly displayValue: string
  readonly disabled: boolean
  readonly invalid: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveDatePickerTriggerOwnProps {
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly controlRef?: ControlHandle
}

export type PrimitiveDatePickerTriggerProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveDatePickerTriggerOwnProps, As, PrimitiveDatePickerTriggerRenderState>

/** Date picker combobox trigger (`role="combobox"`, `expanded`, `value`, `onPress`, and direct LLM `onSetValue`). */
export function PrimitiveDatePickerTrigger<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveDatePickerTriggerProps<As>,
): Child {
  const ctx = useContext(PrimitiveDatePickerContext)
  if (!ctx) throw new Error("<Primitive.DatePicker.Trigger> must be rendered inside <Primitive.DatePicker>.")
  const field = useFieldContext()

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "controlRef", "children",
  ])

  const isDisabled = () => Boolean(own.disabled || ctx.disabled())

  const { labelCtx, labelGuard } = attachControlRegistration(
    (own.controlRef as ControlHandle | undefined) ?? field?.controlHandle,
    {
      activate: () => { if (!isDisabled()) ctx.toggleCalendar() },
      focus: () => ctx.triggerFocus.focus(),
    },
  )

  const press = usePressable({
    disabled: isDisabled,
    onPress: () => ctx.toggleCalendar(),
    onKeyDown: (ev) => {
      if (ev.key === "Enter" || ev.key === " " || ev.key === "ArrowDown") {
        ctx.handleTriggerKeyDown(ev)
        return true
      }
      return undefined
    },
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "combobox",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? ctx.accessibleLabel() ?? "Date picker",
      expanded: ctx.open(),
      valuetext: ctx.displayValue(),
      disabled: isDisabled(),
      onPress: () => ctx.toggleCalendar(),
      onExpand: expanded => (expanded ? ctx.openCalendar() : ctx.closeCalendar(false)),
      onSetValue: next => {
        if (typeof next === "string") ctx.setValueFromText(next)
      },
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveDatePickerTriggerRenderState = {
    get open() { return ctx.open() },
    get value() { return ctx.value() },
    get displayValue() { return ctx.displayValue() },
    get disabled() { return isDisabled() },
    get invalid() { return ctx.invalid() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics, labelGuard],
    () => own.children,
    renderState,
    {
      anchorRef: ctx.triggerAnchor,
      focusRef: (rest.focusRef as FocusHandle | undefined) ?? ctx.triggerFocus,
    },
  )
}

export interface PrimitiveDatePickerContentRenderState {
  readonly open: boolean
  readonly viewYear: number
  readonly viewMonth: number
  readonly cells: readonly DatePickerCellInfo[]
  readonly prevMonth: () => void
  readonly nextMonth: () => void
  readonly selectDate: (iso: string) => boolean
  readonly clear: () => void
}

export interface PrimitiveDatePickerContentOwnProps {
  readonly side?: OverlaySide
  readonly align?: "start" | "center" | "end"
  readonly gap?: number
  readonly width?: number
  readonly clipToContent?: boolean
  readonly dismissOnOutsidePress?: boolean
  readonly dismissOnEscape?: boolean
  readonly placement?: OverlayPlacement | (() => OverlayPlacement)
  readonly transition?: ViewTransitionProp
  readonly onDismiss?: (reason: OverlayDismissReason) => void
  readonly overlayClass?: ClassValue
  readonly style?: OverlayProps["style"]
  readonly ariaLabel?: string
}

export type PrimitiveDatePickerContentProps<As extends InteractiveHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveDatePickerContentOwnProps, As, PrimitiveDatePickerContentRenderState>

/** Anchored zero-style calendar popup exposing `cells`, `viewYear`/`viewMonth`, and `prevMonth`/`nextMonth`. */
export function PrimitiveDatePickerContent<As extends InteractiveHostComponent = typeof Col>(
  props: PrimitiveDatePickerContentProps<As>,
): Child {
  const ctx = useContext(PrimitiveDatePickerContext)
  if (!ctx) throw new Error("<Primitive.DatePicker.Content> must be rendered inside <Primitive.DatePicker>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "side", "align", "gap", "width", "clipToContent",
    "dismissOnOutsidePress", "dismissOnEscape", "placement", "transition",
    "onDismiss", "overlayClass", "style", "ariaLabel", "children",
  ])

  const semantics = bindHostSemantics(() => ({
    role: "dialog",
    label: (own.ariaLabel as string | undefined) ?? ctx.accessibleLabel() ?? "Calendar",
  }))

  const placement = (): OverlayPlacement | (() => OverlayPlacement) => {
    const custom = own.placement as OverlayPlacement | (() => OverlayPlacement) | undefined
    if (custom !== undefined) return custom
    return () => ({
      kind: "anchor",
      anchor: ctx.triggerAnchor,
      side: (own.side as OverlaySide | undefined) ?? "bottom",
      align: (own.align as "start" | "center" | "end" | undefined) ?? "start",
      gap: (own.gap as number | undefined) ?? 6,
    })
  }

  const renderState: PrimitiveDatePickerContentRenderState = {
    get open() { return ctx.open() },
    get viewYear() { return ctx.viewYear() },
    get viewMonth() { return ctx.viewMonth() },
    get cells() { return ctx.cells() },
    prevMonth: ctx.prevMonth,
    nextMonth: ctx.nextMonth,
    selectDate: iso => ctx.selectDate(iso, true),
    clear: ctx.clear,
  }

  return (
    <Overlay
      open={ctx.open()}
      placement={placement()}
      width={own.width as number | undefined}
      clipToContent={own.clipToContent as boolean | undefined}
      dismissOnBackdrop={own.dismissOnOutsidePress !== false}
      dismissOnEscape={own.dismissOnEscape !== false}
      dismissOnBlur
      class={own.overlayClass as ClassValue}
      style={own.style as OverlayProps["style"]}
      transition={own.transition as ViewTransitionProp | undefined}
      onDismiss={(reason) => {
        ctx.closeCalendar(reason === "escape")
        ;(own.onDismiss as ((r: OverlayDismissReason) => void) | undefined)?.(reason)
      }}
      onKeyDown={(ev) => ctx.handleContentKeyDown(ev)}
    >
      <Show when={ctx.open()}>
        {renderPolymorphicHost(
          own.as as InteractiveHostComponent | undefined,
          Col,
          rest,
          semantics,
          () => own.children,
          renderState,
          { width: "100%" },
        )}
      </Show>
    </Overlay>
  )
}

export interface PrimitiveDatePickerCellOwnProps {
  readonly cell: DatePickerCellInfo
  readonly ariaLabel?: string
}

export type PrimitiveDatePickerCellProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveDatePickerCellOwnProps, As, DatePickerCellInfo>

/** Accessible calendar day cell (`role="button"`, `selected`, `disabled`, `onPress`). */
export function PrimitiveDatePickerCell<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveDatePickerCellProps<As>,
): Child {
  const ctx = useContext(PrimitiveDatePickerContext)
  if (!ctx) throw new Error("<Primitive.DatePicker.Cell> must be rendered inside <Primitive.DatePicker>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "cell", "ariaLabel", "children",
  ])

  const cell = () => own.cell as DatePickerCellInfo
  const isDisabled = () => cell().disabled || ctx.disabled()
  const select = (): void => {
    if (!isDisabled()) ctx.selectDate(cell().iso, true)
  }

  const press = usePressable({
    disabled: isDisabled,
    onPress: select,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? cell().iso,
      selected: cell().selected,
      disabled: isDisabled(),
      onPress: select,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics],
    () => own.children,
    cell(),
  )
}

export const PrimitiveDatePicker = Object.assign(PrimitiveDatePickerRoot, {
  Trigger: PrimitiveDatePickerTrigger,
  Content: PrimitiveDatePickerContent,
  Cell: PrimitiveDatePickerCell,
})
