/** @jsxImportSource @sunglint/ui */
import {
  Row, Text, createFocusHandle, interact, mergeProps, splitProps, useContext,
  type AccessibilityCurrent, type Child, type FocusHandle, type KeyInputEvent,
} from "@sunglint/ui"
import { ResourcePolicyContext, type ResourcePolicy } from "@sunglint/ui/host"
import { ActivationContext } from "../activation"
import type { ClockAdapter, DynamicsConfig, PressEvent, PressableDynamics, PressableState } from "../fsm"
import { usePressable, type PressableBinding } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
  type PrimitiveHostComponent,
} from "./host"
import { attachControlRegistration, type ControlHandle } from "./label"

function openHref(href: string, policy: ResourcePolicy | undefined): void {
  if (policy?.openLink) {
    policy.openLink(href)
    return
  }
  const host = globalThis as unknown as {
    open?: (url: string, target?: string, features?: string) => unknown
  }
  host.open?.(href, "_blank", "noopener,noreferrer")
}

export interface PrimitiveButtonRenderState {
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly longPressed: boolean
  readonly deepPressed: boolean
  readonly press: PressableBinding
}

export interface PrimitiveButtonOwnProps {
  /** Accessible button name. Falls back to enclosing `<Primitive.Label text>`. */
  readonly ariaLabel?: string
  /** Optional accessibility `selected` state (for selectable grid/calendar/segment buttons). */
  readonly selected?: boolean
  /** Disable pointer, keyboard, and assistive activation. */
  readonly disabled?: boolean
  /** Prevent click activation when pointer drifts past this threshold in CSS px (default `5`). */
  readonly slopPx?: number
  /** Hover-leave grace window in ms. */
  readonly coyoteTimeMs?: number
  /** Duration in ms before `longPressed` activates (default `360`). */
  readonly holdThresholdMs?: number
  /** Normalized pressure threshold (0..1) before `deepPressed` activates. */
  readonly pressureThreshold?: number
  /** Suppress regular `onPress` after a long press triggers. */
  readonly suppressPressOnLongPress?: boolean
  /** Call `preventDefault()` on primary `pointerdown` to preserve text-field focus. */
  readonly preserveFocus?: boolean
  readonly stopPropagation?: boolean
  readonly focusOnPress?: boolean
  readonly extra?: Record<string, unknown>
  readonly dynamics?: DynamicsConfig
  readonly clock?: ClockAdapter
  /** Optional handle for `<Primitive.Label for={handle}>` linking. */
  readonly controlRef?: ControlHandle
  /** Invoked on click, `Enter`, `Space`, or assistive press when enabled. */
  readonly onPress?: (event?: PressEvent) => void
  readonly onSecondaryPress?: (event: PressEvent) => void
  readonly onLongPress?: () => void
  readonly onDynamics?: (dynamics: PressableDynamics, fsm: PressableState) => void
  readonly onKeyDown?: (event: KeyInputEvent) => boolean | void
}

export type PrimitiveButtonProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveButtonOwnProps, As, PrimitiveButtonRenderState>

/**
 * Headless semantic button primitive (`role="button"`).
 * Renders directly as `as` (defaults to `Row`) with zero wrapper `HostNode`, backed by `usePressable`.
 */
export function PrimitiveButton<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveButtonProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "selected", "disabled", "slopPx", "coyoteTimeMs", "holdThresholdMs", "pressureThreshold",
    "suppressPressOnLongPress", "preserveFocus", "stopPropagation", "focusOnPress", "extra",
    "dynamics", "clock", "controlRef", "onPress", "onSecondaryPress", "onLongPress", "onDynamics",
    "onKeyDown", "children",
  ])

  const delegate = useContext(ActivationContext)
  delegate?.claim()
  // A click on this button, enabled or not, must not activate the wrapper a second time.
  const consumeClick = delegate && interact(target => target.on("click", event => delegate.consumeClick(event.canvasPosition)))
  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? delegate?.focusRef ?? createFocusHandle()
  const isDisabled = () => Boolean(own.disabled)

  const activate = (ev?: PressEvent): void => {
    if (isDisabled()) return
    ;(own.onPress as ((e?: PressEvent) => void) | undefined)?.(ev)
    delegate?.activate(ev)
  }

  const { labelCtx, labelGuard } = attachControlRegistration(own.controlRef as ControlHandle | undefined, {
    activate: () => activate({ source: "programmatic" }),
    focus: () => focusHandle.focus(),
  })

  const press = usePressable({
    disabled: isDisabled,
    slopPx: own.slopPx as number | undefined,
    coyoteTimeMs: own.coyoteTimeMs as number | undefined,
    holdThresholdMs: own.holdThresholdMs as number | undefined,
    pressureThreshold: own.pressureThreshold as number | undefined,
    suppressPressOnLongPress: own.suppressPressOnLongPress as boolean | undefined,
    preserveFocus: own.preserveFocus as boolean | undefined,
    stopPropagation: own.stopPropagation as boolean | undefined,
    focusOnPress: own.focusOnPress as boolean | undefined,
    extra: own.extra as Record<string, unknown> | undefined,
    dynamics: own.dynamics as DynamicsConfig | undefined,
    clock: own.clock as ClockAdapter | undefined,
    onPress: (ev) => activate(ev),
    onSecondaryPress: own.onSecondaryPress as ((e: PressEvent) => void) | undefined,
    onLongPress: own.onLongPress as (() => void) | undefined,
    onDynamics: own.onDynamics as ((d: PressableDynamics, fsm: PressableState) => void) | undefined,
    onKeyDown: (event) => {
      const handled = (own.onKeyDown as ((e: KeyInputEvent) => boolean | void) | undefined)?.(event)
      if (handled === true) return true
      return isDisabled() ? handled : delegate?.onKeyDown(event) ?? handled
    },
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? "",
      selected: own.selected as boolean | undefined,
      expanded: delegate?.expanded(),
      disabled: isDisabled(),
      onPress: () => activate({ source: "programmatic" }),
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveButtonRenderState = {
    get disabled() { return isDisabled() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
    get longPressed() { return press.longPressed() },
    get deepPressed() { return press.deepPressed() },
    press,
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics, labelGuard, ...(consumeClick ? [consumeClick] : [])],
    () => own.children,
    renderState,
    { focusRef: focusHandle },
  )
}

export interface PrimitiveToggleRenderState {
  readonly pressed: boolean
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveToggleOwnProps {
  /** Controlled pressed state. */
  readonly pressed: boolean
  /** Invoked with the next boolean pressed state on activation. */
  readonly onChange?: (pressed: boolean) => void
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly preserveFocus?: boolean
  readonly stopPropagation?: boolean
  readonly controlRef?: ControlHandle
}

export type PrimitiveToggleProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveToggleOwnProps, As, PrimitiveToggleRenderState>

/** Headless two-state toggle button primitive (`role="button"` + `checked`). */
export function PrimitiveToggle<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveToggleProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "pressed", "onChange", "ariaLabel", "disabled", "preserveFocus", "stopPropagation", "controlRef", "children",
  ])

  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? createFocusHandle()
  const isPressed = () => Boolean(own.pressed)
  const isDisabled = () => Boolean(own.disabled)

  const toggle = (): void => {
    if (isDisabled()) return
    ;(own.onChange as ((next: boolean) => void) | undefined)?.(!isPressed())
  }

  const { labelCtx, labelGuard } = attachControlRegistration(own.controlRef as ControlHandle | undefined, {
    activate: toggle,
    focus: () => focusHandle.focus(),
  })

  const press = usePressable({
    disabled: isDisabled,
    preserveFocus: own.preserveFocus as boolean | undefined,
    stopPropagation: own.stopPropagation as boolean | undefined,
    onPress: toggle,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? "",
      checked: isPressed(),
      disabled: isDisabled(),
      onPress: toggle,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveToggleRenderState = {
    get pressed() { return isPressed() },
    get disabled() { return isDisabled() },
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
    { focusRef: focusHandle },
  )
}

export interface PrimitiveLinkRenderState {
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveLinkOwnProps {
  /** Optional external destination opened when `onPress` is not provided. */
  readonly href?: string
  /** Custom navigation handler invoked on click, `Enter`, or assistive press. */
  readonly onPress?: (href?: string) => void
  readonly ariaLabel?: string
  readonly disabled?: boolean
  /** Mark this link as representing the current page/location/step (`aria-current`). */
  readonly current?: AccessibilityCurrent
  readonly controlRef?: ControlHandle
}

export type PrimitiveLinkProps<As extends PrimitiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveLinkOwnProps, As, PrimitiveLinkRenderState>

/**
 * Headless navigation link primitive (`role="link"`).
 * Supports block hosts (`as={Row|Col|Rect|Layers}`) and inline text (`as={Text}`).
 */
export function PrimitiveLink<As extends PrimitiveHostComponent = typeof Row>(
  props: PrimitiveLinkProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "href", "onPress", "ariaLabel", "disabled", "current", "controlRef", "children",
  ])

  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? createFocusHandle()
  const isDisabled = () => Boolean(own.disabled)
  const policy = useContext(ResourcePolicyContext)

  const activate = (): void => {
    if (isDisabled()) return
    const href = own.href as string | undefined
    const onPress = own.onPress as ((h?: string) => void) | undefined
    if (onPress) {
      onPress(href)
      return
    }
    if (href) openHref(href, policy)
  }

  const { labelCtx, labelGuard } = attachControlRegistration(own.controlRef as ControlHandle | undefined, {
    activate,
    focus: () => focusHandle.focus(),
  })

  const asComp = own.as as PrimitiveHostComponent | undefined

  const press = usePressable({
    disabled: isDisabled,
    onPress: activate,
    onKeyDown: (event) => {
      if (event.key === " ") return true
      return undefined
    },
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "link",
      label:
        (own.ariaLabel as string | undefined) ??
        labelCtx?.label() ??
        (asComp === Text ? (rest.text as string | undefined) : undefined) ??
        (own.href as string | undefined) ??
        "",
      disabled: isDisabled(),
      current: own.current as AccessibilityCurrent | undefined,
      onPress: activate,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  if (asComp === Text) {
    const [wrapperOwn, textRest] = splitProps(rest, ["id", "vars", "interact", "focusRef"])
    const textProps = mergeProps(textRest, { accessibility: false as const })
    const userInteract = wrapperOwn.interact as Parameters<typeof renderPolymorphicHost>[3]
    const combinedInteract = userInteract ? [press, semantics, labelGuard, userInteract] : [press, semantics, labelGuard]
    return (
      <Row
        id={wrapperOwn.id as any}
        focusRef={focusHandle}
        vars={wrapperOwn.vars as any}
        interact={combinedInteract}
      >
        {Text(textProps as any)}
      </Row>
    )
  }

  const renderState: PrimitiveLinkRenderState = {
    get disabled() { return isDisabled() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    asComp,
    Row,
    rest,
    [press, semantics, labelGuard],
    () => own.children,
    renderState,
    { focusRef: focusHandle },
  )
}
