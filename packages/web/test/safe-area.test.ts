import { expect, test } from "bun:test"
import type { SafeAreaInsets } from "@sunglint/ui"
import { emptySafeArea } from "@sunglint/ui/host"
import { canvasSafeArea, watchSafeArea } from "../src/host/safe-area"

const viewport = { width: 390, height: 844 }

test("env() insets apply only where they overlap the canvas", () => {
  const page = { viewport: { top: 47, right: 0, bottom: 34, left: 0 } }
  expect(canvasSafeArea(page, { x: 0, y: 0, width: 390, height: 844 }, viewport)).toEqual({
    top: 47, right: 0, bottom: 34, left: 0, titleBar: emptySafeArea.titleBar,
  })
  // A canvas below the notch and above the home indicator needs no insets.
  expect(canvasSafeArea(page, { x: 0, y: 60, width: 390, height: 700 }, viewport)).toBe(emptySafeArea)
})

test("a window controls overlay reserves the caption buttons in the title bar", () => {
  const page = { viewport: { top: 0, right: 0, bottom: 0, left: 0 }, titleBarArea: { x: 0, y: 0, width: 662, height: 32 } }
  expect(canvasSafeArea(page, { x: 0, y: 0, width: 800, height: 600 }, { width: 800, height: 600 })).toEqual({
    top: 32, right: 0, bottom: 0, left: 0,
    titleBar: { height: 32, left: 0, right: 138 },
    controls: { x: 662, y: 0, width: 138, height: 32 },
  })
})

test("watchSafeArea uses border-box dimensions, tracks scroll/visualViewport, and falls back to documentElement", () => {
  const listeners = new Map<string, Set<() => void>>()
  const vvListeners = new Map<string, Set<() => void>>()
  const add = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
    let set = map.get(type)
    if (!set) map.set(type, set = new Set())
    set.add(fn)
  }
  const remove = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
    map.get(type)?.delete(fn)
  }
  const emit = (map: Map<string, Set<() => void>>, type: string) => {
    for (const fn of map.get(type) ?? []) fn()
  }

  let box = { left: 0, top: 0, width: 390, height: 844 }
  let paddingBottom = "34px"
  let removed = false
  const probe = {
    style: { cssText: "" },
    setAttribute() {},
    remove() { removed = true },
  }
  const appended: unknown[] = []
  const view = {
    innerWidth: 390,
    innerHeight: 844,
    navigator: {},
    visualViewport: {
      addEventListener: (type: string, fn: () => void) => add(vvListeners, type, fn),
      removeEventListener: (type: string, fn: () => void) => remove(vvListeners, type, fn),
    },
    getComputedStyle: () => ({ paddingTop: "47px", paddingRight: "0px", paddingBottom, paddingLeft: "0px" }),
    addEventListener: (type: string, fn: () => void) => add(listeners, type, fn),
    removeEventListener: (type: string, fn: () => void) => remove(listeners, type, fn),
  }
  const canvas = {
    // Deliberately smaller clientHeight than box.height (e.g. border) to verify box.height is used.
    clientWidth: 380,
    clientHeight: 800,
    getBoundingClientRect: () => box,
    ownerDocument: {
      body: null,
      documentElement: { append: (el: unknown) => appended.push(el) },
      defaultView: view,
      createElement: () => probe,
    },
  } as unknown as HTMLCanvasElement

  const updates: SafeAreaInsets[] = []
  const watch = watchSafeArea(canvas, insets => updates.push(insets))
  expect(appended).toEqual([probe])
  expect(updates.at(-1)).toMatchObject({ top: 47, bottom: 34 })

  // Scrolling the canvas down past the top notch updates safe area on scroll.
  box = { left: 0, top: 60, width: 390, height: 700 }
  emit(listeners, "scroll")
  expect(updates.at(-1)).toBe(emptySafeArea)

  // Visual viewport resize refreshes insets too.
  box = { left: 0, top: 0, width: 390, height: 844 }
  paddingBottom = "0px"
  emit(vvListeners, "resize")
  expect(updates.at(-1)).toMatchObject({ top: 47, bottom: 0 })

  watch.dispose()
  expect(removed).toBe(true)
  expect(listeners.get("scroll")?.size ?? 0).toBe(0)
  expect(vvListeners.get("resize")?.size ?? 0).toBe(0)
})
