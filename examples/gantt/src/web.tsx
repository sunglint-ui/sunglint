/** @jsxImportSource @sunglint/ui */
import { rawColor, type Bounds, type CanvasContext } from "@sunglint/ui"
import type { SimulatedAppDescriptor, SimulatedAppHost } from "../../../website/src/desktop-simulator"
import { GanttApp, type GanttController } from "./app"

const GANTT_ICON_SVG = `<svg width="38" height="38" viewBox="0 0 38 38" fill="none">
  <rect x="2" y="2" width="34" height="34" rx="8.5" fill="#059669"/>
  <rect x="8.5" y="10.5" width="12" height="4" rx="2" fill="#ffffff"/>
  <rect x="13" y="17" width="15" height="4" rx="2" fill="#d1fae5"/>
  <rect x="18" y="23.5" width="11.5" height="4" rx="2" fill="#a7f3d0"/>
</svg>`

function drawGanttAppIcon(canvas: CanvasContext, rect: Readonly<Bounds>): void {
  const { x, y, width: w, height: h } = rect
  const r = Math.max(6, w * 0.235)
  canvas.beginPath()
  canvas.roundedRect(x, y, w, h, r)
  canvas.fill({
    from: [x, y],
    to: [x, y + h],
    stops: [
      [0, rawColor("#34d399")],
      [1, rawColor("#047857")],
    ],
  })
  canvas.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1, rawColor("#ffffff55"), 0.85, r)

  const sx = w / 38
  const sy = h / 38
  canvas.save()
  canvas.translate(x, y)
  canvas.scale(sx, sy)
  canvas.fillRect(8.5, 10.5, 12.5, 4.2, rawColor("#ffffff"), 2.1)
  canvas.fillRect(13.0, 17.0, 15.2, 4.2, rawColor("#d1fae5"), 2.1)
  canvas.fillRect(18.0, 23.5, 11.5, 4.2, rawColor("#a7f3d0"), 2.1)
  canvas.restore()
}

/** Package `examples/gantt` as a floating desktop app for `@sunglint/desktop-simulator`. */
export function createGanttDesktopApp(): SimulatedAppDescriptor {
  return {
    id: "gantt",
    name: "Project Gantt",
    iconSvg: GANTT_ICON_SVG,
    drawIcon: drawGanttAppIcon,
    defaultSize: { width: 960, height: 550 },
    minSize: { width: 640, height: 390 },
    titleBarHeight: 44,
    render(host: SimulatedAppHost) {
      let controller: GanttController | undefined

      const publishHostChrome = () => {
        host.setMenus([
          {
            label: "Schedule",
            items: [
              { label: "Jump to Today", shortcut: "⌘T", onSelect: () => controller?.jumpToToday() },
              { label: "Jump to Start", shortcut: "⌘0", onSelect: () => controller?.jumpToStart() },
              { label: "Jump to 1.0 Release Milestone", onSelect: () => controller?.jumpToRelease() },
              { type: "separator" },
              { label: "Reset Baseline Dates", onSelect: () => controller?.resetSchedule() },
            ],
          },
          {
            label: "View",
            items: [
              { label: "Zoom: Months", shortcut: "⌘1", onSelect: () => controller?.setZoom("month") },
              { label: "Zoom: Weeks", shortcut: "⌘2", onSelect: () => controller?.setZoom("week") },
              { label: "Zoom: Days", shortcut: "⌘3", onSelect: () => controller?.setZoom("day") },
              { type: "separator" },
              { label: "Toggle Dependency Arrows", onSelect: () => controller?.toggleDependencies() },
              { label: "Highlight Critical Path", onSelect: () => controller?.toggleCriticalPath() },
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
      }

      return (
        <GanttApp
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
