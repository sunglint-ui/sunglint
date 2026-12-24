/** @jsxImportSource @sunglint/ui */
import { rawColor, type Bounds, type CanvasContext } from "@sunglint/ui"
import type { SimulatedAppDescriptor, SimulatedAppHost } from "../../../website/src/desktop-simulator"
import { lightTheme } from "@sunglint/tailwind"
import { mount, type MountedView } from "@sunglint/web"
import { PlayerApp, type PlayerAppController, type PlayerMediaSelection } from "./app"

const PLAYER_ICON_SVG = `<svg width="38" height="38" viewBox="0 0 38 38" fill="none">
  <defs>
    <linearGradient id="qtBg" x1="19" y1="2" x2="19" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#2c313c"/>
      <stop offset="1" stop-color="#111318"/>
    </linearGradient>
    <linearGradient id="qtRing" x1="19" y1="6.5" x2="19" y2="31.5" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#f4f6fa"/>
      <stop offset="0.55" stop-color="#b8c0ce"/>
      <stop offset="1" stop-color="#6b7485"/>
    </linearGradient>
    <linearGradient id="qtLens" x1="19" y1="10" x2="19" y2="28" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#38bdf8"/>
      <stop offset="0.55" stop-color="#0284c7"/>
      <stop offset="1" stop-color="#0f172a"/>
    </linearGradient>
  </defs>
  <rect x="2" y="2" width="34" height="34" rx="8.5" fill="url(#qtBg)" stroke="#ffffff33" stroke-width="0.9"/>
  <circle cx="19" cy="19" r="12.2" fill="url(#qtRing)"/>
  <circle cx="19" cy="19" r="9.0" fill="url(#qtLens)"/>
  <path d="M16.2 14.4L24.2 19L16.2 23.6V14.4Z" fill="#ffffff"/>
</svg>`

function drawPlayerAppIcon(canvas: CanvasContext, rect: Readonly<Bounds>): void {
  const { x, y, width: w, height: h } = rect
  const r = Math.max(6, w * 0.235)
  const cx = x + w / 2
  const cy = y + h / 2

  // Dark brushed anodized squircle base (macOS QuickTime Player style)
  canvas.beginPath()
  canvas.roundedRect(x, y, w, h, r)
  canvas.fill({
    from: [x, y],
    to: [x, y + h],
    stops: [
      [0, rawColor("#2d323e")],
      [0.55, rawColor("#1a1d24")],
      [1, rawColor("#0f1116")],
    ],
  })
  canvas.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1, rawColor("#ffffff36"), 0.85, r)

  // Metallic silver outer ring
  const outerR = Math.min(w, h) * 0.34
  canvas.beginPath()
  canvas.arc(cx, cy, outerR, 0, Math.PI * 2)
  canvas.fill({
    from: [cx, cy - outerR],
    to: [cx, cy + outerR],
    stops: [
      [0, rawColor("#f8fafc")],
      [0.45, rawColor("#cbd5e1")],
      [1, rawColor("#64748b")],
    ],
  })

  // Deep luminous blue-cyan inner lens
  const innerR = outerR * 0.72
  canvas.beginPath()
  canvas.arc(cx, cy, innerR, 0, Math.PI * 2)
  canvas.fill({
    from: [cx, cy - innerR],
    to: [cx, cy + innerR],
    stops: [
      [0, rawColor("#38bdf8")],
      [0.55, rawColor("#0284c7")],
      [1, rawColor("#0c1930")],
    ],
  })

  // Crisp optically centered play triangle
  const tri = innerR * 0.55
  canvas.beginPath()
  canvas.moveTo(cx - tri * 0.52, cy - tri * 0.88)
  canvas.lineTo(cx + tri * 1.05, cy)
  canvas.lineTo(cx - tri * 0.52, cy + tri * 0.88)
  canvas.closePath()
  canvas.fill(rawColor("#fffffff5"))
}

export function pickLocalVideo(): Promise<PlayerMediaSelection | null> {
  return new Promise(resolve => {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = "video/*,.mp4,.mov,.m4v,.webm,.mkv,.ogv"
    input.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;pointer-events:none"
    let settled = false
    const finish = (selection: PlayerMediaSelection | null) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(selection)
    }
    input.addEventListener("change", () => {
      const file = input.files?.[0]
      finish(file ? { source: file, title: file.name, origin: "local" } : null)
    }, { once: true })
    input.addEventListener("cancel", () => finish(null), { once: true })
    document.body.append(input)
    input.click()
  })
}

/** Mount `examples/player` standalone on an HTMLCanvasElement. */
export function mountPlayerWeb(canvas: HTMLCanvasElement, initialSource?: string): Promise<MountedView> {
  return mount(
    canvas,
    () => <PlayerApp initialSource={initialSource} translucent onPickFile={pickLocalVideo} />,
    { theme: { get: () => lightTheme } },
  )
}

/** Package `examples/player` as a floating desktop app for `@sunglint/desktop-simulator`. */
export function createPlayerDesktopApp(): SimulatedAppDescriptor {
  return {
    id: "player",
    name: "Media Player",
    iconSvg: PLAYER_ICON_SVG,
    drawIcon: drawPlayerAppIcon,
    defaultSize: { width: 880, height: 540 },
    minSize: { width: 560, height: 380 },
    titleBarHeight: 44,
    translucent: true,
    render(host: SimulatedAppHost) {
      let controller: PlayerAppController | undefined

      const publishHostChrome = () => {
        host.setMenus([
          {
            label: "File",
            items: [
              { label: "Open Video File…", shortcut: "⌘O", onSelect: () => controller?.openFile() },
              { type: "separator" },
              { label: "Close Window", shortcut: "⌘W", onSelect: () => host.closeWindow() },
            ],
          },
          {
            label: "Playback",
            items: [
              { label: "Play / Pause", shortcut: "Space", onSelect: () => controller?.togglePlay() },
              { label: "Skip Back 10s", onSelect: () => controller?.seekBy(-10) },
              { label: "Skip Forward 10s", onSelect: () => controller?.seekBy(10) },
              { type: "separator" },
              { label: "Previous Clip", onSelect: () => controller?.playPrev() },
              { label: "Next Clip", onSelect: () => controller?.playNext() },
              { type: "separator" },
              { label: "Mute / Unmute", shortcut: "M", onSelect: () => controller?.toggleMute() },
              { label: "Cycle Speed", onSelect: () => controller?.cycleRate() },
              { label: "Toggle Loop", onSelect: () => controller?.toggleLoop() },
              { label: "Toggle Video Fit", onSelect: () => controller?.toggleFit() },
              { label: "Toggle Playlist", onSelect: () => controller?.togglePlaylist() },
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
        <PlayerApp
          translucent
          onPickFile={pickLocalVideo}
          onChromeVisibilityChange={visible => host.setWindowControlsVisible(visible)}
          onController={ctrl => {
            controller = ctrl
            publishHostChrome()
          }}
        />
      )
    },
  }
}
