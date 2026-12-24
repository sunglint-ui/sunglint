interface ModalFrame<M, E> {
  readonly node: M
  readonly restore?: E
}

export type FocusModelState<M, E> =
  | {
      readonly kind: "active"
      readonly keyboard: boolean
      readonly active?: E
      readonly blurred: boolean
      readonly modals: readonly ModalFrame<M, E>[]
    }
  | { readonly kind: "disposed"; readonly active?: never; readonly modals: readonly never[] }

export const initialFocusModelState: FocusModelState<never, never> = {
  kind: "active", keyboard: true, blurred: false, modals: [],
}

interface FocusCandidates<E> {
  canFocus(entry: E): boolean
  first(): E | undefined
}

export type FocusModelEvent<M, E> =
  | { readonly type: "focus"; readonly entry?: E; readonly origin?: "pointer" | "keyboard" }
  | { readonly type: "activate"; readonly entry?: E }
  | { readonly type: "keyboard" }
  | { readonly type: "blur" | "remove"; readonly entry: E }
  | { readonly type: "surface-focus"; readonly candidates: FocusCandidates<E>; readonly suppressDefault: boolean }
  | { readonly type: "surface-blur" }
  | { readonly type: "reconcile"; readonly modals: readonly M[]; readonly candidates: FocusCandidates<E>; readonly surfaceFocused: () => boolean }
  | { readonly type: "dispose" }

export type FocusEffect = "focus-surface" | "blur-surface"
interface FocusStep<M, E> {
  readonly state: FocusModelState<M, E>
  readonly effects: readonly FocusEffect[]
}

const noEffects: readonly FocusEffect[] = []
const requestFocus: readonly FocusEffect[] = ["focus-surface"]
const requestBlur: readonly FocusEffect[] = ["blur-surface"]
const disposed: FocusStep<never, never> = { state: { kind: "disposed", modals: [] }, effects: noEffects }

/** The surface owns its focus bit. A focus request is not an acknowledgement. */
export function publishedFocus<M, E>(state: FocusModelState<M, E>, surfaceFocused: boolean): E | undefined {
  return state.kind === "active" && !state.blurred && surfaceFocused ? state.active : undefined
}

/**
 * One logical transition per event. Candidate queries are read-only and lazy so a stable
 * modal stack checks just the active entry, without materializing a focus order.
 */
export function stepFocusModel<M, E>(
  state: FocusModelState<M, E>, event: FocusModelEvent<M, E>,
): FocusStep<M, E> {
  if (state.kind === "disposed") return disposed
  let { active, keyboard, blurred, modals } = state
  let effects = noEffects
  switch (event.type) {
    case "dispose": return disposed
    case "focus":
      effects = requestFocus
      if (event.origin) keyboard = event.origin === "keyboard"
      active = event.entry
      blurred = false
      break
    case "activate":
      active = event.entry
      blurred = false
      break
    case "keyboard":
      keyboard = true
      break
    case "blur":
      if (active === event.entry) {
        active = undefined
        blurred = false
        if (!modals.length) effects = requestBlur
      }
      break
    case "remove":
      if (modals.some(frame => frame.restore === event.entry)) {
        modals = modals.map(frame => frame.restore === event.entry ? { node: frame.node } : frame)
      }
      if (active === event.entry) {
        active = undefined
        blurred = false
      }
      break
    case "surface-blur":
      blurred = active !== undefined
      break
    case "surface-focus":
      if (active === undefined || !event.candidates.canFocus(active)) {
        active = event.suppressDefault ? undefined : event.candidates.first()
      }
      blurred = false
      break
    case "reconcile": {
      const next = event.modals
      const oldTop = modals.at(-1)?.node
      const top = next.at(-1)
      let shared = 0
      while (shared < next.length && modals[shared]?.node === next[shared]) shared++
      // Popping a suffix restores the entry saved by its outermost frame.
      const restore = shared === modals.length ? active : modals[shared].restore
      if (shared !== modals.length || shared !== next.length) {
        const stack = modals.slice(0, shared)
        for (let i = shared; i < next.length; i++) stack.push({ node: next[i], restore: i === shared ? restore : undefined })
        modals = stack
      }
      if (oldTop !== top) {
        if (top !== undefined) {
          effects = requestFocus
          // A newly opened modal keeps the prior focus only as its restoration target.
          active = shared === next.length && restore !== undefined && event.candidates.canFocus(restore)
            ? restore : event.candidates.first()
        } else {
          active = event.surfaceFocused() && restore !== undefined && event.candidates.canFocus(restore) ? restore : undefined
        }
        blurred = false
      } else if (active !== undefined && !event.candidates.canFocus(active)) {
        active = top !== undefined ? event.candidates.first() : undefined
        blurred = false
      }
      break
    }
  }
  const unchanged = state.active === active && state.keyboard === keyboard &&
    state.blurred === blurred && state.modals === modals
  return { state: unchanged ? state : { kind: "active", active, keyboard, blurred, modals }, effects }
}
