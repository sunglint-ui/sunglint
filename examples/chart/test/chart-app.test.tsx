/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { createSignal } from "@sunglint/ui"
import { SafeAreaContext } from "@sunglint/ui/host"
import { safeAreaForPlatform } from "../../../website/src/desktop-simulator/safe-area"
import type { DesktopPlatform } from "../../../website/src/desktop-simulator/types"
import { render } from "@sunglint/testing"
import { TimeSeriesChartApp, type TimeSeriesNotification } from "../src/app"

describe("examples/chart golden app", () => {
  test("TitleBar reserves SafeArea dynamically across macOS, Windows, and Linux", () => {
    const [platform, setPlatform] = createSignal<DesktopPlatform>("macos")
    const safeArea = { get: () => safeAreaForPlatform(platform(), 44) }
    const view = render(
      () => (
        <SafeAreaContext.Provider value={safeArea}>
          <TimeSeriesChartApp />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 960, height: 560 } },
    )
    try {
      const macTitle = view.snapshot().find(n => n.label === "Time Series")
      const macLiveBtn = view.getByRole("button", { name: "Live" }).bounds
      expect(macTitle).toBeDefined()
      expect(macTitle!.bounds.x).toBeGreaterThanOrEqual(84)

      setPlatform("windows")
      view.advanceTime(16)
      const winTitle = view.snapshot().find(n => n.label === "Time Series")
      const winLiveBtn = view.getByRole("button", { name: "Live" }).bounds
      expect(winTitle!.bounds.x).toBeLessThan(macTitle!.bounds.x - 50)
      expect(winLiveBtn.x).toBeLessThan(macLiveBtn.x - 100)

      setPlatform("linux")
      view.advanceTime(16)
      const linuxLiveBtn = view.getByRole("button", { name: "Live" }).bounds
      expect(linuxLiveBtn.x).toBeGreaterThan(winLiveBtn.x)
      expect(linuxLiveBtn.x).toBeLessThan(macLiveBtn.x)
    } finally {
      view.unmount()
    }
  })

  test("renders 100k points, zooms to Spike / NaN Gap / 100k All, switches reduction modes, and emits OS notifications", () => {
    const notifications: TimeSeriesNotification[] = []
    const view = render(
      () => (
        <SafeAreaContext.Provider value={{ get: () => safeAreaForPlatform("macos", 44) }}>
          <TimeSeriesChartApp onNotify={n => notifications.push(n)} />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 960, height: 560 } },
    )
    try {
      expect(view.getByRole("img", { name: "Time series telemetry chart" })).toBeDefined()
      expect(view.snapshot().some(n => n.label.includes("999.99s"))).toBe(true)

      // Zoom to Spike (#50,000, 600 samples = 6.00s) and verify OS notification fires.
      expect(view.click(view.getByRole("button", { name: "Spike" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("6.00s"))).toBe(true)
      expect(notifications).toHaveLength(1)
      expect(notifications[0].title).toBe("Anomaly Spike Inspected")

      // Zoom to NaN Gap (1,200 samples = 12.00s) and verify notification.
      expect(view.click(view.getByRole("button", { name: "NaN Gap" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("12.00s"))).toBe(true)
      expect(notifications).toHaveLength(2)

      // Reset back to full 100k dataset.
      expect(view.click(view.getByRole("button", { name: "100k All" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("999.99s"))).toBe(true)

      // Toggle reduction tab and series switches.
      expect(view.click(view.getByRole("tab", { name: "Direct" }))).toBe(true)
      expect(view.click(view.getByRole("switch", { name: "Confidence Band" }))).toBe(true)
      expect(view.click(view.getByRole("switch", { name: "Area Fill" }))).toBe(true)
    } finally {
      view.unmount()
    }
  })

  test("renders synchronized multi-subplot layout with interactive Marker, draggable ReferenceLine, and overview ChartBrush", () => {
    const notifications: TimeSeriesNotification[] = []
    const view = render(
      () => (
        <SafeAreaContext.Provider value={{ get: () => safeAreaForPlatform("macos", 44) }}>
          <TimeSeriesChartApp onNotify={n => notifications.push(n)} />
        </SafeAreaContext.Provider>
      ),
      { size: { width: 960, height: 600 } },
    )
    try {
      // Both subplots mount with distinct headers
      expect(view.snapshot().some(n => n.label === "Signal Amplitude (V)")).toBe(true)
      expect(view.snapshot().some(n => n.label === "Compute Load (%)")).toBe(true)

      // Dragging the interactive Alert threshold ReferenceLine updates its value in data space
      const alertSlider = view.getByRole("slider", { name: "Alert threshold" })
      const initialAlert = Number(alertSlider.value)
      const cx = alertSlider.bounds.x + alertSlider.bounds.width * 0.5
      const cy = alertSlider.bounds.y + alertSlider.bounds.height * 0.5
      view.drag({ x: cx, y: cy }, { x: cx, y: cy + 40 })
      const updatedAlert = Number(view.getByRole("slider", { name: "Alert threshold" }).value)
      expect(updatedAlert).toBeLessThan(initialAlert - 0.1)

      // Dragging the overview Brush right handle narrows the shared X domain span
      const endHandle = view.getByRole("slider", { name: "Time window brush end" })
      const hx = endHandle.bounds.x + endHandle.bounds.width * 0.5
      const hy = endHandle.bounds.y + endHandle.bounds.height * 0.5
      view.drag({ x: hx, y: hy }, { x: hx - 200, y: hy })
      expect(view.snapshot().some(n => n.label.includes("999.99s"))).toBe(false)

      // Reset, then click the interactive Spike ChartMarker directly inside the plot
      expect(view.click(view.getByRole("button", { name: "100k All" }))).toBe(true)
      expect(view.click(view.getByRole("button", { name: "Inspect Spike" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("6.00s"))).toBe(true)
      expect(notifications).toHaveLength(1)
      expect(notifications[0]?.title).toBe("Anomaly Spike Inspected")
    } finally {
      view.unmount()
    }
  })
})
