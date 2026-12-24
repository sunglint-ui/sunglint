/** @jsxImportSource @sunglint/ui */
import {
  Col, Collapse, Grid, GridCell, Layers, Layout, Rect, Row, ScrollView, Text,
  createRenderEffect, interact, mergeProps, untracked,
  type Child, type InteractAriaSpec, type InteractInput, type InteractSubscriber,
  type InteractionTarget, type PointerCursor,
} from "@sunglint/ui"

export type InteractiveHostComponent =
  | typeof Row
  | typeof Col
  | typeof Rect
  | typeof Layers
  | typeof Grid
  | typeof GridCell

export type ContainerHostComponent =
  | InteractiveHostComponent
  | typeof Collapse
  | typeof ScrollView
  | typeof Layout

export type PrimitiveHostComponent = ContainerHostComponent | typeof Text

export type HostPropsOf<C> = C extends (props: infer P) => any ? P : never

export type PolymorphicPrimitiveProps<
  OwnProps,
  As extends PrimitiveHostComponent,
  RenderState = never,
> = OwnProps &
  Omit<HostPropsOf<As>, keyof OwnProps | "as" | "children"> & {
    readonly as?: As
    readonly children?: Child | ([RenderState] extends [never] ? never : (state: RenderState) => Child)
  }

/**
 * Publishes reactive `InteractAriaSpec` & `PointerCursor` onto an `InteractionTarget`
 * with zero extra frame delay on mount and full owner-scoped reactive updates.
 */
export function bindHostSemantics(
  readAria?: () => InteractAriaSpec | undefined,
  readCursor?: () => PointerCursor | undefined,
): InteractSubscriber {
  let activeTarget: InteractionTarget | undefined

  const sync = (target: InteractionTarget): void => {
    if (readAria) target.setAria?.(readAria())
    if (readCursor) target.setCursor?.(readCursor())
  }

  createRenderEffect(() => {
    const aria = readAria?.()
    const cursor = readCursor?.()
    if (activeTarget) {
      if (readAria) activeTarget.setAria?.(aria)
      if (readCursor) activeTarget.setCursor?.(cursor)
    }
  })

  return interact((target) => {
    activeTarget = target
    untracked(() => sync(target))
    return () => {
      if (activeTarget === target) activeTarget = undefined
    }
  })
}

/**
 * Renders the chosen host component (`as ?? fallback`) directly as a single `HostNode`,
 * combining internal `interact` controllers with any caller-supplied `interact` and evaluating
 * Setup-once render-prop `children` with a getter-backed state object.
 */
export function renderPolymorphicHost<RenderState = undefined>(
  asComponent: PrimitiveHostComponent | undefined,
  fallback: PrimitiveHostComponent,
  restProps: Record<string, unknown>,
  internalInteract: InteractInput,
  getChildren: () => unknown,
  renderState?: RenderState,
  extraHostProps?: Record<string, unknown>,
): Child {
  const Host = (asComponent ?? fallback) as (props: Record<string, unknown>) => Child
  let cachedUserInteract: InteractInput | undefined
  let cachedInteract: InteractInput = internalInteract
  const combined = mergeProps(
    restProps,
    extraHostProps ?? {},
    {
      get interact(): InteractInput {
        const userInteract = restProps.interact as InteractInput
        if (!userInteract) return internalInteract
        if (userInteract !== cachedUserInteract) {
          cachedUserInteract = userInteract
          cachedInteract = [internalInteract, userInteract]
        }
        return cachedInteract
      },
      get children(): Child {
        const raw = getChildren()
        if (typeof raw === "function" && renderState !== undefined) {
          return (raw as (state: RenderState) => Child)(renderState)
        }
        return raw as Child
      },
    },
  )
  return Host(combined)
}
