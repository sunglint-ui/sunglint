/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Grid, Rect, Row, Show, Spacer, Text,
  createMemo, fr,
  type Child, type ClassList, type ClassValue, type ContainerProps, type StyleVars, type Track, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { Calendar, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, X } from "lucide"
import { useFieldContext } from "./field"
import { Icon } from "./icon"
import { usePressable } from "./interact-hooks"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { OverlayPanel, anchoredOverlayTransition } from "./overlay"
import { PrimitiveButton } from "./primitive/button"
import { useDatePicker } from "./primitive/date-picker"
import { attachControlRegistration, type ControlHandle } from "./primitive/label"

export type DatePickerSize = "sm" | "md" | "lg"

/** Reusable `<DatePicker>` trigger button variants compiled at build time via `cva`. */
export const datePickerTriggerVariants = cva(
  "items-center rounded-md transition-all duration-150 focus-visible:ring-2 focus-visible:ring-offset-2",
  {
    variants: {
      size: {
        sm: "h-7 px-2.5 gap-1.5",
        md: "h-8 px-2.5 gap-2",
        lg: "h-10 px-3.5 gap-2 rounded-lg",
      },
      open: {
        true: "",
        false: "",
      },
      invalid: {
        true: "",
        false: "",
      },
      disabled: {
        true: "bg-s2/50 border border-border cursor-default",
        false: "cursor-pointer",
      },
    },
    compoundVariants: [
      {
        disabled: false,
        invalid: true,
        open: true,
        class: "bg-control border border-danger ring-2 ring-danger/25 shadow-xs focus-visible:ring-danger",
      },
      {
        disabled: false,
        invalid: true,
        open: false,
        class: "bg-control border border-danger shadow-xs hover:border-danger-hover focus-visible:ring-danger",
      },
      {
        disabled: false,
        invalid: false,
        open: true,
        class: "bg-control border border-accent ring-2 ring-focus-ring/25 shadow-xs focus-visible:ring-focus-ring",
      },
      {
        disabled: false,
        invalid: false,
        open: false,
        class: "bg-control border border-control-border shadow-xs hover:border-muted-text focus-visible:ring-focus-ring",
      },
    ],
    defaultVariants: {
      size: "md",
      open: false,
      invalid: false,
      disabled: false,
    },
  },
)

/** Reusable `<DatePicker>` trigger text variants compiled at build time via `cva`. */
export const datePickerValueVariants = cva("leading-tight", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
      lg: "text-sm",
    },
    tone: {
      value: "text-text",
      placeholder: "text-muted-text",
      disabled: "text-disabled-text",
    },
  },
  defaultVariants: {
    size: "md",
    tone: "placeholder",
  },
})

/** Reusable `<DatePicker>` calendar popover container variants compiled at build time via `cva`. */
export const datePickerContentVariants = cva("p-3 gap-2.5")

/** Reusable `<DatePicker>` month/year chevron navigation button variants compiled at build time via `cva`. */
export const datePickerNavButtonVariants = cva(
  "size-7 items-center justify-center rounded-md cursor-pointer hover:bg-state-hover active:bg-state-active transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-focus-ring",
)

/** Reusable `<DatePicker>` day cell container variants compiled at build time via `cva`. */
export const datePickerDayCellVariants = cva(
  "items-center justify-center transition-colors duration-100",
  {
    variants: {
      state: {
        blocked: "cursor-default",
        endpoint: "bg-accent cursor-pointer hover:bg-accent-hover",
        rangeFocused: "bg-accent/20 ring-1 ring-focus-ring cursor-pointer",
        range: "bg-accent/15 cursor-pointer hover:bg-accent/25",
        focused: "bg-s2 ring-1 ring-focus-ring cursor-pointer",
        today: "border border-accent/60 cursor-pointer hover:bg-state-hover",
        default: "cursor-pointer hover:bg-state-hover",
      },
      edge: {
        single: "rounded-md",
        start: "rounded-l-md rounded-r-none",
        end: "rounded-r-md rounded-l-none",
        middle: "rounded-none",
      },
    },
    defaultVariants: {
      state: "default",
      edge: "single",
    },
  },
)

/** Reusable `<DatePicker>` day label typography variants compiled at build time via `cva`. */
export const datePickerDayTextVariants = cva("text-xs font-mono tabular-nums", {
  variants: {
    state: {
      endpoint: "text-on-accent font-semibold",
      range: "text-text font-medium",
      blocked: "text-disabled-text",
      outside: "text-muted-text",
      today: "text-accent font-semibold",
      default: "text-text",
    },
  },
  defaultVariants: {
    state: "default",
  },
})

export interface DateRange {
  readonly start: string | undefined
  readonly end: string | undefined
}

interface DatePickerBaseProps {
  id?: ViewId
  /** Minimum selectable ISO date (`"YYYY-MM-DD"`). */
  min?: string
  /** Maximum selectable ISO date (`"YYYY-MM-DD"`). */
  max?: string
  /** Custom predicate to disable individual dates (for example weekends or holidays). */
  isDateDisabled?: (isoDate: string) => boolean
  /** First day of the week: `0` (Sunday, default) or `1` (Monday). */
  weekStartsOn?: 0 | 1
  /** Custom formatter for each date displayed in the trigger (defaults to `"MMM D, YYYY"`). */
  format?: (isoDate: string) => string
  /** Show a clear (`×`) button when a date or range is selected. Defaults to `false`. */
  clearable?: boolean
  /** Compact (`sm`: 28 px), default (`md`: 32 px), or large (`lg`: 40 px) height. Defaults to `"md"`. */
  size?: DatePickerSize
  /** Placeholder shown when no date is selected. */
  placeholder?: string
  disabled?: boolean
  invalid?: boolean
  /** Accessible name for the trigger (`role="combobox"`). Falls back to `<Field>` or `<Label>` context. */
  ariaLabel?: string
  controlRef?: ControlHandle
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  grow?: ContainerProps["grow"]
  shrink?: ContainerProps["shrink"]
  alignSelf?: ContainerProps["alignSelf"]
}

export interface SingleDatePickerProps extends DatePickerBaseProps {
  mode?: "single"
  /** Controlled ISO date (`"YYYY-MM-DD"`). */
  value?: string
  /** Uncontrolled initial ISO date. */
  defaultValue?: string
  onChange?: (value: string | undefined) => void
}

export interface RangeDatePickerProps extends DatePickerBaseProps {
  mode: "range"
  /** Controlled inclusive ISO date range (`{ start, end }`). */
  value?: DateRange
  /** Uncontrolled initial inclusive ISO date range. */
  defaultValue?: DateRange
  onChange?: (value: DateRange | undefined) => void
}

export type DatePickerProps = SingleDatePickerProps | RangeDatePickerProps

interface CalendarParts {
  readonly year: number
  /** 0-based month (`0..11`). */
  readonly month: number
  readonly day: number
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const

const MONTH_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const

const WEEKDAY_SUN = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const
const WEEKDAY_MON = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const
const DAY_GRID_COLUMNS: readonly Track[] = [fr(1), fr(1), fr(1), fr(1), fr(1), fr(1), fr(1)]
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function pad4(n: number): string {
  return String(n).padStart(4, "0")
}

/** Parse a `"YYYY-MM-DD"` string into validated local calendar parts (0-based `month`). */
export function parseIsoDate(iso: string | undefined): CalendarParts | undefined {
  if (!iso) return undefined
  const m = ISO_DATE_RE.exec(iso.trim())
  if (!m) return undefined
  const year = Number(m[1])
  const month = Number(m[2]) - 1
  const day = Number(m[3])
  if (month < 0 || month > 11 || day < 1 || day > 31) return undefined
  const probe = new Date(Date.UTC(year, month, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month || probe.getUTCDate() !== day) {
    return undefined
  }
  return { year, month, day }
}

/** Format calendar parts (0-based `month`) as `"YYYY-MM-DD"`. */
export function formatIsoDate(year: number, month: number, day: number): string {
  return `${pad4(year)}-${pad2(month + 1)}-${pad2(day)}`
}

/** Return today's local date as `"YYYY-MM-DD"`. */
export function todayIsoDate(): string {
  const now = new Date()
  return formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate())
}

function defaultFormatDate(iso: string): string {
  const parts = parseIsoDate(iso)
  if (!parts) return iso
  return `${MONTH_SHORT[parts.month]} ${parts.day}, ${parts.year}`
}

/** Accessible single-date and date-range picker backed by `useDatePicker()` with solid elevation tiers. */
export function DatePicker(props: DatePickerProps): Child {
  const field = useFieldContext()
  const reduced = useReducedMotion()

  const size = () => props.size ?? "md"
  const isRange = () => props.mode === "range"
  const formatDate = (iso: string): string => (props.format ? props.format(iso) : defaultFormatDate(iso))

  const ctrl = useDatePicker({
    mode: () => (isRange() ? "range" : "single"),
    value: () => props.value,
    isValueControlled: () => "value" in props,
    defaultValue: props.defaultValue,
    onChange: next => (props.onChange as ((v: unknown) => void) | undefined)?.(next),
    min: () => props.min,
    max: () => props.max,
    isDateDisabled: iso => Boolean(props.isDateDisabled?.(iso)),
    weekStartsOn: () => props.weekStartsOn ?? 0,
    format: formatDate,
    disabled: () => Boolean(props.disabled || field?.disabled()),
    invalid: () => Boolean(props.invalid || field?.invalid()),
    placeholder: () => props.placeholder ?? (isRange() ? "Pick date range" : "Pick a date"),
    ariaLabel: () => props.ariaLabel ?? field?.label(),
  })

  const isDisabled = () => ctrl.disabled()
  const isInvalid = () => ctrl.invalid()
  const hasSelection = () => ctrl.displayValue().length > 0
  const weekdays = () => ((props.weekStartsOn ?? 0) === 1 ? WEEKDAY_MON : WEEKDAY_SUN)

  const { labelCtx, labelGuard } = attachControlRegistration(
    props.controlRef ?? field?.controlHandle,
    {
      activate: () => { if (!isDisabled()) ctrl.toggleCalendar() },
      focus: () => ctrl.triggerFocus.focus(),
    },
  )

  const accessibleLabel = () =>
    props.ariaLabel ?? labelCtx?.label() ?? field?.label() ?? (isRange() ? "Date range" : "Date")

  const triggerPress = usePressable({
    disabled: isDisabled,
    onPress: () => ctrl.toggleCalendar(),
    onKeyDown: ev => {
      if (ev.key === "Enter" || ev.key === " " || ev.key === "ArrowDown") {
        ctrl.handleTriggerKeyDown(ev)
        return true
      }
      return undefined
    },
  })

  const calendarCells = createMemo(() => ctrl.cells())
  const cellByIso = createMemo(() => {
    const map = new Map<string, (typeof calendarCells extends () => readonly (infer C)[] ? C : never)>()
    for (const c of calendarCells()) map.set(c.iso, c)
    return map
  })

  return (
    <>
      <Row
        id={props.id}
        anchorRef={ctrl.triggerAnchor}
        focusRef={ctrl.triggerFocus}
        width={props.width}
        minWidth={props.minWidth}
        maxWidth={props.maxWidth}
        grow={props.grow}
        shrink={props.shrink}
        alignSelf={props.alignSelf}
        class={datePickerTriggerVariants({
          size: size(),
          open: ctrl.open(),
          invalid: isInvalid(),
          disabled: isDisabled(),
          class: props.class,
        })}
        vars={props.vars}
        interact={[triggerPress, labelGuard]}
        accessibility={() => ({
          role: "combobox",
          label: accessibleLabel(),
          value: ctrl.displayValue(),
          expanded: ctrl.open(),
          disabled: isDisabled(),
          onPress: () => ctrl.toggleCalendar(),
          onExpand: expanded => (expanded ? ctrl.openCalendar() : ctrl.closeCalendar(false)),
          onSetValue: next => {
            if (typeof next === "string") ctrl.setValueFromText(next)
          },
        })}
      >
        <Icon icon={Calendar} size="sm" color={isDisabled() ? "disabledText" : "mutedText"} />

        <Text
          text={hasSelection() ? ctrl.displayValue() : ctrl.placeholder()}
          accessibility={false}
          grow={1}
          minWidth={0}
          overflow="ellipsis"
          maxLines={1}
          class={datePickerValueVariants({
            size: size(),
            tone: isDisabled() ? "disabled" : hasSelection() ? "value" : "placeholder",
            class: props.class,
          })}
          vars={props.vars}
        />

        <Show when={props.clearable && hasSelection() && !isDisabled()}>
          <PrimitiveButton
            as={Row}
            preserveFocus
            stopPropagation
            ariaLabel={`Clear ${accessibleLabel()}`}
            onPress={() => ctrl.clear()}
            class="size-4 items-center justify-center rounded-sm cursor-pointer hover:bg-state-hover"
          >
            <Icon icon={X} size={12} color="mutedText" />
          </PrimitiveButton>
        </Show>

        <Rect
          width={14}
          height={14}
          shrink={0}
          accessibility={false}
          draw={(canvas, { width, height }) => {
            const progress = canvas.animated(
              "chevron",
              ctrl.open() ? 1 : 0,
              resolveMotion(motionPresets.tactile, reduced()),
            )
            const cx = width / 2
            const cy = height / 2
            const halfW = 3.5
            const tipOffset = 2 - progress * 4
            const armOffset = -tipOffset
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.moveTo(cx - halfW, cy + armOffset)
              vector.lineTo(cx, cy + tipOffset)
              vector.lineTo(cx + halfW, cy + armOffset)
              vector.stroke(isDisabled() ? "disabledText" : "mutedText", {
                width: 1.5,
                cap: "round",
                join: "round",
              })
            })
          }}
        />
      </Row>

      <OverlayPanel
        open={ctrl.open()}
        anchor={ctrl.triggerAnchor}
        side="bottom"
        align="start"
        sideOffset={4}
        width={280}
        dismissOnBackdrop
        dismissOnBlur
        onDismiss={reason => ctrl.closeCalendar(reason === "escape")}
        onKeyDown={ctrl.handleContentKeyDown}
        transition={anchoredOverlayTransition("bottom", 4, 130, 90)}
      >
        <Col
          class={datePickerContentVariants()}
          accessibility={() => ({
            role: "dialog",
            label: accessibleLabel(),
          })}
        >
          {/* Header: year / month navigation */}
          <Row class="items-center justify-between gap-1">
            <Row class="items-center gap-0.5">
              <PrimitiveButton
                as={Row}
                preserveFocus
                ariaLabel="Previous year"
                onPress={() => ctrl.stepMonth(-12)}
                class={datePickerNavButtonVariants()}
              >
                <Icon icon={ChevronsLeft} size="xs" color="mutedText" />
              </PrimitiveButton>
              <PrimitiveButton
                as={Row}
                preserveFocus
                ariaLabel="Previous month"
                onPress={() => ctrl.prevMonth()}
                class={datePickerNavButtonVariants()}
              >
                <Icon icon={ChevronLeft} size="xs" color="mutedText" />
              </PrimitiveButton>
            </Row>

            <Text
              text={`${MONTH_NAMES[ctrl.viewMonth() - 1]} ${ctrl.viewYear()}`}
              class="text-sm font-semibold text-text"
            />

            <Row class="items-center gap-0.5">
              <PrimitiveButton
                as={Row}
                preserveFocus
                ariaLabel="Next month"
                onPress={() => ctrl.nextMonth()}
                class={datePickerNavButtonVariants()}
              >
                <Icon icon={ChevronRight} size="xs" color="mutedText" />
              </PrimitiveButton>
              <PrimitiveButton
                as={Row}
                preserveFocus
                ariaLabel="Next year"
                onPress={() => ctrl.stepMonth(12)}
                class={datePickerNavButtonVariants()}
              >
                <Icon icon={ChevronsRight} size="xs" color="mutedText" />
              </PrimitiveButton>
            </Row>
          </Row>

          {/* Weekday headings */}
          <Grid columns={DAY_GRID_COLUMNS} gap={0} width="100%">
            <For each={weekdays()}>
              {wd => (
                <Row width="100%" height={24} class="items-center justify-center">
                  <Text text={wd} accessibility={false} class="text-xs font-medium text-muted-text" />
                </Row>
              )}
            </For>
          </Grid>

          {/* 6x7 day grid (gap=0 ensures zero dead hover zones between cells) */}
          <Grid
            columns={DAY_GRID_COLUMNS}
            gap={0}
            width="100%"
            onPointerLeave={() => {
              if (isRange()) ctrl.setHoveredIso(undefined)
            }}
          >
            <For each={calendarCells()} itemKey={cell => cell.iso}>
              {initialCell => {
                const iso = initialCell.iso
                const cell = () => cellByIso().get(iso) ?? initialCell
                const isEndpoint = () => {
                  const c = cell()
                  return isRange() ? (c.isRangeStart || c.isRangeEnd) : c.selected
                }

                const cellState = (): "blocked" | "endpoint" | "rangeFocused" | "range" | "focused" | "today" | "default" => {
                  const c = cell()
                  if (c.disabled) return "blocked"
                  if (isEndpoint()) return "endpoint"
                  if (c.inRange && c.focused) return "rangeFocused"
                  if (c.inRange) return "range"
                  if (c.focused) return "focused"
                  if (c.isToday) return "today"
                  return "default"
                }

                const cellEdge = (): "single" | "start" | "end" | "middle" => {
                  const c = cell()
                  if (!isRange() || !c.inRange) return "single"
                  if (c.isRangeStart && c.isRangeEnd) return "single"
                  if (c.isRangeStart) return "start"
                  if (c.isRangeEnd) return "end"
                  return "middle"
                }

                const textState = (): "endpoint" | "range" | "blocked" | "outside" | "today" | "default" => {
                  const c = cell()
                  if (c.disabled) return "blocked"
                  if (isEndpoint()) return "endpoint"
                  if (c.inRange) return "range"
                  if (!c.inMonth) return "outside"
                  if (c.isToday) return "today"
                  return "default"
                }

                return (
                  <PrimitiveButton
                    as={Row}
                    preserveFocus
                    height={32}
                    disabled={cell().disabled}
                    ariaLabel={iso}
                    selected={cell().selected}
                    onPress={() => ctrl.selectDate(iso, true)}
                    onPointerEnter={() => {
                      if (isRange() && !cell().disabled) ctrl.setHoveredIso(iso)
                    }}
                    class={datePickerDayCellVariants({ state: cellState(), edge: cellEdge() })}
                  >
                    <Text
                      text={String(cell().day)}
                      accessibility={false}
                      class={datePickerDayTextVariants({ state: textState() })}
                    />
                  </PrimitiveButton>
                )
              }}
            </For>
          </Grid>

          {/* Footer: Today + optional Clear */}
          <Row class="items-center pt-2 border-t border-border gap-2">
            <PrimitiveButton
              as={Row}
              preserveFocus
              ariaLabel="Today"
              onPress={() => ctrl.jumpToToday()}
              class="h-7 px-2.5 items-center justify-center rounded-md cursor-pointer hover:bg-state-hover active:bg-state-active transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <Text text="Today" accessibility={false} class="text-xs font-medium text-accent" />
            </PrimitiveButton>
            <Spacer />
            <Show when={props.clearable && hasSelection()}>
              <PrimitiveButton
                as={Row}
                preserveFocus
                ariaLabel="Clear"
                onPress={() => ctrl.clear()}
                class="h-7 px-2.5 items-center justify-center rounded-md cursor-pointer hover:bg-state-hover active:bg-state-active transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Text text="Clear" accessibility={false} class="text-xs font-medium text-muted-text" />
              </PrimitiveButton>
            </Show>
          </Row>
        </Col>
      </OverlayPanel>
    </>
  )
}
