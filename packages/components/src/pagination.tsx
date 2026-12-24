/** @jsxImportSource @sunglint/ui */
import {
  For, Layers, Rect, Row, Show, Text,
  createAnimatedValue, createEffect, createMemo, createSignal, interact, untracked,
  type AccessibilityProps, type Child, type ClassList, type ClassValue, type KeyInputEvent,
  type PointerInputEvent, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, defaultMonoFamily } from "@sunglint/tailwind"
import { usePressable } from "./interact-hooks"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { usePagination } from "./primitive/pagination"
import { TextBox } from "./text-box"

export type PaginationSize = "sm" | "md"

function readMaybeAccessor<T>(source: T | (() => T)): T {
  return typeof source === "function" ? (source as () => T)() : source
}

function normalizeVisibleCount(count: number | undefined): number {
  const raw = Math.max(1, Math.floor(count ?? 5))
  return raw % 2 === 0 ? raw + 1 : raw
}

export interface PaginationStepPropsOptions {
  /** Step size per activation (`1` by default) or `"edge"` to jump to `1` / `totalPages`. */
  readonly step?: number | "edge"
  /** Override accessible label. */
  readonly ariaLabel?: string
  /** Optional custom key handler evaluated before default arrow/Home/End navigation. */
  readonly onKeyDown?: (event: KeyInputEvent) => boolean | void
}

export interface PaginationItemPropsOptions {
  /** Whether activating the currently selected page triggers `beginEdit()`. Defaults to `true`. */
  readonly allowInlineEdit?: boolean
  /** Optional custom key handler evaluated before default arrow/Home/End navigation. */
  readonly onKeyDown?: (event: KeyInputEvent) => boolean | void
}

export interface PaginationButtonBindings {
  readonly disabled: boolean
  readonly accessibility: () => AccessibilityProps
  readonly onClick: () => void
  readonly onKeyDown: (event: KeyInputEvent) => void
}

export interface PaginationItemBindings {
  readonly selected: boolean
  readonly disabled: boolean
  readonly accessibility: () => AccessibilityProps
  readonly onClick: () => void
  readonly onKeyDown: (event: KeyInputEvent) => void
}

export interface CreatePaginationOptions {
  /** Controlled 1-based active page number (or reactive getter). */
  page: number | (() => number)
  /** Total number of pages (`>= 1`, or reactive getter). */
  totalPages: number | (() => number)
  /** Invoked when navigation moves to another page. */
  onPageChange?: (page: number) => void
  /** Disables navigation & inline edit across bound controls. */
  disabled?: boolean | (() => boolean)
  /** Control height preset (`"sm"`: 28px, `"md"`: 32px). Defaults to `"md"`. */
  size?: PaginationSize | (() => PaginationSize)
  /** Fixed visible slot count for continuous window helpers (odd `>= 1`). Defaults to `5`. */
  visibleCount?: number | (() => number)
}

/** Headless pagination controller for composing custom UIs or binding icon `<Button>`s around `<Pagination>`. */
export interface PaginationController {
  readonly page: () => number
  readonly totalPages: () => number
  readonly disabled: () => boolean
  readonly size: () => PaginationSize
  readonly visibleCount: () => number
  readonly centerIndex: () => number
  readonly visiblePages: () => readonly number[]
  readonly canPrev: () => boolean
  readonly canNext: () => boolean
  readonly goTo: (page: number) => void
  readonly prev: (step?: number) => void
  readonly next: (step?: number) => void
  readonly first: () => void
  readonly last: () => void
  readonly editing: () => boolean
  readonly draft: () => string
  readonly setDraft: (next: string) => void
  readonly beginEdit: () => void
  readonly commitEdit: () => void
  readonly cancelEdit: () => void
  readonly getPrevProps: (options?: PaginationStepPropsOptions) => PaginationButtonBindings
  readonly getNextProps: (options?: PaginationStepPropsOptions) => PaginationButtonBindings
  readonly getPageProps: (pageNum: number, options?: PaginationItemPropsOptions) => PaginationItemBindings
}

/**
 * Create a headless pagination state controller backed by `usePagination()`,
 * exposing navigation actions, continuous window slices, inline-edit state, and prop getters.
 */
export function createPagination(options: CreatePaginationOptions): PaginationController {
  const size = (): PaginationSize => readMaybeAccessor(options.size ?? "md") ?? "md"
  const visibleCount = (): number => normalizeVisibleCount(readMaybeAccessor(options.visibleCount ?? 5))
  const centerIndex = (): number => (visibleCount() - 1) / 2

  const base = usePagination({
    page: () => readMaybeAccessor(options.page),
    isPageControlled: () => true,
    totalPages: () => readMaybeAccessor(options.totalPages),
    onPageChange: options.onPageChange,
    disabled: () => Boolean(readMaybeAccessor(options.disabled ?? false)),
  })

  const visiblePages = (): readonly number[] => {
    const t = base.totalPages()
    const c = base.page()
    const half = centerIndex()
    const start = Math.max(1, c - half)
    const end = Math.min(t, c + half)
    return Array.from({ length: Math.max(0, end - start + 1) }, (_, idx) => start + idx)
  }

  const controller: PaginationController = {
    page: base.page,
    totalPages: base.totalPages,
    disabled: base.disabled,
    size,
    visibleCount,
    centerIndex,
    visiblePages,
    canPrev: base.canPrev,
    canNext: base.canNext,
    goTo: base.goTo,
    prev: base.prev,
    next: base.next,
    first: base.first,
    last: base.last,
    editing: base.editing,
    draft: base.draft,
    setDraft: base.setDraft,
    beginEdit: base.beginEdit,
    commitEdit: base.commitEdit,
    cancelEdit: base.cancelEdit,
    getPrevProps(stepOptions = {}) {
      const isEdge = stepOptions.step === "edge"
      const delta = typeof stepOptions.step === "number" ? stepOptions.step : 1
      const label = stepOptions.ariaLabel ?? (isEdge ? "First page" : "Previous page")
      const trigger = () => {
        if (!base.canPrev()) return
        if (isEdge) base.first()
        else base.prev(delta)
      }
      return {
        disabled: !base.canPrev(),
        accessibility: () => ({
          role: "button",
          label,
          disabled: !base.canPrev(),
          onPress: trigger,
        }),
        onClick: trigger,
        onKeyDown(event) {
          if (base.disabled()) return
          if (stepOptions.onKeyDown?.(event) === true) return
          if (base.handleKeyDown(event)) return
          if ((event.key === "Enter" || event.key === " ") && !event.repeat && base.canPrev()) {
            event.preventDefault()
            trigger()
          }
        },
      }
    },
    getNextProps(stepOptions = {}) {
      const isEdge = stepOptions.step === "edge"
      const delta = typeof stepOptions.step === "number" ? stepOptions.step : 1
      const label = stepOptions.ariaLabel ?? (isEdge ? "Last page" : "Next page")
      const trigger = () => {
        if (!base.canNext()) return
        if (isEdge) base.last()
        else base.next(delta)
      }
      return {
        disabled: !base.canNext(),
        accessibility: () => ({
          role: "button",
          label,
          disabled: !base.canNext(),
          onPress: trigger,
        }),
        onClick: trigger,
        onKeyDown(event) {
          if (base.disabled()) return
          if (stepOptions.onKeyDown?.(event) === true) return
          if (base.handleKeyDown(event)) return
          if ((event.key === "Enter" || event.key === " ") && !event.repeat && base.canNext()) {
            event.preventDefault()
            trigger()
          }
        },
      }
    },
    getPageProps(pageNum, itemOptions = {}) {
      const allowEdit = itemOptions.allowInlineEdit !== false
      const trigger = () => {
        if (base.disabled()) return
        if (base.page() === pageNum && allowEdit) base.beginEdit()
        else base.goTo(pageNum)
      }
      return {
        selected: base.page() === pageNum,
        disabled: base.disabled(),
        accessibility: () => ({
          role: "button",
          label: `Page ${pageNum}`,
          selected: base.page() === pageNum,
          current: base.page() === pageNum ? "page" : undefined,
          disabled: base.disabled(),
          onPress: trigger,
        }),
        onClick: trigger,
        onKeyDown(event) {
          if (base.disabled()) return
          if (itemOptions.onKeyDown?.(event) === true) return
          if (base.handleKeyDown(event)) return
          if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
            event.preventDefault()
            trigger()
          }
        },
      }
    },
  }

  return controller
}

/** Reusable `<Pagination>` outer strip viewport variants compiled at build time via `cva`. */
export const paginationVariants = cva("items-center")

/** Reusable `<Pagination>` strip item slot box variants compiled via `cva`. */
export const paginationItemVariants = cva(
  "items-center justify-center rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-focus-ring",
  {
    variants: {
      size: {
        sm: "h-7",
        md: "h-8",
      },
      state: {
        default: "cursor-pointer hover:bg-state-hover active:bg-state-active active:scale-[0.96]",
        active: "cursor-default",
        disabled: "cursor-default",
      },
    },
    defaultVariants: {
      size: "md",
      state: "default",
    },
  },
)

/** Reusable `<Pagination>` slot text label variants (isolated text channel) compiled via `cva`. */
export const paginationItemLabelVariants = cva("font-medium font-mono tabular-nums leading-tight", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
    },
    state: {
      default: "text-muted-text group-hover:text-text group-active:text-text",
      active: "text-indicator-text",
      disabled: "text-disabled-text",
    },
  },
  defaultVariants: {
    size: "md",
    state: "default",
  },
})

/** Reusable `<Pagination>` stationary center capsule variants compiled via `cva`. */
export const paginationActivePillVariants = cva("rounded-md border shadow-xs", {
  variants: {
    disabled: {
      true: "bg-s2 border-border",
      false: "bg-indicator border-indicator-border",
    },
  },
  defaultVariants: {
    disabled: false,
  },
})

function PaginationInlineInput(props: {
  size: () => PaginationSize
  maxDigits: () => number
  value: () => string
  onChange: (next: string) => void
  onCommit: () => void
  onCancel: () => void
}): Child {
  const fontSize = () => (props.size() === "sm" ? 12 : 14)
  const lineHeight = () => (props.size() === "sm" ? 18 : 20)
  let hadFocus = false
  let cancelled = false

  return (
    <TextBox
      sizing="matchParent"
      align="center"
      multiline={false}
      autoFocus
      selectOnFocus
      ariaLabel="Jump to page"
      value={props.value()}
      onChange={next => props.onChange(next.replace(/\D+/g, ""))}
      maxLength={Math.max(2, props.maxDigits() + 1)}
      font={`500 ${fontSize()}px ${defaultMonoFamily}`}
      fontSize={fontSize()}
      lineHeight={lineHeight()}
      paddingX={5}
      textColor="indicatorText"
      caretColor="focusRing"
      style={{
        radius: 6,
        border: { width: 1.5, color: "focusRing" },
      }}
      onSubmit={() => {
        if (!cancelled) props.onCommit()
      }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault()
          cancelled = true
          props.onCancel()
          return true
        }
        return undefined
      }}
      onFocusChange={active => {
        if (active) {
          hadFocus = true
        } else if (hadFocus && !cancelled) {
          props.onCommit()
        }
      }}
    />
  )
}

export interface PaginationProps {
  id?: ViewId
  /** Optional shared controller from `createPagination(...)` for syncing external icon `<Button>`s. */
  control?: PaginationController
  /** Controlled 1-based active page number when used standalone without `control`. */
  page?: number
  /** Total number of pages (`>= 1`) when used standalone without `control`. */
  totalPages?: number
  /** Invoked when the active page changes when used standalone without `control`. */
  onPageChange?: (page: number) => void
  /** Number of visible slots in the fixed viewport strip (odd `>= 1`). Defaults to `5`. */
  visibleCount?: number
  /** Slot button height (`"sm"`: 28px, `"md"`: 32px). Defaults to `"md"`. */
  size?: PaginationSize
  /** Allow clicking/activating the centered active page to type a page number inline. Defaults to `true`. */
  inlineEdit?: boolean
  /** Disable all interaction. */
  disabled?: boolean
  /** Accessible landmark name (`role="navigation"`). Defaults to `"Pagination"`. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
}

const TAPE_WINDOW_LIMIT = 80
const TAPE_WINDOW_HALF = 40

/**
 * Continuous-tape `<Pagination>` strip backed by `usePagination()`:
 * renders a fixed-width viewport with a stationary solid indicator capsule, spring-driven number ribbon,
 * drag-scrubbing, and inline page-jump editing. Compose with external `<Button>` controls via `createPagination(...)`.
 */
export function Pagination(props: PaginationProps): Child {
  const reduced = useReducedMotion()
  const localCtrl = createPagination({
    page: () => props.page ?? 1,
    totalPages: () => props.totalPages ?? 1,
    onPageChange: next => props.onPageChange?.(next),
    disabled: () => Boolean(props.disabled),
    size: () => props.size ?? "md",
    visibleCount: () => props.visibleCount ?? 5,
  })
  const ctrl = () => props.control ?? localCtrl

  const slotGapPx = 2
  const total = () => ctrl().totalPages()
  const current = () => ctrl().page()
  const isDisabled = () => Boolean(props.disabled || ctrl().disabled())
  const size = () => props.size ?? ctrl().size()
  const inlineEditEnabled = () => props.inlineEdit !== false

  const visibleSlots = (): number =>
    props.visibleCount !== undefined ? normalizeVisibleCount(props.visibleCount) : ctrl().visibleCount()
  const centerIndex = () => (visibleSlots() - 1) / 2
  const slotWidth = (): number => {
    const digits = String(total()).length
    if (size() === "sm") return digits <= 2 ? 28 : digits === 3 ? 34 : 40
    return digits <= 2 ? 32 : digits === 3 ? 38 : 44
  }
  const slotHeight = (): number => (size() === "sm" ? 28 : 32)
  const stepPx = () => slotWidth() + slotGapPx
  const viewportWidth = () => visibleSlots() * slotWidth() + Math.max(0, visibleSlots() - 1) * slotGapPx
  const tapeWidth = () => tapeWindow().pages.length * slotWidth() + Math.max(0, tapeWindow().pages.length - 1) * slotGapPx

  const tapeWindow = createMemo(() => {
    const t = total()
    const c = current()
    if (t <= TAPE_WINDOW_LIMIT) {
      return {
        start: 1,
        pages: Array.from({ length: t }, (_, idx) => idx + 1),
      }
    }
    const start = Math.max(1, Math.min(t - TAPE_WINDOW_LIMIT + 1, c - TAPE_WINDOW_HALF))
    const end = Math.min(t, start + TAPE_WINDOW_LIMIT - 1)
    return {
      start,
      pages: Array.from({ length: end - start + 1 }, (_, idx) => start + idx),
    }
  })

  const targetTapeX = () => (centerIndex() - (current() - tapeWindow().start)) * stepPx()
  const tapeX = createAnimatedValue(untracked(targetTapeX))
  const [tapeScrubbing, setTapeScrubbing] = createSignal(false)

  const beginInlineEdit = (): void => {
    if (!inlineEditEnabled() || isDisabled()) return
    setTapeScrubbing(false)
    ctrl().beginEdit()
  }

  let prevPage = untracked(current)
  let prevWindowStart = untracked(() => tapeWindow().start)
  let prevStepPx = untracked(stepPx)
  createEffect(() => {
    const p = current()
    const winStart = tapeWindow().start
    const step = stepPx()
    const nextX = (centerIndex() - (p - winStart)) * step

    if (!ctrl().editing()) ctrl().setDraft(String(p))

    if (step !== prevStepPx || winStart !== prevWindowStart) {
      prevStepPx = step
      prevWindowStart = winStart
      prevPage = p
      tapeX.set(nextX)
    } else if (p !== prevPage) {
      prevPage = p
      tapeX.animateTo(nextX, resolveMotion(motionPresets.indicator, reduced()))
    }
  })

  createEffect(() => {
    if (isDisabled()) {
      setTapeScrubbing(false)
      if (ctrl().editing()) ctrl().cancelEdit()
    }
  })

  // Direct pointer drag-scrubbing across the continuous number ribbon.
  let scrubPressed = false
  let scrubActive = false
  let scrubStartTapeX = 0
  let lastScrubTapeX = 0

  const handleNavKey = (event: KeyInputEvent): boolean | undefined => {
    if (event.key === "ArrowLeft") {
      event.preventDefault()
      if (ctrl().canPrev()) ctrl().prev(1)
      return true
    }
    if (event.key === "ArrowRight") {
      event.preventDefault()
      if (ctrl().canNext()) ctrl().next(1)
      return true
    }
    if (event.key === "Home") {
      event.preventDefault()
      ctrl().first()
      return true
    }
    if (event.key === "End") {
      event.preventDefault()
      ctrl().last()
      return true
    }
    return undefined
  }

  return (
    <Row
      id={props.id}
      alignSelf="start"
      class={paginationVariants({ class: props.class })}
      vars={props.vars}
      accessibility={() => ({
        role: "navigation",
        label: props.ariaLabel ?? "Pagination",
      })}
    >
      <Layers clip alignment="topStart" width={viewportWidth()} height={slotHeight()}>
        {/* Stationary grounded center indicator capsule */}
        <Rect
          width={slotWidth()}
          height={slotHeight()}
          pointerEvents="none"
          alignSelf="start"
          justifySelf="start"
          transform={{ translateX: centerIndex() * stepPx() }}
          class={paginationActivePillVariants({ disabled: isDisabled() })}
        />

        {/* Continuous numbered ribbon */}
        <Row width={viewportWidth()} height={slotHeight()} zIndex={1} alignSelf="start" justifySelf="start">
          <Row
            width={tapeWidth()}
            height={slotHeight()}
            gap={slotGapPx}
            shrink={0}
            transform={{ translateX: tapeX }}
          >
            <For each={tapeWindow().pages} itemKey={p => String(p)}>
              {pageNum => {
                const isActive = () => current() === pageNum
                const isSlotEditing = () => ctrl().editing() && isActive() && !isDisabled()

                const itemPress = usePressable({
                  disabled: isDisabled,
                  slopPx: 5,
                  onPress: () => {
                    if (isActive() && inlineEditEnabled()) beginInlineEdit()
                    else ctrl().goTo(pageNum)
                  },
                  onKeyDown: handleNavKey,
                })

                const itemState = () =>
                  isDisabled() ? "disabled" : isActive() ? "active" : "default"

                const slotScrubInteract = interact(target => {
                  let sessionCleanup: (() => void) | undefined
                  const clearSession = () => {
                    if (sessionCleanup) {
                      const fn = sessionCleanup
                      sessionCleanup = undefined
                      fn()
                    }
                  }
                  const finishScrub = (event: PointerInputEvent) => {
                    clearSession()
                    if (scrubActive) {
                      const step = stepPx()
                      const win = tapeWindow()
                      const nearestLocal = Math.max(
                        0,
                        Math.min(win.pages.length - 1, Math.round(centerIndex() - lastScrubTapeX / step)),
                      )
                      const targetPage = win.start + nearestLocal
                      scrubPressed = false
                      scrubActive = false
                      setTapeScrubbing(false)
                      if (event.type === "up" && targetPage !== current()) {
                        ctrl().goTo(targetPage)
                      } else {
                        tapeX.animateTo(targetTapeX(), resolveMotion(motionPresets.indicator, reduced()))
                      }
                      return
                    }
                    scrubPressed = false
                  }

                  return [
                    () => clearSession(),
                    target.on("pointerdown", event => {
                      if (isDisabled() || event.button !== 0) return
                      clearSession()
                      scrubPressed = true
                      scrubActive = false
                      scrubStartTapeX = targetTapeX()
                      lastScrubTapeX = scrubStartTapeX
                      const offMove = target.on("pointermove", mv => {
                        if (!scrubPressed) return
                        if (!scrubActive && Math.abs(mv.translation.x) > 5) {
                          scrubActive = true
                          setTapeScrubbing(true)
                          itemPress.fsm.setPressed(false)
                        }
                        if (scrubActive) {
                          const step = stepPx()
                          const win = tapeWindow()
                          const minX = (centerIndex() - (win.pages.length - 1)) * step
                          const maxX = centerIndex() * step
                          lastScrubTapeX = Math.max(minX, Math.min(maxX, scrubStartTapeX + mv.translation.x))
                          tapeX.set(lastScrubTapeX)
                        }
                      })
                      const offUp = target.on("pointerup", finishScrub)
                      const offCancel = target.on("pointercancel", finishScrub)
                      sessionCleanup = () => { offMove(); offUp(); offCancel() }
                    }),
                  ]
                })

                return (
                  <Layers class="group" width={slotWidth()} height={slotHeight()}>
                    <Show
                      when={isSlotEditing()}
                      fallback={
                        <>
                          <Rect
                            sizing="matchParent"
                            class={paginationItemVariants({ size: size(), state: itemState() })}
                            cursor={isDisabled() ? "default" : tapeScrubbing() ? "grabbing" : "pointer"}
                            accessibility={() => ({
                              role: "button",
                              label: `Page ${pageNum}`,
                              selected: isActive(),
                              current: isActive() ? "page" : undefined,
                              disabled: isDisabled(),
                              onPress: () => (isActive() && inlineEditEnabled() ? beginInlineEdit() : ctrl().goTo(pageNum)),
                            })}
                            interact={[itemPress, slotScrubInteract]}
                          />
                          <Row sizing="matchParent" align="center" justify="center" pointerEvents="none">
                            <Text
                              text={String(pageNum)}
                              accessibility={false}
                              class={paginationItemLabelVariants({ size: size(), state: itemState() })}
                            />
                          </Row>
                        </>
                      }
                    >
                      <PaginationInlineInput
                        size={size}
                        maxDigits={() => String(total()).length}
                        value={ctrl().draft}
                        onChange={ctrl().setDraft}
                        onCommit={ctrl().commitEdit}
                        onCancel={ctrl().cancelEdit}
                      />
                    </Show>
                  </Layers>
                )
              }}
            </For>
          </Row>
        </Row>
      </Layers>
    </Row>
  )
}
