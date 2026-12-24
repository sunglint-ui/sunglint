/** @jsxImportSource @sunglint/ui */
import { onCleanup, type CanvasContext, type PaintColor, type Size } from "@sunglint/ui"
import type { SimulatedTrayAppDescriptor, SimulatedTrayAppHost } from "../../../website/src/desktop-simulator"
import { SystemMonitorApp } from "./app"
import { createMockSystemMetricsSource } from "./metrics"

const SYSMON_TRAY_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M1.5 8.5H4.5L6.3 3.2L9.4 12.6L11.4 7.2H14.5"/>
</svg>`

function drawSysmonTrayGlyph(canvas: CanvasContext, size: Readonly<Size>, color: PaintColor): void {
  const sx = size.width / 16
  const sy = size.height / 16
  canvas.save()
  canvas.scale(sx, sy)
  canvas.drawPolyline([[1.4, 8.5], [4.5, 8.5], [6.3, 3.2], [9.4, 12.6], [11.4, 7.2], [14.6, 7.2]], color, 1.55, {
    cap: "round",
    join: "round",
  })
  canvas.restore()
}

/**
 * Package `examples/sysmon` as a native Sunglint OS System Tray popover app for `@sunglint/desktop-simulator`.
 * On web, injects a realistic simulated telemetry stream covering CPU, GPU, Memory, Disk, and Network.
 */
export function createSystemMonitorTrayApp(): SimulatedTrayAppDescriptor {
  const sharedMockSource = createMockSystemMetricsSource({ intervalMs: 850 })
  let refs = 0
  const acquire = () => {
    refs += 1
    return () => {
      refs -= 1
      if (refs <= 0) sharedMockSource.dispose()
    }
  }

  return {
    id: "sysmon",
    name: "System Monitor",
    tooltip: "System Monitor — CPU / GPU / Mem / Disk / Net",
    iconSvg: SYSMON_TRAY_ICON_SVG,
    drawIcon: drawSysmonTrayGlyph,
    popoverSize: { width: 344, height: 484 },
    translucent: true,
    subscribeBadge(onChange) {
      const release = acquire()
      const unsub = sharedMockSource.subscribe(snap => {
        onChange(`${snap.cpu.totalPct}%`)
      })
      return () => {
        unsub()
        release()
      }
    },
    render(host: SimulatedTrayAppHost) {
      const release = acquire()
      onCleanup(release)

      return (
        <SystemMonitorApp
          source={sharedMockSource}
          platform={() => host.platform.get()}
          translucent
          onNotify={notification => host.notify(notification)}
        />
      )
    },
  }
}
