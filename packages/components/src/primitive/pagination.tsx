/** @jsxImportSource @sunglint/ui */
import {
  Row, createContext, createSignal, splitProps, useContext,
  type Child, type KeyInputEvent,
} from "@sunglint/ui"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"

export type PaginationToken =
  | { readonly kind: "page"; readonly page: number }
  | { readonly kind: "ellipsis"; readonly key: "start" | "end" }

function clampPage(page: number, total: number): number {
  const safeTotal = Math.max(1, Math.floor(total))
  return Math.max(1, Math.min(safeTotal, Math.floor(page)))
}

function buildPaginationTokens(
  currentPage: number,
  totalPages: number,
  siblingCount: number,
  boundaryCount: number,
): readonly PaginationToken[] {
  const total = Math.max(1, Math.floor(totalPages))
  const siblings = Math.max(0, Math.floor(siblingCount))
  const boundaries = Math.max(0, Math.floor(boundaryCount))

  const startPages: number[] = []
  for (let i = 1; i <= Math.min(boundaries, total); i++) startPages.push(i)

  const endStart = Math.max(total - boundaries + 1, boundaries + 1)
  const endPages: number[] = []
  for (let i = endStart; i <= total; i++) endPages.push(i)

  const siblingsStart = Math.max(
    Math.min(currentPage - siblings, total - boundaries - siblings * 2 - 1),
    boundaries + 2,
  )
  const siblingsEnd = Math.min(
    Math.max(currentPage + siblings, boundaries + siblings * 2 + 2),
    endPages.length > 0 ? endPages[0] - 2 : total - 1,
  )

  const result: PaginationToken[] = []
  for (const p of startPages) result.push({ kind: "page", page: p })

  if (siblingsStart > boundaries + 2) {
    result.push({ kind: "ellipsis", key: "start" })
  } else if (boundaries + 1 < total - boundaries) {
    result.push({ kind: "page", page: boundaries + 1 })
  }

  for (let p = siblingsStart; p <= siblingsEnd; p++) {
    if (p >= 1 && p <= total) result.push({ kind: "page", page: p })
  }

  if (siblingsEnd < total - boundaries - 1) {
    result.push({ kind: "ellipsis", key: "end" })
  } else if (total - boundaries > boundaries) {
    result.push({ kind: "page", page: total - boundaries })
  }

  for (const p of endPages) result.push({ kind: "page", page: p })

  // Deduplicate pages in case small totals overlap boundary/sibling ranges
  const seen = new Set<number>()
  return result.filter(tok => {
    if (tok.kind === "ellipsis") return true
    if (seen.has(tok.page)) return false
    seen.add(tok.page)
    return true
  })
}

export interface UsePaginationOptions {
  readonly page?: () => number | undefined
  readonly isPageControlled?: () => boolean
  readonly defaultPage?: number
  readonly totalPages: () => number
  readonly onPageChange?: (page: number) => void
  readonly disabled?: () => boolean
  readonly siblingCount?: () => number
  readonly boundaryCount?: () => number
}

export interface HeadlessPaginationController {
  readonly page: () => number
  readonly totalPages: () => number
  readonly disabled: () => boolean
  readonly canPrev: () => boolean
  readonly canNext: () => boolean
  readonly items: () => readonly PaginationToken[]
  /** Contiguous 1-based page numbers centered around the current page (for tape/windowed pagination UIs). */
  readonly visibleWindow: (windowSize?: number) => readonly number[]
  /** Inline page-jump editor state. */
  readonly editing: () => boolean
  readonly draft: () => string
  readonly setDraft: (next: string) => void
  readonly beginEdit: () => void
  readonly commitEdit: () => void
  readonly cancelEdit: () => void
  readonly goTo: (page: number) => void
  readonly prev: (step?: number) => void
  readonly next: (step?: number) => void
  readonly first: () => void
  readonly last: () => void
  readonly handleKeyDown: (event: KeyInputEvent) => boolean | undefined
}

/**
 * Headless WAI-ARIA pagination controller with controlled/uncontrolled state, standard sibling/boundary
 * ellipsis token calculation, continuous-window helper, inline page-jump editing, and keyboard navigation.
 */
export function usePagination(options: UsePaginationOptions): HeadlessPaginationController {
  const [internalPage, setInternalPage] = createSignal(Math.max(1, Math.floor(options.defaultPage ?? 1)))
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal("")

  const totalPages = () => Math.max(1, Math.floor(options.totalPages()))
  const disabled = () => Boolean(options.disabled?.())
  const page = (): number => {
    const controlled = options.isPageControlled?.() ?? false
    const raw = controlled ? (options.page?.() ?? 1) : internalPage()
    return clampPage(raw, totalPages())
  }
  const canPrev = () => !disabled() && page() > 1
  const canNext = () => !disabled() && page() < totalPages()

  const goTo = (nextPage: number): void => {
    if (disabled()) return
    const clamped = clampPage(nextPage, totalPages())
    setEditing(false)
    if (clamped === page()) return
    if (!(options.isPageControlled?.() ?? false)) setInternalPage(clamped)
    options.onPageChange?.(clamped)
  }

  const prev = (step = 1): void => goTo(page() - Math.max(1, Math.floor(step)))
  const next = (step = 1): void => goTo(page() + Math.max(1, Math.floor(step)))
  const first = (): void => goTo(1)
  const last = (): void => goTo(totalPages())

  const beginEdit = (): void => {
    if (disabled()) return
    setDraft(String(page()))
    setEditing(true)
  }

  const cancelEdit = (): void => {
    setEditing(false)
  }

  const commitEdit = (): void => {
    if (!editing()) return
    const parsed = Number.parseInt(draft().trim(), 10)
    setEditing(false)
    if (Number.isFinite(parsed)) goTo(parsed)
  }

  const items = (): readonly PaginationToken[] =>
    buildPaginationTokens(
      page(),
      totalPages(),
      options.siblingCount?.() ?? 1,
      options.boundaryCount?.() ?? 1,
    )

  const visibleWindow = (windowSize = 5): readonly number[] => {
    const total = totalPages()
    const size = Math.max(1, Math.floor(windowSize))
    const half = Math.floor(size / 2)
    const cur = page()
    let start = Math.max(1, cur - half)
    const end = Math.min(total, start + size - 1)
    start = Math.max(1, end - size + 1)
    const pages: number[] = []
    for (let p = start; p <= end; p++) pages.push(p)
    return pages
  }

  const handleKeyDown = (event: KeyInputEvent): boolean | undefined => {
    if (disabled()) return undefined
    if (event.key === "ArrowLeft") {
      event.preventDefault()
      if (canPrev()) prev(1)
      return true
    }
    if (event.key === "ArrowRight") {
      event.preventDefault()
      if (canNext()) next(1)
      return true
    }
    if (event.key === "Home") {
      event.preventDefault()
      first()
      return true
    }
    if (event.key === "End") {
      event.preventDefault()
      last()
      return true
    }
    return undefined
  }

  return {
    page,
    totalPages,
    disabled,
    canPrev,
    canNext,
    items,
    visibleWindow,
    editing,
    draft,
    setDraft,
    beginEdit,
    commitEdit,
    cancelEdit,
    goTo,
    prev,
    next,
    first,
    last,
    handleKeyDown,
  }
}

const PrimitivePaginationContext = createContext<HeadlessPaginationController | null>(null)

export interface PrimitivePaginationRenderState {
  readonly page: number
  readonly totalPages: number
  readonly disabled: boolean
  readonly canPrev: boolean
  readonly canNext: boolean
  readonly items: readonly PaginationToken[]
  readonly goTo: (page: number) => void
  readonly prev: (step?: number) => void
  readonly next: (step?: number) => void
  readonly first: () => void
  readonly last: () => void
}

export interface PrimitivePaginationOwnProps {
  /** Optional external controller created via `usePagination()`. */
  readonly controller?: HeadlessPaginationController
  /** Controlled 1-based current page. Omit for uncontrolled mode with `defaultPage`. */
  readonly page?: number
  /** Initial 1-based page when uncontrolled. Defaults to `1`. */
  readonly defaultPage?: number
  /** Total number of pages (`>= 1`). Optional when `controller` is provided. */
  readonly totalPages?: number
  /** Invoked when navigation moves to another page. */
  readonly onPageChange?: (page: number) => void
  /** Number of sibling pages on each side of the current page. Defaults to `1`. */
  readonly siblingCount?: number
  /** Number of boundary pages shown at start/end. Defaults to `1`. */
  readonly boundaryCount?: number
  readonly disabled?: boolean
  /** Accessible landmark name (`role="navigation"`). Defaults to `"Pagination"`. */
  readonly ariaLabel?: string
}

export type PrimitivePaginationProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitivePaginationOwnProps, As, PrimitivePaginationRenderState>

/**
 * Headless WAI-ARIA Pagination landmark (`role="navigation"`, default label `"Pagination"`).
 */
function PrimitivePaginationRoot<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitivePaginationProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "controller", "page", "defaultPage", "totalPages", "onPageChange",
    "siblingCount", "boundaryCount", "disabled", "ariaLabel", "children",
  ])

  const ctrl = (own.controller as HeadlessPaginationController | undefined) ?? usePagination({
    page: () => own.page as number | undefined,
    isPageControlled: () => own.page !== undefined,
    defaultPage: own.defaultPage as number | undefined,
    totalPages: () => (own.totalPages as number | undefined) ?? 1,
    onPageChange: p => (own.onPageChange as ((n: number) => void) | undefined)?.(p),
    disabled: () => Boolean(own.disabled),
    siblingCount: () => (own.siblingCount as number | undefined) ?? 1,
    boundaryCount: () => (own.boundaryCount as number | undefined) ?? 1,
  })

  const semantics = bindHostSemantics(() => ({
    role: "navigation",
    label: (own.ariaLabel as string | undefined) ?? "Pagination",
  }))

  const renderState: PrimitivePaginationRenderState = {
    get page() { return ctrl.page() },
    get totalPages() { return ctrl.totalPages() },
    get disabled() { return ctrl.disabled() },
    get canPrev() { return ctrl.canPrev() },
    get canNext() { return ctrl.canNext() },
    get items() { return ctrl.items() },
    goTo: ctrl.goTo,
    prev: ctrl.prev,
    next: ctrl.next,
    first: ctrl.first,
    last: ctrl.last,
  }

  return (
    <PrimitivePaginationContext.Provider value={ctrl}>
      {renderPolymorphicHost(
        own.as as InteractiveHostComponent | undefined,
        Row,
        rest,
        semantics,
        () => own.children,
        renderState,
      )}
    </PrimitivePaginationContext.Provider>
  )
}

export interface PrimitivePaginationStepRenderState {
  readonly disabled: boolean
  readonly hovered: boolean
  readonly pressed: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitivePaginationStepOwnProps {
  /** Step size per press (`1` by default) or `"edge"` to jump to first/last page. */
  readonly step?: number | "edge"
  readonly disabled?: boolean
  readonly ariaLabel?: string
}

export type PrimitivePaginationStepProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitivePaginationStepOwnProps, As, PrimitivePaginationStepRenderState>

function createStepButton(direction: "prev" | "next") {
  return function PrimitivePaginationStep<As extends InteractiveHostComponent = typeof Row>(
    props: PrimitivePaginationStepProps<As>,
  ): Child {
    const ctx = useContext(PrimitivePaginationContext)
    if (!ctx) {
      throw new Error(
        `<Primitive.Pagination.${direction === "prev" ? "Prev" : "Next"}> must be rendered inside <Primitive.Pagination>.`,
      )
    }

    const [own, rest] = splitProps(props as Record<string, unknown>, [
      "as", "step", "disabled", "ariaLabel", "children",
    ])

    const isEdge = () => own.step === "edge"
    const delta = () => (typeof own.step === "number" ? own.step : 1)
    const canMove = () => (direction === "prev" ? ctx.canPrev() : ctx.canNext())
    const isDisabled = () => Boolean(own.disabled) || !canMove()

    const activate = (): void => {
      if (isDisabled()) return
      if (direction === "prev") {
        if (isEdge()) ctx.first()
        else ctx.prev(delta())
      } else {
        if (isEdge()) ctx.last()
        else ctx.next(delta())
      }
    }

    const press = usePressable({
      disabled: isDisabled,
      onPress: activate,
      onKeyDown: ev => ctx.handleKeyDown(ev),
    })

    const defaultLabel = () =>
      direction === "prev"
        ? (isEdge() ? "First page" : "Previous page")
        : (isEdge() ? "Last page" : "Next page")

    const semantics = bindHostSemantics(
      () => ({
        role: "button",
        label: (own.ariaLabel as string | undefined) ?? defaultLabel(),
        disabled: isDisabled(),
        onPress: activate,
      }),
      () => (isDisabled() ? "default" : "pointer"),
    )

    const renderState: PrimitivePaginationStepRenderState = {
      get disabled() { return isDisabled() },
      get hovered() { return press.hovered() },
      get pressed() { return press.pressed() },
      get focused() { return press.focused() },
      get focusVisible() { return press.focusVisible() },
    }

    return renderPolymorphicHost(
      own.as as InteractiveHostComponent | undefined,
      Row,
      rest,
      [press, semantics],
      () => own.children,
      renderState,
    )
  }
}

/** Previous/First page button inside `<Primitive.Pagination>`. */
export const PrimitivePaginationPrev = createStepButton("prev")
/** Next/Last page button inside `<Primitive.Pagination>`. */
export const PrimitivePaginationNext = createStepButton("next")

export interface PrimitivePaginationItemRenderState {
  readonly page: number
  readonly current: boolean
  readonly disabled: boolean
  readonly hovered: boolean
  readonly pressed: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitivePaginationItemOwnProps {
  /** 1-based page number represented by this control. */
  readonly page: number
  readonly disabled?: boolean
  readonly ariaLabel?: string
  /** Optional hook invoked when pressing the already-current page (e.g. to open inline page jump). */
  readonly onActiveClick?: () => void
}

export type PrimitivePaginationItemProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitivePaginationItemOwnProps, As, PrimitivePaginationItemRenderState>

/**
 * Page button inside `<Primitive.Pagination>`.
 * Publishes `role="button"` + `current="page"` (`aria-current="page"`) on the active page.
 */
export function PrimitivePaginationItem<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitivePaginationItemProps<As>,
): Child {
  const ctx = useContext(PrimitivePaginationContext)
  if (!ctx) throw new Error("<Primitive.Pagination.Item> must be rendered inside <Primitive.Pagination>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "page", "disabled", "ariaLabel", "onActiveClick", "children",
  ])

  const pageNum = () => own.page as number
  const isCurrent = () => ctx.page() === pageNum()
  const isDisabled = () => Boolean(own.disabled || ctx.disabled())

  const activate = (): void => {
    if (isDisabled()) return
    if (isCurrent()) {
      ;(own.onActiveClick as (() => void) | undefined)?.()
      return
    }
    ctx.goTo(pageNum())
  }

  const press = usePressable({
    disabled: isDisabled,
    onPress: activate,
    onKeyDown: ev => ctx.handleKeyDown(ev),
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? `Page ${pageNum()}`,
      current: isCurrent() ? "page" : undefined,
      disabled: isDisabled(),
      onPress: activate,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitivePaginationItemRenderState = {
    get page() { return pageNum() },
    get current() { return isCurrent() },
    get disabled() { return isDisabled() },
    get hovered() { return press.hovered() },
    get pressed() { return press.pressed() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics],
    () => own.children,
    renderState,
  )
}

export type PrimitivePaginationEllipsisProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<Record<never, never>, As>

/** Decorative ellipsis hidden from the accessibility tree (`accessibility={false}`). */
export function PrimitivePaginationEllipsis<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitivePaginationEllipsisProps<As>,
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

export const PrimitivePagination = Object.assign(PrimitivePaginationRoot, {
  Prev: PrimitivePaginationPrev,
  Next: PrimitivePaginationNext,
  Item: PrimitivePaginationItem,
  Ellipsis: PrimitivePaginationEllipsis,
})
