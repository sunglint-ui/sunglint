import type { FocusInputEvent, KeyInputEvent } from "../input/events"
import type { InteractController, InteractionTarget } from "../input/interact"
import type { TextDirection } from "../text/bidi"
import { readScoped, scopedSignal } from "./context"
import { LocaleContext, resolveLocaleInfo } from "./locale"
import { createSignal, getOwner, onCleanup, untracked, type Accessor } from "./reactive"
import { createFocusHandle, type FocusHandle, type InteractionProps } from "./views"

export type RovingFocusOrientation = "horizontal" | "vertical" | "grid"

export interface RovingFocusOptions {
  /** Axis or 2D grid navigation mode. Defaults to `"horizontal"`. */
  orientation?: RovingFocusOrientation
  /** Number of columns per row when `orientation === "grid"`. Defaults to `1`. */
  columns?: number | (() => number)
  /** Wrap around from the last enabled item to the first (and vice versa). Defaults to `true`. */
  loop?: boolean
  /** Writing direction for horizontal ArrowLeft/ArrowRight mapping. Defaults to the active locale direction. */
  direction?: TextDirection | (() => TextDirection)
  /** Preferred initially active item ID. Falls back to the first enabled registered item. */
  initialActiveId?: string
  /** Called whenever the active item ID changes. */
  onActiveChange?(id: string): void
}

export interface RovingFocusItemOptions {
  /** Unique item identifier within this roving focus group. */
  readonly id: string
  /** Disabled items are skipped during keyboard navigation and do not hold the roving tab stop. */
  readonly disabled?: boolean | (() => boolean)
  /** Optional explicit sort order when items mount out of visual order. */
  readonly order?: number
  /** Optional keydown handler invoked for non-navigation keys (or after roving navigation). */
  readonly onKeyDown?: (event: KeyInputEvent) => void
  /** Optional focus listener forwarded from the bound view. */
  readonly onFocus?: (event: FocusInputEvent) => void
  /** Optional blur listener forwarded from the bound view. */
  readonly onBlur?: (event: FocusInputEvent) => void
}

export interface RovingFocusItem extends InteractController {
  /** Spread onto a focusable host view, or pass the item directly into `interact={[press, item]}` alongside `tabIndex`. */
  readonly props: Pick<InteractionProps, "tabIndex" | "focusRef" | "interact">
  readonly tabIndex: () => 0 | -1
  readonly focusRef: FocusHandle
  /** Reactive accessor returning true when this item currently holds the roving tab stop. */
  readonly isActive: Accessor<boolean>
  /** Programmatically activate and focus this item. Returns true if focus moved to it. */
  focus(): boolean
}

export interface RovingFocusController {
  /** Currently active item ID (holds `tabIndex={0}`), or `undefined` when no enabled items are registered. */
  readonly activeId: Accessor<string | undefined>
  /** Activate an item by ID, optionally moving keyboard focus to it. */
  setActiveId(id: string, options?: { focus?: boolean }): boolean
  /** Move keyboard focus to the currently active item (or first enabled item). */
  focusActive(): boolean
  /** Register an item in this roving focus group. Cleans up automatically when its reactive owner disposes. */
  item(options: RovingFocusItemOptions): RovingFocusItem
}

interface RegisteredItem {
  readonly id: string
  readonly registrationIndex: number
  readonly order?: number
  readonly handle: FocusHandle
  readonly disabled?: boolean | (() => boolean)
}

function readDisabled(source: boolean | (() => boolean) | undefined): boolean {
  return typeof source === "function" ? source() : source === true
}

function readColumns(source: number | (() => number) | undefined): number {
  const value = typeof source === "function" ? source() : source
  if (value === undefined || !Number.isFinite(value)) return 1
  return Math.max(1, Math.floor(value))
}

/**
 * Coordinate roving `tabIndex` and Arrow / Home / End keyboard navigation for composite widgets
 * (tabs, toolbars, radio groups, menus, and 2D grids) so `Tab` enters and exits the group as a single stop.
 */
export function createRovingFocus(options: RovingFocusOptions = {}): RovingFocusController {
  const orientation = options.orientation ?? "horizontal"
  const loop = options.loop ?? true
  const localeSignal = options.direction === undefined ? scopedSignal(LocaleContext) : undefined
  const [storedId, setStoredId] = createSignal<string | undefined>(options.initialActiveId)
  const [version, setVersion] = createSignal(0)

  const registered = new Set<RegisteredItem>()
  let explicitOrderCount = 0
  let nextRegistration = 0
  let order: { items: readonly RegisteredItem[]; indices: Map<string, number> } | undefined

  function itemOrder() {
    if (order) return order
    const items = [...registered]
    if (explicitOrderCount > 0) {
      items.sort((a, b) => {
        const ao = a.order ?? a.registrationIndex
        const bo = b.order ?? b.registrationIndex
        return ao !== bo ? ao - bo : a.registrationIndex - b.registrationIndex
      })
    }
    const indices = new Map<string, number>()
    for (let i = 0; i < items.length; i++) if (!indices.has(items[i].id)) indices.set(items[i].id, i)
    return order = { items, indices }
  }

  function isRtl(): boolean {
    if (options.direction !== undefined) {
      const resolved = typeof options.direction === "function" ? options.direction() : options.direction
      return resolved === "rtl"
    }
    return localeSignal ? resolveLocaleInfo(readScoped(localeSignal)).direction === "rtl" : false
  }

  function resolveActiveId(): string | undefined {
    version()
    const current = storedId()
    const { items: list, indices } = itemOrder()
    if (current !== undefined) {
      const index = indices.get(current)
      const match = index === undefined ? undefined : list[index]
      if (match && !readDisabled(match.disabled)) return match.id
    }
    for (let i = 0; i < list.length; i++) {
      if (!readDisabled(list[i].disabled)) return list[i].id
    }
    return undefined
  }

  function commitActive(nextId: string, focusTarget: boolean): boolean {
    const { items, indices } = itemOrder()
    const index = indices.get(nextId)
    if (index === undefined) return false
    const entry = items[index]
    if (untracked(() => readDisabled(entry.disabled))) return false
    const previous = untracked(resolveActiveId)
    setStoredId(nextId)
    if (previous !== nextId) options.onActiveChange?.(nextId)
    if (focusTarget) return entry.handle.focus()
    return true
  }

  function stepLinear(list: readonly RegisteredItem[], fromIndex: number, delta: 1 | -1): RegisteredItem | undefined {
    const count = list.length
    if (count === 0) return undefined
    for (let step = 1; step <= count; step++) {
      let index = fromIndex + delta * step
      if (index < 0 || index >= count) {
        if (!loop) return undefined
        index = ((index % count) + count) % count
      }
      if (index === fromIndex) return undefined
      const candidate = list[index]
      if (!untracked(() => readDisabled(candidate.disabled))) return candidate
    }
    return undefined
  }

  function stepGridVertical(list: readonly RegisteredItem[], fromIndex: number, deltaRow: 1 | -1): RegisteredItem | undefined {
    const count = list.length
    if (count === 0) return undefined
    const cols = readColumns(options.columns)
    const step = deltaRow * cols
    for (let index = fromIndex + step; index >= 0 && index < count; index += step) {
      const candidate = list[index]
      if (!untracked(() => readDisabled(candidate.disabled))) return candidate
    }
    if (!loop) return undefined
    const col = fromIndex % cols
    if (deltaRow > 0) {
      for (let index = col; index < fromIndex; index += cols) {
        const candidate = list[index]
        if (!untracked(() => readDisabled(candidate.disabled))) return candidate
      }
    } else {
      const lastInCol = col + Math.floor((count - 1 - col) / cols) * cols
      for (let index = lastInCol; index > fromIndex; index -= cols) {
        const candidate = list[index]
        if (!untracked(() => readDisabled(candidate.disabled))) return candidate
      }
    }
    return undefined
  }

  function firstEnabled(list: readonly RegisteredItem[]): RegisteredItem | undefined {
    for (let i = 0; i < list.length; i++) {
      if (!untracked(() => readDisabled(list[i].disabled))) return list[i]
    }
    return undefined
  }

  function lastEnabled(list: readonly RegisteredItem[]): RegisteredItem | undefined {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!untracked(() => readDisabled(list[i].disabled))) return list[i]
    }
    return undefined
  }

  function handleKeyDown(itemId: string, event: KeyInputEvent): boolean {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return false
    const { items: list, indices } = itemOrder()
    const index = indices.get(itemId)
    if (index === undefined) return false

    const rtl = isRtl()
    const horizontalDelta = (key: string): 1 | -1 | undefined => {
      if (key === "ArrowRight") return rtl ? -1 : 1
      if (key === "ArrowLeft") return rtl ? 1 : -1
      return undefined
    }
    const verticalDelta = (key: string): 1 | -1 | undefined => {
      if (key === "ArrowDown") return 1
      if (key === "ArrowUp") return -1
      return undefined
    }

    let handled = false
    let target: RegisteredItem | undefined

    if (event.key === "Home") {
      handled = true
      target = firstEnabled(list)
    } else if (event.key === "End") {
      handled = true
      target = lastEnabled(list)
    } else if (orientation === "horizontal") {
      const delta = horizontalDelta(event.key)
      if (delta !== undefined) {
        handled = true
        target = stepLinear(list, index, delta)
      }
    } else if (orientation === "vertical") {
      const delta = verticalDelta(event.key)
      if (delta !== undefined) {
        handled = true
        target = stepLinear(list, index, delta)
      }
    } else {
      const hDelta = horizontalDelta(event.key)
      if (hDelta !== undefined) {
        handled = true
        target = stepLinear(list, index, hDelta)
      } else {
        const vDelta = verticalDelta(event.key)
        if (vDelta !== undefined) {
          handled = true
          target = stepGridVertical(list, index, vDelta)
        }
      }
    }

    if (!handled) return false
    event.preventDefault()
    if (target && target.id !== itemId) {
      commitActive(target.id, true)
    }
    return true
  }

  return {
    activeId: resolveActiveId,
    setActiveId(id, opts) {
      return commitActive(id, opts?.focus === true)
    },
    focusActive() {
      const id = untracked(resolveActiveId)
      if (id === undefined) return false
      return commitActive(id, true)
    },
    item(itemOptions) {
      const handle = createFocusHandle()
      const entry: RegisteredItem = {
        id: itemOptions.id,
        registrationIndex: nextRegistration++,
        order: itemOptions.order,
        handle,
        disabled: itemOptions.disabled,
      }
      registered.add(entry)
      if (entry.order !== undefined) explicitOrderCount++
      order = undefined
      setVersion(v => v + 1)

      if (getOwner()) {
        onCleanup(() => {
          const wasActive = untracked(storedId) === entry.id
          const oldOrderedIndex = wasActive ? itemOrder().items.indexOf(entry) : -1
          if (registered.delete(entry) && entry.order !== undefined) explicitOrderCount--
          order = undefined
          if (wasActive) {
            const remaining = itemOrder().items
            let fallback: RegisteredItem | undefined
            for (let i = Math.min(oldOrderedIndex, remaining.length - 1); i >= 0 && !fallback; i--) {
              if (remaining[i] && !untracked(() => readDisabled(remaining[i].disabled))) fallback = remaining[i]
            }
            if (!fallback) fallback = firstEnabled(remaining)
            setStoredId(fallback?.id)
            if (fallback) options.onActiveChange?.(fallback.id)
          }
          setVersion(v => v + 1)
        })
      }

      const isActive: Accessor<boolean> = () => resolveActiveId() === itemOptions.id && !readDisabled(itemOptions.disabled)
      const tabIndex = (): 0 | -1 => (isActive() ? 0 : -1)

      const connect = (target: InteractionTarget): (() => void) => {
        const offKey = target.on("keydown", (event) => {
          if (!handleKeyDown(itemOptions.id, event)) {
            itemOptions.onKeyDown?.(event)
          }
        })
        const offFocus = target.on("focus", (ev) => {
          commitActive(itemOptions.id, false)
          itemOptions.onFocus?.(ev)
        })
        const offBlur = itemOptions.onBlur ? target.on("blur", (ev) => itemOptions.onBlur?.(ev)) : undefined
        return () => {
          offBlur?.()
          offFocus()
          offKey()
        }
      }

      const itemApi: RovingFocusItem = {
        connect,
        tabIndex,
        focusRef: handle,
        props: {
          tabIndex,
          focusRef: handle,
          interact: connect,
        },
        isActive,
        focus() {
          return commitActive(itemOptions.id, true)
        },
      }
      return itemApi
    },
  }
}
