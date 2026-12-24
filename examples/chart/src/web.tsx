/** @jsxImportSource @sunglint/ui */
import { rawColor, type Bounds, type CanvasContext, type PaintColor, type Size } from "@sunglint/ui"
import type { SimulatedAppDescriptor, SimulatedAppHost } from "../../../website/src/desktop-simulator"
import { TimeSeriesChartApp, type TimeSeriesController } from "./app"

const CHART_ICON_SVG = `<svg width="38" height="38" viewBox="0 0 38 38" fill="none">
  <rect x="2" y="2" width="34" height="34" rx="8.5" fill="#0284c7"/>
  <path d="M8.5 24.5L14.2 17.5L19 21.5L24.5 12L29.5 16.5" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="24.5" cy="12" r="2.7" fill="#fb923c"/>
</svg>`

function drawChartAppIcon(canvas: CanvasContext, rect: Readonly<Bounds>): void {
  const { x, y, width: w, height: h } = rect
  const r = Math.max(6, w * 0.235)
  canvas.beginPath()
  canvas.roundedRect(x, y, w, h, r)
  canvas.fill({
    from: [x, y],
    to: [x, y + h],
    stops: [
      [0, rawColor("#38bdf8")],
      [1, rawColor("#0369a1")],
    ],
  })
  canvas.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1, rawColor("#ffffff55"), 0.85, r)

  const sx = w / 38
  const sy = h / 38
  canvas.save()
  canvas.translate(x, y)
  canvas.scale(sx, sy)
  canvas.drawPolyline([[8.5, 25], [14.2, 17.6], [19.0, 21.4], [24.6, 12.2], [29.6, 16.8]], rawColor("#ffffff"), 2.4, {
    cap: "round",
    join: "round",
  })
  canvas.fillCircle(24.6, 12.2, 3.0, rawColor("#fb923c"))
  canvas.strokeCircle(24.6, 12.2, 3.0, rawColor("#ffffff"), 1.1)
  canvas.restore()
}

function drawChartTrayGlyph(canvas: CanvasContext, size: Readonly<Size>, color: PaintColor): void {
  const sx = size.width / 16
  const sy = size.height / 16
  canvas.save()
  canvas.scale(sx, sy)
  canvas.drawPolyline([[1.6, 11.4], [5.2, 7.2], [8.2, 9.8], [11.5, 4.2], [14.4, 6.8]], color, 1.6, {
    cap: "round",
    join: "round",
  })
  canvas.restore()
}

/** Package `examples/chart` as a floating desktop app for `@sunglint/desktop-simulator`. */
export function createTimeSeriesDesktopApp(): SimulatedAppDescriptor {
  return {
    id: "chart",
    name: "Time Series",
    iconSvg: CHART_ICON_SVG,
    drawIcon: drawChartAppIcon,
    defaultSize: { width: 920, height: 540 },
    minSize: { width: 620, height: 380 },
    titleBarHeight: 44,
    render(host: SimulatedAppHost) {
      let controller: TimeSeriesController | undefined

      const publishHostChrome = () => {
        host.setMenus([
          {
            label: "Dataset",
            items: [
              { label: "Reset to 100k All", shortcut: "⌘0", onSelect: () => controller?.resetZoom() },
              { label: "Zoom to Anomaly Spike (#50,000)", onSelect: () => controller?.zoomSpike() },
              { label: "Zoom to NaN Dropout Gap", onSelect: () => controller?.zoomGap() },
              { type: "separator" },
              { label: "Toggle Live Telemetry Stream", shortcut: "Space", onSelect: () => controller?.toggleLive() },
            ],
          },
          {
            label: "View",
            items: [
              { label: "Reduction: Auto", onSelect: () => controller?.setReduction("auto") },
              { label: "Reduction: Force GPU M4", onSelect: () => controller?.setReduction("gpu") },
              { label: "Reduction: Direct Instanced", onSelect: () => controller?.setReduction("off") },
              { type: "separator" },
              { label: "Toggle Confidence Band", onSelect: () => controller?.toggleBand() },
              { label: "Toggle Area Fill", onSelect: () => controller?.toggleArea() },
            ],
          },
          {
            label: "Window",
            items: [
              { label: "Minimize", shortcut: "⌘M", onSelect: () => host.minimizeWindow() },
              { label: "Maximize / Restore", onSelect: () => host.toggleMaximizeWindow() },
              { type: "separator" },
              { label: "Close Window", shortcut: "⌘W", onSelect: () => host.closeWindow() },
            ],
          },
        ])

        // Register this app's own on-demand tray icon while the Time Series window is open.
        host.setTray({
          drawIcon: drawChartTrayGlyph,
          tooltip: "Time Series Telemetry",
          items: [
            { label: "Inspect Anomaly Spike", onSelect: () => { host.focusWindow(); controller?.zoomSpike() } },
            { label: "Toggle Live Telemetry", onSelect: () => { host.focusWindow(); controller?.toggleLive() } },
            { label: "Reset 100k Viewport", onSelect: () => { host.focusWindow(); controller?.resetZoom() } },
            { type: "separator" },
            { label: "Show Time Series", onSelect: () => host.focusWindow() },
            { label: "Quit Time Series", onSelect: () => host.closeWindow() },
          ],
        })
      }

      return (
        <TimeSeriesChartApp
          onController={next => {
            controller = next
            publishHostChrome()
          }}
          onNotify={notification => {
            host.notify({
              ...notification,
              onClick: () => host.focusWindow(),
            })
          }}
        />
      )
    },
  }
}
