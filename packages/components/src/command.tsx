/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, Row, ScrollView, Show, Text,
  createMemo, createScrollController, createSignal,
  type Child, type ClassList, type ClassValue, type ContainerProps, type FocusHandle,
  type KeyInputEvent, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cn, cva } from "@sunglint/tailwind"
import { Search, X } from "lucide"
import { Icon } from "./icon"
import { Kbd } from "./kbd"
import { ActiveRowHighlight } from "./motion"
import { Modal } from "./modal"
import { PrimitiveButton } from "./primitive/button"
import { VerticalScrollbar } from "./scrollbar"
import { TextBox, type TextBoxHandle } from "./text-box"

/** Reusable `<Command>` container variants compiled at build time via `cva`. */
export const commandVariants = cva("surface-card rounded-xl overflow-hidden")

/** Reusable `<Command>` item row variants compiled at build time via `cva`. */
export const commandItemVariants = cva(
  "w-full items-center gap-2.5 rounded-md transition-colors duration-100",
  {
    variants: {
      hasDescription: {
        true: "px-2.5 py-2",
        false: "h-9 px-2.5",
      },
      disabled: {
        true: "cursor-default",
        false: "cursor-pointer",
      },
    },
    defaultVariants: {
      hasDescription: false,
      disabled: false,
    },
  },
)

/** Reusable `<Command>` item label typography variants compiled at build time via `cva`. */
export const commandItemLabelVariants = cva("text-sm leading-tight", {
  variants: {
    active: {
      true: "font-medium",
      false: "font-normal",
    },
    disabled: {
      true: "text-disabled-text",
      false: "text-text",
    },
  },
  defaultVariants: {
    active: false,
    disabled: false,
  },
})

export interface CommandItem {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly group?: string
  readonly shortcut?: readonly string[]
  readonly keywords?: readonly string[]
  readonly disabled?: boolean
  readonly onSelect?: () => void
}

export interface CommandProps {
  id?: ViewId
  items: readonly CommandItem[]
  /** Controlled search query. Omit for internal uncontrolled query state. */
  query?: string
  onQueryChange?: (query: string) => void
  /** Placeholder shown inside the command search box. Defaults to `"Type a command or search…"`. */
  placeholder?: string
  /** Message shown when no commands match. Defaults to `"No commands found."`. */
  emptyText?: string
  /** Custom filter predicate. */
  filter?: (item: CommandItem, query: string) => boolean
  /** Custom item content renderer inside each command row. */
  renderItem?: (item: CommandItem, state: { active: boolean }) => Child
  /** Invoked when any enabled command is selected (in addition to `item.onSelect`). */
  onSelect?: (item: CommandItem) => void
  /** Invoked when Escape is pressed inside the search input. */
  onEscape?: () => void
  /** Auto-focus the search input on mount. Defaults to `true`. */
  autoFocus?: boolean
  /** Maximum height of the scrollable command list in logical pixels. Defaults to `320`. */
  maxHeight?: number
  /** Keep the command list container fixed at `maxHeight` even when empty (ideal for modal palettes). */
  fixedHeight?: boolean
  /** Accessible name for the command list (`role="listbox"`). Defaults to `"Commands"`. */
  ariaLabel?: string
  width?: ContainerProps["width"]
  maxWidth?: ContainerProps["maxWidth"]
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
}

export interface CommandDialogProps extends Omit<CommandProps, "onEscape" | "width" | "maxWidth"> {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Modal width in logical pixels (defaults to `540`). */
  width?: number
  /** Focus handle restored when the command palette closes. */
  restoreFocusRef?: FocusHandle
}

function defaultCommandFilter(item: CommandItem, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  if (item.label.toLowerCase().includes(q)) return true
  if (item.group?.toLowerCase().includes(q)) return true
  if (item.description?.toLowerCase().includes(q)) return true
  if (item.keywords) {
    for (let i = 0; i < item.keywords.length; i++) {
      if (item.keywords[i].toLowerCase().includes(q)) return true
    }
  }
  return false
}

interface CommandRowEntry {
  readonly kind: "heading" | "item"
  readonly key: string
  readonly heading?: string
  readonly item?: CommandItem
  readonly flatIndex?: number
}

let nextCommandInstance = 0

/** Searchable keyboard-first command palette built on `<TextBox>`, `role="listbox"`, and FLIP sliding highlight. */
export function Command(props: CommandProps): Child {
  const instanceId = ++nextCommandInstance
  const highlightId = `sunglint-cmd-highlight-${instanceId}`
  const scrollController = createScrollController()
  let searchHandle: TextBoxHandle | undefined

  const [internalQuery, setInternalQuery] = createSignal("")
  const [activeIndex, setActiveIndex] = createSignal(0)
  const [hoveredPointer, setHoveredPointer] = createSignal<{ x: number; y: number }>({ x: Number.NaN, y: Number.NaN })

  const currentQuery = () => (props.query !== undefined ? props.query : internalQuery())
  const updateQuery = (next: string): void => {
    if (props.query === undefined) setInternalQuery(next)
    props.onQueryChange?.(next)
    const list = filteredItems()
    setActiveIndex(Math.max(0, list.findIndex(i => !i.disabled)))
  }

  const filteredItems = createMemo(() => {
    const q = currentQuery()
    const fn = props.filter ?? defaultCommandFilter
    return props.items.filter(item => fn(item, q))
  })

  const groupedRows = createMemo<readonly CommandRowEntry[]>(() => {
    const items = filteredItems()
    const groups = new Map<string, CommandItem[]>()
    for (const item of items) {
      const g = item.group ?? ""
      let bucket = groups.get(g)
      if (!bucket) {
        bucket = []
        groups.set(g, bucket)
      }
      bucket.push(item)
    }
    const rows: CommandRowEntry[] = []
    let flat = 0
    for (const [heading, bucket] of groups) {
      if (heading.length > 0) {
        rows.push({ kind: "heading", key: `h:${heading}`, heading })
      }
      for (const item of bucket) {
        rows.push({ kind: "item", key: `i:${item.id}`, item, flatIndex: flat++ })
      }
    }
    return rows
  })

  const flatOrderedItems = createMemo<readonly CommandItem[]>(() => {
    const out: CommandItem[] = []
    for (const r of groupedRows()) {
      if (r.kind === "item" && r.item) out.push(r.item)
    }
    return out
  })

  const firstEnabledIndex = (list: readonly CommandItem[]): number =>
    list.findIndex(i => !i.disabled)

  const lastEnabledIndex = (list: readonly CommandItem[]): number => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].disabled) return i
    }
    return -1
  }

  const moveActive = (delta: 1 | -1): void => {
    const list = flatOrderedItems()
    if (list.length === 0) return
    let idx = activeIndex()
    for (let step = 0; step < list.length; step++) {
      idx = (idx + delta + list.length) % list.length
      if (!list[idx].disabled) {
        setActiveIndex(idx)
        scrollController.scrollTo(`sunglint-cmd-${instanceId}-${idx}`, { align: "nearest" })
        return
      }
    }
  }

  const runItem = (item: CommandItem): void => {
    if (item.disabled) return
    item.onSelect?.()
    props.onSelect?.(item)
  }

  const handleKeyDown = (event: KeyInputEvent): boolean => {
    if (event.key === "ArrowDown") {
      event.preventDefault()
      moveActive(1)
      return true
    }
    if (event.key === "ArrowUp") {
      event.preventDefault()
      moveActive(-1)
      return true
    }
    if (event.key === "Home") {
      event.preventDefault()
      const idx = firstEnabledIndex(flatOrderedItems())
      if (idx >= 0) {
        setActiveIndex(idx)
        scrollController.scrollTo(`sunglint-cmd-${instanceId}-${idx}`, { align: "nearest" })
      }
      return true
    }
    if (event.key === "End") {
      event.preventDefault()
      const idx = lastEnabledIndex(flatOrderedItems())
      if (idx >= 0) {
        setActiveIndex(idx)
        scrollController.scrollTo(`sunglint-cmd-${instanceId}-${idx}`, { align: "nearest" })
      }
      return true
    }
    if (event.key === "Enter") {
      event.preventDefault()
      const item = flatOrderedItems()[activeIndex()]
      if (item && !item.disabled) runItem(item)
      return true
    }
    if (event.key === "Escape") {
      if (props.onEscape) {
        event.preventDefault()
        props.onEscape()
        return true
      }
      if (currentQuery().length > 0) {
        event.preventDefault()
        updateQuery("")
        return true
      }
    }
    return false
  }

  const listMaxHeight = () => props.maxHeight ?? 320

  return (
    <Col
      id={props.id}
      width={props.width ?? "100%"}
      maxWidth={props.maxWidth}
      class={commandVariants({ class: props.class })}
      vars={props.vars}
    >
      <Row width="100%" height={42} class="px-3 gap-2 items-center border-b border-border">
        <Icon icon={Search} size="sm" color="mutedText" />
        <TextBox
          ref={h => { searchHandle = h }}
          value={currentQuery()}
          onChange={updateQuery}
          onKeyDown={handleKeyDown}
          placeholder={props.placeholder ?? "Type a command or search…"}
          ariaLabel="Command search"
          fontSize={14}
          lineHeight={20}
          paddingX={2}
          paddingY={0}
          height={40}
          grow={1}
          autoFocus={props.autoFocus !== false}
        />
        <Show when={currentQuery().length > 0}>
          <PrimitiveButton
            as={Row}
            preserveFocus
            ariaLabel="Clear search"
            onPress={() => {
              updateQuery("")
              searchHandle?.focus()
            }}
            class="size-5 items-center justify-center rounded-sm cursor-pointer hover:bg-state-hover"
          >
            <Icon icon={X} size={12} color="mutedText" />
          </PrimitiveButton>
        </Show>
      </Row>

      <Layers
        alignment="topStart"
        width="100%"
        height={props.fixedHeight ? listMaxHeight() : undefined}
        maxHeight={listMaxHeight()}
      >
        <ScrollView
          controller={scrollController}
          width="100%"
          height={props.fixedHeight ? listMaxHeight() : undefined}
          maxHeight={listMaxHeight()}
          class="p-1.5 gap-0.5"
        >
          <Show
            when={flatOrderedItems().length > 0}
            fallback={
              <Row width="100%" class="px-3 py-8 items-center justify-center">
                <Text text={props.emptyText ?? "No commands found."} class="text-sm text-muted-text" />
              </Row>
            }
          >
            <Col
              width="100%"
              class="gap-0.5"
              accessibility={() => ({
                role: "listbox",
                label: props.ariaLabel ?? "Commands",
              })}
            >
              <For each={groupedRows()} itemKey={r => r.key}>
                {row => {
                  if (row.kind === "heading") {
                    return (
                      <Row width="100%" class="px-2.5 pt-2 pb-1 items-center">
                        <Text text={row.heading ?? ""} accessibility={false} class="text-xs font-medium text-muted-text" />
                      </Row>
                    )
                  }
                  const item = row.item!
                  const flatIdx = row.flatIndex!
                  const active = () => !item.disabled && activeIndex() === flatIdx
                  const hasDesc = () => Boolean(item.description && item.description.length > 0)
                  return (
                    <Layers
                      id={`sunglint-cmd-${instanceId}-${flatIdx}`}
                      alignment="centerStart"
                      width="100%"
                      accessibility={() => ({
                        role: "option",
                        label: item.label,
                        selected: active(),
                        disabled: Boolean(item.disabled),
                        onPress: () => runItem(item),
                      })}
                      onPointerEnter={ev => {
                        if (item.disabled) return
                        const prev = hoveredPointer()
                        if (prev.x === ev.canvasPosition.x && prev.y === ev.canvasPosition.y) return
                        setHoveredPointer({ x: ev.canvasPosition.x, y: ev.canvasPosition.y })
                        setActiveIndex(flatIdx)
                      }}
                      onClick={() => runItem(item)}
                    >
                      <ActiveRowHighlight active={active()} layoutId={highlightId} />
                      <Row
                        width="100%"
                        class={commandItemVariants({
                          hasDescription: hasDesc(),
                          disabled: Boolean(item.disabled),
                        })}
                      >
                        {props.renderItem ? (
                          <Row grow={1} minWidth={0} class="items-center">
                            {props.renderItem(item, { get active() { return active() } })}
                          </Row>
                        ) : (
                          <Col grow={1} minWidth={0} class="gap-0.5">
                            <Text
                              text={item.label}
                              accessibility={false}
                              maxLines={1}
                              overflow="ellipsis"
                              class={commandItemLabelVariants({
                                active: active(),
                                disabled: Boolean(item.disabled),
                              })}
                            />
                            <Show when={hasDesc()}>
                              <Text
                                text={item.description ?? ""}
                                accessibility={false}
                                class="text-xs leading-snug text-muted-text"
                              />
                            </Show>
                          </Col>
                        )}
                        <Show when={item.shortcut && item.shortcut.length > 0}>
                          <Kbd size="sm" keys={item.shortcut!} />
                        </Show>
                      </Row>
                    </Layers>
                  )
                }}
              </For>
            </Col>
          </Show>
        </ScrollView>
        <VerticalScrollbar controller={scrollController} />
      </Layers>
    </Col>
  )
}

/** Modal command palette (⌘K) wrapping `<Command>` inside a solid elevated `<Modal>` with focus restoration. */
export function CommandDialog(props: CommandDialogProps): Child {
  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      width={props.width ?? 540}
      restoreFocusRef={props.restoreFocusRef}
      class="bg-s0 dark:bg-s3 border border-border rounded-xl shadow-xl overflow-hidden"
    >
      <Col
        width="100%"
        accessibility={() => ({
          role: "dialog",
          label: props.ariaLabel ?? "Command palette",
        })}
      >
        <Command
          id={props.id}
          items={props.items}
          query={props.query}
          onQueryChange={props.onQueryChange}
          placeholder={props.placeholder}
          emptyText={props.emptyText}
          filter={props.filter}
          renderItem={props.renderItem}
          ariaLabel={props.ariaLabel}
          maxHeight={props.maxHeight ?? 320}
          fixedHeight
          autoFocus={props.autoFocus !== false}
          class={cn("border-0 rounded-none bg-transparent", props.class)}
          vars={props.vars}
          onSelect={item => {
            props.onSelect?.(item)
            props.onOpenChange(false)
          }}
          onEscape={() => props.onOpenChange(false)}
        />
      </Col>
    </Modal>
  )
}
