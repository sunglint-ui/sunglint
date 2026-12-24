import type { PointerButton } from "./events"

/**
 * Discriminated pointer capture ownership state machine for `PointerSession`.
 * Makes invalid combinations (captured while disposed, unowned touch-pair fingers,
 * overlapping single + touch-pair captures) unrepresentable by construction.
 */
export type PointerCaptureState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "single"
      readonly pointerId: number
      readonly button: PointerButton
      readonly touchScrollActive: boolean
      readonly hasTarget: boolean
    }
  | {
      readonly kind: "touch-pair"
      readonly idA: number
      readonly idB: number
    }
  | {
      readonly kind: "touch-residual"
      readonly pointerId: number
    }
  | { readonly kind: "disposed" }

export type PointerCaptureEvent =
  | {
      readonly type: "begin-single"
      readonly pointerId: number
      readonly button: PointerButton
      readonly touchScrollActive: boolean
      readonly hasTarget: boolean
    }
  | { readonly type: "handoff-touch-scroll"; readonly pointerId: number }
  | { readonly type: "begin-touch-pair"; readonly idA: number; readonly idB: number }
  | { readonly type: "end-single"; readonly pointerId: number; readonly button: PointerButton }
  | { readonly type: "end-touch-finger"; readonly pointerId: number; readonly phase: "end" | "cancel" }
  | { readonly type: "cancel-pointer"; readonly pointerId: number }
  | { readonly type: "cancel-all" }
  | { readonly type: "dispose" }

export type PointerCaptureEffect =
  | { readonly kind: "cancel-single-target"; readonly pointerId: number }
  | { readonly kind: "capture-host-pointer"; readonly pointerId: number }
  | { readonly kind: "release-host-pointer"; readonly pointerId: number }
  | { readonly kind: "end-touch-pair"; readonly phase: "end" | "cancel" }

export interface PointerCaptureStep {
  readonly state: PointerCaptureState
  readonly effects: readonly PointerCaptureEffect[]
  readonly accepted: boolean
}

export const idlePointerCapture: PointerCaptureState = { kind: "idle" }
export const disposedPointerCapture: PointerCaptureState = { kind: "disposed" }

export function capturedPointerId(state: PointerCaptureState): number | undefined {
  switch (state.kind) {
    case "single":
    case "touch-residual":
      return state.pointerId
    case "touch-pair":
      return state.idA
    default:
      return undefined
  }
}

export function capturedPointerButton(state: PointerCaptureState): PointerButton | undefined {
  switch (state.kind) {
    case "single":
      return state.button
    case "touch-pair":
    case "touch-residual":
      return 0
    default:
      return undefined
  }
}

export function isPointerCaptured(state: PointerCaptureState, pointerId: number): boolean {
  switch (state.kind) {
    case "single":
    case "touch-residual":
      return state.pointerId === pointerId
    case "touch-pair":
      return state.idA === pointerId || state.idB === pointerId
    default:
      return false
  }
}

export function capturedButtonForPointer(state: PointerCaptureState, pointerId: number): PointerButton | undefined {
  switch (state.kind) {
    case "single":
      return state.pointerId === pointerId ? state.button : undefined
    case "touch-pair":
      return state.idA === pointerId || state.idB === pointerId ? 0 : undefined
    case "touch-residual":
      return state.pointerId === pointerId ? 0 : undefined
    default:
      return undefined
  }
}

function cancelAllEffects(state: PointerCaptureState): PointerCaptureEffect[] {
  switch (state.kind) {
    case "single": {
      const effects: PointerCaptureEffect[] = [{ kind: "release-host-pointer", pointerId: state.pointerId }]
      if (state.hasTarget && !state.touchScrollActive) {
        effects.push({ kind: "cancel-single-target", pointerId: state.pointerId })
      }
      return effects
    }
    case "touch-pair":
      return [
        { kind: "release-host-pointer", pointerId: state.idA },
        { kind: "release-host-pointer", pointerId: state.idB },
        { kind: "end-touch-pair", phase: "cancel" },
      ]
    case "touch-residual":
      return [{ kind: "release-host-pointer", pointerId: state.pointerId }]
    default:
      return []
  }
}

/**
 * Pure total transition function for `PointerSession` capture ownership.
 * Exhaustively verified via BFS Safety and Tarjan SCC Liveness model checking.
 */
export function stepPointerCapture(state: PointerCaptureState, event: PointerCaptureEvent): PointerCaptureStep {
  if (state.kind === "disposed") {
    return { state, effects: [], accepted: false }
  }

  switch (event.type) {
    case "begin-single": {
      if (state.kind !== "idle") return { state, effects: [], accepted: false }
      return {
        state: {
          kind: "single",
          pointerId: event.pointerId,
          button: event.button,
          touchScrollActive: event.touchScrollActive,
          hasTarget: event.hasTarget,
        },
        effects: [{ kind: "capture-host-pointer", pointerId: event.pointerId }],
        accepted: true,
      }
    }

    case "handoff-touch-scroll": {
      if (state.kind !== "single" || state.pointerId !== event.pointerId || state.touchScrollActive) {
        return { state, effects: [], accepted: false }
      }
      return {
        state: { ...state, touchScrollActive: true },
        effects: state.hasTarget ? [{ kind: "cancel-single-target", pointerId: state.pointerId }] : [],
        accepted: true,
      }
    }

    case "begin-touch-pair": {
      if ((state.kind !== "idle" && state.kind !== "single" && state.kind !== "touch-residual") || event.idA === event.idB) {
        return { state, effects: [], accepted: false }
      }
      const effects: PointerCaptureEffect[] = []
      let alreadyA = false
      let alreadyB = false
      let cancelSingleId: number | undefined
      if (state.kind === "single") {
        if (state.pointerId === event.idA) alreadyA = true
        else if (state.pointerId === event.idB) alreadyB = true
        else effects.push({ kind: "release-host-pointer", pointerId: state.pointerId })
        if (state.hasTarget && !state.touchScrollActive) {
          cancelSingleId = state.pointerId
        }
      } else if (state.kind === "touch-residual") {
        if (state.pointerId === event.idA) alreadyA = true
        else if (state.pointerId === event.idB) alreadyB = true
        else effects.push({ kind: "release-host-pointer", pointerId: state.pointerId })
      }
      // Synchronize host captures BEFORE invoking any user `pointercancel` callback so a re-entrant
      // `dispose()` or `cancel()` observes exact 1-to-1 capture/release balance.
      if (!alreadyA) effects.push({ kind: "capture-host-pointer", pointerId: event.idA })
      if (!alreadyB) effects.push({ kind: "capture-host-pointer", pointerId: event.idB })
      if (cancelSingleId !== undefined) effects.push({ kind: "cancel-single-target", pointerId: cancelSingleId })
      return {
        state: { kind: "touch-pair", idA: event.idA, idB: event.idB },
        effects,
        accepted: true,
      }
    }

    case "end-single": {
      if (state.kind !== "single" || state.pointerId !== event.pointerId || state.button !== event.button) {
        return { state, effects: [], accepted: false }
      }
      return {
        state: idlePointerCapture,
        effects: [{ kind: "release-host-pointer", pointerId: state.pointerId }],
        accepted: true,
      }
    }

    case "end-touch-finger": {
      if (state.kind === "touch-pair") {
        if (state.idA !== event.pointerId && state.idB !== event.pointerId) {
          return { state, effects: [], accepted: false }
        }
        const remaining = state.idA === event.pointerId ? state.idB : state.idA
        return {
          state: { kind: "touch-residual", pointerId: remaining },
          effects: [
            { kind: "release-host-pointer", pointerId: event.pointerId },
            { kind: "end-touch-pair", phase: event.phase },
          ],
          accepted: true,
        }
      }
      if (state.kind === "touch-residual" && state.pointerId === event.pointerId) {
        return {
          state: idlePointerCapture,
          effects: [{ kind: "release-host-pointer", pointerId: state.pointerId }],
          accepted: true,
        }
      }
      return { state, effects: [], accepted: false }
    }

    case "cancel-pointer": {
      if (state.kind === "single" && state.pointerId === event.pointerId) {
        const effects: PointerCaptureEffect[] = [{ kind: "release-host-pointer", pointerId: state.pointerId }]
        if (state.hasTarget && !state.touchScrollActive) {
          effects.push({ kind: "cancel-single-target", pointerId: state.pointerId })
        }
        return { state: idlePointerCapture, effects, accepted: true }
      }
      if (state.kind === "touch-pair" || state.kind === "touch-residual") {
        return stepPointerCapture(state, { type: "end-touch-finger", pointerId: event.pointerId, phase: "cancel" })
      }
      return { state, effects: [], accepted: false }
    }

    case "cancel-all": {
      if (state.kind === "idle") return { state, effects: [], accepted: false }
      return { state: idlePointerCapture, effects: cancelAllEffects(state), accepted: true }
    }

    case "dispose":
      return { state: disposedPointerCapture, effects: cancelAllEffects(state), accepted: true }
  }
}
