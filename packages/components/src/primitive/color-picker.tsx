/** @jsxImportSource @sunglint/ui */
import {
  Col, Overlay, Rect, Row, Show,
  createContext, createFocusHandle, createOverlayAnchor, createSignal,
  splitProps, useContext,
  type Child, type ClassValue, type FocusHandle, type KeyInputEvent,
  type OverlayAnchor, type OverlayDismissReason, type OverlayPlacement, type OverlayProps,
  type OverlaySide, type ViewTransitionProp,
} from "@sunglint/ui"
import {
  formatHexColor, parseHexColor,
  type HsvaColor,
} from "../color-picker"
import { useFieldContext } from "../field"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"
import { attachControlRegistration, type ControlHandle } from "./label"

const DEFAULT_HEX = "#2563eb"
const FALLBACK_HSVA: HsvaColor = { h: 221, s: 0.84, v: 0.92, a: 1 }

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v
}

export interface UseColorPickerOptions {
  readonly value?: () => string | undefined
  readonly isValueControlled?: () => boolean
  readonly defaultValue?: string
  readonly onChange?: (hex: string) => void
  readonly alpha?: () => boolean
  readonly open?: () => boolean
  readonly isOpenControlled?: () => boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly disabled?: () => boolean
  readonly invalid?: () => boolean
  readonly ariaLabel?: () => string | undefined
}

export interface ColorPickerController {
  readonly hsva: () => HsvaColor
  readonly hex: () => string
  readonly alpha: () => boolean
  readonly open: () => boolean
  readonly disabled: () => boolean
  readonly invalid: () => boolean
  readonly accessibleLabel: () => string | undefined
  readonly triggerAnchor: OverlayAnchor
  readonly triggerFocus: FocusHandle
  readonly setHsva: (next: HsvaColor) => void
  readonly setHex: (raw: string) => boolean
  readonly openPicker: () => void
  readonly closePicker: (restoreFocus?: boolean) => void
  readonly togglePicker: () => void
  readonly handleTriggerKeyDown: (event: KeyInputEvent) => void
}

/**
 * Headless color picker controller (`role="combobox"` + direct LLM `onSetValue` hex parsing + HSVA state).
 */
export function useColorPicker(options: UseColorPickerOptions = {}): ColorPickerController {
  const triggerAnchor = createOverlayAnchor()
  const triggerFocus = createFocusHandle()

  const initialParsed = parseHexColor(options.defaultValue ?? DEFAULT_HEX) ?? FALLBACK_HSVA
  let lastHue = initialParsed.h
  const [internalHsva, setInternalHsva] = createSignal<HsvaColor>(initialParsed)
  const [internalOpen, setInternalOpen] = createSignal(Boolean(options.defaultOpen))

  const showAlpha = () => Boolean(options.alpha?.())
  const isDisabled = () => Boolean(options.disabled?.())
  const isInvalid = () => Boolean(options.invalid?.())

  const isOpen = (): boolean => {
    const controlled = options.isOpenControlled?.() ?? false
    return controlled ? Boolean(options.open?.()) : internalOpen()
  }

  const currentHsva = (): HsvaColor => {
    const controlled = options.isValueControlled?.() ?? false
    if (!controlled) return internalHsva()
    const raw = options.value?.()
    const parsed = typeof raw === "string" ? parseHexColor(raw) : null
    if (!parsed) return internalHsva()
    const h = parsed.s > 1e-4 && parsed.v > 1e-4 ? parsed.h : lastHue
    if (parsed.s > 1e-4 && parsed.v > 1e-4) lastHue = parsed.h
    return {
      h,
      s: parsed.s,
      v: parsed.v,
      a: showAlpha() ? parsed.a : 1,
    }
  }

  const currentHex = (): string => formatHexColor(currentHsva(), showAlpha())

  const setOpenState = (next: boolean): void => {
    if (next && isDisabled()) return
    const controlled = options.isOpenControlled?.() ?? false
    if (!controlled) setInternalOpen(next)
    options.onOpenChange?.(next)
  }

  const openPicker = (): void => {
    if (isDisabled() || isOpen()) return
    setOpenState(true)
  }

  const closePicker = (restoreFocus = false): void => {
    if (!isOpen()) return
    setOpenState(false)
    if (restoreFocus) triggerFocus.focus()
  }

  const togglePicker = (): void => {
    if (isDisabled()) return
    if (isOpen()) closePicker(false)
    else openPicker()
  }

  const setHsva = (next: HsvaColor): void => {
    if (isDisabled()) return
    const prevHex = currentHex()
    const normalized: HsvaColor = {
      h: ((next.h % 360) + 360) % 360,
      s: clamp(next.s, 0, 1),
      v: clamp(next.v, 0, 1),
      a: showAlpha() ? clamp(next.a, 0, 1) : 1,
    }
    if (normalized.s > 1e-4 && normalized.v > 1e-4) {
      lastHue = normalized.h
    }
    const controlled = options.isValueControlled?.() ?? false
    if (!controlled) setInternalHsva(normalized)
    const nextHex = formatHexColor(normalized, showAlpha())
    if (nextHex !== prevHex) {
      options.onChange?.(nextHex)
    }
  }

  const setHex = (raw: string): boolean => {
    if (isDisabled()) return false
    const parsed = parseHexColor(raw.trim())
    if (!parsed) return false
    const cur = currentHsva()
    const next: HsvaColor = {
      h: parsed.s > 1e-4 && parsed.v > 1e-4 ? parsed.h : cur.h,
      s: parsed.s,
      v: parsed.v,
      a: showAlpha() ? parsed.a : 1,
    }
    setHsva(next)
    return true
  }

  const handleTriggerKeyDown = (event: KeyInputEvent): void => {
    if (isDisabled()) return
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault()
      openPicker()
    } else if (event.key === "Escape" && isOpen()) {
      event.preventDefault()
      closePicker(true)
    }
  }

  return {
    hsva: currentHsva,
    hex: currentHex,
    alpha: showAlpha,
    open: isOpen,
    disabled: isDisabled,
    invalid: isInvalid,
    accessibleLabel: () => options.ariaLabel?.(),
    triggerAnchor,
    triggerFocus,
    setHsva,
    setHex,
    openPicker,
    closePicker,
    togglePicker,
    handleTriggerKeyDown,
  }
}

const PrimitiveColorPickerContext = createContext<ColorPickerController | null>(null)

export interface PrimitiveColorPickerProps {
  readonly value?: string
  readonly defaultValue?: string
  readonly onChange?: (hex: string) => void
  readonly alpha?: boolean
  readonly open?: boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly disabled?: boolean
  readonly invalid?: boolean
  readonly ariaLabel?: string
  readonly children?: Child | ((controller: ColorPickerController) => Child)
}

function PrimitiveColorPickerRoot(props: PrimitiveColorPickerProps): Child {
  const field = useFieldContext()

  const controller = useColorPicker({
    value: () => props.value,
    isValueControlled: () => props.value !== undefined,
    defaultValue: props.defaultValue,
    onChange: hex => props.onChange?.(hex),
    alpha: () => Boolean(props.alpha),
    open: () => Boolean(props.open),
    isOpenControlled: () => props.open !== undefined,
    defaultOpen: props.defaultOpen,
    onOpenChange: next => props.onOpenChange?.(next),
    disabled: () => Boolean(props.disabled || field?.disabled()),
    invalid: () => Boolean(props.invalid || field?.invalid()),
    ariaLabel: () => props.ariaLabel ?? field?.label(),
  })

  return (
    <PrimitiveColorPickerContext.Provider value={controller}>
      {(() => {
        const raw = props.children
        return typeof raw === "function" ? raw(controller) : raw
      })()}
    </PrimitiveColorPickerContext.Provider>
  )
}

export interface PrimitiveColorPickerTriggerRenderState {
  readonly open: boolean
  readonly hex: string
  readonly hsva: HsvaColor
  readonly alpha: boolean
  readonly hovered: boolean
  readonly pressed: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly disabled: boolean
  readonly invalid: boolean
}

export interface PrimitiveColorPickerTriggerOwnProps {
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly controlRef?: ControlHandle
}

export type PrimitiveColorPickerTriggerProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveColorPickerTriggerOwnProps, As, PrimitiveColorPickerTriggerRenderState>

/**
 * Headless `role="combobox"` trigger for `Primitive.ColorPicker`.
 * Supports `onPress`, `onExpand`, and direct LLM `onSetValue` (`"#rrggbb"` / `"#rrggbbaa"`).
 */
export function PrimitiveColorPickerTrigger<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveColorPickerTriggerProps<As>,
): Child {
  const ctx = useContext(PrimitiveColorPickerContext)
  if (!ctx) throw new Error("<Primitive.ColorPicker.Trigger> must be rendered inside <Primitive.ColorPicker>.")
  const field = useFieldContext()

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "controlRef", "children",
  ])

  const isDisabled = () => Boolean(own.disabled || ctx.disabled())

  const { labelCtx, labelGuard } = attachControlRegistration(
    (own.controlRef as ControlHandle | undefined) ?? field?.controlHandle,
    {
      activate: () => { if (!isDisabled()) ctx.togglePicker() },
      focus: () => ctx.triggerFocus.focus(),
    },
  )

  const press = usePressable({
    disabled: isDisabled,
    onPress: () => ctx.togglePicker(),
    onKeyDown: (ev) => {
      if (ev.key === "Enter" || ev.key === " " || ev.key === "ArrowDown" || (ev.key === "Escape" && ctx.open())) {
        ctx.handleTriggerKeyDown(ev)
        return true
      }
      return undefined
    },
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "combobox",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? ctx.accessibleLabel() ?? "Color picker",
      expanded: ctx.open(),
      valuetext: ctx.hex(),
      disabled: isDisabled(),
      onPress: () => ctx.togglePicker(),
      onExpand: expanded => (expanded ? ctx.openPicker() : ctx.closePicker(false)),
      onSetValue: next => {
        if (typeof next === "string") ctx.setHex(next)
      },
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveColorPickerTriggerRenderState = {
    get open() { return ctx.open() },
    get hex() { return ctx.hex() },
    get hsva() { return ctx.hsva() },
    get alpha() { return ctx.alpha() },
    get hovered() { return press.hovered() },
    get pressed() { return press.pressed() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
    get disabled() { return isDisabled() },
    get invalid() { return ctx.invalid() },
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

export interface PrimitiveColorPickerContentRenderState {
  readonly open: boolean
  readonly hex: string
  readonly hsva: HsvaColor
  readonly alpha: boolean
  readonly disabled: boolean
  readonly setHsva: (next: HsvaColor) => void
  readonly setHex: (raw: string) => boolean
  readonly close: (restoreFocus?: boolean) => void
}

export interface PrimitiveColorPickerContentOwnProps {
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

export type PrimitiveColorPickerContentProps<As extends InteractiveHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveColorPickerContentOwnProps, As, PrimitiveColorPickerContentRenderState>

/**
 * Zero-style anchored `<Overlay>` container for a custom color picker popover.
 */
export function PrimitiveColorPickerContent<As extends InteractiveHostComponent = typeof Col>(
  props: PrimitiveColorPickerContentProps<As>,
): Child {
  const ctx = useContext(PrimitiveColorPickerContext)
  if (!ctx) throw new Error("<Primitive.ColorPicker.Content> must be rendered inside <Primitive.ColorPicker>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "side", "align", "gap", "width", "clipToContent",
    "dismissOnOutsidePress", "dismissOnEscape", "placement", "transition",
    "onDismiss", "overlayClass", "style", "ariaLabel", "children",
  ])

  const semantics = bindHostSemantics(() => ({
    role: "dialog",
    label: (own.ariaLabel as string | undefined) ?? ctx.accessibleLabel() ?? "Color picker",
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

  const renderState: PrimitiveColorPickerContentRenderState = {
    get open() { return ctx.open() },
    get hex() { return ctx.hex() },
    get hsva() { return ctx.hsva() },
    get alpha() { return ctx.alpha() },
    get disabled() { return ctx.disabled() },
    setHsva: ctx.setHsva,
    setHex: ctx.setHex,
    close: ctx.closePicker,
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
        ctx.closePicker(reason === "escape")
        ;(own.onDismiss as ((r: OverlayDismissReason) => void) | undefined)?.(reason)
      }}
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

export interface PrimitiveColorPickerSwatchRenderState {
  readonly color: string
  readonly selected: boolean
  readonly hovered: boolean
  readonly pressed: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly disabled: boolean
}

export interface PrimitiveColorPickerSwatchOwnProps {
  readonly color: string
  readonly disabled?: boolean
  readonly closeOnSelect?: boolean
  readonly ariaLabel?: string
}

export type PrimitiveColorPickerSwatchProps<As extends InteractiveHostComponent = typeof Rect> =
  PolymorphicPrimitiveProps<PrimitiveColorPickerSwatchOwnProps, As, PrimitiveColorPickerSwatchRenderState>

/**
 * Headless color swatch button (`role="button"`, `selected`, `onPress`) inside `Primitive.ColorPicker.Content`.
 */
export function PrimitiveColorPickerSwatch<As extends InteractiveHostComponent = typeof Rect>(
  props: PrimitiveColorPickerSwatchProps<As>,
): Child {
  const ctx = useContext(PrimitiveColorPickerContext)
  if (!ctx) throw new Error("<Primitive.ColorPicker.Swatch> must be rendered inside <Primitive.ColorPicker>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "color", "disabled", "closeOnSelect", "ariaLabel", "children",
  ])

  const color = () => own.color as string
  const isDisabled = () => Boolean(own.disabled || ctx.disabled())

  const normalizedSwatchHex = (): string => {
    const parsed = parseHexColor(color())
    return parsed ? formatHexColor(parsed, ctx.alpha()) : color().trim().toLowerCase()
  }

  const isSelected = () => normalizedSwatchHex() === ctx.hex().toLowerCase()

  const activate = (): void => {
    if (isDisabled()) return
    const ok = ctx.setHex(color())
    if (ok && own.closeOnSelect) ctx.closePicker(true)
  }

  const press = usePressable({
    disabled: isDisabled,
    onPress: activate,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? color(),
      selected: isSelected(),
      disabled: isDisabled(),
      onPress: activate,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveColorPickerSwatchRenderState = {
    get color() { return color() },
    get selected() { return isSelected() },
    get hovered() { return press.hovered() },
    get pressed() { return press.pressed() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
    get disabled() { return isDisabled() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Rect,
    rest,
    [press, semantics],
    () => own.children,
    renderState,
  )
}

export const PrimitiveColorPicker = Object.assign(PrimitiveColorPickerRoot, {
  Trigger: PrimitiveColorPickerTrigger,
  Content: PrimitiveColorPickerContent,
  Swatch: PrimitiveColorPickerSwatch,
})
