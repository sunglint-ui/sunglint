/** @jsxImportSource @sunglint/ui */
import {
  Row, createContext, createSignal, onCleanup,
  type Child, type ClassValue, type FocusHandle, type KeyInputEvent, type OverlayAnchor, type Point,
  type StyleVars, type ViewId,
} from "@sunglint/ui"
import type { PressEvent } from "./fsm"

/**
 * Activation handed from a wrapper (`DialogClose`, `DropdownMenuTrigger`, …) to the button it wraps.
 * A button activates through pointer, keyboard, and assistive press, none of which the wrapper can
 * observe from outside, so the button runs the wrapper's action itself.
 */
export interface ActivationDelegate {
  readonly activate: (event?: PressEvent) => void
  readonly onKeyDown: (event: KeyInputEvent) => boolean | void
  readonly expanded: () => boolean | undefined
  /** Focus handle the wrapper needs bound to whichever host is focusable. */
  readonly focusRef: FocusHandle | undefined
  /** Called once by each descendant button that takes over activation. */
  readonly claim: () => void
  /** Marks a click the button already handled, keyed by the gesture's `canvasPosition`. */
  readonly consumeClick: (gesture: Point) => void
}

export const ActivationContext = createContext<ActivationDelegate | undefined>(undefined)

export interface ActivationWrapperProps {
  readonly id?: ViewId
  readonly anchorRef?: OverlayAnchor
  readonly focusRef?: FocusHandle
  readonly class?: ClassValue
  readonly vars?: StyleVars
  readonly disabled?: boolean
  readonly expanded?: boolean
  /** Accessible name used only when no child button claims activation. */
  readonly ariaLabel: string
  readonly onActivate: (event?: PressEvent) => void
  /** Extra trigger keys. Return `true` when handled. */
  readonly onTriggerKey?: (event: KeyInputEvent) => boolean | void
  readonly children: Child
}

/**
 * Two states: `claimed` (a child button is the only focusable, accessible control) and
 * `unclaimed` (the wrapper itself is that control).
 */
export function ActivationWrapper(props: ActivationWrapperProps): Child {
  const [claims, setClaims] = createSignal(0)
  const claimed = () => claims() > 0

  const activate = (event?: PressEvent): void => {
    if (!props.disabled) props.onActivate(event)
  }
  const triggerKey = (event: KeyInputEvent): boolean | void => {
    if (!props.disabled) return props.onTriggerKey?.(event)
  }

  // Every node on one click's bubble path receives the same `canvasPosition` object.
  const consumed = new WeakSet<Point>()

  const delegate: ActivationDelegate = {
    activate,
    onKeyDown: triggerKey,
    expanded: () => props.expanded,
    get focusRef() { return props.focusRef },
    consumeClick(gesture) { consumed.add(gesture) },
    claim() {
      setClaims(n => n + 1)
      onCleanup(() => setClaims(n => n - 1))
    },
  }

  return (
    <ActivationContext.Provider value={delegate}>
      <Row
        id={props.id}
        anchorRef={props.anchorRef}
        focusRef={claimed() ? undefined : props.focusRef}
        tabIndex={claimed() || props.disabled ? undefined : 0}
        class={props.class}
        vars={props.vars}
        accessibility={claimed() ? undefined : () => ({
          role: "button",
          label: props.ariaLabel,
          disabled: Boolean(props.disabled),
          expanded: props.expanded,
          onPress: () => activate({ source: "programmatic" }),
        })}
        onClick={event => {
          if (!consumed.has(event.canvasPosition)) activate()
        }}
        onKeyDown={event => {
          if (claimed() || triggerKey(event) === true) return
          if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
            event.preventDefault()
            activate({ source: "keyboard" })
          }
        }}
      >
        {props.children}
      </Row>
    </ActivationContext.Provider>
  )
}
