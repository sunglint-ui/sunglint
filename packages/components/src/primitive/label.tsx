/** @jsxImportSource @sunglint/ui */
import {
  Row, Text, createContext, interact, mergeProps, onCleanup, splitProps, useContext,
  type Child, type InteractSubscriber, type PointerCursor,
} from "@sunglint/ui"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type PolymorphicPrimitiveProps,
  type PrimitiveHostComponent,
} from "./host"

export interface ControlBinding {
  activate?(): void
  focus?(): boolean
}

export interface ControlHandle {
  /** Trigger the bound control's primary action (falls back to focusing if non-activatable). */
  activate(): void
  /** Move logical keyboard focus to the bound control. */
  focus(): boolean
  /** @internal */
  _bind(binding: ControlBinding | undefined): void
}

/** Create a typed handle linking `<Primitive.Label for={handle}>` to a separate control primitive. */
export function createControlHandle(): ControlHandle {
  let current: ControlBinding | undefined
  return {
    activate() {
      if (current?.activate) current.activate()
      else current?.focus?.()
    },
    focus() {
      return current?.focus?.() ?? false
    },
    _bind(binding) {
      current = binding
    },
  }
}

export interface LabelContextValue {
  readonly label: () => string | undefined
  readonly disabled: () => boolean
  registerControl(binding: ControlBinding): () => void
  markClickHandled(clickTarget: unknown): void
}

const LabelContext = createContext<LabelContextValue | undefined>(undefined)

/** Read enclosing `<Primitive.Label>` context (returns `undefined` when standalone). */
export function useLabelContext(): LabelContextValue | undefined {
  return useContext(LabelContext)
}

export interface AttachedControlRegistration {
  readonly labelCtx: LabelContextValue | undefined
  readonly labelGuard: InteractSubscriber | undefined
}

/** Register a control primitive with an explicit `controlRef` and/or enclosing `<Primitive.Label>`. */
export function attachControlRegistration(
  controlRef: ControlHandle | undefined,
  binding: ControlBinding,
): AttachedControlRegistration {
  const labelCtx = useLabelContext()
  if (controlRef) controlRef._bind(binding)
  const unreg = labelCtx?.registerControl(binding)
  onCleanup(() => {
    unreg?.()
    if (controlRef) controlRef._bind(undefined)
  })
  const labelGuard = labelCtx
    ? interact((target) =>
        target.on("click", (ev) => {
          labelCtx.markClickHandled(ev.target)
        }),
      )
    : undefined
  return { labelCtx, labelGuard }
}

export interface PrimitiveLabelRenderState {
  readonly disabled: boolean
}

export interface PrimitiveLabelOwnProps {
  /** Optional text label forwarded as the default accessible name for a wrapped control. */
  readonly text?: string
  /** Optional explicit control handle created via `createControlHandle()` to activate/focus on click. */
  readonly for?: ControlHandle
  /** Disable label click forwarding and cursor styling. */
  readonly disabled?: boolean
}

export type PrimitiveLabelProps<As extends PrimitiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveLabelOwnProps, As, PrimitiveLabelRenderState>

/**
 * Headless semantic label primitive (`<Primitive.Label as={Row}>` or `as={Col}` / `as={Text}`).
 * Clicking the label activates or focuses either the wrapped control (via `LabelContext`)
 * or the explicitly targeted `for={handle}` control without double-firing when clicking the control itself.
 */
export function PrimitiveLabel<As extends PrimitiveHostComponent = typeof Row>(
  props: PrimitiveLabelProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "text", "for", "disabled", "children",
  ])
  const isDisabled = () => Boolean(own.disabled)
  let registeredControl: ControlBinding | undefined
  let handledClickTarget: unknown

  const ctx: LabelContextValue = {
    label: () => own.text as string | undefined,
    disabled: isDisabled,
    registerControl(binding) {
      registeredControl = binding
      return () => {
        if (registeredControl === binding) registeredControl = undefined
      }
    },
    markClickHandled(clickTarget) {
      handledClickTarget = clickTarget
    },
  }

  const triggerAssociated = (clickTarget?: unknown): void => {
    if (clickTarget !== undefined && handledClickTarget === clickTarget) {
      handledClickTarget = undefined
      return
    }
    handledClickTarget = undefined
    if (isDisabled()) return
    const explicit = own.for as ControlHandle | undefined
    if (explicit) {
      explicit.activate()
      return
    }
    if (registeredControl?.activate) registeredControl.activate()
    else registeredControl?.focus?.()
  }

  const labelClick = interact((target) =>
    target.on("click", (ev) => triggerAssociated(ev.target)),
  )

  const labelCursor = bindHostSemantics(
    undefined,
    () => (isDisabled() ? "default" : "pointer") as PointerCursor,
  )

  const renderState: PrimitiveLabelRenderState = {
    get disabled() {
      return isDisabled()
    },
  }

  const asComp = own.as as PrimitiveHostComponent | undefined

  if (asComp === Text) {
    const labelText = () => (own.text as string | undefined) ?? ""
    const textProps = mergeProps(rest, {
      get text() { return labelText() },
      accessibility: false as const,
    })
    return (
      <Row
        cursor={isDisabled() ? "default" : "pointer"}
        onClick={(ev) => triggerAssociated(ev.target)}
        accessibility={false}
      >
        {Text(textProps as any)}
      </Row>
    )
  }

  return (
    <LabelContext.Provider value={ctx}>
      {renderPolymorphicHost(
        asComp,
        Row,
        rest,
        [labelClick, labelCursor],
        () => own.children,
        renderState,
      )}
    </LabelContext.Provider>
  )
}
