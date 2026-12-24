export type TimerHandle = number | object

const runtimeGlobals = globalThis as typeof globalThis & {
  readonly performance?: { now(): number }
  setTimeout(callback: () => void, delayMs: number): TimerHandle
  clearTimeout(handle: TimerHandle): void
}

export function monotonicNow(): number {
  return runtimeGlobals.performance ? runtimeGlobals.performance.now() : Date.now()
}

export function scheduleTimeout(callback: () => void, delayMs: number): TimerHandle {
  return runtimeGlobals.setTimeout(callback, delayMs)
}

export function cancelTimeout(handle: TimerHandle): void {
  runtimeGlobals.clearTimeout(handle)
}
