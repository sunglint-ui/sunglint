/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { render } from "@sunglint/testing"
import { SystemMonitorApp, type SysmonNotification } from "../src/app"
import { createMockSystemMetricsSource } from "../src/metrics"

describe("examples/sysmon tray app", () => {
  test("renders CPU, GPU, Memory, Disk, and Network cards from injected mock source and switches detail tabs", () => {
    const source = createMockSystemMetricsSource({ manual: true, seed: 42 })
    const notifications: SysmonNotification[] = []
    const view = render(
      () => (
        <SystemMonitorApp
          source={source}
          platform={() => "macos"}
          onNotify={n => notifications.push(n)}
        />
      ),
      { size: { width: 344, height: 484 } },
    )
    try {
      // All 5 subsystems visible on overview
      expect(view.getByRole("button", { name: /^CPU \d+%$/ })).toBeDefined()
      expect(view.getByRole("button", { name: /^GPU \d+%$/ })).toBeDefined()
      expect(view.getByRole("button", { name: /^Memory .* GB$/ })).toBeDefined()
      expect(view.getByRole("button", { name: /^Disk Read .* MB\/s$/ })).toBeDefined()
      expect(view.getByRole("button", { name: /^Network Down .* MB\/s$/ })).toBeDefined()

      // Drill into each subsystem tab
      expect(view.click(view.getByRole("tab", { name: "CPU" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("Per-Core Load"))).toBe(true)

      expect(view.click(view.getByRole("tab", { name: "GPU" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("VRAM Allocation"))).toBe(true)

      expect(view.click(view.getByRole("tab", { name: "Mem" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("Segment Breakdown"))).toBe(true)

      expect(view.click(view.getByRole("tab", { name: "Disk" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("Volume Capacity"))).toBe(true)

      expect(view.click(view.getByRole("tab", { name: "Net" }))).toBe(true)
      expect(view.snapshot().some(n => n.label.includes("Gateway Latency"))).toBe(true)

      // Return to All overview & trigger synthetic load burst
      expect(view.click(view.getByRole("tab", { name: "All" }))).toBe(true)
      expect(view.click(view.getByRole("button", { name: "Burst" }))).toBe(true)
      expect(notifications).toHaveLength(1)
      expect(notifications[0].title).toBe("Synthetic Load Burst Active")

      // Toggle Pause / Live
      expect(view.click(view.getByRole("button", { name: "Pause" }))).toBe(true)
      expect(source.isPaused()).toBe(true)
      expect(view.getByRole("button", { name: "Live" })).toBeDefined()
    } finally {
      view.unmount()
      source.dispose()
    }
  })

  test("keeps header title and subtitle on single lines without overlapping buttons", () => {
    const source = createMockSystemMetricsSource({ manual: true, seed: 42 })
    source.triggerBurst()
    const view = render(
      () => <SystemMonitorApp source={source} platform={() => "windows"} />,
      { size: { width: 344, height: 484 } },
    )
    try {
      const nodes = view.snapshot()
      const title = nodes.find(n => n.label === "System Monitor")!
      const subtitle = nodes.find(n => n.label.startsWith("Ryzen 9 9950X"))!
      const pause = view.getByRole("button", { name: "Pause" })

      expect(title.bounds.height).toBeLessThanOrEqual(18)
      expect(subtitle.bounds.height).toBeLessThanOrEqual(16)
      expect(subtitle.bounds.y + subtitle.bounds.height).toBeLessThan(46)
      expect(subtitle.bounds.x + subtitle.bounds.width).toBeLessThanOrEqual(pause.bounds.x)
    } finally {
      view.unmount()
      source.dispose()
    }
  })
})
