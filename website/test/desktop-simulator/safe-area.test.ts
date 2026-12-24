import { describe, expect, test } from "bun:test"
import {
  clampWindowBounds, computeWorkArea, initialWindowBounds, isPointInDragRegions, safeAreaForPlatform,
} from "../../src/desktop-simulator/safe-area"

describe("@sunglint/desktop-simulator safe area & window geometry", () => {
  test("computes authentic SafeArea insets per platform", () => {
    const mac = safeAreaForPlatform("macos", 44)
    expect(mac.titleBar).toEqual({ height: 44, left: 74, right: 0 })

    const win = safeAreaForPlatform("windows", 44)
    expect(win.titleBar).toEqual({ height: 44, left: 0, right: 138 })

    const linux = safeAreaForPlatform("linux", 44)
    expect(linux.titleBar).toEqual({ height: 44, left: 0, right: 108 })
  })

  test("computes platform work areas excluding OS panels and docks/taskbars", () => {
    const stage = { width: 1200, height: 700 }
    expect(computeWorkArea(stage, "macos")).toEqual({ x: 0, y: 28, width: 1200, height: 610 })
    expect(computeWorkArea(stage, "windows")).toEqual({ x: 0, y: 0, width: 1200, height: 654 })
    expect(computeWorkArea(stage, "linux")).toEqual({ x: 0, y: 30, width: 1200, height: 612 })
  })

  test("centers initial windows and clamps bounds inside work area", () => {
    const work = computeWorkArea({ width: 1120, height: 660 }, "macos")
    const bounds = initialWindowBounds({ width: 960, height: 560 }, work)
    expect(bounds.x).toBeGreaterThanOrEqual(work.x)
    expect(bounds.y).toBeGreaterThanOrEqual(work.y)
    expect(bounds.width).toBeLessThanOrEqual(work.width)
    expect(bounds.height).toBeLessThanOrEqual(work.height)

    const clamped = clampWindowBounds({ x: -2000, y: -50, width: 800, height: 500 }, work)
    expect(clamped.y).toBe(work.y)
    expect(clamped.x + clamped.width).toBeGreaterThanOrEqual(160)
  })

  test("matches points against reported WindowDragRegions", () => {
    const regions = [
      { x: 0, y: 0, width: 84, height: 44 },
      { x: 320, y: 0, width: 220, height: 44 },
    ]
    expect(isPointInDragRegions({ x: 400, y: 20 }, regions)).toBe(true)
    expect(isPointInDragRegions({ x: 180, y: 20 }, regions)).toBe(false)
    expect(isPointInDragRegions({ x: 400, y: 60 }, regions)).toBe(false)
  })
})
