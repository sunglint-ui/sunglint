/** @jsxImportSource @sunglint/ui */
import {
  Row, Text, mergeProps, splitProps,
  type Child,
} from "@sunglint/ui"
import { usePressable } from "../interact-hooks"
import { PrimitiveLink, type PrimitiveLinkProps } from "./button"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
  type PrimitiveHostComponent,
} from "./host"

export interface PrimitiveBreadcrumbOwnProps {
  /** Accessible landmark name (`role="navigation"`). Defaults to `"Breadcrumb"`. */
  readonly ariaLabel?: string
}

export type PrimitiveBreadcrumbProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveBreadcrumbOwnProps, As>

/**
 * Headless WAI-ARIA Breadcrumb navigation landmark (`role="navigation"`, default label `"Breadcrumb"`).
 */
function PrimitiveBreadcrumbRoot<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveBreadcrumbProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "children",
  ])

  const semantics = bindHostSemantics(() => ({
    role: "navigation",
    label: (own.ariaLabel as string | undefined) ?? "Breadcrumb",
  }))

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    semantics,
    () => own.children,
  )
}

export type BreadcrumbCollapsedToken<T> =
  | { readonly kind: "item"; readonly item: T; readonly index: number; readonly current: boolean }
  | { readonly kind: "ellipsis"; readonly hidden: readonly T[] }

/**
 * Pure helper that collapses middle breadcrumb segments when `items.length > maxItems` and not yet expanded.
 * Always retains the first item and the trailing `maxItems - 1` items.
 */
export function collapseBreadcrumbItems<T>(
  items: readonly T[],
  maxItems: number | undefined,
  expanded: boolean,
): readonly BreadcrumbCollapsedToken<T>[] {
  const len = items.length
  if (len === 0) return []
  const limit = maxItems !== undefined ? Math.max(2, Math.floor(maxItems)) : undefined
  if (expanded || limit === undefined || len <= limit) {
    return items.map((item, index) => ({ kind: "item" as const, item, index, current: index === len - 1 }))
  }
  const tailCount = limit - 1
  const tailStart = len - tailCount
  const result: BreadcrumbCollapsedToken<T>[] = [
    { kind: "item", item: items[0], index: 0, current: false },
    { kind: "ellipsis", hidden: items.slice(1, tailStart) },
  ]
  for (let i = tailStart; i < len; i++) {
    result.push({ kind: "item", item: items[i], index: i, current: i === len - 1 })
  }
  return result
}

/** Interactive ancestor segment (`role="link"`) inside `<Primitive.Breadcrumb>`. */
export function PrimitiveBreadcrumbLink<As extends PrimitiveHostComponent = typeof Row>(
  props: PrimitiveLinkProps<As>,
): Child {
  return PrimitiveLink(props)
}

export interface PrimitiveBreadcrumbItemOwnProps {
  /** Accessible text for a non-interactive/disabled non-current breadcrumb segment. */
  readonly ariaLabel?: string
  readonly disabled?: boolean
}

export type PrimitiveBreadcrumbItemProps<As extends PrimitiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveBreadcrumbItemOwnProps, As>

/** Non-interactive or disabled non-current breadcrumb segment (`role="text"`, without `current="page"`). */
export function PrimitiveBreadcrumbItem<As extends PrimitiveHostComponent = typeof Row>(
  props: PrimitiveBreadcrumbItemProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "children",
  ])

  const asComp = own.as as PrimitiveHostComponent | undefined
  const isDisabled = () => Boolean(own.disabled)

  if (asComp === Text) {
    const labelText = () => (own.ariaLabel as string | undefined) ?? (rest.text as string | undefined) ?? ""
    return Text(
      mergeProps(rest, {
        accessibility: () => ({
          role: "text" as const,
          label: labelText(),
          disabled: isDisabled() || undefined,
        }),
      }) as any,
    )
  }

  const semantics = bindHostSemantics(() => ({
    role: "text",
    label: (own.ariaLabel as string | undefined) ?? "",
    disabled: isDisabled() || undefined,
  }))

  return renderPolymorphicHost(
    asComp,
    Row,
    rest,
    semantics,
    () => own.children,
  )
}

export interface PrimitiveBreadcrumbPageOwnProps {
  /** Accessible name of the active current page (defaults to `text` when `as={Text}`). */
  readonly ariaLabel?: string
  readonly disabled?: boolean
}

export type PrimitiveBreadcrumbPageProps<As extends PrimitiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveBreadcrumbPageOwnProps, As>

/**
 * Current active page segment inside `<Primitive.Breadcrumb>`.
 * Publishes `role="text"` + `current="page"` (`aria-current="page"`).
 */
export function PrimitiveBreadcrumbPage<As extends PrimitiveHostComponent = typeof Row>(
  props: PrimitiveBreadcrumbPageProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "children",
  ])

  const asComp = own.as as PrimitiveHostComponent | undefined
  const isDisabled = () => Boolean(own.disabled)

  if (asComp === Text) {
    const labelText = () => (own.ariaLabel as string | undefined) ?? (rest.text as string | undefined) ?? ""
    return Text(
      mergeProps(rest, {
        accessibility: () => ({
          role: "text" as const,
          label: labelText(),
          current: "page" as const,
          disabled: isDisabled() || undefined,
        }),
      }) as any,
    )
  }

  const semantics = bindHostSemantics(() => ({
    role: "text",
    label: (own.ariaLabel as string | undefined) ?? "",
    current: "page",
    disabled: isDisabled() || undefined,
  }))

  return renderPolymorphicHost(
    asComp,
    Row,
    rest,
    semantics,
    () => own.children,
  )
}

export type PrimitiveBreadcrumbSeparatorProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<Record<never, never>, As>

/** Decorative separator hidden from the accessibility tree (`accessibility={false}`). */
export function PrimitiveBreadcrumbSeparator<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveBreadcrumbSeparatorProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, ["as", "children"])
  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    undefined,
    () => own.children,
    undefined,
    { accessibility: false as const },
  )
}

export interface PrimitiveBreadcrumbEllipsisRenderState {
  readonly hovered: boolean
  readonly pressed: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly expanded: boolean
  readonly disabled: boolean
}

export interface PrimitiveBreadcrumbEllipsisOwnProps {
  /** Invoked to expand collapsed middle segments. */
  readonly onPress?: () => void
  /** Optional expanded state for assistive `expand`/`collapse` actions. */
  readonly expanded?: boolean
  readonly onExpand?: (expanded: boolean) => void
  readonly disabled?: boolean
  /** Accessible name. Defaults to `"Show hidden path segments"`. */
  readonly ariaLabel?: string
}

export type PrimitiveBreadcrumbEllipsisProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveBreadcrumbEllipsisOwnProps, As, PrimitiveBreadcrumbEllipsisRenderState>

/** Interactive or static collapsed-segments ellipsis inside `<Primitive.Breadcrumb>`. */
export function PrimitiveBreadcrumbEllipsis<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveBreadcrumbEllipsisProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "onPress", "expanded", "onExpand", "disabled", "ariaLabel", "children",
  ])

  const isDisabled = () => Boolean(own.disabled)
  const isInteractive = () => !isDisabled() && (own.onPress !== undefined || own.onExpand !== undefined)
  const activate = (): void => {
    if (!isInteractive()) return
    const onPress = own.onPress as (() => void) | undefined
    const onExpand = own.onExpand as ((v: boolean) => void) | undefined
    if (onPress) onPress()
    else if (onExpand) onExpand(!Boolean(own.expanded))
  }

  const press = usePressable({
    disabled: () => !isInteractive(),
    onPress: activate,
  })

  const semantics = bindHostSemantics(
    () => (isInteractive()
      ? {
          role: "button",
          label: (own.ariaLabel as string | undefined) ?? "Show hidden path segments",
          expanded: own.expanded as boolean | undefined,
          disabled: isDisabled(),
          onPress: activate,
          onExpand: own.onExpand as ((v: boolean) => void) | undefined,
        }
      : undefined),
    () => (isInteractive() ? "pointer" : "default"),
  )

  const renderState: PrimitiveBreadcrumbEllipsisRenderState = {
    get hovered() { return press.hovered() },
    get pressed() { return press.pressed() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
    get expanded() { return Boolean(own.expanded) },
    get disabled() { return isDisabled() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics],
    () => own.children,
    renderState,
    {
      get accessibility() {
        return isInteractive() ? undefined : (false as const)
      },
    },
  )
}

export const PrimitiveBreadcrumb = Object.assign(PrimitiveBreadcrumbRoot, {
  Link: PrimitiveBreadcrumbLink,
  Item: PrimitiveBreadcrumbItem,
  Page: PrimitiveBreadcrumbPage,
  Separator: PrimitiveBreadcrumbSeparator,
  Ellipsis: PrimitiveBreadcrumbEllipsis,
})
