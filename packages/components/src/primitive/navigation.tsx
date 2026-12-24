/** @jsxImportSource @sunglint/ui */
import {
  Row, splitProps,
  type AccessibilityCurrent, type Child,
} from "@sunglint/ui"
import { PrimitiveLink, type PrimitiveLinkOwnProps, type PrimitiveLinkRenderState } from "./button"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
  type PrimitiveHostComponent,
} from "./host"

export interface PrimitiveNavigationOwnProps {
  /** Accessible landmark name (`aria-label` on `role="navigation"`). Defaults to `"Navigation"`. */
  readonly ariaLabel?: string
}

export type PrimitiveNavigationProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveNavigationOwnProps, As>

/**
 * Headless navigation landmark primitive (`role="navigation"`).
 * Automatically establishes cross-node `parentId` ownership for descendant links and controls.
 */
function PrimitiveNavigationRoot<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveNavigationProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "children",
  ])

  const semantics = bindHostSemantics(() => ({
    role: "navigation",
    label: (own.ariaLabel as string | undefined) ?? "Navigation",
  }))

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    semantics,
    () => own.children,
  )
}

export interface PrimitiveNavigationLinkOwnProps extends PrimitiveLinkOwnProps {
  /** Convenience boolean shorthand for `current="page"` (when `current` is omitted). */
  readonly active?: boolean
}

export type PrimitiveNavigationLinkProps<As extends PrimitiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveNavigationLinkOwnProps, As, PrimitiveLinkRenderState>

/** Navigation link inside `<Primitive.Navigation>` supporting `active` / `current="page"`. */
export function PrimitiveNavigationLink<As extends PrimitiveHostComponent = typeof Row>(
  props: PrimitiveNavigationLinkProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, ["active", "current"])
  const resolvedCurrent = (): AccessibilityCurrent | undefined => {
    const explicit = own.current as AccessibilityCurrent | undefined
    if (explicit !== undefined) return explicit
    return own.active ? "page" : undefined
  }
  return PrimitiveLink({
    ...(rest as Record<string, unknown>),
    get current() {
      return resolvedCurrent()
    },
  } as any)
}

export const PrimitiveNavigation = Object.assign(PrimitiveNavigationRoot, {
  Link: PrimitiveNavigationLink,
})
