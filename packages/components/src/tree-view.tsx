/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, Rect, Row, ScrollView, Show, Spacer, Text,
  createLayoutWindow, createMemo, createScrollController, createSignal,
  defineLayoutProtocol, resolveViewportWindow,
  type Child, type ClassList, type ClassValue, type ContainerProps, type FocusConnection,
  type ScrollController, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { File, Folder, FolderOpen } from "lucide"
import { Checkbox } from "./checkbox"
import { Icon } from "./icon"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { useTree, type VirtualTreeEntry } from "./primitive/tree"
import { VerticalScrollbar } from "./scrollbar"

export type TreeViewSize = "sm" | "md"
export type TreeSelectionMode = "none" | "single" | "multiple"

/** Reusable `<TreeView>` outer container variants compiled at build time via `cva`. */
export const treeViewVariants = cva("", {
  variants: {
    bordered: {
      true: "surface-card rounded-lg",
      false: "",
    },
  },
  defaultVariants: {
    bordered: true,
  },
})

/** Reusable `<TreeView>` row container variants compiled via `cva`. */
export const treeViewRowVariants = cva("items-center gap-1.5 transition-colors duration-100", {
  variants: {
    state: {
      default: "cursor-pointer hover:bg-state-hover",
      focused: "cursor-pointer bg-state-active",
      selected: "cursor-pointer bg-selection/40 dark:bg-selection/55 hover:bg-selection/55",
      disabled: "cursor-default",
    },
    /** Rows of a tree without a frame float on the surface around it. */
    bordered: {
      true: "",
      false: "rounded-md",
    },
  },
  defaultVariants: {
    state: "default",
    bordered: true,
  },
})

/** Reusable `<TreeView>` row label typography variants (isolated text channel) compiled via `cva`. */
export const treeViewRowLabelVariants = cva("leading-tight", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
    },
    state: {
      default: "text-text",
      selected: "font-medium text-text",
      disabled: "text-disabled-text",
    },
  },
  defaultVariants: {
    size: "md",
    state: "default",
  },
})

/** Reusable `<TreeView>` empty state container variants compiled via `cva`. */
export const treeViewEmptyVariants = cva("items-center justify-center")

/** Reusable `<TreeView>` trailing metadata text variants compiled via `cva`. */
export const treeViewMetaVariants = cva("text-xs font-mono text-muted-text")

export interface TreeNode<T = unknown> {
  /** Unique stable identifier for this node. */
  readonly id: string
  /** Display text label. */
  readonly label: string
  /** Nested child nodes. */
  readonly children?: readonly TreeNode<T>[]
  /** Mark a branch whose children may be loaded lazily on expand. */
  readonly hasChildren?: boolean
  /** Disable selection and expansion for this node. */
  readonly disabled?: boolean
  /** Optional muted trailing metadata text (for example item count or file size). */
  readonly meta?: string
  /** Optional custom payload attached to this node. */
  readonly data?: T
}

export interface FlattenedTreeRow<T = unknown> {
  readonly node: TreeNode<T>
  readonly depth: number
  readonly parentId: string | undefined
  readonly hasChildren: boolean
  readonly expanded: boolean
  readonly index: number
}

export interface TreeRowState {
  readonly depth: number
  readonly hasChildren: boolean
  readonly expanded: boolean
  readonly selected: boolean
  readonly focused: boolean
  readonly disabled: boolean
}

export interface TreeViewProps<T = unknown> {
  id?: ViewId
  /** Root tree nodes. */
  nodes: readonly TreeNode<T>[]
  /** Controlled list of expanded branch IDs. Omit for uncontrolled mode with `defaultExpandedIds`. */
  expandedIds?: readonly string[]
  /** Initial expanded branch IDs when uncontrolled. */
  defaultExpandedIds?: readonly string[]
  /** Invoked whenever the expanded branch IDs change. */
  onExpandedChange?: (expandedIds: readonly string[]) => void
  /** Row selection mode (`"none"`, `"single"`, or `"multiple"`). Defaults to `"single"`. */
  selectionMode?: TreeSelectionMode
  /** Controlled list of selected node IDs. Omit for uncontrolled mode with `defaultSelectedIds`. */
  selectedIds?: readonly string[]
  /** Initial selected node IDs when uncontrolled. */
  defaultSelectedIds?: readonly string[]
  /** Invoked whenever selection changes. */
  onSelectedChange?: (selectedIds: readonly string[]) => void
  /** Show inline checkboxes for each row (useful in `"multiple"` mode). Defaults to `false`. */
  checkable?: boolean
  /** Invoked when a row is activated via Enter or click. */
  onActivate?: (node: TreeNode<T>) => void
  /** Toggle branch expansion when clicking anywhere on a branch row (not only the chevron). Defaults to `true`. */
  expandOnClick?: boolean
  /** Compact (`sm`: 26px row) or default (`md`: 32px row) density. Defaults to `"md"`. */
  size?: TreeViewSize
  /** Horizontal indentation per depth level in CSS pixels. Defaults to `18`. */
  indent?: number
  /** Show subtle vertical indent guide lines for nested levels. Defaults to `true`. */
  showGuides?: boolean
  /** Show default Lucide folder/file icons. Defaults to `true`. */
  showIcons?: boolean
  /** Outer rounded card frame and hairline border. Defaults to `true`. */
  bordered?: boolean
  /** Fixed viewport height in CSS pixels (activates vertical virtualization and scrolling). */
  height?: number
  /** Grow naturally up to this height in CSS pixels before scrolling. */
  maxHeight?: number
  /** Custom icon renderer replacing default folder/file icons. */
  renderIcon?: (node: TreeNode<T>, state: TreeRowState) => Child
  /** Custom trailing renderer replacing `node.meta`. */
  renderTrailing?: (node: TreeNode<T>, state: TreeRowState) => Child
  /** Optional external scroll controller for `scrollTo(nodeId)`, `scrollToTop()`, etc. */
  controller?: ScrollController
  /** Accessible name for the tree widget. Defaults to `"Tree"`. */
  ariaLabel?: string
  /** Message displayed when `nodes` is empty. Defaults to `"No items."`. */
  emptyText?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  /** Share of the free space to take. Without `height` or `maxHeight`, the rows scroll inside that space. */
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

const EMPTY_HEIGHT = 96
const OVERSCAN_ROWS = 6
const VERTICAL_PADDING = 4

export function collectBranchIds<T>(nodes: readonly TreeNode<T>[]): string[] {
  const result: string[] = []
  const visit = (list: readonly TreeNode<T>[]) => {
    for (const node of list) {
      const hasChildren = Boolean(node.hasChildren || (node.children && node.children.length > 0))
      if (hasChildren) {
        result.push(node.id)
        if (node.children) visit(node.children)
      }
    }
  }
  visit(nodes)
  return result
}

export function flattenTree<T>(
  nodes: readonly TreeNode<T>[],
  expandedSet: ReadonlySet<string>,
): readonly FlattenedTreeRow<T>[] {
  const rows: FlattenedTreeRow<T>[] = []
  const visit = (list: readonly TreeNode<T>[], depth: number, parentId: string | undefined) => {
    for (const node of list) {
      const hasChildren = Boolean(node.hasChildren || (node.children && node.children.length > 0))
      const expanded = hasChildren && expandedSet.has(node.id)
      rows.push({
        node,
        depth,
        parentId,
        hasChildren,
        expanded,
        index: rows.length,
      })
      if (expanded && node.children && node.children.length > 0) {
        visit(node.children, depth + 1, node.id)
      }
    }
  }
  visit(nodes, 0, undefined)
  return rows
}

/** Virtualized WAI-ARIA tree view backed by `useTree()`, `surface-card` elevation, and Lucide folder/file icons. */
export function TreeView<T = unknown>(props: TreeViewProps<T>): Child {
  const reduced = useReducedMotion()
  const controller = props.controller ?? createScrollController()
  const windowRef = createLayoutWindow()

  const [treeFocused, setTreeFocused] = createSignal(false)
  const [mountedRange, setMountedRange] = createSignal<{ readonly start: number; readonly end: number }>({
    start: 0,
    end: 40,
  })

  let focusConn: FocusConnection | undefined

  const selectionMode = (): TreeSelectionMode => props.selectionMode ?? "single"
  const isSmall = () => props.size === "sm"
  const rowHeight = () => (isSmall() ? 26 : 32)
  const indentPx = () => props.indent ?? 18
  const showGuides = () => props.showGuides !== false
  const showIcons = () => props.showIcons !== false
  const isBordered = () => props.bordered !== false
  const expandOnClick = () => props.expandOnClick !== false
  const isCheckable = () => Boolean(props.checkable)
  const accessibleLabel = () => props.ariaLabel ?? "Tree"

  // Forward-declared row map populated by createMemo below.
  let getFlatRows: () => readonly FlattenedTreeRow<T>[] = () => []
  let getFlatRowMap: () => ReadonlyMap<string, FlattenedTreeRow<T>> = () => new Map()

  const ctrl = useTree({
    expandedIds: () => props.expandedIds,
    isExpandedControlled: () => "expandedIds" in props,
    defaultExpandedIds: props.defaultExpandedIds,
    onExpandedChange: next => props.onExpandedChange?.(next),
    selectedIds: () => props.selectedIds,
    isSelectedControlled: () => "selectedIds" in props,
    defaultSelectedIds: props.defaultSelectedIds,
    onSelectedChange: next => props.onSelectedChange?.(next),
    selectionMode,
    expandOnEnter: expandOnClick,
    visibleItems: (): readonly VirtualTreeEntry[] =>
      getFlatRows().map(r => ({
        id: r.node.id,
        parentId: r.parentId,
        label: r.node.label,
        hasChildren: r.hasChildren,
        disabled: r.node.disabled,
      })),
    onScrollToItem: id => controller.scrollTo(id, { align: "nearest" }),
    onActivate: id => {
      const row = getFlatRowMap().get(id)
      if (row) props.onActivate?.(row.node)
    },
  })

  const expandedSet = createMemo<ReadonlySet<string>>(() => new Set(ctrl.expandedIds()))
  const selectedSet = createMemo<ReadonlySet<string>>(() => new Set(ctrl.selectedIds()))

  const flatRows = createMemo<readonly FlattenedTreeRow<T>[]>(() => flattenTree(props.nodes, expandedSet()))
  const flatRowMap = createMemo<ReadonlyMap<string, FlattenedTreeRow<T>>>(() => {
    const map = new Map<string, FlattenedTreeRow<T>>()
    for (const row of flatRows()) map.set(row.node.id, row)
    return map
  })
  getFlatRows = flatRows
  getFlatRowMap = flatRowMap

  const visibleRows = createMemo<readonly FlattenedTreeRow<T>[]>(() => {
    const all = flatRows()
    if (all.length === 0) return []
    const { start, end } = mountedRange()
    const lo = Math.max(0, Math.min(start, all.length))
    const hi = Math.max(lo, Math.min(end, all.length))
    return all.slice(lo, hi)
  })

  // Virtualized vertical tree body layout protocol:
  // Mounts only visible + overscan rows, keeping 10,000+ node trees smooth with float64 `origin`.
  const bodyLayout = defineLayoutProtocol({
    viewport: {
      prepare(viewport) {
        const rows = flatRows()
        const rh = rowHeight()
        const extentHeight = rows.length === 0 ? EMPTY_HEIGHT : rows.length * rh + VERTICAL_PADDING * 2

        let target: { x: number; y: number; width: number; height: number } | undefined
        const req = viewport.request
        if (req?.kind === "id") {
          const targetId = req.id
          const idx = rows.findIndex(r => r.node.id === targetId)
          if (idx >= 0) {
            target = { x: 0, y: VERTICAL_PADDING + idx * rh, width: viewport.width, height: rh }
          }
        }

        const window = resolveViewportWindow(viewport, {
          extent: { width: viewport.width, height: extentHeight },
          overscan: { x: 0, y: rh * OVERSCAN_ROWS },
          target,
        })

        if (rows.length > 0) {
          const start = Math.max(0, Math.floor((window.coverage.y - VERTICAL_PADDING) / rh))
          const end = Math.min(rows.length, Math.ceil((window.coverage.y + window.coverage.height - VERTICAL_PADDING) / rh))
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
      const rows = flatRows()
      const rh = rowHeight()
      const w = resolved.extent.width

      if (rows.length === 0) {
        const boxes = children.map(child => child.measure(w))
        return {
          window: resolved,
          origin: { x: 0, y: 0 },
          place(_, placeChild) {
            for (const box of boxes) placeChild(box, { x: 0, y: 0, height: EMPTY_HEIGHT })
          },
        }
      }

      const covY = resolved.coverage.y
      const measured = children.map(child => ({
        index: typeof child.layoutData === "number" ? child.layoutData : 0,
        box: child.measure(w),
      }))
      return {
        window: resolved,
        origin: { x: 0, y: covY },
        place(_, placeChild) {
          for (const item of measured) {
            placeChild(item.box, { x: 0, y: VERTICAL_PADDING + item.index * rh - covY, height: rh })
          }
        },
      }
    },
  })

  const fillsSpace = () => props.grow !== undefined && props.height === undefined && props.maxHeight === undefined
  const viewportHeight = (): number | undefined => {
    if (fillsSpace()) return undefined
    const rows = flatRows()
    const contentH = rows.length === 0 ? EMPTY_HEIGHT : rows.length * rowHeight() + VERTICAL_PADDING * 2
    const borderOverhead = isBordered() ? 2 : 0
    if (props.height !== undefined) return Math.max(rowHeight(), props.height - borderOverhead)
    if (props.maxHeight !== undefined) return Math.min(contentH, Math.max(rowHeight(), props.maxHeight - borderOverhead))
    return contentH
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
      padding={isBordered() && !props.class ? 1 : undefined}
      class={treeViewVariants({ bordered: isBordered(), class: props.class })}
      vars={props.vars}
    >
      <Layers alignment="topStart" grow={fillsSpace() ? 1 : undefined}>
        <Rect
          sizing="matchParent"
          class="rounded-md focus-visible:ring-2 focus-visible:ring-focus-ring"
          accessibility={() => ({ role: "tree", label: accessibleLabel() })}
          connect={host => {
            focusConn = host.registerFocus({
              setFocused(focused) {
                setTreeFocused(focused)
              },
              onKeyDown: event => {
                ctrl.handleKeyDown(event)
              },
            })
            return {
              dispose() {
                focusConn?.dispose()
                focusConn = undefined
              },
            }
          }}
        />

        <ScrollView
          axis="vertical"
          width="100%"
          height={viewportHeight()}
          sizing={fillsSpace() ? "matchParent" : undefined}
          controller={controller}
          windowRef={windowRef}
          layout={bodyLayout}
        >
          <Show
            when={flatRows().length > 0}
            fallback={
              <Row width="100%" height={EMPTY_HEIGHT} class={treeViewEmptyVariants()}>
                <Text text={props.emptyText ?? "No items."} class="text-sm text-muted-text" />
              </Row>
            }
          >
            <For each={visibleRows()} itemKey={entry => entry.node.id}>
              {(initialEntry, localIndex) => {
                const nodeId = initialEntry.node.id
                const entry = () => flatRowMap().get(nodeId) ?? initialEntry
                const logicalIndex = () => mountedRange().start + localIndex()
                const isDisabled = () => Boolean(entry().node.disabled)
                const isBranch = () => entry().hasChildren
                const isExpanded = () => entry().expanded
                const isSelected = () => selectedSet().has(nodeId)
                const isFocusedRow = () => treeFocused() && ctrl.activeId() === nodeId
                const depth = () => entry().depth
                const leftPad = () => 8 + depth() * indentPx()

                const rowState = (): TreeRowState => ({
                  depth: depth(),
                  hasChildren: isBranch(),
                  expanded: isExpanded(),
                  selected: isSelected(),
                  focused: isFocusedRow(),
                  disabled: isDisabled(),
                })

                const handleRowClick = (event: {
                  position: { readonly x: number }
                  metaKey: boolean
                  ctrlKey: boolean
                  shiftKey: boolean
                }): void => {
                  if (isDisabled()) return
                  focusConn?.focus("pointer")
                  const cur = entry()
                  const clickedChevron = cur.hasChildren && event.position.x <= leftPad() + 20
                  if (clickedChevron && !expandOnClick()) {
                    ctrl.onItemFocus(nodeId)
                    ctrl.toggleExpanded(nodeId)
                    return
                  }
                  ctrl.select(nodeId, {
                    shiftKey: event.shiftKey,
                    ctrlKey: event.ctrlKey || isCheckable(),
                    metaKey: event.metaKey,
                  })
                  ctrl.onItemFocus(nodeId)
                  if (cur.hasChildren && (clickedChevron || expandOnClick())) {
                    ctrl.toggleExpanded(nodeId)
                  }
                  props.onActivate?.(cur.node)
                }

                return (
                  <Layers
                    id={nodeId}
                    layoutData={logicalIndex()}
                    alignment="centerStart"
                  >
                    <Row
                      width="100%"
                      height="100%"
                      padding={{ left: leftPad(), right: 10 }}
                      class={treeViewRowVariants({
                        bordered: isBordered(),
                        state: isDisabled()
                          ? "disabled"
                          : isSelected()
                            ? "selected"
                            : isFocusedRow()
                              ? "focused"
                              : "default",
                      })}
                      accessibility={() => ({
                        role: "treeitem",
                        label: entry().node.label,
                        level: depth() + 1,
                        expanded: isBranch() ? isExpanded() : undefined,
                        selected: isSelected(),
                        disabled: isDisabled(),
                        onPress: () => {
                          if (isDisabled()) return
                          const cur = entry()
                          ctrl.select(nodeId, isCheckable() ? undefined : { metaKey: false, ctrlKey: false, shiftKey: false })
                          ctrl.onItemFocus(nodeId)
                          if (cur.hasChildren && expandOnClick()) ctrl.toggleExpanded(nodeId)
                          props.onActivate?.(cur.node)
                        },
                        onExpand: isBranch()
                          ? (want => { if (!isDisabled()) ctrl.setExpanded(nodeId, want) })
                          : undefined,
                      })}
                      onClick={handleRowClick}
                    >
                      {/* Chevron / leaf spacer (pointerEvents="none" keeps full-row hover seamless) */}
                      <Row pointerEvents="none" class="size-4 items-center justify-center">
                        <Show when={isBranch()}>
                          <Rect
                            class="size-3.5"
                            accessibility={false}
                            draw={(canvas, { width, height }) => {
                              const progress = canvas.animated(
                                "chev",
                                isExpanded() ? 1 : 0,
                                resolveMotion(motionPresets.tactile, reduced()),
                              )
                              const angle = progress * (Math.PI / 2)
                              const cx = width / 2
                              const cy = height / 2
                              const color = isDisabled() ? "disabledText" : "mutedText"
                              canvas.drawVector(0, 0, width, height, vector => {
                                vector.save()
                                vector.translate(cx, cy)
                                vector.rotate(angle)
                                vector.beginPath()
                                vector.moveTo(-1.8, -3.2)
                                vector.lineTo(1.8, 0)
                                vector.lineTo(-1.8, 3.2)
                                vector.stroke(color, { width: 1.4, cap: "round", join: "round" })
                                vector.restore()
                              })
                            }}
                          />
                        </Show>
                      </Row>

                      <Show when={isCheckable()}>
                        <Row onClick={event => event.stopPropagation()}>
                          <Checkbox
                            ariaLabel={`Select ${entry().node.label}`}
                            checked={isSelected()}
                            disabled={isDisabled()}
                            onChange={() => {
                              focusConn?.focus("pointer")
                              ctrl.onItemFocus(nodeId)
                              ctrl.select(nodeId)
                            }}
                          />
                        </Row>
                      </Show>

                      <Show when={showIcons() || props.renderIcon !== undefined}>
                        <Show
                          when={props.renderIcon !== undefined}
                          fallback={
                            <Icon
                              icon={isBranch() ? (isExpanded() ? FolderOpen : Folder) : File}
                              size="sm"
                              color={isDisabled() ? "disabledText" : isBranch() ? "accent" : "mutedText"}
                            />
                          }
                        >
                          {() => () => props.renderIcon!(entry().node, rowState())}
                        </Show>
                      </Show>

                      <Text
                        text={entry().node.label}
                        accessibility={false}
                        maxLines={1}
                        overflow="ellipsis"
                        class={treeViewRowLabelVariants({
                          size: isSmall() ? "sm" : "md",
                          state: isDisabled() ? "disabled" : isSelected() ? "selected" : "default",
                        })}
                      />

                      <Spacer />

                      <Show
                        when={props.renderTrailing !== undefined}
                        fallback={
                          <Show when={entry().node.meta !== undefined}>
                            <Text
                              text={entry().node.meta ?? ""}
                              accessibility={false}
                              class={treeViewMetaVariants()}
                            />
                          </Show>
                        }
                      >
                        {() => () => props.renderTrailing!(entry().node, rowState())}
                      </Show>
                    </Row>

                    {/* Indent guide lines drawn cleanly over row background with zero pointer interference */}
                    <Show when={showGuides() && depth() > 0}>
                      <Rect
                        sizing="matchParent"
                        pointerEvents="none"
                        accessibility={false}
                        draw={(canvas, { height }) => {
                          const d = depth()
                          const step = indentPx()
                          for (let lvl = 0; lvl < d; lvl++) {
                            const x = Math.round(8 + lvl * step + 8)
                            canvas.fillRect(x, 0, 1, height, "border/70")
                          }
                        }}
                      />
                    </Show>
                  </Layers>
                )
              }}
            </For>
          </Show>
        </ScrollView>

        <VerticalScrollbar controller={controller} />
      </Layers>
    </Col>
  )
}
