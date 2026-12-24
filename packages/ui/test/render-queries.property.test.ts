import { expect, spyOn, test } from "bun:test"
import {
  Col, Layers, Overlay, Rect, ScrollView, builtinGlassShader, createGeometry, createOverlayAnchor, createScrollController, createSignal,
} from "../src"
import { MAX_GLASS_DISPLACEMENT_LOGICAL } from "../src/render/quads"
import { createPointerScene, noop, random } from "./harness"

test("press and context menu select the last eligible painted sibling in all 64 input states", () => {
  const app = createPointerScene(36, 60)
  const [state, setState] = createSignal(0)
  let menu: number | undefined
  function item(id: number) {
    return Rect({
      id, width: id ? 12 : 24, height: 12,
      get zIndex() { return id && (state() & 16) ? -1 : 0 },
      get pointerEvents() { return id && (state() & 32) ? "none" : "auto" },
      get onClick() { return state() & (1 << (2 * id)) ? noop : undefined },
      get onContextMenu() { return state() & (2 << (2 * id)) ? () => { menu = id } : undefined },
    })
  }
  try {
    app.scene.update(() => Col({ children: [
      ...Array.from({ length: 16 }, () => Rect({ width: 24, height: 1 })),
      Layers({ width: 24, height: 12, alignment: "topStart", children: [item(0), item(1)] }),
    ] }))
    for (let step = 0; step < 64; step++) {
      const value = (step * 37) % 64
      setState(value)
      app.tick(step * 16)
      for (const x of [0, 11.99, 12, 23.99, 24]) {
        const point = { x, y: 18 }
        const frontFirst = value & 16 ? [0, 1] : [1, 0]
        const eligible = frontFirst.filter(id => x < (id ? 12 : 24) && !(id && (value & 32)))
        expect(app.interaction.hitTest(point)?.id).toBe(eligible.find(id => value & (1 << (2 * id))))
        menu = undefined
        const expectedMenu = eligible.find(id => value & (2 << (2 * id)))
        expect(app.interaction.contextMenuAt(point)).toBe(expectedMenu !== undefined)
        expect(menu).toBe(expectedMenu)
      }
    }
  } finally { app.dispose() }
})

test("context menus respect modal interception, panel bounds and overlay fallback across all 16 states", () => {
  const app = createPointerScene(64, 64)
  const [state, setState] = createSignal(0)
  let selected: string | undefined
  try {
    app.scene.update(() => Col({ children: [
      Rect({ width: 64, height: 64, onContextMenu() { selected = "page" } }),
      Overlay({ width: 24, placement: { kind: "absolute", x: 16, y: 16 },
        get open() { return Boolean(state() & 1) }, get modal() { return Boolean(state() & 2) },
        get onContextMenu() { return state() & 8 ? () => { selected = "overlay" } : undefined },
        get children() { return Rect({ width: 24, height: 24,
          get onContextMenu() { return state() & 4 ? () => { selected = "child" } : undefined },
        }) },
      }),
    ] }))
    for (let step = 0; step < 16; step++) {
      const value = (step * 7) % 16
      setState(value)
      app.tick(step * 16)
      for (const x of [4, 20, 50]) {
        const inside = x === 20
        const routed = (value & 1) && (inside || (value & 2))
        const expected = !routed ? "page" : inside && (value & 4) ? "child" : (value & 8) ? "overlay" : undefined
        selected = undefined
        expect(app.interaction.contextMenuAt({ x, y: 20 })).toBe(expected !== undefined)
        expect(selected).toBe(expected)
      }
    }
  } finally { app.dispose() }
})

test("a captured touch path uses the mounted scroll range after each layout and expires on removal", () => {
  const app = createPointerScene(40, 40)
  const [extent, setExtent] = createSignal(80)
  const controller = createScrollController()
  try {
    app.scene.update(() => ScrollView({ width: 40, height: 40, controller,
      children: Rect({ width: 40, get height() { return extent() } }) }))
    app.tick(0)
    const path = app.interaction.hitPath!({ x: 10, y: 10 }).find(entry => entry.scrollBy)!
    setExtent(200)
    app.tick(16)
    expect(path.scrollBy!(0, 120)).toBe(true)
    app.tick(32)
    expect(controller.metrics.get().offset).toBe(120)
    const next = random(511)
    for (let step = 1; step <= 80; step++) {
      const height = 40 + Math.floor(next() * 100)
      setExtent(height)
      app.tick(32 + step * 32)
      const before = controller.metrics.get().offset
      const delta = step % 3 === 0 ? -200 : 80
      const expected = Math.max(0, Math.min(height - 40, before + delta))
      expect(path.scrollBy!(0, delta)).toBe(expected !== before)
      app.tick(48 + step * 32)
      expect(controller.metrics.get().offset).toBe(expected)
    }
    app.scene.update(() => Rect({ width: 40, height: 40 }))
    app.tick(3000)
    expect(path.scrollBy!(0, 20)).toBe(false)
  } finally { app.dispose() }
})

test("rebound timers belong to a mounted axis across resize, axis removal and remount", () => {
  const timers = new Map<number, () => void>()
  let id = 0
  const arm = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => {
    timers.set(++id, fn)
    return id
  }) as typeof setTimeout)
  const cancel = spyOn(globalThis, "clearTimeout").mockImplementation(handle => { timers.delete(Number(handle)) })
  const app = createPointerScene(40, 40)
  const [axis, setAxis] = createSignal<"horizontal" | "vertical">("vertical")
  const [height, setHeight] = createSignal(120)
  const controller = createScrollController()
  const child = createOverlayAnchor()
  let geometry!: ReturnType<typeof createGeometry>
  let now = 0
  try {
    app.scene.update(() => {
      geometry = createGeometry(child)
      return ScrollView({ width: 40, height: 40, bounces: true, controller, get axis() { return axis() },
        children: Rect({ anchorRef: child, width: 120, get height() { return height() } }) })
    })
    app.tick(0)
    for (const extent of [160, 72, 240, 128]) {
      app.interaction.scroll({ x: 10, y: 10 }, -12, "pixel", undefined, { precise: false })
      app.tick(now += 16)
      expect(timers.size).toBe(1)
      const armed = [...timers.keys()]
      setHeight(extent)
      app.tick(now += 16)
      expect([...timers.keys()]).toEqual(armed)
      expect(geometry()!.frame.y).toBeGreaterThan(0)
      if (extent >= 150) {
        const release = timers.get(armed[0])!
        timers.delete(armed[0])
        release()
        for (let frame = 0; frame < 60; frame++) app.tick(now += 16)
        expect(geometry()!.frame.y).toBeCloseTo(0, 3)
      }
      setAxis("horizontal")
      app.tick(now += 16)
      expect(timers.size).toBe(0)
      setAxis("vertical")
      app.tick(now += 16)
      expect(controller.metrics.get().offset).toBe(0)
    }
  } finally {
    app.dispose()
    cancel.mockRestore()
    arm.mockRestore()
  }
})

test("Liquid Glass refraction and color dispersion fit the declared displacement", () => {
  expect(builtinGlassShader.maxDisplacement).toBe(MAX_GLASS_DISPLACEMENT_LOGICAL)
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const shapes: [number, number][] = [[1000, 40], [20, 800], [120, 120], [48, 24], [600, 32]]
  for (const [w, h] of shapes) {
    const halfX = w * 0.5, halfY = h * 0.5
    const minHalf = Math.min(halfX, halfY)
    const bevel = clamp(minHalf * 0.44, 10, 32)
    for (const scale of [1, 2, 3]) {
      const maxPx = MAX_GLASS_DISPLACEMENT_LOGICAL * scale
      for (const refraction of [0, 8, 16, 24, 32]) {
        for (const u of [0, 0.02, 0.1, 0.5, 0.9, 0.98, 1]) {
          for (const v of [0, 0.05, 0.5, 0.95, 1]) {
            const lx = (u - 0.5) * w
            const ly = (v - 0.5) * h
            const distIn = Math.min(halfX - Math.abs(lx), halfY - Math.abs(ly))
            const t = clamp(Math.max(distIn, 0) / bevel, 0, 1)
            const s = 1 - t
            const s2 = s * s
            const s4 = s2 * s2
            const domeH = Math.pow(Math.max(1 - s4, 0.0025), 0.25)
            const slope = Math.min((s2 * s) / Math.max(domeH ** 3, 0.14), 3.2)
            const nlen = Math.hypot(slope, 1)
            const nx = slope / nlen, cosI = 1 / nlen
            const sin2T = 0.444444 * Math.max(1 - cosI * cosI, 0)
            const cosT = Math.sqrt(Math.max(1 - sin2T, 0.04))
            const snellK = 0.666667 * cosI - cosT
            const refractDir = (nx * snellK) / Math.max(0.666667 - snellK * cosI, 0.25)
            const pullX = -(lx / Math.max(halfX, 1)) * (refraction * 0.09 * scale * (1 - s2))
            const pullY = -(ly / Math.max(halfY, 1)) * (refraction * 0.09 * scale * (1 - s2))
            const rx = clamp(refractDir * (refraction * 1.75 * scale * (0.45 + 0.55 * domeH)) + pullX, -maxPx, maxPx)
            const ry = clamp(refractDir * (refraction * 1.75 * scale * (0.45 + 0.55 * domeH)) + pullY, -maxPx, maxPx)
            const dispStrength = clamp(refraction / 14, 0, 1.6) * s2
            const dispX = rx * (0.20 * dispStrength)
            const dispY = ry * (0.20 * dispStrength)
            const rOffX = clamp(rx - dispX, -maxPx, maxPx)
            const bOffX = clamp(rx + dispX, -maxPx, maxPx)
            const rOffY = clamp(ry - dispY, -maxPx, maxPx)
            const bOffY = clamp(ry + dispY, -maxPx, maxPx)
            expect(Math.max(Math.abs(rx), Math.abs(ry), Math.abs(rOffX), Math.abs(bOffX), Math.abs(rOffY), Math.abs(bOffY)))
              .toBeLessThanOrEqual(maxPx + 1e-6)
          }
        }
      }
    }
  }
})
