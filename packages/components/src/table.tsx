/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, Layout, Rect, Resizer, Row, ScrollView, Show, Text, createContext,
  createLayoutWindow, createMemo, createScrollController, createSignal,
  defineLayoutProtocol, resolveViewportWindow, useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps, type Key,
  type LayoutMeasurement, type ScrollController, type StyleVars, type ViewId,
  type FocusConnection, type KeyInputEvent, type Point,
} from "@sunglint/ui"
import { cva, resolveClassProps } from "@sunglint/tailwind"
import { Checkbox } from "./checkbox"
import { usePressable } from "./interact-hooks"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { useTable } from "./primitive/table"
import { HorizontalScrollbar, VerticalScrollbar } from "./scrollbar"

export type TableSize = "sm" | "md"
export type TableAlign = "left" | "center" | "right"
export type TableSortDirection = "asc" | "desc"
export type TableSelectionMode = "none" | "single" | "multiple"

/** Reusable `<Table>` outer container variants compiled at build time via `cva`. */
export const tableVariants = cva("", {
  variants: {
    bordered: {
      true: "surface-card rounded-lg",
      false: "bg-surface",
    },
  },
  defaultVariants: {
    bordered: true,
  },
})

/** Reusable `<Table>` sticky header & `<TableHeader>` container variants compiled via `cva`. */
export const tableHeaderVariants = cva("bg-s2/55 dark:bg-s0 border-b border-border")

/** Reusable header cell (`<TableHead>` / data column header) container variants compiled via `cva`. */
export const tableHeaderCellVariants = cva(
  "px-3 items-center gap-1.5 transition-colors duration-100",
  {
    variants: {
      sortable: {
        true: "cursor-pointer hover:bg-state-hover active:bg-state-active focus-visible:ring-2 focus-visible:ring-focus-ring",
        false: "",
      },
    },
    defaultVariants: {
      sortable: false,
    },
  },
)

/** Reusable header cell label typography variants (isolated text channel) compiled via `cva`. */
export const tableHeaderCellLabelVariants = cva("text-xs font-medium leading-tight", {
  variants: {
    sorted: {
      true: "text-text",
      false: "text-muted-text",
    },
  },
  defaultVariants: {
    sorted: false,
  },
})

/** Reusable body row (`<TableRow>` / virtualized row) variants compiled via `cva`. */
export const tableRowVariants = cva("border-b border-border/60 transition-colors duration-100", {
  variants: {
    interactive: {
      true: "cursor-pointer",
      false: "",
    },
    tone: {
      default: "hover:bg-state-hover",
      striped: "bg-s2/30 dark:bg-s0/40 hover:bg-state-hover",
      selected: "bg-selection/35 dark:bg-selection/50 hover:bg-selection/50",
    },
    /** Keyboard cursor, shown while the table body holds focus. */
    active: { true: "", false: "" },
  },
  compoundVariants: [
    { active: true, tone: "default", class: "bg-state-active hover:bg-state-active" },
    { active: true, tone: "striped", class: "bg-state-active hover:bg-state-active" },
    { active: true, tone: "selected", class: "bg-selection/65 dark:bg-selection/70" },
  ],
  defaultVariants: {
    interactive: false,
    tone: "default",
    active: false,
  },
})

/** Reusable body cell (`<TableCell>` / data cell) container variants compiled via `cva`. */
export const tableCellVariants = cva("px-3 items-center")

/** Reusable body cell label typography variants (isolated text channel) compiled via `cva`. */
export const tableCellLabelVariants = cva("leading-tight text-text", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
    },
  },
  defaultVariants: {
    size: "md",
  },
})

/** Reusable `<TableFooter>` container variants compiled via `cva`. */
export const tableFooterVariants = cva("bg-s2/40 dark:bg-s0/60 border-t border-border")

/** Reusable `<TableCaption>` container variants compiled via `cva`. */
export const tableCaptionVariants = cva("py-2 px-3 items-center justify-center")

/** Reusable `<TableCaption>` label typography variants (isolated text channel) compiled via `cva`. */
export const tableCaptionLabelVariants = cva("text-xs text-muted-text")

/** Reusable `<Table>` empty state container variants compiled via `cva`. */
export const tableEmptyVariants = cva("items-center justify-center")

export interface TableSort {
  readonly key: string
  readonly direction: TableSortDirection
}

export interface TableColumn<T> {
  /** Unique column key (also matched against `TableSort.key` and fallback property access). */
  readonly key: string
  /** Header cell text. */
  readonly header: string
  /** Fixed starting width in CSS pixels. Omit to let the column flex to fill available space. */
  readonly width?: number
  /** Minimum column width in CSS pixels. Defaults to `80`. */
  readonly minWidth?: number
  /** Maximum column width in CSS pixels when flexing or resizing. */
  readonly maxWidth?: number
  /** Flexible share of spare horizontal space when `width` is omitted. Defaults to `1`. */
  readonly grow?: number
  /** Horizontal cell alignment. Defaults to `"left"`. */
  readonly align?: TableAlign
  /** Enable click-to-sort on this column header. */
  readonly sortable?: boolean
  /** Override table-level `resizable` for this column. */
  readonly resizable?: boolean
  /** Value accessor used for default text rendering and sorting. */
  readonly accessor?: (row: T) => string | number
  /** Custom sort comparator (defaults to numeric/locale string comparison on `accessor`). */
  readonly sortBy?: (a: T, b: T) => number
  /** Custom cell renderer. */
  readonly render?: (row: T, index: number) => Child
}

export interface TableProps<T = Record<string, unknown>> {
  id?: ViewId
  /** Column definitions for virtualized data-grid mode. Omit when composing declarative `<TableHeader>` / `<TableBody>` children. */
  columns?: readonly TableColumn<T>[]
  /** Row data items for virtualized data-grid mode. */
  data?: readonly T[]
  /** Stable key extractor for rows (used for selection, virtualization reuse, and `scrollTo(key)`). */
  rowKey?: (row: T, index: number) => Key
  /** Compact (`sm`: 32px header / 34px row) or default (`md`: 36px header / 40px row). Defaults to `"md"`. */
  size?: TableSize
  /** Fixed table height in CSS pixels (enables vertical virtualization and scrolling). */
  height?: number
  /** Grow naturally up to this height in CSS pixels before scrolling. */
  maxHeight?: number
  /** Alternate subtle row tinting. Defaults to `false`. */
  striped?: boolean
  /** Outer rounded card frame and hairline border. Defaults to `true`. */
  bordered?: boolean
  /** Enable interactive drag-to-resize dividers on column headers. Defaults to `false`. */
  resizable?: boolean
  /** Controlled sort state (`null` for unsorted). Omit for uncontrolled sorting. */
  sort?: TableSort | null
  /** Initial sort state when uncontrolled. */
  defaultSort?: TableSort | null
  /** Invoked when the user clicks a sortable column header. */
  onSortChange?: (sort: TableSort | null) => void
  /** Row selection mode (`"none"`, `"single"`, or `"multiple"`). Defaults to `"none"`. */
  selectionMode?: TableSelectionMode
  /** Controlled selected row keys. */
  selectedKeys?: readonly Key[]
  /** Invoked when row selection changes. */
  onSelectionChange?: (keys: readonly Key[]) => void
  /** Accessible name of the body's row list, the single keyboard stop. Defaults to `"Table rows"`. */
  ariaLabel?: string
  /** Invoked on row click, `Enter`, assistive press, and (outside multiple selection) `Space`. */
  onRowClick?: (row: T, index: number) => void
  /** Optional external scroll controller for programmatic scrolling (`scrollTo`, `scrollToTop`, etc.). */
  controller?: ScrollController
  /** Message displayed when `data` is empty. Defaults to `"No results."`. */
  emptyText?: string
  /** Custom empty state element. */
  empty?: Child
  /** Compile-time Tailwind classes overriding the outer table container. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
  /** Declarative table sections (`TableHeader`, `TableBody`, `TableFooter`, `TableCaption`) when `columns`/`data` are omitted. */
  children?: Child
}

export interface TableSectionProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface TableRowProps {
  id?: ViewId
  selected?: boolean
  striped?: boolean
  interactive?: boolean
  size?: TableSize
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  /** Invoked on click, `Enter`, `Space`, or assistive press. */
  onClick?: () => void
  /** Accessible name of an actionable row. */
  ariaLabel?: string
  children: Child
}

export interface TableHeadProps {
  id?: ViewId
  align?: TableAlign
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  sortable?: boolean
  sorted?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  /** Invoked on click, `Enter`, `Space`, or assistive press. */
  onClick?: () => void
  /** Accessible name when `children` is not a string. */
  ariaLabel?: string
  children?: string | number | Child
}

export interface TableCellProps {
  id?: ViewId
  align?: TableAlign
  width?: ContainerProps["width"]
  grow?: ContainerProps["grow"]
  size?: TableSize
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: string | number | Child
}

export interface TableCaptionProps {
  id?: ViewId
  text?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: string | number | Child
}

interface TableContextValue {
  readonly size: () => TableSize
  readonly striped: () => boolean
}

const TableContext = createContext<TableContextValue>({
  size: () => "md",
  striped: () => false,
})

const CHECKBOX_COL_WIDTH = 40
const DEFAULT_MIN_COL_WIDTH = 80
const DEFAULT_FLEX_BASE_WIDTH = 120
const EMPTY_BODY_HEIGHT = 120
const OVERSCAN_ROWS = 6

interface RowEntry<T> {
  readonly key: Key
  readonly row: T
  readonly originalIndex: number
  readonly index: number
}

interface ColumnTrackMetrics {
  readonly widths: readonly number[]
  readonly offsets: readonly number[]
  readonly totalWidth: number
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value))
}

function readCellValue<T>(col: TableColumn<T>, row: T): string | number {
  if (col.accessor) return col.accessor(row)
  const record = row as Record<string, unknown>
  const raw = record[col.key]
  if (typeof raw === "number" || typeof raw === "string") return raw
  if (raw === null || raw === undefined) return ""
  return String(raw)
}

function compareValues(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" })
}

export function resolveTableColumnTrack<T>(
  columns: readonly TableColumn<T>[],
  overrides: Readonly<Record<string, number>>,
  hasCheckboxCol: boolean,
  availableWidth: number,
): ColumnTrackMetrics {
  const widths: number[] = []
  if (hasCheckboxCol) widths.push(CHECKBOX_COL_WIDTH)

  const flexIndices: number[] = []
  let totalGrow = 0

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i]
    const minW = Math.max(40, col.minWidth ?? DEFAULT_MIN_COL_WIDTH)
    const maxW = col.maxWidth ?? Infinity
    const override = overrides[col.key]
    if (override !== undefined) {
      widths.push(clamp(override, minW, maxW))
    } else if (col.width !== undefined) {
      widths.push(clamp(col.width, minW, maxW))
    } else {
      const base = clamp(Math.max(minW, DEFAULT_FLEX_BASE_WIDTH), minW, maxW)
      widths.push(base)
      const weight = col.grow ?? 1
      if (weight > 0) {
        flexIndices.push(widths.length - 1)
        totalGrow += weight
      }
    }
  }

  let sum = 0
  for (const w of widths) sum += w

  // Distribute spare viewport width across flexible columns so the table fills 100% cleanly.
  if (availableWidth > sum && flexIndices.length > 0 && totalGrow > 0) {
    let remaining = availableWidth - sum
    const active = [...flexIndices]
    while (remaining > 0.5 && active.length > 0) {
      let activeGrow = 0
      for (const idx of active) {
        const col = columns[idx - (hasCheckboxCol ? 1 : 0)]
        activeGrow += col.grow ?? 1
      }
      if (activeGrow <= 0) break
      let distributed = 0
      for (let i = active.length - 1; i >= 0; i--) {
        const idx = active[i]
        const col = columns[idx - (hasCheckboxCol ? 1 : 0)]
        const maxW = col.maxWidth ?? Infinity
        const share = remaining * ((col.grow ?? 1) / activeGrow)
        const room = maxW - widths[idx]
        if (room <= share) {
          widths[idx] = maxW
          distributed += room
          active.splice(i, 1)
        } else {
          widths[idx] += share
          distributed += share
        }
      }
      if (distributed <= 0.1) break
      remaining -= distributed
    }
    sum = 0
    for (const w of widths) sum += w
  }

  const offsets: number[] = []
  let cursor = 0
  for (let i = 0; i < widths.length; i++) {
    const rounded = Math.round(widths[i])
    widths[i] = rounded
    offsets.push(cursor)
    cursor += rounded
  }

  return { widths, offsets, totalWidth: cursor }
}

function justifyForAlign(align: TableAlign | undefined): "start" | "center" | "end" {
  if (align === "right") return "end"
  if (align === "center") return "center"
  return "start"
}

export function Table<T>(props: TableProps<T>): Child {
  const reduced = useReducedMotion()
  const isBordered = () => props.bordered !== false
  const isStriped = () => Boolean(props.striped)
  const size = (): TableSize => props.size ?? "md"
  const isSmall = () => size() === "sm"

  const resolvedTableClass = (): ClassValue =>
    tableVariants({
      bordered: isBordered(),
      class: props.class,
    })

  const tableCtx: TableContextValue = { size, striped: isStriped }

  if ("children" in props && props.columns === undefined && props.data === undefined) {
    return (
      <TableContext.Provider value={tableCtx}>
        <Col
          id={props.id}
          width={props.width ?? "100%"}
          minWidth={props.minWidth}
          maxWidth={props.maxWidth}
          grow={props.grow}
          alignSelf={props.alignSelf}
          clip={isBordered()}
          padding={isBordered() ? 1 : undefined}
          class={resolvedTableClass()}
          vars={props.vars}
        >
          {props.children}
        </Col>
      </TableContext.Provider>
    )
  }

  const columns = () => props.columns ?? []
  const data = () => props.data ?? []

  const scrollController = props.controller ?? createScrollController()
  const windowRef = createLayoutWindow()

  const [widthOverrides, setWidthOverrides] = createSignal<Readonly<Record<string, number>>>({})
  const [viewportWidth, setViewportWidth] = createSignal(0)
  const [mountedRange, setMountedRange] = createSignal<{ readonly start: number; readonly end: number }>({
    start: 0,
    end: 30,
  })
  const [resizingKey, setResizingKey] = createSignal<string | undefined>(undefined)

  const selectionMode = (): TableSelectionMode => props.selectionMode ?? "none"
  const hasCheckboxCol = () => selectionMode() === "multiple"
  const headerHeight = () => (isSmall() ? 32 : 36)
  const rowHeight = () => (isSmall() ? 34 : 40)

  const getRowKey = (row: T, index: number): Key => (props.rowKey ? props.rowKey(row, index) : index)

  let getRowIds: () => readonly string[] = () => []
  const keyByStr = createMemo<ReadonlyMap<string, Key>>(() => {
    const map = new Map<string, Key>()
    const list = data()
    for (let i = 0; i < list.length; i++) {
      const k = getRowKey(list[i], i)
      map.set(String(k), k)
    }
    return map
  })

  const ctrl = useTable({
    sort: () => {
      const s = props.sort
      return s ? { columnId: s.key, direction: s.direction } : null
    },
    isSortControlled: () => props.sort !== undefined,
    defaultSort: props.defaultSort
      ? { columnId: props.defaultSort.key, direction: props.defaultSort.direction }
      : null,
    onSortChange: next => {
      props.onSortChange?.(next ? { key: next.columnId, direction: next.direction } : null)
    },
    selectionMode,
    selectedIds: () => (props.selectedKeys ?? []).map(String),
    isSelectedControlled: () => "selectedKeys" in props,
    onSelectedChange: ids => {
      const map = keyByStr()
      props.onSelectionChange?.(ids.map(id => map.get(id) ?? id))
    },
    rowIds: () => getRowIds(),
  })

  const activeSort = (): TableSort | null => {
    const s = ctrl.sort()
    return s ? { key: s.columnId, direction: s.direction } : null
  }

  const selectedKeySet = createMemo<ReadonlySet<string>>(() => new Set(ctrl.selectedIds()))

  const sortedRows = createMemo<readonly RowEntry<T>[]>(() => {
    const base = data().map((row, originalIndex) => ({
      key: getRowKey(row, originalIndex),
      row,
      originalIndex,
      index: originalIndex,
    }))
    const sort = activeSort()
    if (!sort) return base
    const col = columns().find(c => c.key === sort.key)
    if (!col) return base
    const dir = sort.direction === "asc" ? 1 : -1
    const sorted = [...base].sort((a, b) => {
      const cmp = col.sortBy
        ? col.sortBy(a.row, b.row)
        : compareValues(readCellValue(col, a.row), readCellValue(col, b.row))
      return cmp !== 0 ? cmp * dir : a.originalIndex - b.originalIndex
    })
    return sorted.map((entry, idx) => ({ ...entry, index: idx }))
  })
  // Memoized: every mounted row reads the cursor, which must not rebuild a 10k-id list each time.
  getRowIds = createMemo(() => sortedRows().map(entry => String(entry.key)))
  const activeId = createMemo(() => ctrl.activeRowId())

  const columnTrack = createMemo<ColumnTrackMetrics>(() =>
    resolveTableColumnTrack(columns(), widthOverrides(), hasCheckboxCol(), viewportWidth()),
  )

  const visibleRows = createMemo<readonly RowEntry<T>[]>(() => {
    const all = sortedRows()
    if (all.length === 0) return []
    const { start, end } = mountedRange()
    const lo = Math.max(0, Math.min(start, all.length))
    const hi = Math.max(lo, Math.min(end, all.length))
    return all.slice(lo, hi)
  })

  const allSelectedState = (): boolean | "indeterminate" => {
    if (ctrl.allSelected()) return true
    if (ctrl.someSelected()) return "indeterminate"
    return false
  }

  const toggleSort = (col: TableColumn<T>): void => {
    if (!col.sortable) return
    ctrl.toggleSort(col.key)
  }

  const toggleRowSelection = (key: Key, modifiers?: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): void => {
    ctrl.selectRow(String(key), modifiers)
  }

  const toggleAllSelection = (): void => {
    ctrl.toggleAllRows()
  }

  // Body rows share one focus stop: rows are virtualized, so a focused row node could be unmounted
  // by scrolling. The cursor is a row key that moves with arrows and survives sorting.
  const isInteractiveRow = () => selectionMode() === "single" || props.onRowClick !== undefined
  const isNavigable = () => selectionMode() === "multiple" || isInteractiveRow()
  // Shown for keyboard use only: a mouse click moves the cursor without painting it.
  const [cursorVisible, setCursorVisible] = createSignal(false)
  let bodyFocus: FocusConnection | undefined
  // Clicks from custom cell content must not take focus from a control inside that cell.
  const customCellGestures = new WeakSet<Point>()

  const activeEntry = createMemo(() => {
    const id = activeId()
    return sortedRows().find(entry => String(entry.key) === id)
  })

  const rowLabel = (entry: RowEntry<T>): string =>
    columns().map(col => String(readCellValue(col, entry.row))).join(", ")

  const activateRow = (entry: RowEntry<T>, modifiers?: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): void => {
    ctrl.onRowFocus(String(entry.key))
    if (selectionMode() === "single") toggleRowSelection(entry.key, modifiers)
    props.onRowClick?.(entry.row, entry.originalIndex)
  }

  const handleBodyKeyDown = (event: KeyInputEvent): void => {
    setCursorVisible(true)
    const entry = activeEntry()
    if (!entry) return
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      if (event.repeat) return
      if (event.key === " " && selectionMode() === "multiple") toggleRowSelection(entry.key, event)
      else if (isInteractiveRow()) activateRow(entry, event)
      return
    }
    if (!ctrl.handleRowKeyDown(String(entry.key), event)) return
    const next = activeEntry()
    if (next) scrollController.scrollTo(next.key, { align: "nearest" })
  }

  // Custom column-track layout shared by sticky header and every virtualized body row so columns
  // align to the exact pixel even during live drag-resizing and horizontal scrolling.
  // Zero-footprint seam children (`layoutRole === "seam"`, such as `<Resizer />`) straddle the
  // right boundary of their preceding column without consuming flow width or wrapping headers in `<Layers>`.
  const createRowTrackLayout = (getHeight: () => number) => defineLayoutProtocol({
    idealWidth() {
      return columnTrack().totalWidth
    },
    measure(_width, children) {
      const track = columnTrack()
      const h = getHeight()
      let flowIdx = 0
      const measured: { readonly box: LayoutMeasurement; readonly x: number }[] = []
      for (const child of children) {
        if (child.layoutRole === "seam") {
          const boundaryX = flowIdx > 0
            ? (track.offsets[flowIdx - 1] ?? 0) + (track.widths[flowIdx - 1] ?? 0)
            : 0
          measured.push({ box: child.measure(0), x: boundaryX })
        } else {
          measured.push({
            box: child.measure(track.widths[flowIdx] ?? 0),
            x: track.offsets[flowIdx] ?? 0,
          })
          flowIdx++
        }
      }
      return {
        width: track.totalWidth,
        height: h,
        place(_, placeChild) {
          for (const item of measured) {
            placeChild(item.box, { x: item.x, y: 0, height: h })
          }
        },
      }
    },
  })

  const headerRowLayout = createRowTrackLayout(headerHeight)
  const bodyRowLayout = createRowTrackLayout(rowHeight)

  // Virtualized 2D body layout protocol:
  // - Computes exact visible + overscan row range without mounting offscreen rows
  // - Keeps 0 layout passes while scrolling inside overscan
  // - Uses float64 `origin` so 10k+ row tables stay crisp and subpixel-accurate
  const bodyLayout = defineLayoutProtocol({
    viewport: {
      prepare(viewport) {
        if (viewport.width > 0 && Math.abs(viewport.width - viewportWidth()) > 0.5) {
          setViewportWidth(viewport.width)
        }
        const rows = sortedRows()
        const rh = rowHeight()
        const track = columnTrack()
        const extentWidth = Math.max(viewport.width, track.totalWidth)
        const extentHeight = rows.length === 0 ? EMPTY_BODY_HEIGHT : rows.length * rh

        let target: { x: number; y: number; width: number; height: number } | undefined
        const req = viewport.request
        if (req?.kind === "id") {
          const targetId = req.id
          const idx = rows.findIndex(entry => entry.key === targetId)
          if (idx >= 0) {
            target = { x: viewport.offsetX, y: idx * rh, width: viewport.width, height: rh }
          }
        }

        const window = resolveViewportWindow(viewport, {
          extent: { width: extentWidth, height: extentHeight },
          overscan: { x: 0, y: rh * OVERSCAN_ROWS },
          target,
        })

        if (rows.length > 0) {
          const start = Math.max(0, Math.floor(window.coverage.y / rh))
          const end = Math.min(rows.length, Math.ceil((window.coverage.y + window.coverage.height) / rh))
          const prev = mountedRange()
          if (start !== prev.start || end !== prev.end) {
            setMountedRange({ start, end })
          }
        }
        return window
      },
    },
    measure(_width, children, _viewport, window) {
      const resolved = window!
      const rows = sortedRows()
      const rh = rowHeight()
      const totalW = resolved.extent.width

      if (rows.length === 0) {
        const boxes = children.map(child => child.measure(totalW))
        return {
          window: resolved,
          origin: { x: 0, y: 0 },
          place(_, placeChild) {
            for (const box of boxes) {
              placeChild(box, { x: 0, y: 0, height: EMPTY_BODY_HEIGHT })
            }
          },
        }
      }

      const covY = resolved.coverage.y
      const measured = children.map(child => ({
        index: typeof child.layoutData === "number" ? child.layoutData : 0,
        box: child.measure(totalW),
      }))
      return {
        window: resolved,
        origin: { x: 0, y: covY },
        place(_, placeChild) {
          for (const item of measured) {
            placeChild(item.box, { x: 0, y: item.index * rh - covY, height: rh })
          }
        },
      }
    },
  })

  const bodyViewportHeight = (): number => {
    const rows = sortedRows()
    const contentH = rows.length === 0 ? EMPTY_BODY_HEIGHT : rows.length * rowHeight()
    const borderOverhead = isBordered() ? 2 : 0
    if (props.height !== undefined) {
      return Math.max(rowHeight(), props.height - headerHeight() - borderOverhead)
    }
    if (props.maxHeight !== undefined) {
      return Math.min(contentH, Math.max(rowHeight(), props.maxHeight - headerHeight() - borderOverhead))
    }
    return contentH
  }

  const resizingGuideX = (): number | undefined => {
    const key = resizingKey()
    if (!key) return undefined
    const colIdx = columns().findIndex(c => c.key === key)
    if (colIdx < 0) return undefined
    const trackIdx = colIdx + (hasCheckboxCol() ? 1 : 0)
    const track = columnTrack()
    const boundary = (track.offsets[trackIdx] ?? 0) + (track.widths[trackIdx] ?? 0)
    const scrollX = windowRef.visible.get()?.x ?? 0
    return boundary - scrollX
  }

  return (
    <Col
      id={props.id}
      width={props.width}
      minWidth={props.minWidth}
      maxWidth={props.maxWidth}
      grow={props.grow}
      alignSelf={props.alignSelf}
      clip={isBordered()}
      padding={isBordered() ? 1 : undefined}
      class={resolvedTableClass()}
      vars={props.vars}
    >
      {/* Sticky header synced horizontally with the ScrollView via contentOffset (0 tearing) */}
      <Row
        width="100%"
        height={headerHeight()}
        clip
        contentOffset={() => ({ x: -(windowRef.visible.get()?.x ?? 0), y: 0 })}
        class={tableHeaderVariants()}
      >
        <Layout
          layout={headerRowLayout}
          width={Math.max(viewportWidth(), columnTrack().totalWidth)}
          height={headerHeight()}
        >
          <Show when={hasCheckboxCol()}>
            <Row align="center" justify="center">
              <Checkbox
                ariaLabel="Select all rows"
                checked={allSelectedState()}
                onChange={() => toggleAllSelection()}
              />
            </Row>
          </Show>

          <For each={columns()} itemKey={col => col.key}>
            {(col, colIndex) => {
              const isSortable = () => Boolean(col.sortable)
              const isResizable = () => col.resizable ?? Boolean(props.resizable)
              const sortDir = (): TableSortDirection | undefined => {
                const s = activeSort()
                return s && s.key === col.key ? s.direction : undefined
              }
              const headerPress = usePressable({
                disabled: () => !isSortable(),
                onPress: () => toggleSort(col),
              })

              const currentColWidth = (): number => {
                const trackIdx = colIndex() + (hasCheckboxCol() ? 1 : 0)
                return columnTrack().widths[trackIdx] ?? col.width ?? Math.max(40, col.minWidth ?? DEFAULT_MIN_COL_WIDTH)
              }

              return (
                <>
                  <Row
                    width="100%"
                    height="100%"
                    clip
                    justify={justifyForAlign(col.align)}
                    class={tableHeaderCellVariants({ sortable: isSortable() })}
                    accessibility={isSortable()
                      ? () => ({
                          role: "button",
                          label: col.header,
                          value: sortDir() ?? "none",
                          onPress: () => toggleSort(col),
                        })
                      : undefined}
                    interact={isSortable() ? headerPress : undefined}
                  >
                    <Text
                      text={col.header}
                      accessibility={isSortable() ? false : undefined}
                      maxLines={1}
                      overflow="ellipsis"
                      class={tableHeaderCellLabelVariants({ sorted: Boolean(sortDir()) })}
                    />
                    <Show when={isSortable()}>
                      <Rect
                        class="size-3"
                        accessibility={false}
                        draw={(canvas, { width, height }) => {
                          const dir = sortDir()
                          const motion = resolveMotion(motionPresets.tactile, reduced())
                          const upHighlight = canvas.animated("sort-up", dir === "asc" ? 1 : 0, motion)
                          const downHighlight = canvas.animated("sort-down", dir === "desc" ? 1 : 0, motion)
                          const cx = width / 2
                          canvas.drawVector(0, 0, width, height, vector => {
                            vector.beginPath()
                            vector.moveTo(cx - 2.6, height * 0.4)
                            vector.lineTo(cx, height * 0.16)
                            vector.lineTo(cx + 2.6, height * 0.4)
                            vector.stroke(upHighlight > 0.5 ? "accent" : "disabledText", {
                              width: 1.3 + upHighlight * 0.25,
                              cap: "round",
                              join: "round",
                            })

                            vector.beginPath()
                            vector.moveTo(cx - 2.6, height * 0.6)
                            vector.lineTo(cx, height * 0.84)
                            vector.lineTo(cx + 2.6, height * 0.6)
                            vector.stroke(downHighlight > 0.5 ? "accent" : "disabledText", {
                              width: 1.3 + downHighlight * 0.25,
                              cap: "round",
                              join: "round",
                            })
                          })
                        }}
                      />
                    </Show>
                  </Row>

                  <Show when={isResizable()}>
                    <Resizer
                      axis="horizontal"
                      value={currentColWidth()}
                      min={Math.max(40, col.minWidth ?? DEFAULT_MIN_COL_WIDTH)}
                      max={col.maxWidth ?? Infinity}
                      step={10}
                      hitSize={10}
                      inset={{ start: 6, end: 6 }}
                      align={colIndex() === columns().length - 1 ? "start" : "center"}
                      ariaLabel={`Resize ${col.header} column`}
                      onChange={next => {
                        const rounded = Math.round(next)
                        setWidthOverrides(prev => (prev[col.key] === rounded ? prev : { ...prev, [col.key]: rounded }))
                      }}
                      onResizeStart={() => setResizingKey(col.key)}
                      onResizeEnd={() => setResizingKey(cur => (cur === col.key ? undefined : cur))}
                    />
                  </Show>
                </>
              )
            }}
          </For>
        </Layout>
      </Row>

      {/* Virtualized 2D Scrollable Body + Floating SDF Scrollbars */}
      <Layers alignment="topStart">
        <Show when={isNavigable() && sortedRows().length > 0}>
          <Rect
            sizing="matchParent"
            pointerEvents="none"
            accessibility={() => {
              const entry = activeEntry()
              return { role: "listbox", label: props.ariaLabel ?? "Table rows", value: entry && rowLabel(entry) }
            }}
            connect={host => {
              bodyFocus = host.registerFocus({ setFocused: setCursorVisible, onKeyDown: handleBodyKeyDown })
              return {
                dispose() {
                  bodyFocus?.dispose()
                  bodyFocus = undefined
                  setCursorVisible(false)
                },
              }
            }}
          />
        </Show>
        <ScrollView
          axis="both"
          width="100%"
          height={bodyViewportHeight()}
          controller={scrollController}
          windowRef={windowRef}
          layout={bodyLayout}
        >
          <Show
            when={sortedRows().length > 0}
            fallback={
              <Row width="100%" height={EMPTY_BODY_HEIGHT} class={tableEmptyVariants()}>
                <Show
                  when={props.empty !== undefined}
                  fallback={
                    <Text text={props.emptyText ?? "No results."} class="text-sm text-muted-text" />
                  }
                >
                  {() => props.empty}
                </Show>
              </Row>
            }
          >
            <For each={visibleRows()} itemKey={entry => entry.key}>
              {(entry, localIndex) => {
                const logicalIndex = () => mountedRange().start + localIndex()
                const isSelected = () => selectedKeySet().has(String(entry.key))
                const rowTone = () =>
                  isSelected()
                    ? "selected"
                    : isStriped() && logicalIndex() % 2 === 1
                      ? "striped"
                      : "default"

                return (
                  <Layout
                    id={entry.key}
                    layoutData={logicalIndex()}
                    layout={bodyRowLayout}
                    class={tableRowVariants({
                      interactive: isInteractiveRow(),
                      tone: rowTone(),
                      active: cursorVisible() && activeId() === String(entry.key),
                    })}
                    accessibility={isInteractiveRow()
                      ? () => ({
                        role: selectionMode() === "single" ? "option" as const : "button" as const,
                        label: rowLabel(entry),
                        selected: selectionMode() === "single" ? isSelected() : undefined,
                        onPress: () => activateRow(entry),
                      })
                      : undefined}
                    onClick={isNavigable()
                      ? event => {
                        ctrl.onRowFocus(String(entry.key))
                        if (!customCellGestures.has(event.canvasPosition)) {
                          bodyFocus?.focus("pointer")
                          setCursorVisible(false)
                        }
                        if (isInteractiveRow()) activateRow(entry, event)
                      }
                      : undefined}
                  >
                    <Show when={hasCheckboxCol()}>
                      <Row
                        align="center"
                        justify="center"
                        onClick={event => event.stopPropagation()}
                      >
                        <Checkbox
                          ariaLabel={`Select row ${String(entry.key)}`}
                          checked={isSelected()}
                          onChange={() => toggleRowSelection(entry.key)}
                        />
                      </Row>
                    </Show>

                    <For each={columns()} itemKey={col => col.key}>
                      {col => (
                        <Row
                          width="100%"
                          height="100%"
                          clip
                          justify={justifyForAlign(col.align)}
                          class={tableCellVariants()}
                          onClick={col.render !== undefined
                            ? event => { customCellGestures.add(event.canvasPosition) }
                            : undefined}
                        >
                          <Show
                            when={col.render !== undefined}
                            fallback={
                              <Text
                                text={String(readCellValue(col, entry.row))}
                                maxLines={1}
                                overflow="ellipsis"
                                class={tableCellLabelVariants({ size: size() })}
                              />
                            }
                          >
                            {() => col.render!(entry.row, entry.originalIndex)}
                          </Show>
                        </Row>
                      )}
                    </For>
                  </Layout>
                )
              }}
            </For>
          </Show>
        </ScrollView>

        <Show when={resizingGuideX() !== undefined}>
          <Rect
            sizing="overlay"
            width="100%"
            height="100%"
            pointerEvents="none"
            accessibility={false}
            draw={(canvas, { width, height }) => {
              const x = resizingGuideX()
              if (x === undefined || x < 0 || x > width) return
              canvas.fillRect(Math.max(0, Math.min(width - 1.5, x - 0.75)), 0, 1.5, height, "accent")
            }}
          />
        </Show>

        {/* Above the rows, so opaque row fills cannot hide the focus indicator. */}
        <Show when={cursorVisible()}>
          <Rect
            sizing="overlay"
            width="100%"
            height="100%"
            pointerEvents="none"
            accessibility={false}
            class="border-2 border-focus-ring"
          />
        </Show>

        <VerticalScrollbar controller={scrollController} />
        <HorizontalScrollbar controller={scrollController} />
      </Layers>
    </Col>
  )
}

/** Declarative table header section container (`tableHeaderVariants`). */
export function TableHeader(props: TableSectionProps): Child {
  return (
    <Col
      id={props.id}
      width="100%"
      class={tableHeaderVariants({ class: props.class })}
      vars={props.vars}
    >
      {props.children}
    </Col>
  )
}

/** Declarative table body container. */
export function TableBody(props: TableSectionProps): Child {
  return (
    <Col id={props.id} width="100%" class={props.class} vars={props.vars}>
      {props.children}
    </Col>
  )
}

/** Declarative table footer container (`tableFooterVariants`). */
export function TableFooter(props: TableSectionProps): Child {
  return (
    <Col
      id={props.id}
      width="100%"
      class={tableFooterVariants({ class: props.class })}
      vars={props.vars}
    >
      {props.children}
    </Col>
  )
}

/** Click, keyboard, and assistive activation for a declarative part that has an `onClick`. */
function actionableProps(handler: () => (() => void) | undefined, label: () => string) {
  return {
    get tabIndex() { return handler() ? 0 : undefined },
    get accessibility() {
      return handler()
        ? () => ({ role: "button" as const, label: label(), onPress: () => handler()?.() })
        : undefined
    },
    get onClick() { return handler() ? () => handler()?.() : undefined },
    get onKeyDown() {
      return handler()
        ? (event: KeyInputEvent) => {
          if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
            event.preventDefault()
            handler()?.()
          }
        }
        : undefined
    },
  }
}

/** Declarative table row (`tableRowVariants`). */
export function TableRow(props: TableRowProps): Child {
  const ctx = useContext(TableContext)
  const size = () => props.size ?? ctx.size()
  const height = () => (size() === "sm" ? 34 : 40)
  const interactive = () => props.interactive ?? Boolean(props.onClick)
  const tone = () => (props.selected ? "selected" : props.striped ? "striped" : "default")

  return (
    <Row
      id={props.id}
      width="100%"
      height={height()}
      class={tableRowVariants({ interactive: interactive(), tone: tone(), class: props.class })}
      vars={props.vars}
      {...actionableProps(() => props.onClick, () => props.ariaLabel ?? "Table row")}
    >
      {props.children}
    </Row>
  )
}

/** Declarative table header cell (`tableHeaderCellVariants`). */
export function TableHead(props: TableHeadProps): Child {
  const boxClass = (): ClassValue =>
    tableHeaderCellVariants({
      sortable: Boolean(props.sortable),
      class: props.class,
    })
  const labelClass = (): ClassValue =>
    tableHeaderCellLabelVariants({
      sorted: Boolean(props.sorted),
      class: props.class,
    })
  const hasWidth = () =>
    props.width !== undefined || resolveClassProps(boxClass(), "box").width !== undefined

  const renderInner = (): Child => {
    if (!("children" in props)) return null
    const ch = props.children
    if (typeof ch === "string" || typeof ch === "number") {
      return <Text text={String(ch)} maxLines={1} overflow="ellipsis" class={labelClass()} vars={props.vars} />
    }
    return ch
  }

  return (
    <Row
      id={props.id}
      width={props.width}
      grow={props.grow ?? (hasWidth() ? undefined : 1)}
      height="100%"
      align="center"
      justify={justifyForAlign(props.align)}
      class={boxClass()}
      vars={props.vars}
      {...actionableProps(() => props.onClick, () => {
        const text = props.children
        return props.ariaLabel ?? (typeof text === "string" || typeof text === "number" ? String(text) : "Column")
      })}
    >
      {renderInner()}
    </Row>
  )
}

/** Declarative table body cell (`tableCellVariants`). */
export function TableCell(props: TableCellProps): Child {
  const ctx = useContext(TableContext)
  const size = () => props.size ?? ctx.size()
  const boxClass = (): ClassValue => tableCellVariants({ class: props.class })
  const labelClass = (): ClassValue => tableCellLabelVariants({ size: size(), class: props.class })
  const hasWidth = () =>
    props.width !== undefined || resolveClassProps(boxClass(), "box").width !== undefined

  const renderInner = (): Child => {
    if (!("children" in props)) return null
    const ch = props.children
    if (typeof ch === "string" || typeof ch === "number") {
      return <Text text={String(ch)} maxLines={1} overflow="ellipsis" class={labelClass()} vars={props.vars} />
    }
    return ch
  }

  return (
    <Row
      id={props.id}
      width={props.width}
      grow={props.grow ?? (hasWidth() ? undefined : 1)}
      height="100%"
      align="center"
      justify={justifyForAlign(props.align)}
      class={boxClass()}
      vars={props.vars}
    >
      {renderInner()}
    </Row>
  )
}

/** Declarative table caption (`tableCaptionVariants`). */
export function TableCaption(props: TableCaptionProps): Child {
  const boxClass = (): ClassValue => tableCaptionVariants({ class: props.class })
  const labelClass = (): ClassValue => tableCaptionLabelVariants({ class: props.class })

  const renderInner = (): Child => {
    if (props.text !== undefined) {
      return <Text text={props.text} class={labelClass()} vars={props.vars} />
    }
    if (!("children" in props)) return null
    const ch = props.children
    if (typeof ch === "string" || typeof ch === "number") {
      return <Text text={String(ch)} class={labelClass()} vars={props.vars} />
    }
    return ch
  }

  return (
    <Row id={props.id} width="100%" align="center" justify="center" class={boxClass()} vars={props.vars}>
      {renderInner()}
    </Row>
  )
}
