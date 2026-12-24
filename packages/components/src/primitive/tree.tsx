/** @jsxImportSource @sunglint/ui */
import {
  Col, Row, ScrollView,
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

export type PrimitiveTreeSelectionMode = "none" | "single" | "multiple"

export interface TreeSelectModifiers {
  readonly shiftKey?: boolean
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
}

export interface VirtualTreeEntry {
  readonly id: string
  readonly parentId?: string
  readonly label?: string
  readonly hasChildren?: boolean
  readonly disabled?: boolean
}

export interface TreeItemRegistration {
  readonly id: () => string
  readonly parentId: () => string | undefined
  readonly label?: () => string
  readonly hasChildren: () => boolean
  readonly disabled: () => boolean
  readonly focusRef: FocusHandle
}

export interface UseTreeOptions {
  readonly expandedIds?: () => readonly string[] | undefined
  readonly isExpandedControlled?: () => boolean
  readonly defaultExpandedIds?: readonly string[]
  readonly onExpandedChange?: (ids: readonly string[]) => void
  readonly selectedIds?: () => readonly string[] | undefined
  readonly isSelectedControlled?: () => boolean
  readonly defaultSelectedIds?: readonly string[]
  readonly onSelectedChange?: (ids: readonly string[]) => void
  readonly selectionMode?: () => PrimitiveTreeSelectionMode
  readonly onActivate?: (id: string) => void
  readonly disabled?: () => boolean
  /**
   * Optional flat list of currently visible tree entries for virtualized trees whose offscreen rows
   * are unmounted. Enables Arrow/Home/End/parent/`*`/typeahead/Shift-range across all visible rows.
   */
  readonly visibleItems?: () => readonly VirtualTreeEntry[]
  /** Optional scroll reveal callback invoked when keyboard navigation targets an item. */
  readonly onScrollToItem?: (id: string) => void
  /** Toggle branch expansion on Enter in addition to activation. */
  readonly expandOnEnter?: () => boolean
}

export interface TreeController {
  readonly expandedIds: () => readonly string[]
  readonly selectedIds: () => readonly string[]
  readonly activeId: () => string | undefined
  readonly disabled: () => boolean
  readonly isExpanded: (id: string) => boolean
  readonly isSelected: (id: string) => boolean
  readonly setExpanded: (id: string, expanded: boolean) => void
  readonly setExpandedIds: (ids: readonly string[]) => void
  readonly toggleExpanded: (id: string) => void
  readonly expandSiblings: (id: string) => void
  readonly select: (id: string, modifiers?: TreeSelectModifiers) => void
  readonly activate: (id: string) => void
  readonly focusItem: (id: string) => boolean
  readonly tabIndexFor: (id: string) => 0 | -1
  readonly registerItem: (reg: TreeItemRegistration) => () => void
  readonly handleItemKeyDown: (id: string, event: KeyInputEvent) => boolean
  readonly handleKeyDown: (event: KeyInputEvent) => boolean
  readonly onItemFocus: (id: string) => void
}

/**
 * Headless tree controller (`role="tree"` + `role="treeitem"`) managing controlled/uncontrolled
 * expansion & selection sets, roving `tabIndex`, and WAI-ARIA tree arrow-key navigation.
 */
export function useTree(options: UseTreeOptions = {}): TreeController {
  const [internalExpanded, setInternalExpanded] = createSignal<readonly string[]>(
    options.defaultExpandedIds ?? [],
  )
  const [internalSelected, setInternalSelected] = createSignal<readonly string[]>(
    options.defaultSelectedIds ?? [],
  )
  const [storedActiveId, setStoredActiveId] = createSignal<string | undefined>(undefined)
  const [regVersion, setRegVersion] = createSignal(0)

  const items: TreeItemRegistration[] = []
  let selectionAnchorId: string | undefined
  let typeaheadQuery = ""
  let typeaheadTimestamp = 0

  const isDisabled = () => Boolean(options.disabled?.())
  const selectionMode = (): PrimitiveTreeSelectionMode => options.selectionMode?.() ?? "single"

  const expandedIds = (): readonly string[] => {
    const controlled = options.isExpandedControlled?.() ?? false
    return controlled ? (options.expandedIds?.() ?? []) : internalExpanded()
  }

  const selectedIds = (): readonly string[] => {
    const controlled = options.isSelectedControlled?.() ?? false
    return controlled ? (options.selectedIds?.() ?? []) : internalSelected()
  }

  const isExpanded = (id: string): boolean => expandedIds().includes(id)
  const isSelected = (id: string): boolean => selectedIds().includes(id)

  const setExpandedIds = (updated: readonly string[]): void => {
    if (isDisabled()) return
    const controlled = options.isExpandedControlled?.() ?? false
    if (!controlled) setInternalExpanded(updated)
    options.onExpandedChange?.(updated)
  }

  const setExpanded = (id: string, next: boolean): void => {
    if (isDisabled()) return
    const cur = expandedIds()
    const has = cur.includes(id)
    if (has === next) return
    const updated = next ? [...cur, id] : cur.filter(v => v !== id)
    setExpandedIds(updated)
  }

  const toggleExpanded = (id: string): void => {
    setExpanded(id, !isExpanded(id))
  }

  const resolvedEntries = (): readonly VirtualTreeEntry[] => {
    if (options.visibleItems) return options.visibleItems()
    regVersion()
    return items.map(it => ({
      id: it.id(),
      parentId: it.parentId(),
      label: it.label?.() ?? it.id(),
      hasChildren: it.hasChildren(),
      disabled: it.disabled(),
    }))
  }

  const enabledEntries = (): readonly VirtualTreeEntry[] =>
    resolvedEntries().filter(it => !it.disabled)

  const commitSelected = (next: readonly string[]): void => {
    const controlled = options.isSelectedControlled?.() ?? false
    if (!controlled) setInternalSelected(next)
    options.onSelectedChange?.(next)
  }

  const select = (id: string, modifiers?: TreeSelectModifiers): void => {
    if (isDisabled()) return
    const mode = selectionMode()
    if (mode === "none") return
    const cur = selectedIds()
    if (mode === "multiple") {
      if (modifiers?.shiftKey && selectionAnchorId !== undefined) {
        const list = enabledEntries()
        const startIdx = list.findIndex(e => e.id === selectionAnchorId)
        const endIdx = list.findIndex(e => e.id === id)
        if (startIdx >= 0 && endIdx >= 0) {
          const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx]
          const rangeIds = list.slice(lo, hi + 1).map(e => e.id)
          if (modifiers.ctrlKey || modifiers.metaKey) {
            const merged = new Set(cur)
            for (const rid of rangeIds) merged.add(rid)
            commitSelected([...merged])
          } else {
            commitSelected(rangeIds)
          }
          return
        }
      }
      selectionAnchorId = id
      // Explicit pointer/keyboard with no modifiers replaces selection only when caller passes modifiers object;
      // bare `select(id)` keeps toggling for backward compatibility with existing callers & tests.
      const toggleMode = modifiers === undefined || Boolean(modifiers.ctrlKey || modifiers.metaKey)
      const next = toggleMode
        ? (cur.includes(id) ? cur.filter(v => v !== id) : [...cur, id])
        : [id]
      commitSelected(next)
      return
    }
    selectionAnchorId = id
    if (cur.length === 1 && cur[0] === id) return
    commitSelected([id])
  }

  const expandSiblings = (id: string): void => {
    if (isDisabled()) return
    const list = resolvedEntries()
    const target = list.find(e => e.id === id)
    if (!target) return
    const cur = new Set(expandedIds())
    let changed = false
    for (const entry of list) {
      if (entry.parentId === target.parentId && entry.hasChildren && !entry.disabled && !cur.has(entry.id)) {
        cur.add(entry.id)
        changed = true
      }
    }
    if (changed) setExpandedIds([...cur])
  }

  const activate = (id: string): void => {
    if (isDisabled()) return
    select(id)
    if (options.expandOnEnter?.()) {
      const entry = resolvedEntries().find(e => e.id === id)
      if (entry?.hasChildren) toggleExpanded(id)
    }
    options.onActivate?.(id)
  }

  const resolveActiveId = (): string | undefined => {
    const entries = resolvedEntries()
    const stored = storedActiveId()
    if (stored !== undefined) {
      const match = entries.find(it => it.id === stored && !it.disabled)
      if (match) return match.id
    }
    const first = entries.find(it => !it.disabled)
    return first?.id
  }

  const focusItem = (id: string): boolean => {
    const entries = resolvedEntries()
    const target = entries.find(it => it.id === id)
    if (!target || target.disabled) return false
    setStoredActiveId(id)
    options.onScrollToItem?.(id)
    const mounted = items.find(it => untracked(it.id) === id)
    if (mounted && !untracked(mounted.disabled)) return mounted.focusRef.focus()
    return true
  }

  const tabIndexFor = (id: string): 0 | -1 =>
    resolveActiveId() === id ? 0 : -1

  const registerItem = (reg: TreeItemRegistration): (() => void) => {
    items.push(reg)
    setRegVersion(v => v + 1)
    return () => {
      const idx = items.indexOf(reg)
      if (idx >= 0) items.splice(idx, 1)
      setRegVersion(v => v + 1)
    }
  }

  const handleItemKeyDown = (id: string, event: KeyInputEvent): boolean => {
    if (isDisabled() || event.metaKey || event.ctrlKey || event.altKey) return false
    const list = enabledEntries()
    const index = list.findIndex(it => it.id === id)
    if (index === -1) return false
    const entry = list[index]

    if (event.key === "ArrowDown") {
      event.preventDefault()
      const next = list[index + 1]
      if (next) {
        focusItem(next.id)
        if (event.shiftKey && selectionMode() === "multiple") select(next.id, { shiftKey: true })
      }
      return true
    }
    if (event.key === "ArrowUp") {
      event.preventDefault()
      const prev = list[index - 1]
      if (prev) {
        focusItem(prev.id)
        if (event.shiftKey && selectionMode() === "multiple") select(prev.id, { shiftKey: true })
      }
      return true
    }
    if (event.key === "Home") {
      event.preventDefault()
      if (list[0]) focusItem(list[0].id)
      return true
    }
    if (event.key === "End") {
      event.preventDefault()
      const last = list[list.length - 1]
      if (last) focusItem(last.id)
      return true
    }
    if (event.key === "ArrowRight") {
      event.preventDefault()
      if (entry.hasChildren) {
        if (!isExpanded(id)) {
          setExpanded(id, true)
        } else {
          const firstChild = list.find(it => it.parentId === id)
          if (firstChild) focusItem(firstChild.id)
        }
      }
      return true
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault()
      if (entry.hasChildren && isExpanded(id)) {
        setExpanded(id, false)
      } else if (entry.parentId !== undefined) {
        focusItem(entry.parentId)
      }
      return true
    }
    if (event.key === "*") {
      event.preventDefault()
      expandSiblings(id)
      return true
    }
    if (event.key === "Enter") {
      event.preventDefault()
      activate(id)
      return true
    }
    if (event.key === " ") {
      event.preventDefault()
      select(id)
      return true
    }
    if (event.key.length === 1 && event.key.trim().length > 0) {
      const now = Date.now()
      typeaheadQuery = now - typeaheadTimestamp > 450
        ? event.key.toLowerCase()
        : typeaheadQuery + event.key.toLowerCase()
      typeaheadTimestamp = now
      const n = list.length
      for (let step = 1; step <= n; step++) {
        const candidate = list[(index + step) % n]
        const text = (candidate.label ?? candidate.id).toLowerCase()
        if (text.startsWith(typeaheadQuery)) {
          event.preventDefault()
          focusItem(candidate.id)
          return true
        }
      }
    }
    return false
  }

  const handleKeyDown = (event: KeyInputEvent): boolean => {
    const active = resolveActiveId()
    if (active === undefined) return false
    return handleItemKeyDown(active, event)
  }

  return {
    expandedIds,
    selectedIds,
    activeId: resolveActiveId,
    disabled: isDisabled,
    isExpanded,
    isSelected,
    setExpanded,
    setExpandedIds,
    toggleExpanded,
    expandSiblings,
    select,
    activate,
    focusItem,
    tabIndexFor,
    registerItem,
    handleItemKeyDown,
    handleKeyDown,
    onItemFocus: (id) => setStoredActiveId(id),
  }
}

const PrimitiveTreeContext = createContext<TreeController | undefined>(undefined)

interface TreeHierarchyContextValue {
  readonly parentId: () => string | undefined
  readonly level: () => number
}

const TreeHierarchyContext = createContext<TreeHierarchyContextValue>({
  parentId: () => undefined,
  level: () => 0,
})

export interface PrimitiveTreeOwnProps {
  /** Optional external controller created via `useTree()`. */
  readonly controller?: TreeController
  /** Controlled expanded branch IDs. */
  readonly expandedIds?: readonly string[]
  /** Uncontrolled initial expanded branch IDs. */
  readonly defaultExpandedIds?: readonly string[]
  readonly onExpandedChange?: (ids: readonly string[]) => void
  /** Controlled selected node IDs. */
  readonly selectedIds?: readonly string[]
  /** Uncontrolled initial selected node IDs. */
  readonly defaultSelectedIds?: readonly string[]
  readonly onSelectedChange?: (ids: readonly string[]) => void
  readonly selectionMode?: PrimitiveTreeSelectionMode
  readonly onActivate?: (id: string) => void
  readonly visibleItems?: readonly VirtualTreeEntry[]
  readonly onScrollToItem?: (id: string) => void
  readonly expandOnEnter?: boolean
  readonly ariaLabel?: string
  readonly disabled?: boolean
}

export type PrimitiveTreeRootHost = InteractiveHostComponent | typeof ScrollView

export type PrimitiveTreeProps<As extends PrimitiveTreeRootHost = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveTreeOwnProps, As, { readonly disabled: boolean }>

function PrimitiveTreeRoot<As extends PrimitiveTreeRootHost = typeof Col>(
  props: PrimitiveTreeProps<As>,
): Child {
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "controller", "expandedIds", "defaultExpandedIds", "onExpandedChange",
    "selectedIds", "defaultSelectedIds", "onSelectedChange",
    "selectionMode", "onActivate", "visibleItems", "onScrollToItem", "expandOnEnter",
    "ariaLabel", "disabled", "children",
  ])

  const ctrl = (own.controller as TreeController | undefined) ?? useTree({
    expandedIds: () => own.expandedIds as readonly string[] | undefined,
    isExpandedControlled: () => "expandedIds" in (props as Record<string, unknown>),
    defaultExpandedIds: own.defaultExpandedIds as readonly string[] | undefined,
    onExpandedChange: next => (own.onExpandedChange as ((ids: readonly string[]) => void) | undefined)?.(next),
    selectedIds: () => own.selectedIds as readonly string[] | undefined,
    isSelectedControlled: () => "selectedIds" in (props as Record<string, unknown>),
    defaultSelectedIds: own.defaultSelectedIds as readonly string[] | undefined,
    onSelectedChange: next => (own.onSelectedChange as ((ids: readonly string[]) => void) | undefined)?.(next),
    selectionMode: () => (own.selectionMode as PrimitiveTreeSelectionMode | undefined) ?? "single",
    onActivate: id => (own.onActivate as ((v: string) => void) | undefined)?.(id),
    visibleItems: own.visibleItems !== undefined ? () => (own.visibleItems as readonly VirtualTreeEntry[]) : undefined,
    onScrollToItem: id => (own.onScrollToItem as ((v: string) => void) | undefined)?.(id),
    expandOnEnter: () => Boolean(own.expandOnEnter),
    disabled: () => Boolean(own.disabled),
  })

  const semantics = bindHostSemantics(() => ({
    role: "tree",
    label: (own.ariaLabel as string | undefined) ?? "Tree",
    disabled: ctrl.disabled(),
  }))

  const renderState = {
    get disabled() { return ctrl.disabled() },
  }

  return (
    <PrimitiveTreeContext.Provider value={ctrl}>
      <TreeHierarchyContext.Provider value={{ parentId: () => undefined, level: () => 0 }}>
        {renderPolymorphicHost(
          own.as as ContainerHostComponent | undefined,
          Col,
          rest,
          semantics,
          () => own.children,
          renderState,
        )}
      </TreeHierarchyContext.Provider>
    </PrimitiveTreeContext.Provider>
  )
}

export interface PrimitiveTreeItemRenderState {
  readonly id: string
  readonly level: number
  readonly hasChildren: boolean
  readonly expanded: boolean
  readonly selected: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly disabled: boolean
  readonly toggleExpand: () => void
  readonly select: () => void
}

export interface PrimitiveTreeItemOwnProps {
  /** Unique stable ID for this tree node. */
  readonly id: string
  /** Optional explicit parent ID (inferred automatically when nested, or passed for flattened virtualized lists). */
  readonly parentId?: string
  /** Optional explicit 1-based hierarchy level (inferred automatically when nested). */
  readonly level?: number
  /** Marks this node as an expandable branch (exposes `expanded` state & `onExpand` semantic action). */
  readonly hasChildren?: boolean
  readonly ariaLabel?: string
  readonly disabled?: boolean
  /** Toggle branch expansion when clicking the row (defaults to `false`, keeping select and expand distinct). */
  readonly expandOnClick?: boolean
}

export type PrimitiveTreeItemProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveTreeItemOwnProps, As, PrimitiveTreeItemRenderState>

/**
 * Individual tree row (`role="treeitem"`, `level`, `expanded`, `selected`, `onPress` for selection,
 * and dedicated `onExpand` semantic sugar for LLM/screen-reader `expand` / `collapse` actions).
 */
export function PrimitiveTreeItem<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveTreeItemProps<As>,
): Child {
  const ctx = useContext(PrimitiveTreeContext)
  if (!ctx) throw new Error("<Primitive.Tree.Item> must be rendered inside <Primitive.Tree>.")
  const hierarchy = useContext(TreeHierarchyContext)

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "id", "parentId", "level", "hasChildren", "ariaLabel", "disabled", "expandOnClick", "children",
  ])

  const itemId = () => String(own.id)
  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? createFocusHandle()
  const parentId = () => (own.parentId as string | undefined) ?? hierarchy.parentId()
  const level = () => (own.level as number | undefined) ?? (hierarchy.level() + 1)
  const label = () => (own.ariaLabel as string | undefined) ?? itemId()
  const hasChildren = () => Boolean(own.hasChildren)
  const isDisabled = () => Boolean(own.disabled || ctx.disabled())
  const isExpanded = () => hasChildren() && ctx.isExpanded(itemId())
  const isSelected = () => ctx.isSelected(itemId())

  onCleanup(
    ctx.registerItem({
      id: itemId,
      parentId,
      label,
      hasChildren,
      disabled: isDisabled,
      focusRef: focusHandle,
    }),
  )

  const handlePress = (): void => {
    if (isDisabled()) return
    const id = itemId()
    ctx.select(id)
    if (own.expandOnClick === true && hasChildren()) {
      ctx.toggleExpanded(id)
    }
  }

  const press = usePressable({
    disabled: isDisabled,
    onPress: handlePress,
    onKeyDown: (ev) => {
      if (ctx.handleItemKeyDown(itemId(), ev)) return true
      return undefined
    },
  })

  const focusTracker = interact((target) =>
    target.on("focus", () => {
      if (!isDisabled()) ctx.onItemFocus(itemId())
    }),
  )

  const semantics = bindHostSemantics(
    () => ({
      role: "treeitem",
      label: label(),
      level: level(),
      expanded: hasChildren() ? isExpanded() : undefined,
      selected: isSelected(),
      disabled: isDisabled(),
      onPress: handlePress,
      onExpand: hasChildren() ? (want: boolean) => ctx.setExpanded(itemId(), want) : undefined,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveTreeItemRenderState = {
    get id() { return itemId() },
    get level() { return level() },
    get hasChildren() { return hasChildren() },
    get expanded() { return isExpanded() },
    get selected() { return isSelected() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
    get disabled() { return isDisabled() },
    toggleExpand: () => { if (!isDisabled() && hasChildren()) ctx.toggleExpanded(itemId()) },
    select: () => { if (!isDisabled()) ctx.select(itemId()) },
  }

  return (
    <TreeHierarchyContext.Provider value={{ parentId: itemId, level }}>
      {renderPolymorphicHost(
        own.as as InteractiveHostComponent | undefined,
        Row,
        rest,
        [press, focusTracker, semantics],
        () => own.children,
        renderState,
        {
          get tabIndex() { return ctx.tabIndexFor(itemId()) },
          focusRef: focusHandle,
        },
      )}
    </TreeHierarchyContext.Provider>
  )
}

export const PrimitiveTree = Object.assign(PrimitiveTreeRoot, {
  Item: PrimitiveTreeItem,
})
