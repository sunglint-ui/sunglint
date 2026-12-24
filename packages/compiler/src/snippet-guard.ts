/**
 * The run-time half of the strict sandbox. Confined code calls into a guard at every function entry, loop turn and
 * computed property read, so one snippet can neither hold the thread, outlive its view, nor throw into its host.
 *
 *   running ──budget spent──▶ halted ──restart()──▶ running
 *      └──────────dispose()──────┴──▶ disposed
 *
 * Timers exist only while running. Leaving `running` clears them, and nothing can start one until `restart()`.
 */

export type SnippetPhase = "running" | "halted" | "disposed"

export class SnippetTimeoutError extends Error {
  override readonly name = "SnippetTimeoutError"
  constructor(readonly budgetMs: number) {
    super(`This code ran for more than ${budgetMs} ms without a pause and was stopped. Look for a loop that never ends.`)
  }
}

export interface SnippetGuardOptions {
  /** Longest uninterrupted run in milliseconds. Defaults to 1000. */
  readonly budgetMs?: number
  /** True while a host computation is waiting for the result. Its errors go to that computation's error boundary. */
  readonly inComputation?: () => boolean
  /** An error no boundary can see: from an event handler, a timer, a drawing or a promise. */
  readonly onError?: (error: unknown) => void
  /** The budget ran out. Called once per halt, after the stack has unwound. */
  readonly onHalt?: (error: SnippetTimeoutError) => void
  readonly now?: () => number
}

const bannedKeys: ReadonlySet<string> = new Set([
  "__proto__", "prototype", "constructor",
  "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
  "getPrototypeOf", "setPrototypeOf", "defineProperty", "defineProperties",
  "getOwnPropertyDescriptor", "getOwnPropertyDescriptors", "getOwnPropertyNames",
  "captureStackTrace", "prepareStackTrace", "stackTraceLimit",
])

export function isBannedKey(key: string): boolean {
  return bannedKeys.has(key)
}

/** `Object` without the functions that reach prototypes or property descriptors. */
const safeObject: Readonly<Record<string, unknown>> = Object.freeze(Object.assign(Object.create(null) as Record<string, unknown>, {
  keys: Object.keys, values: Object.values, entries: Object.entries, fromEntries: Object.fromEntries,
  assign: Object.assign, freeze: Object.freeze, isFrozen: Object.isFrozen, seal: Object.seal, is: Object.is,
  hasOwn: Object.hasOwn, groupBy: (Object as unknown as { groupBy?: unknown }).groupBy,
  create: (prototype: object | null) => Object.create(prototype) as unknown,
}))

const firstStride = 64
const maxStride = 4096

interface HostTimers {
  setTimeout(callback: () => void, ms?: number): unknown
  clearTimeout(id: unknown): void
  setInterval(callback: () => void, ms?: number): unknown
  clearInterval(id: unknown): void
  requestAnimationFrame?(callback: (time: number) => void): unknown
  cancelAnimationFrame?(id: unknown): void
}

export type SnippetGuard = ReturnType<typeof createSnippetGuard>

export function createSnippetGuard(options: SnippetGuardOptions = {}) {
  const { budgetMs = 1000, onError, onHalt, now = () => performance.now() } = options
  // Without a host to report to, every error belongs to the caller.
  const inComputation = options.inComputation ?? (() => true)
  const host = globalThis as unknown as HostTimers
  let phase: SnippetPhase = "running"
  /** Synchronous confined functions on the stack. */
  let depth = 0
  let stopped: SnippetTimeoutError | undefined
  // The clock is read once per `stride` turns, and the stride follows how long the turns take.
  let stride = firstStride
  let fuel = firstStride
  let startedAt: number | undefined
  let checkedAt = 0
  let turnOpen = false
  let nextTimer = 1
  const timers = new Map<number, () => void>()
  const reported = new Set<string>()

  function report(error: unknown): void {
    if (phase === "disposed" || error instanceof SnippetTimeoutError) return
    // A drawing fails again on every frame. One report says as much as sixty a second.
    const key = String(error)
    if (reported.has(key)) return
    reported.add(key)
    onError?.(error)
  }

  function clearTimers(): void {
    for (const cancel of timers.values()) cancel()
    timers.clear()
  }

  function closeRun(): void {
    startedAt = undefined
    fuel = stride = firstStride
    if (!stopped) return
    const error = stopped
    stopped = undefined
    if (phase !== "running") return
    phase = "halted"
    halt = error
    clearTimers()
    queueMicrotask(() => {
      if (phase === "halted" && halt === error) onHalt?.(error)
    })
  }
  let halt: SnippetTimeoutError | undefined

  function check(): void {
    if (stopped) throw stopped
    const time = now()
    if (startedAt === undefined) {
      startedAt = checkedAt = time
      fuel = stride
      // Code after an `await` has no enclosing call. Its run ends with the current task instead.
      if (depth === 0 && !turnOpen) {
        turnOpen = true
        host.setTimeout(() => {
          turnOpen = false
          if (depth === 0) closeRun()
        }, 0)
      }
      return
    }
    if (time - startedAt > budgetMs) {
      stopped = new SnippetTimeoutError(budgetMs)
      fuel = 0
      if (depth === 0) {
        const error = stopped
        closeRun()
        throw error
      }
      throw stopped
    }
    stride = time - checkedAt < 1 ? Math.min(maxStride, stride * 2) : Math.max(1, stride >> 2)
    checkedAt = time
    fuel = stride
  }

  function tick(): void {
    if (phase === "halted") throw halt
    if (--fuel <= 0) check()
  }

  function enter(): number {
    tick()
    return depth++
  }

  function leave(previous: number): void {
    depth = previous
    if (previous === 0) closeRun()
  }

  /** Only the outermost confined call may keep an error from its caller, and only when no computation wants it. */
  function fail(error: unknown, previous: number): undefined {
    if (previous > 0 || inComputation()) throw error
    report(error)
    return undefined
  }

  /** Run a callback as if the host had called into the snippet. */
  function call<Args extends unknown[]>(callback: (...args: Args) => unknown, ...args: Args): unknown {
    if (phase !== "running") return undefined
    const previous = enter()
    try {
      return callback(...args)
    } catch (error) {
      return fail(error, previous)
    } finally {
      leave(previous)
    }
  }

  function key(value: unknown): PropertyKey {
    if (typeof value === "number" || typeof value === "symbol") return value
    const name = String(value)
    if (bannedKeys.has(name)) throw new TypeError(`Property access "${name}" is not allowed in strict sandbox mode.`)
    return name
  }

  function start(callback: unknown, name: string, schedule: (run: (...args: unknown[]) => void) => () => void, repeat = false): number {
    if (typeof callback !== "function") throw new TypeError(`${name} needs a function.`)
    if (phase !== "running") return 0
    const id = nextTimer++
    timers.set(id, schedule((...args) => {
      if (!timers.has(id)) return
      if (!repeat) timers.delete(id)
      call(callback as (...args: unknown[]) => unknown, ...args)
    }))
    return id
  }

  function stop(id: unknown): void {
    const cancel = timers.get(id as number)
    timers.delete(id as number)
    cancel?.()
  }

  let observing = false
  /** Reports a rejection nobody handled, which would otherwise end a desktop application. */
  class SnippetPromise<T> extends Promise<T> {
    private handled = false

    constructor(executor: (resolve: (value: T | PromiseLike<T>) => void, reject: (reason?: unknown) => void) => void) {
      super(executor)
      if (observing) return
      observing = true
      try {
        super.then(undefined, error => {
          host.setTimeout(() => { if (!this.handled) report(error) }, 0)
        })
      } finally {
        observing = false
      }
    }

    override then<A = T, B = never>(
      resolved?: ((value: T) => A | PromiseLike<A>) | null, rejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
    ): Promise<A | B> {
      this.handled = true
      return super.then(resolved, rejected)
    }
  }

  const globals = {
    Object: safeObject,
    Promise: SnippetPromise as PromiseConstructor,
    setTimeout: (callback: unknown, ms?: number, ...args: unknown[]) => start(callback, "setTimeout", run => {
      const id = host.setTimeout(() => run(...args), ms)
      return () => host.clearTimeout(id)
    }),
    setInterval: (callback: unknown, ms?: number, ...args: unknown[]) => start(callback, "setInterval", run => {
      const id = host.setInterval(() => run(...args), ms)
      return () => host.clearInterval(id)
    }, true),
    requestAnimationFrame: (callback: unknown) => start(callback, "requestAnimationFrame", run => {
      if (host.requestAnimationFrame) {
        const id = host.requestAnimationFrame(time => run(time))
        return () => host.cancelAnimationFrame?.(id)
      }
      const id = host.setTimeout(() => run(now()), 16)
      return () => host.clearTimeout(id)
    }),
    queueMicrotask(callback: unknown): void {
      if (typeof callback !== "function") throw new TypeError("queueMicrotask needs a function.")
      queueMicrotask(() => call(callback as () => unknown))
    },
    clearTimeout: stop,
    clearInterval: stop,
    cancelAnimationFrame: stop,
  }

  return {
    get phase(): SnippetPhase { return phase },
    /** Timers waiting to run. */
    get pendingTimers(): number { return timers.size },
    enter, leave, fail, tick, key, call,
    /** Start an async function body. Its rejection is reported unless someone handles it. */
    async: <T>(body: () => Promise<T>): Promise<T> => SnippetPromise.resolve(body()) as Promise<T>,
    globals,
    /** Forget the last failure so the view can be mounted again. */
    restart(): void {
      if (phase === "disposed") return
      clearTimers()
      reported.clear()
      halt = undefined
      phase = "running"
    },
    /** The view is gone. Exit animations may still read values, but nothing new can start. */
    dispose(): void {
      clearTimers()
      phase = "disposed"
    },
  }
}
