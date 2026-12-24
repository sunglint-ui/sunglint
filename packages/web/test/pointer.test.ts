import { describe, expect, test } from "bun:test"
import { PointerInput } from "../src/input/pointer"

function makeStubCanvas() {
  const listeners = new Map<string, Set<(event: any) => void>>()
  const canvas = {
    clientWidth: 400,
    clientHeight: 300,
    style: {
      cursor: "",
      getPropertyPriority: () => "",
      setProperty() {},
      removeProperty() {},
    },
    ownerDocument: {
      addEventListener() {},
      removeEventListener() {},
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    hasPointerCapture: () => false,
    releasePointerCapture() {},
    setPointerCapture() {},
    addEventListener(type: string, fn: (event: any) => void, options?: { signal?: AbortSignal }) {
      let set = listeners.get(type)
      if (!set) listeners.set(type, set = new Set())
      set.add(fn)
      options?.signal?.addEventListener("abort", () => set!.delete(fn))
    },
    dispatch(type: string, event: any) {
      for (const fn of listeners.get(type) ?? []) fn(event)
    },
  }
  return canvas
}

function makeWheelEvent(overrides: Record<string, unknown> = {}) {
  let prevented = false
  return {
    clientX: 120,
    clientY: 140,
    deltaX: 0,
    deltaY: 24,
    deltaMode: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    buttons: 0,
    timeStamp: 1000,
    cancelable: true,
    get defaultPrevented() { return prevented },
    preventDefault() { prevented = true },
    ...overrides,
  }
}

describe("PointerInput wheel handling", () => {
  test("accepts owned Safari momentum wheel events (cancelable: false) without hijacking unowned page momentum", () => {
    const originalWheelEvent = globalThis.WheelEvent
    if (typeof globalThis.WheelEvent === "undefined") {
      ;(globalThis as { WheelEvent?: unknown }).WheelEvent = { DOM_DELTA_PIXEL: 0, DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 }
    }
    const canvas = makeStubCanvas()
    const deltas: number[] = []
    const input = new PointerInput(
      canvas as unknown as HTMLCanvasElement,
      {
        hitTest: () => undefined,
        hitPath: () => [],
        outsidePointerDown() {},
        contextMenuAt: () => false,
        resolveHover: () => undefined,
        scroll(_point, delta) {
          deltas.push(delta.y)
          return true
        },
      },
      error => { throw error },
    )
    try {
      // 1. Unowned cancelable: false (e.g. outer page scrolling past canvas) must be ignored.
      const unowned = makeWheelEvent({ cancelable: false, timeStamp: 100, deltaY: 18 })
      canvas.dispatch("wheel", unowned)
      expect(deltas).toEqual([])
      expect(unowned.defaultPrevented).toBe(false)

      // 2. Active cancelable: true gesture is handled and prevented.
      const active = makeWheelEvent({ cancelable: true, timeStamp: 1000, deltaY: 20 })
      canvas.dispatch("wheel", active)
      expect(deltas).toEqual([20])
      expect(active.defaultPrevented).toBe(true)

      // 3. Subsequent Safari trackpad momentum frames (cancelable: false) continue scrolling smoothly.
      const momentum1 = makeWheelEvent({ cancelable: false, timeStamp: 1016, deltaY: 12 })
      canvas.dispatch("wheel", momentum1)
      expect(deltas).toEqual([20, 12])
      expect(momentum1.defaultPrevented).toBe(false)

      // 4. After the momentum window expires, unowned cancelable: false events are ignored again.
      const expired = makeWheelEvent({ cancelable: false, timeStamp: 2000, deltaY: 15 })
      canvas.dispatch("wheel", expired)
      expect(deltas).toEqual([20, 12])
    } finally {
      input.dispose()
      if (originalWheelEvent === undefined) delete (globalThis as { WheelEvent?: unknown }).WheelEvent
    }
  })
})
