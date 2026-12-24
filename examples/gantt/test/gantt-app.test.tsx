/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { createSignal } from "@sunglint/ui"
import { SafeAreaContext } from "@sunglint/ui/host"
import { safeAreaForPlatform } from "../../../website/src/desktop-simulator/safe-area"
import type { DesktopPlatform } from "../../../website/src/desktop-simulator/types"
import { render } from "@sunglint/testing"
import { GanttApp, type GanttNotification } from "../src/app"

describe("examples/gantt golden app", () => {
  test("TitleBar reserves SafeArea dynamically across macOS, Windows, and Linux", () => {
    const [platform, setPlatform] = createSignal<DesktopPlatform>("macos")
    const safeArea = { get: () => safeAreaForPlatform(platform(), 44) }
    const view = render(
      () => (
        <SafeAreaContext.Provider value={safeArea}>
          <GanttApp />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 960, height: 560 } },
    )
    try {
      const macTitle = view.snapshot().find(n => n.label === "Project Gantt")
      const macReleaseBtn = view.getByRole("button", { name: "Release" }).bounds
      expect(macTitle).toBeDefined()
      expect(macTitle!.bounds.x).toBeGreaterThanOrEqual(84)

      setPlatform("windows")
      view.advanceTime(16)
      const winTitle = view.snapshot().find(n => n.label === "Project Gantt")
      const winReleaseBtn = view.getByRole("button", { name: "Release" }).bounds
      expect(winTitle!.bounds.x).toBeLessThan(macTitle!.bounds.x - 50)
      expect(winReleaseBtn.x).toBeLessThan(macReleaseBtn.x - 100)

      setPlatform("linux")
      view.advanceTime(16)
      const linuxReleaseBtn = view.getByRole("button", { name: "Release" }).bounds
      expect(linuxReleaseBtn.x).toBeGreaterThan(winReleaseBtn.x)
      expect(linuxReleaseBtn.x).toBeLessThan(macReleaseBtn.x)
    } finally {
      view.unmount()
    }
  })

  test("renders virtualized Gantt timeline, switches zoom, filters phases, toggles switches, and jumps to Release", () => {
    const notifications: GanttNotification[] = []
    const view = render(
      () => (
        <SafeAreaContext.Provider value={{ get: () => safeAreaForPlatform("macos", 44) }}>
          <GanttApp onNotify={n => notifications.push(n)} />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 960, height: 560 } },
    )
    try {
      expect(view.getByRole("img", { name: "Gantt timeline" })).toBeDefined()

      // Switch zoom tabs (Days / Months / Weeks)
      expect(view.click(view.getByRole("tab", { name: "Days" }))).toBe(true)
      expect(view.getByRole("tab", { name: "Days" }).selected).toBe(true)
      expect(view.click(view.getByRole("tab", { name: "Months" }))).toBe(true)
      expect(view.getByRole("tab", { name: "Months" }).selected).toBe(true)
      expect(view.click(view.getByRole("tab", { name: "Weeks" }))).toBe(true)

      // Toggle Critical Path and Dependencies switches
      expect(view.click(view.getByRole("switch", { name: "Critical Path" }))).toBe(true)
      expect(view.getByRole("switch", { name: "Critical Path" }).checked).toBe(true)
      expect(view.click(view.getByRole("switch", { name: "Dependencies" }))).toBe(true)
      expect(view.getByRole("switch", { name: "Dependencies" }).checked).toBe(false)

      // Filter by phase
      expect(view.click(view.getByRole("button", { name: "Filter Design" }))).toBe(true)
      expect(view.getByRole("button", { name: "Filter Design" }).checked).toBe(true)

      // Jump to Release milestone (automatically resets phase filter to All and emits OS notification)
      expect(view.click(view.getByRole("button", { name: "Release" }))).toBe(true)
      expect(notifications).toHaveLength(1)
      expect(notifications[0].title).toBe("Sunglint 1.0 Release Milestone")
      expect(view.snapshot().some(n => n.label.includes("Sunglint 1.0 Release"))).toBe(true)

      // Focus timeline and nudge selected milestone with ArrowRight, then reset baseline
      const timeline = view.getByRole("img", { name: "Gantt timeline" })
      view.focus(timeline)
      expect(view.pressKey("ArrowRight")).toBe(true)
      const resetBtn = view.getByRole("button", { name: "Reset" })
      expect(resetBtn).toBeDefined()
      expect(view.click(resetBtn)).toBe(true)
      expect(notifications).toHaveLength(2)
      expect(notifications[1].title).toBe("Schedule Restored")
    } finally {
      view.unmount()
    }
  })
})
