/** @jsxImportSource @sunglint/ui */
import {
  Col, Row,
  createContext, createFocusHandle, createSignal, interact, onCleanup, splitProps, untracked, useContext,
  type Child, type FocusHandle, type KeyInputEvent,
} from "@sunglint/ui"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type ContainerHostComponent,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"

export type PrimitiveTableSortDirection = "asc" | "desc"

export interface PrimitiveTableSort {
  readonly columnId: string
  readonly direction: PrimitiveTableSortDirection
}

export type PrimitiveTableSelectionMode = "none" | "single" | "multiple"

export interface TableSelectModifiers {
  readonly shiftKey?: boolean
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
}

export interface TableRowRegistration {
  readonly id: () => string
  readonly disabled: () => boolean
  readonly focusRef: FocusHandle
}

export interface UseTableOptions {
  readonly sort?: () => PrimitiveTableSort | null | undefined
  readonly isSortControlled?: () => boolean
  readonly defaultSort?: PrimitiveTableSort | null
  readonly onSortChange?: (sort: PrimitiveTableSort | null) => void
  readonly selectionMode?: () => PrimitiveTableSelectionMode
  readonly selectedIds?: () => readonly string[] | undefined
  readonly isSelectedControlled?: () => boolean
  readonly defaultSelectedIds?: readonly string[]
  readonly onSelectedChange?: (ids: readonly string[]) => void
  /** Optional flat ordered list of selectable row IDs (for virtualized tables). */
  readonly rowIds?: () => readonly string[]
  readonly onRowActivate?: (id: string) => void
  readonly disabled?: () => boolean
}

export interface TableController {
  readonly sort: () => PrimitiveTableSort | null
  readonly toggleSort: (columnId: string) => void
  readonly selectionMode: () => PrimitiveTableSelectionMode
  readonly selectedIds: () => readonly string[]
  readonly isRowSelected: (id: string) => boolean
  readonly allSelected: () => boolean
  readonly someSelected: () => boolean
  readonly disabled: () => boolean
  readonly selectRow: (id: string, modifiers?: TableSelectModifiers) => void
  readonly toggleAllRows: (ids?: readonly string[]) => void
  readonly clearSelection: () => void
  readonly activeRowId: () => string | undefined
  readonly tabIndexForRow: (id: string) => 0 | -1
  readonly focusRow: (id: string) => boolean
  readonly registerRow: (reg: TableRowRegistration) => () => void
  readonly handleRowKeyDown: (id: string, event: KeyInputEvent) => boolean
  readonly onRowFocus: (id: string) => void
}

/**
 * Headless table controller coordinating sorting, single/multiple/range row selection,
 * and keyboard navigation across rows (including virtualized row ID lists).
 */
export function useTable(options: UseTableOptions = {}): TableController {
  const [internalSort, setInternalSort] = createSignal<PrimitiveTableSort | null>(options.defaultSort ?? null)
  const [internalSelected, setInternalSelected] = createSignal<readonly string[]>(options.defaultSelectedIds ?? [])
  const [storedActiveRowId, setStoredActiveRowId] = createSignal<string | undefined>(undefined)
  const [regVersion, setRegVersion] = createSignal(0)

  const rows: TableRowRegistration[] = []
  let selectionAnchorId: string | undefined

  const isDisabled = () => Boolean(options.disabled?.())
  const selectionMode = (): PrimitiveTableSelectionMode => options.selectionMode?.() ?? "none"

  const sort = (): PrimitiveTableSort | null => {
    const controlled = options.isSortControlled?.() ?? false
    return controlled ? (options.sort?.() ?? null) : internalSort()
  }

  const toggleSort = (columnId: string): void => {
    if (isDisabled()) return
    const cur = sort()
    let next: PrimitiveTableSort | null
    if (!cur || cur.columnId !== columnId) {
      next = { columnId, direction: "asc" }
    } else if (cur.direction === "asc") {
      next = { columnId, direction: "desc" }
    } else {
      next = null
    }
    if (!(options.isSortControlled?.() ?? false)) setInternalSort(next)
    options.onSortChange?.(next)
  }

  const selectedIds = (): readonly string[] => {
    const controlled = options.isSelectedControlled?.() ?? false
    return controlled ? (options.selectedIds?.() ?? []) : internalSelected()
  }

  const isRowSelected = (id: string): boolean => selectedIds().includes(id)

  const orderedRowIds = (): readonly string[] => {
    if (options.rowIds) return options.rowIds()
    regVersion()
    return rows.filter(r => !r.disabled()).map(r => r.id())
  }

  const commitSelected = (next: readonly string[]): void => {
    if (!(options.isSelectedControlled?.() ?? false)) setInternalSelected(next)
    options.onSelectedChange?.(next)
  }

  const selectRow = (id: string, modifiers?: TableSelectModifiers): void => {
    if (isDisabled()) return
    const mode = selectionMode()
    if (mode === "none") return
    const cur = selectedIds()
    if (mode === "single") {
      selectionAnchorId = id
      const next = cur.length === 1 && cur[0] === id ? [] : [id]
      commitSelected(next)
      return
    }
    if (modifiers?.shiftKey && selectionAnchorId !== undefined) {
      const list = orderedRowIds()
      const start = list.indexOf(selectionAnchorId)
      const end = list.indexOf(id)
      if (start >= 0 && end >= 0) {
        const [lo, hi] = start <= end ? [start, end] : [end, start]
        const range = list.slice(lo, hi + 1)
        if (modifiers.ctrlKey || modifiers.metaKey) {
          const merged = new Set(cur)
          for (const rid of range) merged.add(rid)
          commitSelected([...merged])
        } else {
          commitSelected(range)
        }
        return
      }
    }
    selectionAnchorId = id
    const next = cur.includes(id) ? cur.filter(v => v !== id) : [...cur, id]
    commitSelected(next)
  }

  const toggleAllRows = (explicitIds?: readonly string[]): void => {
    if (isDisabled() || selectionMode() !== "multiple") return
    const list = explicitIds ?? orderedRowIds()
    if (list.length === 0) return
    const cur = new Set(selectedIds())
    const allIn = list.every(id => cur.has(id))
    commitSelected(allIn ? [] : [...list])
  }

  const clearSelection = (): void => {
    if (selectedIds().length > 0) commitSelected([])
  }

  const allSelected = (): boolean => {
    const list = orderedRowIds()
    if (list.length === 0) return false
    const cur = new Set(selectedIds())
    return list.every(id => cur.has(id))
  }

  const someSelected = (): boolean => {
    const list = orderedRowIds()
    if (list.length === 0) return false
    const cur = new Set(selectedIds())
    let count = 0
    for (const id of list) if (cur.has(id)) count++
    return count > 0 && count < list.length
  }

  const resolveActiveRowId = (): string | undefined => {
    const list = orderedRowIds()
    const stored = storedActiveRowId()
    if (stored !== undefined && list.includes(stored)) return stored
    return list[0]
  }

  const focusRow = (id: string): boolean => {
    const list = orderedRowIds()
    if (!list.includes(id)) return false
    setStoredActiveRowId(id)
    const entry = rows.find(r => untracked(r.id) === id)
    if (entry && !untracked(entry.disabled)) return entry.focusRef.focus()
    return true
  }

  const tabIndexForRow = (id: string): 0 | -1 =>
    resolveActiveRowId() === id ? 0 : -1

  const registerRow = (reg: TableRowRegistration): (() => void) => {
    rows.push(reg)
    setRegVersion(v => v + 1)
    return () => {
      const idx = rows.indexOf(reg)
      if (idx >= 0) rows.splice(idx, 1)
      setRegVersion(v => v + 1)
    }
  }

  const handleRowKeyDown = (id: string, event: KeyInputEvent): boolean => {
    if (isDisabled() || event.altKey) return false
    const list = orderedRowIds()
    const index = list.indexOf(id)
    if (index === -1) return false

    if (event.key === "ArrowDown") {
      event.preventDefault()
      const next = list[index + 1]
      if (next) focusRow(next)
      return true
    }
    if (event.key === "ArrowUp") {
      event.preventDefault()
      const prev = list[index - 1]
      if (prev) focusRow(prev)
      return true
    }
    if (event.key === "Home") {
      event.preventDefault()
      if (list[0]) focusRow(list[0])
      return true
    }
    if (event.key === "End") {
      event.preventDefault()
      const last = list[list.length - 1]
      if (last) focusRow(last)
      return true
    }
    if (event.key === " " && selectionMode() !== "none") {
      event.preventDefault()
      selectRow(id, { shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey })
      return true
    }
    if (event.key === "Enter") {
      event.preventDefault()
      if (selectionMode() !== "none") selectRow(id)
      options.onRowActivate?.(id)
      return true
    }
    return false
  }

  return {
    sort,
    toggleSort,
    selectionMode,
    selectedIds,
    isRowSelected,
    allSelected,
    someSelected,
    disabled: isDisabled,
    selectRow,
    toggleAllRows,
    clearSelection,
    activeRowId: resolveActiveRowId,
    tabIndexForRow,
    focusRow,
    registerRow,
    handleRowKeyDown,
    onRowFocus: (id) => setStoredActiveRowId(id),
  }
}

const PrimitiveTableContext = createContext<TableController | undefined>(undefined)

export interface PrimitiveTableOwnProps {
  readonly controller?: TableController
  readonly sort?: PrimitiveTableSort | null
  readonly defaultSort?: PrimitiveTableSort | null
  readonly onSortChange?: (sort: PrimitiveTableSort | null) => void
  readonly selectionMode?: PrimitiveTableSelectionMode
  readonly selectedIds?: readonly string[]
  readonly defaultSelectedIds?: readonly string[]
  readonly onSelectedChange?: (ids: readonly string[]) => void
  readonly rowIds?: readonly string[]
  readonly onRowActivate?: (id: string) => void
  readonly disabled?: boolean
  readonly ariaLabel?: string
}

export type PrimitiveTableProps<As extends ContainerHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveTableOwnProps, As, { readonly controller: TableController }>

function PrimitiveTableRoot<As extends ContainerHostComponent = typeof Col>(
  props: PrimitiveTableProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "controller", "sort", "defaultSort", "onSortChange",
    "selectionMode", "selectedIds", "defaultSelectedIds", "onSelectedChange",
    "rowIds", "onRowActivate", "disabled", "ariaLabel", "children",
  ])

  const ctrl = (own.controller as TableController | undefined) ?? useTable({
    sort: () => own.sort as PrimitiveTableSort | null | undefined,
    isSortControlled: () => "sort" in (props as Record<string, unknown>),
    defaultSort: (own.defaultSort as PrimitiveTableSort | null | undefined) ?? null,
    onSortChange: next => (own.onSortChange as ((s: PrimitiveTableSort | null) => void) | undefined)?.(next),
    selectionMode: () => (own.selectionMode as PrimitiveTableSelectionMode | undefined) ?? "none",
    selectedIds: () => own.selectedIds as readonly string[] | undefined,
    isSelectedControlled: () => "selectedIds" in (props as Record<string, unknown>),
    defaultSelectedIds: own.defaultSelectedIds as readonly string[] | undefined,
    onSelectedChange: next => (own.onSelectedChange as ((ids: readonly string[]) => void) | undefined)?.(next),
    rowIds: own.rowIds !== undefined ? () => (own.rowIds as readonly string[]) : undefined,
    onRowActivate: id => (own.onRowActivate as ((id: string) => void) | undefined)?.(id),
    disabled: () => Boolean(own.disabled),
  })

  const renderState = { controller: ctrl }

  return (
    <PrimitiveTableContext.Provider value={ctrl}>
      {renderPolymorphicHost(
        own.as as ContainerHostComponent | undefined,
        Col,
        rest,
        undefined,
        () => own.children,
        renderState,
      )}
    </PrimitiveTableContext.Provider>
  )
}

export interface PrimitiveTableBodyOwnProps {
  readonly ariaLabel?: string
}

export type PrimitiveTableBodyProps<As extends ContainerHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveTableBodyOwnProps, As>

/** Table body section; exposes `role="listbox"` when row selection is active so selectable rows own `parentId`. */
export function PrimitiveTableBody<As extends ContainerHostComponent = typeof Col>(
  props: PrimitiveTableBodyProps<As>,
): Child {
  const ctx = useContext(PrimitiveTableContext)
  const [own, rest] = splitProps(props as Record<string, unknown>, ["as", "ariaLabel", "children"])

  const semantics = bindHostSemantics(() => {
    if (!ctx || ctx.selectionMode() === "none") return undefined
    return {
      role: "listbox",
      label: (own.ariaLabel as string | undefined) ?? "Table rows",
      disabled: ctx.disabled(),
    }
  })

  return renderPolymorphicHost(
    own.as as ContainerHostComponent | undefined,
    Col,
    rest,
    semantics,
    () => own.children,
  )
}

export interface PrimitiveTableHeadRenderState {
  readonly sorted: PrimitiveTableSortDirection | false
  readonly sortable: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveTableHeadOwnProps {
  readonly columnId?: string
  readonly sortable?: boolean
  readonly ariaLabel?: string
  readonly onSort?: () => void
}

export type PrimitiveTableHeadProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveTableHeadOwnProps, As, PrimitiveTableHeadRenderState>

/** Column header cell; when `sortable`, publishes `role="button"` with sort direction state and Enter/Space toggle. */
export function PrimitiveTableHead<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveTableHeadProps<As>,
): Child {
  const ctx = useContext(PrimitiveTableContext)
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "columnId", "sortable", "ariaLabel", "onSort", "children",
  ])

  const isSortable = () => Boolean(own.sortable)
  const sorted = (): PrimitiveTableSortDirection | false => {
    const colId = own.columnId as string | undefined
    if (!ctx || !colId) return false
    const s = ctx.sort()
    return s && s.columnId === colId ? s.direction : false
  }
  const isDisabled = () => !isSortable() || Boolean(ctx?.disabled())

  const activate = (): void => {
    if (isDisabled()) return
    const onSort = own.onSort as (() => void) | undefined
    if (onSort) onSort()
    else if (ctx && own.columnId !== undefined) ctx.toggleSort(String(own.columnId))
  }

  const press = usePressable({
    disabled: isDisabled,
    onPress: activate,
  })

  const semantics = bindHostSemantics(
    () => {
      if (!isSortable()) return undefined
      const base = (own.ariaLabel as string | undefined) ?? String(own.columnId ?? "Column")
      const dir = sorted()
      const label = dir === "asc" ? `${base}, sorted ascending` : dir === "desc" ? `${base}, sorted descending` : base
      return {
        role: "button",
        label,
        disabled: Boolean(ctx?.disabled()),
        onPress: activate,
      }
    },
    () => (isSortable() && !ctx?.disabled() ? "pointer" : "default"),
  )

  const renderState: PrimitiveTableHeadRenderState = {
    get sorted() { return sorted() },
    get sortable() { return isSortable() },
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

export interface PrimitiveTableRowRenderState {
  readonly selected: boolean
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveTableRowOwnProps {
  readonly rowId?: string
  readonly selected?: boolean
  readonly disabled?: boolean
  readonly ariaLabel?: string
  readonly onPress?: () => void
}

export type PrimitiveTableRowProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveTableRowOwnProps, As, PrimitiveTableRowRenderState>

/** Table row; when selectable or pressable, publishes `role="option"` (or `button`) + roving keyboard navigation. */
export function PrimitiveTableRow<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveTableRowProps<As>,
): Child {
  const ctx = useContext(PrimitiveTableContext)
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "rowId", "selected", "disabled", "ariaLabel", "onPress", "children",
  ])

  const rowId = () => (own.rowId !== undefined ? String(own.rowId) : undefined)
  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? createFocusHandle()
  const isDisabled = () => Boolean(own.disabled || ctx?.disabled())
  const isSelectable = () => Boolean(ctx && ctx.selectionMode() !== "none" && rowId() !== undefined)
  const isInteractive = () => isSelectable() || own.onPress !== undefined
  const isSelected = () => {
    if (own.selected !== undefined) return Boolean(own.selected)
    const id = rowId()
    return id !== undefined && Boolean(ctx?.isRowSelected(id))
  }

  if (ctx && own.rowId !== undefined) {
    onCleanup(
      ctx.registerRow({
        id: () => String(own.rowId),
        disabled: isDisabled,
        focusRef: focusHandle,
      }),
    )
  }

  const activate = (): void => {
    if (isDisabled()) return
    const id = rowId()
    if (isSelectable() && id !== undefined) ctx!.selectRow(id)
    ;(own.onPress as (() => void) | undefined)?.()
  }

  const press = usePressable({
    disabled: () => !isInteractive() || isDisabled(),
    onPress: activate,
    onKeyDown: (ev) => {
      const id = rowId()
      if (ctx && id !== undefined && ctx.handleRowKeyDown(id, ev)) return true
      return undefined
    },
  })

  const focusTracker = interact((target) =>
    target.on("focus", () => {
      const id = rowId()
      if (ctx && id !== undefined && !isDisabled()) ctx.onRowFocus(id)
    }),
  )

  const semantics = bindHostSemantics(
    () => {
      if (!isInteractive()) return undefined
      const id = rowId()
      return {
        role: isSelectable() ? "option" : "button",
        label: (own.ariaLabel as string | undefined) ?? id ?? "Row",
        selected: isSelectable() ? isSelected() : undefined,
        disabled: isDisabled(),
        onPress: activate,
      }
    },
    () => (isInteractive() && !isDisabled() ? "pointer" : "default"),
  )

  const renderState: PrimitiveTableRowRenderState = {
    get selected() { return isSelected() },
    get disabled() { return isDisabled() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, focusTracker, semantics],
    () => own.children,
    renderState,
    {
      get tabIndex() {
        const id = rowId()
        if (!isInteractive()) return undefined
        if (ctx && id !== undefined) return ctx.tabIndexForRow(id)
        return isDisabled() ? -1 : 0
      },
      focusRef: focusHandle,
    },
  )
}

export const PrimitiveTable = Object.assign(PrimitiveTableRoot, {
  Body: PrimitiveTableBody,
  Head: PrimitiveTableHead,
  Row: PrimitiveTableRow,
})
