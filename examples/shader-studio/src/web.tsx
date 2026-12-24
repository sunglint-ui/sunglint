/** @jsxImportSource @sunglint/ui */
import { rawColor, type Bounds, type CanvasContext, type PaintColor, type Size } from "@sunglint/ui"
import type { SimulatedAppDescriptor, SimulatedAppHost } from "../../../website/src/desktop-simulator"
import { ShaderStudioApp, type ShaderStudioController } from "./app"
import { SHADER_STUDIO_PAINTS } from "./shaders"

const SHADER_ICON_SVG = `<svg width="38" height="38" viewBox="0 0 38 38" fill="none">
  <rect x="2" y="2" width="34" height="34" rx="8.5" fill="#4f46e5"/>
  <circle cx="19" cy="19" r="9.5" stroke="#38bdf8" stroke-width="2.2"/>
  <circle cx="19" cy="19" r="4.2" fill="#f472b6"/>
</svg>`

function drawShaderStudioIcon(canvas: CanvasContext, rect: Readonly<Bounds>): void {
  const { x, y, width: w, height: h } = rect
  const r = Math.max(6, w * 0.235)
  canvas.beginPath()
  canvas.roundedRect(x, y, w, h, r)
  canvas.fill({
    from: [x, y],
    to: [x + w, y + h],
    stops: [
      [0, rawColor("#06b6d4")],
      [0.52, rawColor("#6366f1")],
      [1, rawColor("#ec4899")],
    ],
  })
  canvas.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1, rawColor("#ffffff58"), 0.85, r)

  const cx = x + w * 0.5
  const cy = y + h * 0.5
  canvas.strokeCircle(cx, cy, w * 0.27, rawColor("#ffffffd8"), Math.max(1.2, w * 0.055))
  canvas.fillCircle(cx, cy, w * 0.12, rawColor("#ffffff"))
  canvas.fillCircle(cx + w * 0.19, cy - h * 0.17, w * 0.06, rawColor("#fef08a"))
}

function drawShaderTrayGlyph(canvas: CanvasContext, size: Readonly<Size>, color: PaintColor): void {
  const cx = size.width / 2
  const cy = size.height / 2
  canvas.strokeCircle(cx, cy, Math.min(cx, cy) - 2, color, 1.5)
  canvas.fillCircle(cx, cy, 2.2, color)
}

/** Package `examples/shader-studio` as a floating desktop app for `@sunglint/desktop-simulator`. */
export function createShaderStudioDesktopApp(): SimulatedAppDescriptor {
  return {
    id: "shader-studio",
    name: "Shader Studio",
    iconSvg: SHADER_ICON_SVG,
    drawIcon: drawShaderStudioIcon,
    defaultSize: { width: 960, height: 560 },
    minSize: { width: 660, height: 400 },
    titleBarHeight: 44,
    translucent: true,
    shaders: SHADER_STUDIO_PAINTS,
    webgl2: () => import("./webgl2-shaders").then(module => module.default),
    render(host: SimulatedAppHost) {
      let controller: ShaderStudioController | undefined

      const publishChrome = () => {
        host.setMenus([
          {
            label: "Lab",
            items: [
              { label: "Shader Paint (defineShaderPaint)", onSelect: () => controller?.setTab("paint") },
              { label: "Compute Custom Pass (defineCustomPass)", onSelect: () => controller?.setTab("compute") },
              { type: "separator" },
              { label: "Aurora Ribbon Preset", onSelect: () => { controller?.setTab("paint"); controller?.setPaintPreset("aurora") } },
              { label: "Wave Interference Preset", onSelect: () => { controller?.setTab("paint"); controller?.setPaintPreset("ripple") } },
              { type: "separator" },
              { label: "Pause / Resume GPU Clock", shortcut: "Space", onSelect: () => controller?.togglePaused() },
              { label: "Reset 16k Particles", shortcut: "⌘R", onSelect: () => controller?.resetParticles() },
            ],
          },
          {
            label: "View",
            items: [
              { label: "Toggle WGSL Inspector", shortcut: "⌘/", onSelect: () => controller?.toggleSource() },
              { type: "separator" },
              { label: "Minimize", shortcut: "⌘M", onSelect: () => host.minimizeWindow() },
              { label: "Maximize / Restore", onSelect: () => host.toggleMaximizeWindow() },
              { label: "Close Window", shortcut: "⌘W", onSelect: () => host.closeWindow() },
            ],
          },
        ])

        host.setTray({
          drawIcon: drawShaderTrayGlyph,
          tooltip: "GPU Shader Studio",
          items: [
            { label: "Shader Paint Lab", onSelect: () => { host.focusWindow(); controller?.setTab("paint") } },
            { label: "16k Compute Particle Field", onSelect: () => { host.focusWindow(); controller?.setTab("compute") } },
            { label: "Pause / Resume", onSelect: () => controller?.togglePaused() },
            { type: "separator" },
            { label: "Quit Shader Studio", onSelect: () => host.quitApp() },
          ],
        })
      }

      return (
        <ShaderStudioApp
          translucent
          onController={next => {
            controller = next
            publishChrome()
          }}
        />
      )
    },
  }
}
