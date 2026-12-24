/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, Rect, Row, ScrollView, Show, Text,
  createContext, createScrollController, createSignal, onCleanup, untracked, useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps, type OverlaySide,
  type PaintColor, type ScrollController, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cn, cva } from "@sunglint/tailwind"
import { renderMenuChildren, type MenuChild } from "./dropdown-menu"
import { useFieldContext } from "./field"
import { IconContext, type IconContextValue } from "./icon"
import { usePressable } from "./interact-hooks"
import { ActiveRowHighlight, motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { OverlayPanel, anchoredOverlayTransition, type OverlayPanelVariant } from "./overlay"
import { attachControlRegistration, type ControlHandle } from "./primitive/label"
import { useSelect, type SelectController, type SelectStaticOption } from "./primitive/select"
import { VerticalScrollbar } from "./scrollbar"

export type SelectSize = "sm" | "md"
export type SelectTriggerVariant = "default" | "unstyled"
export type SelectItemVariant = "default" | "unstyled"

/** Reusable `<SelectTrigger>` container variants compiled at build time via `cva`. */
export const selectTriggerVariants = cva(
  "items-center justify-between gap-2 rounded-md transition-all duration-150 focus-visible:ring-2 focus-visible:ring-offset-2",
  {
    variants: {
      size: {
        sm: "h-7 px-2.5",
        md: "h-8 px-3",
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

/** Reusable `<SelectValue>` text typography variants compiled at build time via `cva`. */
export const selectValueVariants = cva("leading-tight", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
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

/** Reusable `<SelectItem>` container variants compiled at build time via `cva`. */
export const selectItemVariants = cva(
  "w-full min-h-8 px-2.5 py-1.5 items-center gap-2 rounded-md transition-colors duration-100",
  {
    variants: {
      disabled: {
        true: "cursor-default",
        false: "cursor-pointer",
      },
    },
    defaultVariants: {
      disabled: false,
    },
  },
)

/** Reusable `<SelectItem>` label typography variants compiled at build time via `cva`. */
export const selectItemLabelVariants = cva("leading-tight", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
    },
    selected: {
      true: "font-medium",
      false: "font-normal",
    },
    disabled: {
      true: "text-disabled-text",
      false: "text-text",
    },
  },
  defaultVariants: {
    size: "md",
    selected: false,
    disabled: false,
  },
})

export interface SelectOption<T extends string = string> {
  readonly value: T
  readonly label: string
  readonly description?: string
  readonly disabled?: boolean
}

export interface SelectOptionGroup<T extends string = string> {
  readonly label: string
  readonly options: readonly SelectOption<T>[]
}

export type SelectItem<T extends string = string> = SelectOption<T> | SelectOptionGroup<T>

function isOptionGroup<T extends string>(item: SelectItem<T>): item is SelectOptionGroup<T> {
  return "options" in item
}

function flattenOptions<T extends string>(items: readonly SelectItem<T>[] | undefined): readonly SelectStaticOption[] {
  if (!items || items.length === 0) return []
  const out: SelectStaticOption[] = []
  for (const item of items) {
    if (isOptionGroup(item)) {
      for (const opt of item.options) out.push(opt)
    } else {
      out.push(item)
    }
  }
  return out
}

interface StyledSelectContextValue {
  readonly ctrl: SelectController
  readonly size: () => SelectSize
  readonly width: () => ContainerProps["width"]
  readonly controlRef: () => ControlHandle | undefined
  readonly attachScrollController: (sc: ScrollController) => () => void
  readonly registerViewId: (val: string, viewId: string) => () => void
}

const StyledSelectContext = createContext<StyledSelectContextValue | undefined>(undefined)
const SelectTriggerClassContext = createContext<(() => ClassValue) | undefined>(undefined)

let nextSelectItemId = 0

export interface SelectProps<T extends string = string> {
  id?: ViewId
  /** Controlled selected value. */
  value?: T
  /** Uncontrolled initial value. */
  defaultValue?: T
  /** Invoked when the user selects an option. */
  onChange?: (value: T) => void
  /** Controlled open state. */
  open?: boolean
  /** Uncontrolled initial open state. */
  defaultOpen?: boolean
  /** Invoked when popup visibility changes. */
  onOpenChange?: (open: boolean) => void
  /** Shorthand flat or grouped options list. Omit to compose with `<SelectTrigger>` + `<SelectOverlay>` + `<SelectItem>`. */
  options?: readonly SelectItem<T>[]
  /** Placeholder shown when no value is selected. Defaults to `"Select…"`. */
  placeholder?: string
  /** Compact (`sm`: 28 px) or default (`md`: 32 px). Defaults to `"md"`. */
  size?: SelectSize
  disabled?: boolean
  invalid?: boolean
  /** Accessible name for the trigger (`role="combobox"`). Falls back to `<Field>` or `<Label>` context. */
  ariaLabel?: string
  controlRef?: ControlHandle
  /** Popup width override (defaults to matching trigger width). */
  popupWidth?: number
  /** Maximum scrollable popup height in logical pixels (defaults to `240`). */
  maxHeight?: number
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  shrink?: ContainerProps["shrink"]
  alignSelf?: ContainerProps["alignSelf"]
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  /** Compound composition children (`<SelectTrigger>`, `<SelectOverlay>`, etc.). */
  children?: Child
}

export interface SelectTriggerProps {
  id?: ViewId
  /** Visual preset (`"default"` or `"unstyled"`). Defaults to `"default"`. */
  variant?: SelectTriggerVariant
  /** Hide the trailing animated chevron. Defaults to `false`. */
  hideChevron?: boolean
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  shrink?: ContainerProps["shrink"]
  alignSelf?: ContainerProps["alignSelf"]
  controlRef?: ControlHandle
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: MenuChild
}

export interface SelectValueProps {
  placeholder?: string
  displayValue?: string
  class?: ClassValue
  classList?: ClassList
}

export interface SelectOverlayProps {
  id?: ViewId
  side?: OverlaySide
  align?: "start" | "center" | "end"
  gap?: number
  width?: number
  maxHeight?: number
  clipToContent?: boolean
  /** Visual preset (`"default"` or `"unstyled"`). Defaults to `"default"`. */
  variant?: OverlayPanelVariant
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: Child
}

export interface SelectGroupProps {
  class?: ClassValue
  classList?: ClassList
  children?: Child
}

export interface SelectLabelProps {
  class?: ClassValue
  classList?: ClassList
  children?: string | Child
}

export interface SelectItemProps<T extends string = string> {
  id?: ViewId
  value: T
  disabled?: boolean
  /** Accessible & typeahead name when `children` contains complex non-text elements. */
  ariaLabel?: string
  /** Visual preset (`"default"` or `"unstyled"`). Defaults to `"default"`. */
  variant?: SelectItemVariant
  /** Hide the trailing animated checkmark indicator. Defaults to `false`. */
  hideIndicator?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: MenuChild
}

export interface SelectSeparatorProps {
  class?: ClassValue
  classList?: ClassList
}

function SelectOverlayViewport(props: { ctx: StyledSelectContextValue; children: Child }): Child {
  const scrollController = createScrollController()
  const detach = props.ctx.attachScrollController(scrollController)
  onCleanup(detach)
  return (
    <Layers alignment="topStart">
      <ScrollView controller={scrollController} width="100%" class="p-1 gap-0.5">
        {props.children}
      </ScrollView>
      <VerticalScrollbar controller={scrollController} />
    </Layers>
  )
}

/** Accessible single-select dropdown backed by `useSelect()` with FLIP sliding row highlight and solid elevation tiers. */
export function Select<T extends string = string>(props: SelectProps<T>): Child {
  const field = useFieldContext()
  let activeScroll: ScrollController | undefined
  const viewIds = new Map<string, string>()

  const scrollIntoView = (val: string | undefined): void => {
    if (!val || !activeScroll) return
    const id = viewIds.get(val)
    if (id) activeScroll.scrollTo(id, { align: "nearest" })
  }

  const ctrl = useSelect<T>({
    value: () => props.value,
    isValueControlled: () => "value" in props,
    defaultValue: props.defaultValue,
    onChange: next => props.onChange?.(next),
    open: () => Boolean(props.open),
    isOpenControlled: () => "open" in props,
    defaultOpen: props.defaultOpen,
    onOpenChange: next => props.onOpenChange?.(next),
    disabled: () => Boolean(props.disabled || field?.disabled()),
    invalid: () => Boolean(props.invalid || field?.invalid()),
    placeholder: () => props.placeholder ?? "Select…",
    ariaLabel: () => props.ariaLabel ?? field?.label(),
    items: () => flattenOptions(props.options),
    onActiveChange: scrollIntoView,
  })

  const ctx: StyledSelectContextValue = {
    ctrl,
    size: () => props.size ?? "md",
    width: () => props.width,
    controlRef: () => props.controlRef ?? field?.controlHandle,
    attachScrollController: sc => {
      activeScroll = sc
      const cur = ctrl.activeValue()
      if (cur !== undefined) scrollIntoView(cur)
      return () => { if (activeScroll === sc) activeScroll = undefined }
    },
    registerViewId: (val, id) => {
      viewIds.set(val, id)
      return () => { if (viewIds.get(val) === id) viewIds.delete(val) }
    },
  }

  const hasCompoundChildren = "children" in props

  return (
    <StyledSelectContext.Provider value={ctx}>
      {hasCompoundChildren ? (
        props.children
      ) : (
        <>
          <SelectTrigger
            id={props.id}
            width={props.width}
            grow={props.grow}
            shrink={props.shrink}
            alignSelf={props.alignSelf}
            class={props.class}
            vars={props.vars}
          >
            <SelectValue placeholder={props.placeholder} />
          </SelectTrigger>
          <SelectOverlay width={props.popupWidth} maxHeight={props.maxHeight}>
            <For each={props.options ?? []}>
              {(entry, idx) =>
                isOptionGroup(entry) ? (
                  <SelectGroup>
                    <Show when={idx() > 0}>
                      <SelectSeparator />
                    </Show>
                    <SelectLabel>{entry.label}</SelectLabel>
                    <For each={entry.options} itemKey={opt => opt.value}>
                      {opt => (
                        <SelectItem value={opt.value} disabled={opt.disabled} ariaLabel={opt.label}>
                          {opt.description ? (
                            <Col grow={1} class="gap-0.5">
                              <Text
                                text={opt.label}
                                accessibility={false}
                                maxLines={1}
                                overflow="ellipsis"
                                class={selectItemLabelVariants({
                                  size: ctx.size(),
                                  selected: ctrl.value() === opt.value,
                                  disabled: Boolean(opt.disabled),
                                })}
                              />
                              <Text
                                text={opt.description}
                                accessibility={false}
                                class="text-xs leading-snug text-muted-text"
                              />
                            </Col>
                          ) : (
                            opt.label
                          )}
                        </SelectItem>
                      )}
                    </For>
                  </SelectGroup>
                ) : (
                  <SelectItem value={entry.value} disabled={entry.disabled} ariaLabel={entry.label}>
                    {entry.description ? (
                      <Col grow={1} class="gap-0.5">
                        <Text
                          text={entry.label}
                          accessibility={false}
                          maxLines={1}
                          overflow="ellipsis"
                          class={selectItemLabelVariants({
                            size: ctx.size(),
                            selected: ctrl.value() === entry.value,
                            disabled: Boolean(entry.disabled),
                          })}
                        />
                        <Text
                          text={entry.description}
                          accessibility={false}
                          class="text-xs leading-snug text-muted-text"
                        />
                      </Col>
                    ) : (
                      entry.label
                    )}
                  </SelectItem>
                )
              }
            </For>
          </SelectOverlay>
        </>
      )}
    </StyledSelectContext.Provider>
  )
}

export function SelectTrigger(props: SelectTriggerProps): Child {
  const ctx = useContext(StyledSelectContext)
  if (!ctx) throw new Error("SelectTrigger must be rendered inside Select.")

  const reduced = useReducedMotion()
  const ctrl = ctx.ctrl
  const isDisabled = () => ctrl.disabled()
  const isUnstyled = () => props.variant === "unstyled"

  const { labelCtx, labelGuard } = attachControlRegistration(
    props.controlRef ?? ctx.controlRef(),
    {
      activate: () => { if (!isDisabled()) ctrl.toggleMenu() },
      focus: () => ctrl.triggerFocus.focus(),
    },
  )

  const press = usePressable({
    disabled: isDisabled,
    onPress: () => ctrl.toggleMenu(),
    onKeyDown: ev => {
      if (ev.key === "Enter" || ev.key === " " || ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ctrl.handleTriggerKeyDown(ev)
        return true
      }
      if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ctrl.handleTriggerKeyDown(ev)
        return true
      }
      return undefined
    },
  })

  const containerClass = (): ClassValue =>
    isUnstyled()
      ? cn(isDisabled() ? "cursor-default" : "cursor-pointer", props.class)
      : selectTriggerVariants({
          size: ctx.size(),
          open: ctrl.open(),
          invalid: ctrl.invalid(),
          disabled: isDisabled(),
          class: props.class,
        })

  const renderTriggerText = (text: string): Child => (
    <Text
      text={text}
      accessibility={false}
      grow={1}
      minWidth={0}
      maxLines={1}
      overflow="ellipsis"
      class={selectValueVariants({
        size: ctx.size(),
        tone: isDisabled() ? "disabled" : "value",
        class: props.class,
      })}
      vars={props.vars}
    />
  )

  return (
    <SelectTriggerClassContext.Provider value={() => props.class}>
      <Row
        id={props.id}
        anchorRef={ctrl.triggerAnchor}
        focusRef={ctrl.triggerFocus}
        width={props.width ?? ctx.width()}
        grow={props.grow}
        shrink={props.shrink}
        alignSelf={props.alignSelf}
        class={containerClass()}
        vars={props.vars}
        interact={[press, labelGuard]}
        accessibility={() => ({
          role: "combobox",
          label: labelCtx?.label() ?? ctrl.accessibleLabel() ?? ctrl.placeholder() ?? "Select",
          expanded: ctrl.open(),
          value: ctrl.selectedLabel() ?? ctrl.value() ?? "",
          disabled: isDisabled(),
          onPress: () => ctrl.toggleMenu(),
          onExpand: expanded => (expanded ? ctrl.openMenu("current") : ctrl.closeMenu(false)),
        })}
      >
        {"children" in props
          ? renderMenuChildren(() => props.children, renderTriggerText, () => {})
          : <SelectValue />}
        <Show when={!props.hideChevron}>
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
        </Show>
      </Row>
    </SelectTriggerClassContext.Provider>
  )
}

export function SelectValue(props: SelectValueProps): Child {
  const ctx = useContext(StyledSelectContext)
  if (!ctx) throw new Error("SelectValue must be rendered inside Select.")
  const triggerUserClass = useContext(SelectTriggerClassContext)
  const ctrl = ctx.ctrl

  const hasValue = () => ctrl.value() !== undefined
  const textValue = () =>
    props.displayValue ??
    ctrl.selectedLabel() ??
    (ctrl.value() !== undefined ? String(ctrl.value()) : (props.placeholder ?? ctrl.placeholder()))

  return (
    <Text
      text={textValue()}
      accessibility={false}
      grow={1}
      minWidth={0}
      maxLines={1}
      overflow="ellipsis"
      class={selectValueVariants({
        size: ctx.size(),
        tone: ctrl.disabled() ? "disabled" : hasValue() ? "value" : "placeholder",
        class: cn(triggerUserClass?.(), props.class),
      })}
    />
  )
}

export function SelectOverlay(props: SelectOverlayProps): Child {
  const ctx = useContext(StyledSelectContext)
  if (!ctx) throw new Error("SelectOverlay must be rendered inside Select.")
  const ctrl = ctx.ctrl

  const side = () => props.side ?? "bottom"
  const popupWidth = () => props.width ?? Math.max(ctrl.triggerGeo()?.size.width ?? 180, 160)

  return (
    <OverlayPanel
      id={props.id}
      open={ctrl.open()}
      anchor={ctrl.triggerAnchor}
      side={side()}
      align={props.align ?? "start"}
      sideOffset={props.gap ?? 4}
      width={popupWidth()}
      maxHeight={props.maxHeight ?? 240}
      clipToContent={props.clipToContent}
      dismissOnBackdrop
      dismissOnBlur
      onDismiss={reason => ctrl.closeMenu(reason === "escape")}
      onKeyDown={ctrl.handleContentKeyDown}
      variant={props.variant}
      class={props.class}
      vars={props.vars}
      transition={anchoredOverlayTransition(side(), 4, 130, 90)}
    >
      <SelectOverlayViewport ctx={ctx}>
        <Col
          width="100%"
          accessibility={() => ({
            role: "listbox",
            label: props.ariaLabel ?? ctrl.accessibleLabel() ?? "Options",
          })}
        >
          {props.children}
        </Col>
      </SelectOverlayViewport>
    </OverlayPanel>
  )
}

export function SelectGroup(props: SelectGroupProps): Child {
  return (
    <Col width="100%" class={cn("gap-0.5", props.class)}>
      {props.children}
    </Col>
  )
}

export function SelectLabel(props: SelectLabelProps): Child {
  const raw = props.children
  return (
    <Row width="100%" class={cn("px-2.5 pt-2 pb-1 items-center", props.class)}>
      {typeof raw === "string" ? (
        <Text text={raw} accessibility={false} class="text-xs font-medium text-muted-text" />
      ) : (
        raw
      )}
    </Row>
  )
}

export function SelectItem<T extends string = string>(props: SelectItemProps<T>): Child {
  const ctx = useContext(StyledSelectContext)
  if (!ctx) throw new Error("SelectItem must be rendered inside Select.")

  const reduced = useReducedMotion()
  const ctrl = ctx.ctrl
  const itemSymbol = Symbol("select-item")
  const viewId = props.id ? String(props.id) : `sunglint-select-item-${++nextSelectItemId}`
  const valueStr = () => String(props.value)
  const [inferredLabel, setInferredLabel] = createSignal("")
  const labelText = () => props.ariaLabel ?? (inferredLabel() || valueStr())
  const isDisabled = () => Boolean(props.disabled || ctrl.disabled())
  const isSelected = () => ctrl.value() === valueStr()
  const isActive = () => !isDisabled() && ctrl.activeValue() === valueStr()
  const isUnstyled = () => props.variant === "unstyled"

  onCleanup(
    ctrl.registerItem({
      id: itemSymbol,
      value: valueStr,
      label: labelText,
      disabled: isDisabled,
    }),
  )
  onCleanup(ctx.registerViewId(valueStr(), viewId))

  const activate = (): void => {
    if (isDisabled()) return
    ctrl.choose(valueStr(), labelText(), true)
  }

  const iconColor = (): PaintColor => (isDisabled() ? "disabledText" : "mutedText")
  const iconCtx: IconContextValue = {
    color: iconColor,
    size: () => "sm",
    disabled: isDisabled,
  }

  const rowClass = (): ClassValue =>
    isUnstyled()
      ? cn(isDisabled() ? "cursor-default" : "cursor-pointer", props.class)
      : selectItemVariants({
          disabled: isDisabled(),
          class: props.class,
        })

  return (
    <Layers
      id={viewId}
      alignment="centerStart"
      width="100%"
      accessibility={() => ({
        role: "option",
        label: labelText(),
        selected: isSelected(),
        disabled: isDisabled(),
        onPress: activate,
      })}
      onPointerEnter={ev => {
        if (!isDisabled()) ctrl.hoverItem(valueStr(), ev.canvasPosition.x, ev.canvasPosition.y)
      }}
      onClick={ev => {
        if (isDisabled()) return
        ctrl.recordPointer(ev.canvasPosition.x, ev.canvasPosition.y)
        activate()
      }}
    >
      <Show when={!isUnstyled()}>
        <ActiveRowHighlight active={isActive()} layoutId={ctrl.highlightId} />
      </Show>
      <Row width="100%" class={rowClass()} vars={props.vars}>
        <IconContext.Provider value={iconCtx}>
          <Row grow={1} minWidth={0} class="items-center gap-2">
            {() =>
              "children" in props
                ? renderMenuChildren(
                    () => props.children,
                    text => (
                      <Text
                        text={text}
                        accessibility={false}
                        grow={1}
                        minWidth={0}
                        maxLines={1}
                        overflow="ellipsis"
                        class={selectItemLabelVariants({
                          size: ctx.size(),
                          selected: isSelected(),
                          disabled: isDisabled(),
                          class: props.class,
                        })}
                        vars={props.vars}
                      />
                    ),
                    next => {
                      if (untracked(inferredLabel) !== next) setInferredLabel(next)
                      if (next) ctrl.rememberLabel(valueStr(), next)
                    },
                  )
                : (
                  <Text
                    text={labelText()}
                    accessibility={false}
                    grow={1}
                    minWidth={0}
                    maxLines={1}
                    overflow="ellipsis"
                    class={selectItemLabelVariants({
                      size: ctx.size(),
                      selected: isSelected(),
                      disabled: isDisabled(),
                      class: props.class,
                    })}
                    vars={props.vars}
                  />
                )
            }
          </Row>
        </IconContext.Provider>
        <Show when={!props.hideIndicator}>
          <Rect
            width={14}
            height={14}
            shrink={0}
            accessibility={false}
            draw={(canvas, { width, height }) => {
              const t = canvas.animated(
                "check",
                isSelected() ? 1 : 0,
                resolveMotion(motionPresets.micro, reduced()),
              )
              if (t <= 0.01) return
              canvas.drawVector(0, 0, width, height, vector => {
                const x1 = 2.5
                const y1 = height * 0.52
                const x2 = width * 0.42
                const y2 = height * 0.74
                const x3 = width - 2.2
                const y3 = height * 0.26
                const leg1 = Math.min(1, t * 2.2)
                const leg2 = Math.max(0, (t - 0.45) / 0.55)
                vector.beginPath()
                vector.moveTo(x1, y1)
                vector.lineTo(x1 + (x2 - x1) * leg1, y1 + (y2 - y1) * leg1)
                if (leg2 > 0) {
                  vector.lineTo(x2 + (x3 - x2) * leg2, y2 + (y3 - y2) * leg2)
                }
                vector.stroke(isDisabled() ? "disabledText" : "accent", {
                  width: 1.75,
                  cap: "round",
                  join: "round",
                })
              })
            }}
          />
        </Show>
      </Row>
    </Layers>
  )
}

export function SelectSeparator(props: SelectSeparatorProps): Child {
  return (
    <Row width="100%" class={cn("px-2 py-1", props.class)}>
      <Rect width="100%" height={1} class="bg-border" accessibility={false} />
    </Row>
  )
}
