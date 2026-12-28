import { stepPublisherSlot, type PublisherSlotEvent } from "./lifecycle"
import type { EffectQueue } from "./effects"
import type { Child } from "./views"

export type Accessor<T> = () => T
export type Setter<T> = {
  (value: Exclude<T, Function>): T
  (value: (prev: T) => T): T
  (value: T | ((prev: T) => T)): T
}
export type SignalTuple<T> = readonly [get: Accessor<T>, set: Setter<T>]

export interface SignalOptions<T> {
  /** Custom equality predicate, or `false` to always notify on write. Defaults to `Object.is`. */
  equals?: false | ((prev: T, next: T) => boolean)
}

const CLEAN = 0
const CHECK = 1
const DIRTY = 2
const DISPOSED = 3
type NodeState = typeof CLEAN | typeof CHECK | typeof DIRTY | typeof DISPOSED

interface SourceNode {
  observer: Observer | null
  observers: Set<Observer> | null
  onUnsubscribe?: () => void
}

abstract class ReactiveSource implements SourceNode {
  observer: Observer | null = null
  observers: Set<Observer> | null = null
  onUnsubscribe: (() => void) | undefined

  constructor(onUnsubscribe?: () => void) {
    this.onUnsubscribe = onUnsubscribe
  }
}

class SignalSource<T> extends ReactiveSource {
  value: T
  readonly equals: false | ((prev: T, next: T) => boolean)

  constructor(value: T, equals: false | ((prev: T, next: T) => boolean)) {
    super(undefined)
    this.value = value
    this.equals = equals
  }
}

/** What a computation and an `Observation` share: the sources they read, in read order. */
interface Tracker {
  /** The signals and memos this observer read, in read order. */
  sources: SourceNode[]
  /** While running: how many of `sources` this run has read again, in the same order as the last run. */
  sourceIndex: number
  /** Set while it runs, so notifications from sources it has not read again yet can be told apart. */
  running?: boolean
}

const emptySources: SourceNode[] = []

/** Shared monomorphic tracker base so `Observation`, `ReactiveOwner`, and `Computation` occupy identical slot offsets in Bun AOT. */
abstract class TrackerNode implements Tracker {
  readonly kind: "memo" | "render" | "effect" | "observation" | "owner"
  sources: SourceNode[]
  sourceIndex = 0
  running = false

  constructor(kind: "memo" | "render" | "effect" | "observation" | "owner", sources: SourceNode[]) {
    this.kind = kind
    this.sources = sources
  }
}

class ReactiveOwner extends TrackerNode implements Owner {
  parent: Owner | undefined
  children: Owner[] | undefined = undefined
  cleanups: (() => void)[] | undefined = undefined
  context: Map<symbol, unknown> | undefined
  effectQueue: EffectQueue | undefined
  errorHandler: ((error: unknown) => void) | undefined
  syncErrorScope: boolean
  disposed = false

  constructor(
    parent: Owner | undefined,
    context: Map<symbol, unknown> | undefined,
    effectQueue: EffectQueue | undefined,
    errorHandler: ((error: unknown) => void) | undefined = undefined,
    syncErrorScope = false,
    kind: "memo" | "render" | "effect" | "owner" = "owner",
    sources: SourceNode[] = emptySources,
  ) {
    super(kind, sources)
    this.parent = parent
    this.context = context
    this.effectQueue = effectQueue
    this.errorHandler = errorHandler
    this.syncErrorScope = syncErrorScope
  }
}

class Computation extends ReactiveOwner implements ComputationNode {
  declare readonly kind: "memo" | "render" | "effect"
  observer: Observer | null = null
  observers: Set<Observer> | null = null
  onUnsubscribe: (() => void) | undefined = undefined
  fn: (prev: unknown) => unknown
  readonly equals: false | ((prev: unknown, next: unknown) => boolean)
  value: unknown
  state: NodeState
  scheduled = false
  computed = false

  constructor(
    kind: "memo" | "render" | "effect",
    parent: Owner | undefined,
    fn: (prev: unknown) => unknown,
    equals: false | ((prev: unknown, next: unknown) => boolean),
    value: unknown,
    state: NodeState,
  ) {
    super(parent, parent?.context, parent?.effectQueue, undefined, false, kind, [])
    this.fn = fn
    this.equals = equals
    this.value = value
    this.state = state
  }
}

type Observer = ComputationNode | Observation

export interface Owner {
  parent?: Owner
  children?: Owner[]
  cleanups?: (() => void)[]
  context?: Map<symbol, unknown>
  effectQueue?: EffectQueue
  errorHandler?: (error: unknown) => void
  /** True while `catchError(fn, handler)` is executing `fn` synchronously on the call stack. */
  syncErrorScope?: boolean
  disposed: boolean
}

interface ComputationNode extends Owner, SourceNode, Tracker {
  readonly kind: "memo" | "render" | "effect"
  fn: (prev: unknown) => unknown
  readonly equals: false | ((prev: unknown, next: unknown) => boolean)
  value: unknown
  state: NodeState
  scheduled?: boolean
  computed?: boolean
}

let activeOwner: Owner | undefined
let activeObserver: Observer | null = null
let flushingRender = false
let runningEffects = 0
let deferredFlushScheduled = false
let trackCount = 0
/** The observations a `batch()` will notify when it ends, each with the sources that notified it. */
let batched: Map<Observation, SourceNode | SourceNode[]> | undefined
const pendingObservations = new Map<Observation, SourceNode | SourceNode[]>()
let providerChildrenHook: ((read: () => Child) => Child) | undefined
const pendingRenderEffects: ComputationNode[] = []
const pendingStandaloneEffects: ComputationNode[] = []

/**
 * @internal Register how `ReactiveContext.Provider` mounts its children inside a mounted scene tree so dynamic
 * expressions inside a Provider stay reactive and retain the Provider's context scope.
 */
export function setProviderChildrenHook(hook: ((read: () => Child) => Child) | undefined): void {
  providerChildrenHook = hook
}

function defaultEquals(a: unknown, b: unknown): boolean {
  return Object.is(a, b)
}

function attachToOwner(owner: Owner | undefined, child: Owner): void {
  if (!owner) return
  if (owner.disposed) {
    disposeOwner(child)
    return
  }
  const list = owner.children ??= []
  list.push(child)
}

// Keep the common single subscription inline. A Set preserves insertion order when more readers join, and its live
// iteration skips readers that leave and visits readers that join.
function hasObserver(source: SourceNode, observer: Observer): boolean {
  return source.observer === observer || (source.observers !== null && source.observers.has(observer))
}

function addObserver(source: SourceNode, observer: Observer): void {
  if (source.observers !== null) source.observers.add(observer)
  else if (source.observer === null) source.observer = observer
  else if (source.observer !== observer) shareObservers(source, source.observer).add(observer)
}

function shareObservers(source: SourceNode, first: Observer): Set<Observer> {
  source.observer = null
  return source.observers = new Set([first])
}

function removeObserver(source: SourceNode, observer: Observer): void {
  if (source.observers !== null) {
    // A live iteration can still see new readers after the last one leaves.
    if (!source.observers.delete(observer) || source.observers.size) return
  } else if (source.observer === observer) source.observer = null
  else return
  source.onUnsubscribe?.()
}

function visitMemoObservers(source: SourceNode, confirm: boolean): void {
  let observers = source.observers
  if (observers === null) {
    const single = source.observer
    if (single === null) return
    // Marking a memo can reach a user effect whose queue synchronously wakes its host.
    // Keep the live iteration when that callback can subscribe or remove readers during a batch.
    const mayWake = single.kind === "memo" || (single.kind === "effect" && single.effectQueue)
    if (!batched || !mayWake) {
      if (confirm) confirmChange(single, source)
      else markDownstream(single, CHECK, source)
      return
    }
    observers = shareObservers(source, single)
  }
  for (const observer of batched ? observers : [...observers]) {
    if (confirm) confirmChange(observer, source)
    else markDownstream(observer, CHECK, source)
  }
}

function dropSourcesFrom(node: Tracker & Observer, from: number): void {
  const sources = node.sources
  for (let i = from; i < sources.length; i++) removeObserver(sources[i], node)
  sources.length = from
}

function unsubscribeSources(node: ComputationNode): void {
  dropSourcesFrom(node, 0)
  node.sourceIndex = 0
}

function cleanOwnerChildren(owner: Owner): void {
  const children = owner.children
  if (children && children.length > 0) {
    owner.children = undefined
    for (let i = children.length - 1; i >= 0; i--) {
      disposeOwner(children[i])
    }
  }
  const cleanups = owner.cleanups
  if (cleanups && cleanups.length > 0) {
    owner.cleanups = undefined
    for (let i = cleanups.length - 1; i >= 0; i--) {
      untracked(cleanups[i])
    }
  }
}

export function disposeOwner(owner: Owner): void {
  if (owner.disposed) return
  owner.disposed = true
  if (owner instanceof Computation) {
    owner.state = DISPOSED
    unsubscribeSources(owner)
    owner.observers?.clear()
    owner.observer = null
    owner.observers = null
  }
  cleanOwnerChildren(owner)
}

/**
 * A re-run keeps the subscriptions of every source it reads again in the same order, which is almost always all of
 * them, and only touches the observer sets once its reads diverge from the previous run.
 */
function trackSource(source: SourceNode): void {
  const observer = activeObserver
  if (!observer) return
  trackCount++
  const sources = observer.sources
  const index = observer.sourceIndex
  if (sources[index] === source) {
    observer.sourceIndex = index + 1
    return
  }
  if (index > 0 && sources[index - 1] === source) return
  if (hasObserver(source, observer)) {
    const existing = sources.indexOf(source)
    // Read twice in this run: nothing to do.
    if (existing >= 0 && existing < index) return
    // Subscribed by the last run at a later position: keep this subscription intact so `onUnsubscribe` does not fire.
    if (existing >= index) {
      sources[existing] = sources[index]
      sources[index] = source
      dropSourcesFrom(observer, index + 1)
      observer.sourceIndex = index + 1
      return
    }
  }
  // The reads diverged: the remaining old subscriptions are re-added below if this run reads them again.
  dropSourcesFrom(observer, index)
  addObserver(source, observer)
  sources.push(source)
  observer.sourceIndex = index + 1
}

function scheduleEffect(node: ComputationNode): void {
  if (node.state === DISPOSED || node.scheduled) return
  node.scheduled = true
  if (node.kind === "render") {
    pendingRenderEffects.push(node)
    return
  }
  const queue = node.effectQueue
  if (queue) {
    queue.schedule(() => {
      if (node.state !== DISPOSED) updateIfNecessary(node)
      else node.scheduled = false
    })
  } else {
    pendingStandaloneEffects.push(node)
  }
}

/**
 * Whether a running computation is still subscribed to `source` only from its previous run. It reads `source` again
 * after this write, so the write must not re-trigger it, as if it had unsubscribed first.
 */
function staleSubscription(observer: Tracker, source: SourceNode): boolean {
  if (!observer.running) return false
  const index = observer.sources.indexOf(source)
  return index < 0 || index >= observer.sourceIndex
}

/**
 * Tell an observation that a source it read changed. Inside a batch the observation waits for the batch to end and
 * then runs only if it still reads one of the sources that notified it.
 */
function notifyObservation(observation: Observation, source: SourceNode): void {
  if (staleSubscription(observation, source)) return
  if (!batched) {
    observation.invalidate()
    return
  }
  const queued = batched.get(observation)
  if (queued === undefined) batched.set(observation, source)
  else if (queued === source) return
  else if (Array.isArray(queued)) {
    if (!queued.includes(source)) queued.push(source)
  } else batched.set(observation, [queued, source])
}

function markDownstream(node: Observer, state: typeof CHECK | typeof DIRTY, source: SourceNode): void {
  if (node.kind === "observation") {
    notifyObservation(node, source)
    return
  }
  if (node.state === DISPOSED) return
  if (staleSubscription(node, source)) return
  if (node.state >= state) {
    if (node.kind !== "memo" && !node.scheduled) scheduleEffect(node)
    return
  }
  node.state = state
  if (node.kind === "memo") {
    visitMemoObservers(node, false)
  } else {
    scheduleEffect(node)
  }
}

function confirmChange(observer: Observer, source: SourceNode): void {
  if (observer.kind === "observation") notifyObservation(observer, source)
  else if (observer.state < DIRTY && !staleSubscription(observer, source)) {
    observer.state = DIRTY
    if (observer.kind === "memo") visitMemoObservers(observer, false)
    else scheduleEffect(observer)
  }
}

function findErrorOwner(start: Owner | undefined): Owner | undefined {
  let current = start
  while (current) {
    if (!current.disposed && current.errorHandler) return current
    current = current.parent
  }
  return undefined
}

function handleError(error: unknown, start: Owner | undefined): boolean {
  let current = start
  let err: unknown = error
  while (current) {
    if (!current.disposed && current.errorHandler) {
      if (current.syncErrorScope) throw err
      const handler = current.errorHandler
      try {
        untracked(() => handler(err))
        return true
      } catch (nextError) {
        err = nextError
      }
    }
    current = current.parent
  }
  if (err !== error) throw err
  return false
}

function runComputation(node: ComputationNode): void {
  if (node.state === DISPOSED) return
  cleanOwnerChildren(node)
  node.sourceIndex = 0
  node.state = CLEAN

  const prevOwner = activeOwner
  const prevObserver = activeObserver
  activeOwner = node
  activeObserver = node
  let nextValue: unknown
  let failed = false
  let failure: unknown
  node.running = true
  try {
    nextValue = node.fn(node.value)
  } catch (error) {
    failed = true
    failure = error
  } finally {
    node.running = false
    activeOwner = prevOwner
    activeObserver = prevObserver
    // Sources the last run read and this one did not.
    if (node.sources.length > node.sourceIndex) dropSourcesFrom(node, node.sourceIndex)
  }

  if (failed) {
    cleanOwnerChildren(node)
    if (node.kind === "memo") node.state = DIRTY
    const errorOwner = findErrorOwner(node)
    // If an enclosing `catchError` is currently on the JS call stack, rethrow so setup aborts cleanly into its `catch`.
    if (errorOwner && !errorOwner.syncErrorScope && handleError(failure, errorOwner)) return
    throw failure
  }

  if (node.kind === "memo") {
    const prev = node.value
    const changed = node.equals === false || !node.computed || !node.equals(prev, nextValue)
    node.computed = true
    node.value = nextValue
    if (changed) visitMemoObservers(node, true)
  } else {
    node.value = nextValue
  }
}

function updateIfNecessary(node: ComputationNode): void {
  if (node.state === DISPOSED || node.state === CLEAN) {
    node.scheduled = false
    return
  }
  if (node.state === CHECK) {
    try {
      const sources = node.sources
      for (let i = 0; i < sources.length; i++) {
        const source = sources[i] as Partial<ComputationNode>
        if (source.kind === "memo") {
          updateIfNecessary(source as ComputationNode)
          if ((node.state as NodeState) === DIRTY) break
        }
      }
    } catch (error) {
      node.scheduled = false
      throw error
    }
  }
  node.scheduled = false
  if (node.state === DIRTY) {
    runComputation(node)
  } else if (node.state === CHECK) {
    node.state = CLEAN
  }
}

function runEffectInitial(node: ComputationNode): void {
  runningEffects++
  try {
    runComputation(node)
  } finally {
    runningEffects--
    if (runningEffects === 0 && !flushingRender && !batched && deferredFlushScheduled) {
      deferredFlushScheduled = false
      flushReactive()
    } else if (runningEffects === 0) {
      deferredFlushScheduled = false
    }
  }
}

/**
 * Run scheduled render effects, then standalone effects. Every render effect that is due runs before the next
 * standalone effect, including those that a standalone effect's writes schedule.
 */
function flushReactive(): void {
  if (flushingRender) return
  flushingRender = true
  let i = 0
  let j = 0
  let threw = true
  try {
    while (true) {
      const node = i < pendingRenderEffects.length ? pendingRenderEffects[i++]
        : j < pendingStandaloneEffects.length ? pendingStandaloneEffects[j++] : undefined
      if (!node) break
      if (node.state !== DISPOSED) updateIfNecessary(node)
      else node.scheduled = false
    }
    threw = false
  } finally {
    for (let k = i; k < pendingRenderEffects.length; k++) pendingRenderEffects[k].scheduled = false
    for (let k = j; k < pendingStandaloneEffects.length; k++) pendingStandaloneEffects[k].scheduled = false
    pendingRenderEffects.length = 0
    pendingStandaloneEffects.length = 0
    flushingRender = false
    if (threw && !batched) pendingObservations.clear()
  }
  if (!batched && pendingObservations.size > 0) batch(() => {})
}

/** Execute `fn` without tracking any reactive reads. */
export function untracked<T>(fn: () => T): T {
  const prevObserver = activeObserver
  activeObserver = null
  try {
    return fn()
  } finally {
    activeObserver = prevObserver
  }
}

/**
 * Apply synchronous writes immediately and defer their effects until the outer callback finishes. Render effects and
 * effects run first, then the observations the writes notified; both can write again, so they alternate until idle.
 */
export function batch<T>(write: () => T): T {
  if (batched) return write()
  const pending = batched = pendingObservations
  let result!: T
  let errors: unknown[] | undefined
  const attempt = (run: () => void) => {
    try {
      run()
    } catch (error) {
      (errors ??= []).push(error)
    }
  }
  const defer = flushingRender || runningEffects > 0
  try {
    attempt(() => { result = write() })
    if (!defer) {
      while (true) {
        attempt(flushReactive)
        if (pending.size === 0) break
        for (const [observation, sources] of pending) {
          // Writes from an observation join this queue, so an observation that already ran can be queued again.
          pending.delete(observation)
          const subscribed = Array.isArray(sources)
            ? sources.some(source => hasObserver(source, observation)) : hasObserver(sources, observation)
          if (subscribed) attempt(observation.invalidate)
        }
      }
    } else if (runningEffects > 0 && !flushingRender) {
      deferredFlushScheduled = true
    }
  } finally {
    if (!defer) pending.clear()
    batched = undefined
  }
  if (errors?.length === 1) throw errors[0]
  if (errors) throw new AggregateError(errors, "Signal batch failed.")
  return result
}

/**
 * Notify a written source's observers. A single observer runs at once; several are marked inside one batch, so no
 * effect runs before every observer of the write, such as a memo the effect reads through, has been marked stale.
 */
function notifyObservers(node: SourceNode): void {
  let observer = node.observer
  if (observer === null) {
    const observers = node.observers
    if (observers === null || !observers.size) return
    if (observers.size > 1) {
      batch(() => {
        for (const entry of [...observers]) markDownstream(entry, DIRTY, node)
      })
      return
    }
    observer = observers.values().next().value!
  }

  if (batched) markDownstream(observer, DIRTY, node)
  else if (observer.kind === "memo") batch(() => markDownstream(observer, DIRTY, node))
  else {
    markDownstream(observer, DIRTY, node)
    if (!flushingRender) {
      if (runningEffects > 0) deferredFlushScheduled = true
      else flushReactive()
    }
  }
}

/** A dependency tracker for engine code: `run` records the signals and memos a read uses, and any of them changing calls `invalidate`. */
export class Observation extends TrackerNode {
  declare readonly kind: "observation"
  private runs = 0
  private activeRun = 0

  constructor(readonly invalidate: () => void) {
    super("observation", [])
  }

  begin(): Observer | null {
    if (this.running) this.clear()
    this.activeRun = ++this.runs
    this.sourceIndex = 0
    this.running = true
    const prevObserver = activeObserver
    activeObserver = this
    return prevObserver
  }

  end(prevObserver: Observer | null | undefined, run = this.activeRun): void {
    activeObserver = prevObserver ?? null
    if (prevObserver !== this) this.running = false
    // A `clear` during the read keeps what the read subscribed after it.
    if (this.runs === run && this.sources.length > this.sourceIndex) {
      dropSourcesFrom(this, this.sourceIndex)
    }
  }

  run<T>(read: () => T): T {
    if (this.running) this.clear()
    const run = ++this.runs
    this.sourceIndex = 0
    this.running = true
    const prevObserver = activeObserver
    activeObserver = this
    try {
      return read()
    } finally {
      this.end(prevObserver, run)
    }
  }

  clear(): void {
    this.runs++
    this.running = false
    dropSourcesFrom(this, 0)
    this.sourceIndex = 0
  }
}

export interface ReadonlySignal<T> {
  get(): T
}

export interface Signal<T> extends ReadonlySignal<T> {
  set(value: T): void
}

/** Run `read` now and again whenever a signal it read changes, until the returned function stops it. */
export function observe(read: () => void): () => void {
  let stopped = false
  const observation = new Observation(() => { if (!stopped) observation.run(read) })
  try {
    observation.run(read)
  } catch (error) {
    observation.clear()
    throw error
  }
  return () => {
    stopped = true
    observation.clear()
  }
}

/** A signal object with `get` and `set`, for engine code. A value equal by `Object.is` notifies nobody. */
export function signal<T>(initial: T): Signal<T> {
  const node = new SignalSource<T>(initial, defaultEquals)
  return {
    get() {
      trackSource(node)
      return node.value
    },
    set(next) {
      if (Object.is(node.value, next)) return
      node.value = next
      notifyObservers(node)
    },
  }
}

/** Return the active reactive ownership scope, if any. */
export function getOwner(): Owner | undefined {
  return activeOwner
}

/**
 * Suspend reactive tracking and return the previous active observer.
 * Pair with `exitUntracked` in a `finally` block (used by compiled direct component calls).
 */
export function enterUntracked(): Observer | null {
  const prev = activeObserver
  activeObserver = null
  return prev
}

/** Restore the active observer returned by `enterUntracked()`. */
export function exitUntracked(prev: Observer | null): void {
  activeObserver = prev
}

/** Run `fn` synchronously under a specific `Owner` without tracking reads. */
export function runWithOwner<T>(owner: Owner | undefined, fn: () => T): T {
  const prevOwner = activeOwner
  const prevObserver = activeObserver
  activeOwner = owner
  activeObserver = null
  try {
    return fn()
  } finally {
    activeOwner = prevOwner
    activeObserver = prevObserver
  }
}

function childOwner(parent: Owner | undefined): Owner {
  return new ReactiveOwner(parent, parent?.context, parent?.effectQueue)
}

/**
 * Run `fn` with `root` as the active owner. An untracked root also hides the caller's observer, so reads inside it
 * subscribe nothing. A failed setup disposes the root, releasing its bindings before the caller recovers.
 */
function runRoot<T>(root: Owner, tracked: boolean, fn: (dispose: () => void, owner: Owner) => T): T {
  const dispose = () => disposeOwner(root)
  const prevOwner = activeOwner
  const prevObserver = activeObserver
  activeOwner = root
  if (!tracked) activeObserver = null
  try {
    return fn(dispose, root)
  } catch (error) {
    dispose()
    throw error
  } finally {
    activeOwner = prevOwner
    activeObserver = prevObserver
  }
}

/** Create a standalone reactive root scope with an explicit `dispose` handle. */
export function createRoot<T>(fn: (dispose: () => void) => T, detachedOwner?: Owner): T {
  return runRoot(childOwner(detachedOwner ?? activeOwner), false, fn)
}

/**
 * @internal Create a detachable child Owner while keeping the current reactive observer active,
 * so tracked reads subscribe the caller while child effects/cleanups belong to the returned dispose handle.
 */
export function createTrackedRoot<T>(fn: (dispose: () => void, owner: Owner) => T, detachedOwner?: Owner): T {
  return runRoot(childOwner(detachedOwner ?? activeOwner), true, fn)
}

/** @internal Create a root Owner attached to a FineTree's post-frame EffectQueue. */
export function createTreeRoot<T>(effectQueue: EffectQueue, fn: (dispose: () => void, owner: Owner) => T): T {
  return runRoot(new ReactiveOwner(undefined, undefined, effectQueue), false, fn)
}

/** Run `fn` inside a child ownership scope that routes synchronous and reactive descendant errors to `handler`. */
export function catchError<T>(fn: () => T, handler: (error: unknown) => void): T | undefined {
  const parent = activeOwner
  const scope = new ReactiveOwner(parent, parent?.context, parent?.effectQueue, handler, true)
  attachToOwner(parent, scope)
  const prevOwner = activeOwner
  activeOwner = scope
  try {
    return fn()
  } catch (error) {
    scope.syncErrorScope = false
    activeOwner = prevOwner
    cleanOwnerChildren(scope)
    if (!handleError(error, scope)) throw error
    return undefined
  } finally {
    scope.syncErrorScope = false
    activeOwner = prevOwner
  }
}

/** Register a cleanup callback on the current `Owner` (runs before re-execution and on disposal). */
export function onCleanup(fn: () => void): void {
  if (!activeOwner) return
  if (activeOwner.disposed) {
    untracked(fn)
    return
  }
  const list = activeOwner.cleanups ??= []
  list.push(fn)
}

/** An omitted initial value keeps `undefined` in both the accessor and setter types. */
export function createSignal<T = undefined>(): SignalTuple<T | undefined>
/** Create a fine-grained reactive signal returning a `[get, set]` accessor/setter tuple. */
export function createSignal<T>(initial: T, options?: SignalOptions<T>): SignalTuple<T>
export function createSignal<T>(initial?: T, options?: SignalOptions<T>): SignalTuple<T> {
  const node = new SignalSource<T>(initial as T, options?.equals ?? defaultEquals)
  const get: Accessor<T> = () => {
    trackSource(node)
    return node.value
  }
  const set = ((next: T | ((prev: T) => T)): T => {
    const value = typeof next === "function" ? (next as (prev: T) => T)(node.value) : next
    if (node.equals !== false && node.equals(node.value, value)) return node.value
    node.value = value
    notifyObservers(node)
    return value
  }) as Setter<T>
  return [get, set] as const
}

function createComputation<T>(
  kind: "memo" | "render" | "effect",
  fn: (prev?: T) => T,
  initial: T | undefined,
  equals: false | ((prev: T, next: T) => boolean) = false,
): ComputationNode {
  const parent = activeOwner
  const node = new Computation(
    kind,
    parent,
    fn as (prev: unknown) => unknown,
    equals as false | ((prev: unknown, next: unknown) => boolean),
    initial,
    DIRTY,
  )
  attachToOwner(parent, node)
  return node
}

/** A queued publication can be read synchronously before the batch reaches it. */
function ensureCurrent(node: ComputationNode): void {
  if (node.state === DIRTY || node.state === CHECK) updateIfNecessary(node)
}

/** Create a lazy, push-pull, glitch-free derived signal. */
export function createMemo<T>(fn: (prev?: T) => T, initial?: T, options?: SignalOptions<T>): Accessor<T> {
  const node = createComputation("memo", fn, initial, options?.equals ?? defaultEquals)
  // Evaluate eagerly once so downstream effects/errors surface predictably like Solid's createMemo.
  runComputation(node)
  return () => {
    ensureCurrent(node)
    trackSource(node)
    return node.value as T
  }
}

/** Run a synchronous reactive binding (used to update HostNodes immediately on mount and signal writes). */
export function createRenderEffect<T>(fn: (prev?: T) => T, initial?: T): void {
  runEffectInitial(createComputation("render", fn, initial))
}

function noopBinding(): void {}

interface BindingProbeState {
  readonly node: ComputationNode
  prevOwner: Owner | undefined
  prevObserver: Observer | null
}

const bindingProbePool: BindingProbeState[] = []

function finishBindingEffectRun(): void {
  runningEffects--
  if (runningEffects === 0 && !flushingRender && !batched && deferredFlushScheduled) {
    deferredFlushScheduled = false
    flushReactive()
  } else if (runningEffects === 0) {
    deferredFlushScheduled = false
  }
}

function recycleBindingProbe(probe: BindingProbeState): void {
  const node = probe.node
  node.parent = undefined
  node.context = undefined
  node.effectQueue = undefined
  node.children = undefined
  node.cleanups = undefined
  node.observer = null
  node.observers = null
  node.fn = noopBinding
  node.sources.length = 0
  node.sourceIndex = 0
  node.scheduled = false
  node.running = false
  node.disposed = false
  node.state = CLEAN
  probe.prevOwner = undefined
  probe.prevObserver = null
  if (bindingProbePool.length < 16) bindingProbePool.push(probe)
}

/**
 * Begin a zero-dep-eliding render binding probe. Returns `undefined` if the active owner is already disposed.
 * Pair with `needsBindingPromotion` + `promoteBindingProbe` (or `failBindingProbe` on exception).
 */
export function beginBindingProbe(): BindingProbeState | undefined {
  const parent = activeOwner
  if (parent?.disposed) return undefined
  let probe = bindingProbePool.pop()
  if (probe) {
    const node = probe.node
    node.parent = parent
    node.context = parent?.context
    node.effectQueue = parent?.effectQueue
    node.disposed = false
    node.state = CLEAN
    node.sourceIndex = 0
    node.sources.length = 0
    node.scheduled = false
    node.running = true
  } else {
    const node = new Computation("render", parent, noopBinding, false, undefined, CLEAN)
    node.running = true
    probe = {
      node,
      prevOwner: undefined,
      prevObserver: null,
    }
  }
  probe.prevOwner = activeOwner
  probe.prevObserver = activeObserver
  activeOwner = probe.node
  activeObserver = probe.node
  runningEffects++
  return probe
}

/**
 * Complete a binding probe's initial evaluation.
 * Returns `false` and recycles the probe immediately (ZERO `ComputationNode` retained, ZERO `Owner.children` entry)
 * when zero reactive sources, child owners, cleanups, or re-schedules were recorded.
 * When `true` is returned, caller MUST immediately call `promoteBindingProbe(probe, fn)`.
 */
export function needsBindingPromotion(probe: BindingProbeState): boolean {
  const node = probe.node
  node.running = false
  activeOwner = probe.prevOwner
  activeObserver = probe.prevObserver
  if (node.sources.length === 0 && node.children === undefined && node.cleanups === undefined && !node.scheduled) {
    recycleBindingProbe(probe)
    finishBindingEffectRun()
    return false
  }
  return true
}

/** Promote a reactive binding probe into a live `ComputationNode` attached to its parent `Owner`. */
export function promoteBindingProbe(probe: BindingProbeState, fn: () => void): void {
  const node = probe.node
  node.fn = fn
  probe.prevOwner = undefined
  probe.prevObserver = null
  attachToOwner(node.parent, node)
  finishBindingEffectRun()
}

/** Handle an exception thrown during a binding probe's initial run; returns `true` if handled by an error boundary. */
export function failBindingProbe(probe: BindingProbeState, failure: unknown, fn: () => void): boolean {
  const node = probe.node
  node.running = false
  activeOwner = probe.prevOwner
  activeObserver = probe.prevObserver
  cleanOwnerChildren(node)
  const errorOwner = findErrorOwner(node)
  if (errorOwner && !errorOwner.syncErrorScope && handleError(failure, errorOwner)) {
    if (node.sources.length > 0 || node.scheduled) {
      node.fn = fn
      probe.prevOwner = undefined
      probe.prevObserver = null
      attachToOwner(node.parent, node)
    } else {
      recycleBindingProbe(probe)
    }
    finishBindingEffectRun()
    return true
  }
  unsubscribeSources(node)
  recycleBindingProbe(probe)
  finishBindingEffectRun()
  return false
}

/** Run a synchronous render binding, eliding the `ComputationNode` & closure when zero signals are read. */
export function createBindingEffect(fn: () => void): void {
  const probe = beginBindingProbe()
  if (!probe) return
  try {
    fn()
  } catch (error) {
    if (!failBindingProbe(probe, error, fn)) throw error
    return
  }
  if (needsBindingPromotion(probe)) promoteBindingProbe(probe, fn)
}

/** Run a tracked user side effect (flushed post-frame inside a Scene, or synchronously in standalone roots). */
export function createEffect<T>(fn: (prev?: T) => T, initial?: T): void {
  const node = createComputation("effect", fn, initial)
  const queue = node.effectQueue
  if (queue) {
    scheduleEffect(node)
  } else {
    runEffectInitial(node)
  }
}

/** Run a one-shot callback once the component has mounted (untracked). */
export function onMount(fn: () => void): void {
  createEffect(() => {
    untracked(fn)
  })
}

const unreadKeyValue = Symbol()

class KeySource<Key, Value> extends ReactiveSource {
  readonly key: Key
  value: Value | typeof unreadKeyValue
  version: number | undefined = undefined

  constructor(key: Key, value: Value | typeof unreadKeyValue, onUnsubscribe: () => void) {
    super(onUnsubscribe)
    this.key = key
    this.value = value
  }
}

function superseded(current: number | undefined, version: number | undefined): boolean {
  return version !== undefined && current !== undefined && current > version
}

/** One dependency per observed key. Dropping the last reader releases the key. */
export class KeyedSources<Key, Value> {
  private readonly sources = new Map<Key, KeySource<Key, Value>>()
  private pending?: Set<KeySource<Key, Value>>

  constructor(private readonly onEmpty?: () => void) {}

  get size(): number { return this.sources.size }

  read(key: Key, read: (key: Key) => Value, version?: number, onDerivedRead?: () => void): Value {
    const observer = activeObserver
    if (!observer) return read(key)
    let source = this.sources.get(key)
    if (!source) {
      const created = new KeySource<Key, Value>(key, unreadKeyValue, () => {
        this.sources.delete(key)
        this.takePending(created)
        if (this.sources.size === 0) this.onEmpty?.()
      })
      source = created
      this.sources.set(key, source)
    }
    trackSource(source)
    // A published private snapshot has already supplied this value while marking subscribers.
    if (!onDerivedRead && version !== undefined && source.version === version && source.value !== unreadKeyValue) {
      return source.value
    }
    const reads = trackCount
    const value = read(key)
    if (onDerivedRead && trackCount !== reads) onDerivedRead()
    // A nested publication owns the newer sample even if this read returns later.
    if (superseded(source.version, version)) return value
    // A host wake can read ahead. The live source identity holds one notification for existing readers.
    if (version !== undefined && source.value !== unreadKeyValue && !Object.is(source.value, value) &&
      this.sources.get(key) === source) {
      const pending = this.pending ??= new Set()
      pending.add(source)
    }
    source.version = version
    source.value = value
    return value
  }

  update(key: Key, read: (key: Key) => Value, version?: number): void {
    const source = this.sources.get(key)
    if (source && !superseded(source.version, version)) this.publish(source, read(key), version)
  }

  flushPending(read: (key: Key) => Value, version?: number): void {
    const pending = this.pending
    if (!pending) return
    for (const source of [...pending]) {
      if (pending.has(source) && !superseded(source.version, version)) this.publish(source, read(source.key), version)
    }
  }

  updateAll(read: (key: Key) => Value, version?: number): void {
    const entries = [...this.sources.values()]
    for (let i = 0; i < entries.length; i++) {
      const source = entries[i]
      if (this.sources.get(source.key) !== source) continue
      // Equal revisions only owe a notification after read-ahead.
      if (version !== undefined && source.version !== undefined && source.version >= version &&
        (source.version > version || !this.pending?.has(source))) continue
      this.publish(source, read(source.key), version)
    }
  }

  private takePending(source: KeySource<Key, Value>): boolean {
    const pending = this.pending
    if (!pending?.delete(source)) return false
    if (!pending.size) this.pending = undefined
    return true
  }

  private publish(source: KeySource<Key, Value>, value: Value, version: number | undefined): void {
    // Sampling can re-enter even after a snapshot entry passed the eligibility check.
    if (superseded(source.version, version)) return
    source.version = version
    if (!this.takePending(source) && Object.is(source.value, value)) return
    source.value = value
    notifyObservers(source)
  }
}

interface KeyedPublisher<K, V> {
  readonly refresh: ComputationNode
  read(key: K): V
}

/** The scope owns the subscription. A refresh or even the initial read can synchronously replace it. */
function sharedReader<S extends object, K, V>(
  connect: (scope: S, release: () => void) => KeyedPublisher<K, V>,
): (scope: S, key: K) => V {
  type Publisher = KeyedPublisher<K, V>
  const slots = new WeakMap<S, Publisher>()
  function advance(scope: S, type: PublisherSlotEvent<Publisher>["type"], publisher: Publisher): boolean {
    const current = slots.get(scope)
    const { state, effects } = stepPublisherSlot(current, { type, publisher })
    if (current !== state) {
      if (state) slots.set(scope, state)
      else slots.delete(scope)
    }
    for (const effect of effects) {
      if (effect === "retire") disposeOwner(publisher.refresh)
      else return false
    }
    return true
  }
  return (scope, key) => {
    while (true) {
      let publisher = slots.get(scope)
      if (!publisher) {
        const candidate: Publisher = runWithOwner(undefined, () => connect(scope, () => {
          advance(scope, "release", candidate)
        }))
        if (!advance(scope, "install", candidate)) continue
        publisher = candidate
      }
      if (publisher.refresh.state !== CLEAN) {
        ensureCurrent(publisher.refresh)
        if (!advance(scope, "resume", publisher)) continue
      }
      return publisher.read(key)
    }
  }
}

/** Notify subscribers whose selection predicate changes. Identity predicates can look up the two keys directly. */
export function createSelector<T, U = T>(
  source: Accessor<T>,
  fn: (key: U, value: T) => boolean = Object.is as unknown as (key: U, value: T) => boolean,
): (key: U) => boolean {
  const publisher = keyedSelector(source, fn)
  return key => {
    ensureCurrent(publisher.refresh)
    return publisher.read(key)
  }
}

function keyedSelector<T, U>(
  source: Accessor<T>,
  fn: (key: U, value: T) => boolean,
  release?: () => void,
): KeyedPublisher<U, boolean> {
  // Map folds signed zero, while predicates may distinguish the two values.
  const negativeZero = Symbol()
  const keyOf = (key: U) => Object.is(key, -0) ? negativeZero : key
  const identity = fn === (Object.is as unknown as (key: U, value: T) => boolean)
  const publisher = keyedValues<T, U | typeof negativeZero, boolean>(
    source, (id, value) => fn(id === negativeZero ? -0 as U : id as U, value), release,
    identity ? value => keyOf(value as unknown as U) : undefined,
  )
  return { refresh: publisher.refresh, read: key => publisher.read(keyOf(key)) }
}

/** Share a single snapshot subscription across the live keys of a projection. */
function keyedValues<T, K, V>(
  source: Accessor<T>, project: (key: K, value: T) => V, release?: () => void,
  strategy?: "snapshot" | ((value: T) => K),
): KeyedPublisher<K, V> {
  const subs = new KeyedSources<K, V>(release)
  // Only pure projections can reuse the published value. A custom predicate may itself read signals.
  let revision = strategy === "snapshot" ? 0 : undefined
  let current: T
  const resolve = (key: K) => project(key, current)
  const refresh = createComputation("render", () => {
    const previous = current
    current = source()
    if (!subs.size || Object.is(previous, current)) return
    if (revision !== undefined) revision++
    runWithOwner(undefined, () => batch(() => {
      if (typeof strategy === "function") {
        subs.update(strategy(previous), resolve)
        subs.update(strategy(current), resolve)
      } else subs.updateAll(resolve, revision)
    }))
  }, undefined)
  try {
    runEffectInitial(refresh)
  } catch (error) {
    disposeOwner(refresh)
    throw error
  }
  return { refresh, read: key => subs.read(key, resolve, revision) }
}

class ProjectionFailure {
  constructor(readonly error: unknown) {}
}

/** A pure projection of an immutable snapshot. The last reader releases both the key and its source subscription. */
export function createKeyedProjection<Scope extends object, Snapshot, Key, Value>(
  snapshot: (scope: Scope) => Snapshot, project: (value: Snapshot, key: Key) => Value,
): (scope: Scope, key: Key) => Value {
  // A failed getter belongs to its reader and must not abort publication to other keys.
  const read = sharedReader<Scope, Key, Value | ProjectionFailure>((scope, release) => keyedValues(
    () => {
      try { return snapshot(scope) }
      catch (error) { return new ProjectionFailure(error) }
    },
    (key: Key, value) => {
      if (value instanceof ProjectionFailure) return value
      try { return project(value, key) }
      catch (error) { return new ProjectionFailure(error) }
    },
    release, "snapshot",
  ))
  return (scope, key) => {
    if (!activeObserver) return project(snapshot(scope), key)
    const value = read(scope, key)
    if (value instanceof ProjectionFailure) throw value.error
    return value
  }
}

const canonicalZero = (value: unknown) => value === 0 ? 0 : value
const readSelection = sharedReader<Accessor<unknown>, unknown, boolean>((source, release) =>
  keyedSelector(() => canonicalZero(source()), Object.is, release))

/** @internal Strict equality for a compiler-proven signal and a stable key. */
export function selectKey(source: Accessor<unknown>, key: unknown): boolean {
  if (!activeObserver) return source() === key
  if (key !== key) return false // NaN cannot match, even when the source is NaN.
  return readSelection(source, canonicalZero(key))
}

/** Reactive Context backed by the Owner tree. */
export interface ReactiveContext<T> {
  readonly id: symbol
  readonly defaultValue: T
  Provider(props: { value: T; children?: Child }): Child
}

export function createReactiveContext<T>(defaultValue: T): ReactiveContext<T> {
  const id = Symbol("ReactiveContext")
  return {
    id,
    defaultValue,
    Provider(props) {
      const parent = activeOwner
      const nextContext = new Map(parent?.context)
      // A memo propagates pending changes before a synchronous read in the same batch.
      // Keep the provider eager even when there are no readers, evaluating the getter once per change.
      const value = createMemo(() => props.value)
      createRenderEffect(value)
      nextContext.set(id, value)
      const scope = new ReactiveOwner(parent, nextContext, parent?.effectQueue)
      attachToOwner(parent, scope)
      return runWithOwner(scope, () =>
        !("children" in props)
          ? undefined
          : providerChildrenHook
            ? providerChildrenHook(() => props.children)
            : props.children,
      )
    },
  }
}

/** The contexts an owner inherits, as captured by `captureContext`. */
export type ContextSnapshot = ReadonlyMap<symbol, unknown>

/** Capture the contexts visible here so content created elsewhere, such as in another scene, can inherit them. */
export function captureContext(): ContextSnapshot | undefined {
  return activeOwner?.context
}

/**
 * Run `fn` in a scope that inherits a captured context. Contexts already provided where this runs win over the
 * captured ones, so a scene's own providers still override what the declaring tree supplies.
 */
export function runWithContext<T>(snapshot: ContextSnapshot | undefined, fn: () => T): T {
  if (!snapshot) return fn()
  const parent = activeOwner
  const context = new Map(snapshot)
  if (parent?.context) for (const [key, value] of parent.context) context.set(key, value)
  const scope: Owner = { parent, context, effectQueue: parent?.effectQueue, disposed: false }
  attachToOwner(parent, scope)
  return runWithOwner(scope, fn)
}

/** Read the nearest ancestor `ReactiveContext` value (tracked if provided dynamically). */
export function useReactiveContext<T>(context: ReactiveContext<T>): T {
  const getter = activeOwner?.context?.get(context.id) as Accessor<T> | undefined
  return getter ? getter() : context.defaultValue
}

function isStyleObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

type MergeSource = object | (() => object | undefined) | undefined
interface PropSources {
  sources: readonly MergeSource[]
  omit?: ReadonlySet<PropertyKey>
}
const DYNAMIC_PROPS = Symbol("sunglint.dynamicProps")

function dynamicPropsOf(props: object): PropSources | undefined {
  return (props as { readonly [DYNAMIC_PROPS]?: PropSources })[DYNAMIC_PROPS]
}

export function hasDynamicProps(props: object): boolean { return dynamicPropsOf(props) !== undefined }

type ResolvedMergeSource<S> = S extends () => infer R ? Exclude<R, undefined> : Exclude<S, undefined>

function resolveMergeSource(source: MergeSource): Record<PropertyKey, unknown> | undefined {
  const resolved = typeof source === "function" ? (source as () => object | undefined)() : source
  return typeof resolved === "object" && resolved !== null ? resolved as Record<PropertyKey, unknown> : undefined
}

function mergeStyleRecord(
  base: Record<string, unknown>,
  top: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const bkeys = Object.keys(base)
  for (let i = 0; i < bkeys.length; i++) out[bkeys[i]] = base[bkeys[i]]
  const tkeys = Object.keys(top)
  for (let i = 0; i < tkeys.length; i++) out[tkeys[i]] = top[tkeys[i]]
  return out
}

export function readMergedKey(sources: readonly MergeSource[], key: PropertyKey): unknown {
  const mergeable = key === "style" || key === "transform" || key === "transition"
  let merged: Record<string, unknown> | undefined
  for (let i = sources.length - 1; i >= 0; i--) {
    const source = resolveMergeSource(sources[i])
    if (source && key in source) {
      const value = source[key]
      if (value === undefined) continue
      if (!mergeable || !isStyleObject(value)) return merged ?? value
      if (!merged) {
        merged = value
      } else {
        // `merged` still points at a source's object: copy before the first combination without spread shape-change.
        merged = mergeStyleRecord(value, merged)
      }
    }
  }
  return merged
}

/**
 * Merge multiple props objects lazily while preserving getter descriptors. A later `undefined` falls through to the
 * earlier value, and `style` objects merge field by field (later fields win) so a caller can override part of a style.
 * Function sources (`() => obj`) are resolved lazily via a Proxy so dynamic spreads stay reactive.
 */
export function mergeProps<T extends MergeSource[]>(...sources: T): UnionToIntersection<ResolvedMergeSource<T[number]>> {
  return propsFrom(sources) as UnionToIntersection<ResolvedMergeSource<T[number]>>
}

function keysOfSources(sources: readonly MergeSource[], omit?: ReadonlySet<PropertyKey>): Set<string | symbol> {
  const keys = new Set<string | symbol>()
  for (const source of sources) {
    const object = resolveMergeSource(source)
    if (!object) continue
    for (const key of Reflect.ownKeys(object)) if (!omit?.has(key)) keys.add(key)
  }
  return keys
}

function propsFrom(sources: readonly MergeSource[], omit?: ReadonlySet<PropertyKey>): Record<PropertyKey, unknown> {
  if (!sources.some(source => typeof source === "function" || (source && dynamicPropsOf(source) !== undefined))) {
    const props: Record<PropertyKey, unknown> = {}
    for (const key of keysOfSources(sources, omit)) defineLazyGetter(props, key, () => readMergedKey(sources, key))
    return props
  }
  const view: PropSources = { sources, omit }
  const has = (key: PropertyKey) => {
    if (key === DYNAMIC_PROPS || omit?.has(key)) return false
    for (let i = sources.length - 1; i >= 0; i--) {
      const object = resolveMergeSource(sources[i])
      if (object && key in object) return true
    }
    return false
  }
  return new Proxy({}, {
    get: (_, key) => key === DYNAMIC_PROPS ? view : (omit?.has(key) ? undefined : readMergedKey(sources, key)),
    has: (_, key) => has(key),
    ownKeys: () => [...keysOfSources(sources, omit)],
    getOwnPropertyDescriptor(_, key) {
      if (has(key)) return { enumerable: true, configurable: true, get: () => readMergedKey(sources, key) }
    },
  })
}

/** Fix the key set for this read, preserving getter laziness and the precedence of nested merges. */
function resolveHostSource(source: MergeSource): Record<PropertyKey, unknown> | undefined {
  const object = resolveMergeSource(source)
  const view = object && dynamicPropsOf(object)
  return view ? propsFrom(view.sources.map(resolveHostSource), view.omit) : object
}

/** Resolve each spread once for this snapshot. Skipped keys and shadowed getters stay unevaluated. */
export function readPropsSnapshot(props: object, skip: ReadonlySet<string>): Record<string, unknown> {
  const view = dynamicPropsOf(props)
  const values: Record<string, unknown> = {}
  if (view) {
    const sources = view.sources.map(resolveHostSource)
    for (const key of keysOfSources(sources, view.omit)) {
      if (typeof key === "string" && !skip.has(key)) values[key] = readMergedKey(sources, key)
    }
  } else {
    const record = props as Record<string, unknown>
    for (const key in record) {
      if (!skip.has(key)) values[key] = record[key]
    }
  }
  return values
}

function defineLazyGetter(target: Record<PropertyKey, unknown>, key: PropertyKey, get: () => unknown): void {
  Object.defineProperty(target, key, { enumerable: true, configurable: true, get })
}

type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (k: infer I) => void ? I : never

/** Split a props object into picked slices plus the remaining props, preserving getter laziness. */
export function splitProps<T extends object, const G extends readonly (readonly (keyof T)[])[]>(
  props: T,
  ...keyGroups: G
): SplitProps<T, G> {
  const blocked = new Set<PropertyKey>()
  const result: Record<PropertyKey, unknown>[] = []
  for (const group of keyGroups) {
    const slice: Record<PropertyKey, unknown> = {}
    for (const key of group) {
      blocked.add(key)
      defineLazyGetter(slice, key, () => (props as Record<PropertyKey, unknown>)[key])
    }
    result.push(slice)
  }
  result.push(propsFrom([props], blocked))
  return result as unknown as SplitProps<T, G>
}

type SplitProps<T, G extends readonly (readonly PropertyKey[])[]> = [
  ...{ [I in keyof G]: I extends `${number}` ? Pick<T, Extract<G[I][number], keyof T>> : never },
  Omit<T, G[number][number]>,
]
