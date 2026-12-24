import { rawColor, type Bounds, type CanvasContext, type PaintColor, type Size } from "@sunglint/ui"
import type { SimulatedAppDescriptor } from "./types"

/** Crisp macOS Apple silhouette glyph drawn directly via GPU vector paths. */
export function drawAppleGlyph(canvas: CanvasContext, x: number, y: number, w: number, h: number, color: PaintColor): void {
  const sx = w / 14
  const sy = h / 17
  canvas.save()
  canvas.translate(x, y)
  canvas.scale(sx, sy)
  // Leaf
  canvas.beginPath()
  canvas.moveTo(9.6, 3.4)
  canvas.bezierTo(10.2, 2.6, 10.6, 1.6, 10.5, 0.7)
  canvas.bezierTo(9.6, 0.8, 8.5, 1.3, 7.9, 2.0)
  canvas.bezierTo(7.4, 2.6, 6.9, 3.6, 7.0, 4.5)
  canvas.bezierTo(8.0, 4.6, 9.0, 4.1, 9.6, 3.4)
  canvas.closePath()
  canvas.fill(color)
  // Body
  canvas.beginPath()
  canvas.moveTo(11.7, 9.2)
  canvas.bezierTo(11.7, 7.3, 13.2, 6.4, 13.3, 6.3)
  canvas.bezierTo(12.4, 5.0, 11.1, 4.8, 10.6, 4.8)
  canvas.bezierTo(9.5, 4.7, 8.4, 5.5, 7.8, 5.5)
  canvas.bezierTo(7.2, 5.5, 6.3, 4.8, 5.3, 4.8)
  canvas.bezierTo(4.1, 4.8, 2.9, 5.5, 2.3, 6.7)
  canvas.bezierTo(1.0, 9.0, 2.0, 12.4, 3.2, 14.2)
  canvas.bezierTo(3.8, 15.1, 4.5, 16.1, 5.5, 16.1)
  canvas.bezierTo(6.4, 16.0, 6.8, 15.5, 7.9, 15.5)
  canvas.bezierTo(9.0, 15.5, 9.3, 16.1, 10.3, 16.1)
  canvas.bezierTo(11.3, 16.0, 11.9, 15.1, 12.5, 14.2)
  canvas.bezierTo(13.2, 13.2, 13.5, 12.2, 13.5, 12.1)
  canvas.bezierTo(13.5, 12.1, 11.7, 11.4, 11.7, 9.2)
  canvas.closePath()
  canvas.fill(color)
  canvas.restore()
}

/** Crisp monochrome Wi-Fi status glyph. */
export function drawWifiGlyph(canvas: CanvasContext, x: number, y: number, size: number, color: PaintColor): void {
  const s = size / 16
  canvas.save()
  canvas.translate(x, y)
  canvas.scale(s, s)
  canvas.beginPath()
  canvas.arc(8, 12.4, 8.2, -Math.PI * 0.76, -Math.PI * 0.24)
  canvas.stroke(color, { width: 1.5, cap: "round" })
  canvas.beginPath()
  canvas.arc(8, 12.4, 5.1, -Math.PI * 0.75, -Math.PI * 0.25)
  canvas.stroke(color, { width: 1.5, cap: "round" })
  canvas.fillCircle(8, 12.2, 1.3, color)
  canvas.restore()
}

/** Authentic macOS two-pill Control Center icon. */
export function drawControlCenterGlyph(canvas: CanvasContext, x: number, y: number, size: number, color: PaintColor): void {
  const s = size / 16
  canvas.save()
  canvas.translate(x, y)
  canvas.scale(s, s)
  canvas.strokeRect(1.6, 2.6, 12.8, 4.4, color, 1.25, 2.2)
  canvas.fillCircle(12.0, 4.8, 1.35, color)
  canvas.strokeRect(1.6, 9.0, 12.8, 4.4, color, 1.25, 2.2)
  canvas.fillCircle(4.0, 11.2, 1.35, color)
  canvas.restore()
}

/** Windows 11 4-pane Start button glyph. */
export function drawWindowsStartGlyph(canvas: CanvasContext, x: number, y: number, size: number, color: PaintColor): void {
  const gap = Math.max(1.5, size * 0.08)
  const pane = (size - gap) / 2
  const r = Math.max(1, size * 0.06)
  canvas.fillRect(x, y, pane, pane, color, r)
  canvas.fillRect(x + pane + gap, y, pane, pane, color, r)
  canvas.fillRect(x, y + pane + gap, pane, pane, color, r)
  canvas.fillRect(x + pane + gap, y + pane + gap, pane, pane, color, r)
}

/** Authentic macOS Traffic Light hover glyph (`×`, `−`, diagonal expand arrows). */
export function drawMacTrafficGlyph(
  canvas: CanvasContext,
  kind: "close" | "minimize" | "maximize",
  cx: number,
  cy: number,
): void {
  if (kind === "close") {
    const c = rawColor("#4d0000b8")
    canvas.drawLine(cx - 2.6, cy - 2.6, cx + 2.6, cy + 2.6, c, 1.3, "round")
    canvas.drawLine(cx + 2.6, cy - 2.6, cx - 2.6, cy + 2.6, c, 1.3, "round")
    return
  }
  if (kind === "minimize") {
    const c = rawColor("#784800c8")
    canvas.drawLine(cx - 3.0, cy, cx + 3.0, cy, c, 1.35, "round")
    return
  }
  const c = rawColor("#004e00be")
  canvas.beginPath()
  canvas.moveTo(cx - 2.7, cy - 2.7)
  canvas.lineTo(cx + 0.8, cy - 2.7)
  canvas.lineTo(cx - 2.7, cy + 0.8)
  canvas.closePath()
  canvas.fill(c)
  canvas.beginPath()
  canvas.moveTo(cx + 2.7, cy + 2.7)
  canvas.lineTo(cx - 0.8, cy + 2.7)
  canvas.lineTo(cx + 2.7, cy - 0.8)
  canvas.closePath()
  canvas.fill(c)
}

/** Crisp macOS-style frosted Trash squircle icon for the Dock's right end. */
export function drawMacTrashIcon(canvas: CanvasContext, rect: Readonly<Bounds>): void {
  const { x, y, width: w, height: h } = rect
  const r = Math.max(6, w * 0.23)
  canvas.fillRect(x, y, w, h, rawColor("#d4d8e2e6"), r)
  canvas.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1, rawColor("#ffffff99"), 1, r)

  const sx = w / 38
  const sy = h / 38
  canvas.save()
  canvas.translate(x, y)
  canvas.scale(sx, sy)
  canvas.beginPath()
  canvas.moveTo(12, 13.5)
  canvas.lineTo(26, 13.5)
  canvas.lineTo(24.7, 27.2)
  canvas.quadTo(24.5, 29, 22.8, 29)
  canvas.lineTo(15.2, 29)
  canvas.quadTo(13.5, 29, 13.3, 27.2)
  canvas.closePath()
  canvas.fill(rawColor("#ffffff85"))
  canvas.stroke(rawColor("#52525b"), { width: 1.5, join: "round" })
  canvas.drawLine(10.5, 13.5, 27.5, 13.5, rawColor("#52525b"), 1.6, "round")
  canvas.drawLine(15.5, 10.6, 22.5, 10.6, rawColor("#52525b"), 1.6, "round")
  canvas.drawLine(16.4, 17, 16.7, 25.5, rawColor("#71717a"), 1.25, "round")
  canvas.drawLine(19.0, 17, 19.0, 25.5, rawColor("#71717a"), 1.25, "round")
  canvas.drawLine(21.6, 17, 21.3, 25.5, rawColor("#71717a"), 1.25, "round")
  canvas.restore()
}

/** Render an app's icon via its native GPU vector painter when provided, or SVG fallback. */
export function drawAppIcon(canvas: CanvasContext, app: SimulatedAppDescriptor, rect: Readonly<Bounds>): void {
  if (app.drawIcon) {
    app.drawIcon(canvas, rect)
    return
  }
  canvas.drawSvg(app.iconSvg, rect.x, rect.y, rect.width, rect.height, "contain")
}

/** Default fallback tray icon when a window registers a tray without a custom glyph. */
export function drawDefaultTrayGlyph(canvas: CanvasContext, size: Readonly<Size>, color: PaintColor): void {
  const s = Math.min(size.width, size.height)
  const ox = (size.width - s) / 2
  const oy = (size.height - s) / 2
  canvas.strokeRect(ox + 1.5, oy + 2, s - 3, s - 4, color, 1.35, 3)
  canvas.fillCircle(ox + s / 2, oy + s / 2, 2, color)
}
