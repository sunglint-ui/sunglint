import type { ExitScope, HostNode } from "./tree-nodes"

/** A detached host can start another mount. Each mount owns exactly one cleanup. */
export type HostLifecycleState<S> =
  | { readonly kind: "mounted" }
  | { readonly kind: "retained"; readonly claims: readonly S[] }
  | { readonly kind: "detached" }

export type HostLifecycleEvent<S> =
  | { readonly type: "mount" }
  | { readonly type: "retain"; readonly scope: S }
  | { readonly type: "release"; readonly scope: S; readonly restore: boolean }
  | { readonly type: "dispose" }

export type HostLifecycleEffect = "startExit" | "reverseExit" | "cleanup" | "reattach"
type Step<S> = { readonly state: HostLifecycleState<S>; readonly effects: readonly HostLifecycleEffect[] }

// Common states and edges are shared. Only retained hosts need an ordered set of claims.
export const MOUNTED: HostLifecycleState<never> = { kind: "mounted" }
const detached: HostLifecycleState<never> = { kind: "detached" }
const unmount: Step<never> = { state: detached, effects: ["cleanup"] }
const remount: Step<never> = { state: MOUNTED, effects: ["reattach"] }
const reverse: Step<never> = { state: MOUNTED, effects: ["reverseExit"] }
const settled: Step<never> = { state: MOUNTED, effects: [] }
const start: readonly HostLifecycleEffect[] = ["startExit"]
const none: readonly HostLifecycleEffect[] = []

/** The first claim starts a physical exit. Only restoring the last claim can reverse it. */
export function stepHostLifecycle<S>(state: HostLifecycleState<S>, event: HostLifecycleEvent<S>): Step<S> {
  if (state.kind === "detached") return event.type === "mount" ? remount : { state, effects: none }
  switch (event.type) {
    case "dispose": return unmount
    case "mount": break
    case "retain": {
      if (state.kind === "mounted") return { state: { kind: "retained", claims: [event.scope] }, effects: start }
      if (state.claims.includes(event.scope)) break
      return { state: { kind: "retained", claims: [...state.claims, event.scope] }, effects: none }
    }
    case "release": {
      if (state.kind !== "retained") break
      const index = state.claims.indexOf(event.scope)
      if (index < 0) break
      if (state.claims.length === 1) return event.restore ? reverse : settled
      const claims = state.claims.slice()
      claims.splice(index, 1)
      return { state: { kind: "retained", claims }, effects: none }
    }
  }
  return { state, effects: none }
}

export function finishHostExitTrack(node: HostNode): void {
  const state = node.lifetime
  if (state?.kind === "retained") for (const scope of state.claims) scope.transitions.delete(node)
}

/** Publish ownership before any transition callback can re-enter the tree. */
export function advanceHost(node: HostNode, event: HostLifecycleEvent<ExitScope>): HostLifecycleEffect | undefined {
  const previous = node.lifetime ?? MOUNTED
  const { state, effects } = stepHostLifecycle(previous, event)
  if (effects[0] === "cleanup") finishHostExitTrack(node)
  if (state !== previous) node.lifetime = state === MOUNTED ? undefined : state
  return effects[0]
}

/**
 * A slot owns at most one publisher. Its object identity is the generation.
 * The reactive graph already owns dirty state and observer counts. Only the graph
 * can signal the last unsubscribe. Never infer that from the number of reads.
 */
export type PublisherSlotEvent<P> = {
  readonly type: "install" | "release" | "resume"
  readonly publisher: P
}
export type PublisherSlotEffect = "retire" | "retry"

const retire: readonly PublisherSlotEffect[] = ["retire"]
const retry: readonly PublisherSlotEffect[] = ["retry"]
const discard: readonly PublisherSlotEffect[] = ["retire", "retry"]
const ready: readonly PublisherSlotEffect[] = []

export function stepPublisherSlot<P>(
  current: P | undefined, { type, publisher }: PublisherSlotEvent<P>,
): { state: P | undefined; effects: readonly PublisherSlotEffect[] } {
  switch (type) {
    case "install":
      if (current === undefined) return { state: publisher, effects: ready }
      return { state: current, effects: current === publisher ? ready : discard }
    case "release":
      return current === publisher ? { state: undefined, effects: retire } : { state: current, effects: ready }
    case "resume":
      return { state: current, effects: current === publisher ? ready : retry }
  }
}
