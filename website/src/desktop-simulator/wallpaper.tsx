/** @jsxImportSource @sunglint/ui */
import { Canvas, rawColor, type CanvasContext, type Child } from "@sunglint/ui"
import type { DesktopPlatform, SimulatorThemeMode } from "./types"

type HexColor = `#${string}`

function drawGlowOrb(
  canvas: CanvasContext,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: HexColor,
  peakAlpha: number,
): void {
  const rings = 5
  for (let i = 0; i < rings; i++) {
    const t = i / (rings - 1)
    const scale = 1 - t * 0.68
    canvas.save()
    canvas.setAlpha(peakAlpha * (0.24 + t * 0.42))
    canvas.beginPath()
    canvas.ellipse(cx, cy, rx * scale, ry * scale)
    canvas.fill(rawColor(color))
    canvas.restore()
  }
}

function drawMacOSWallpaper(canvas: CanvasContext, w: number, h: number, dark: boolean): void {
  // Base sky gradient
  canvas.beginPath()
  canvas.rect(0, 0, w, h)
  canvas.fill({
    from: [0, 0],
    to: [w * 0.45, h],
    stops: dark
      ? [
          [0, rawColor("#07132b")],
          [0.42, rawColor("#132b56")],
          [0.74, rawColor("#2b1c54")],
          [1, rawColor("#170f2e")],
        ]
      : [
          [0, rawColor("#5ea8ff")],
          [0.38, rawColor("#9dc8ff")],
          [0.72, rawColor("#e3c6ff")],
          [1, rawColor("#ffd5b5")],
        ],
  })

  // Luminous atmospheric color blooms (gives rich color bleed behind translucent windows)
  if (dark) {
    drawGlowOrb(canvas, w * 0.14, h * 0.24, w * 0.38, h * 0.42, "#06b6d4", 0.34)
    drawGlowOrb(canvas, w * 0.82, h * 0.18, w * 0.42, h * 0.44, "#8b5cf6", 0.36)
    drawGlowOrb(canvas, w * 0.62, h * 0.64, w * 0.44, h * 0.40, "#f43f5e", 0.28)
    drawGlowOrb(canvas, w * 0.26, h * 0.78, w * 0.42, h * 0.38, "#0ea5e9", 0.34)
    drawGlowOrb(canvas, w * 0.86, h * 0.74, w * 0.32, h * 0.34, "#f59e0b", 0.24)
  } else {
    drawGlowOrb(canvas, w * 0.16, h * 0.22, w * 0.40, h * 0.42, "#22d3ee", 0.34)
    drawGlowOrb(canvas, w * 0.80, h * 0.18, w * 0.42, h * 0.42, "#818cf8", 0.34)
    drawGlowOrb(canvas, w * 0.72, h * 0.78, w * 0.44, h * 0.38, "#fb923c", 0.38)
    drawGlowOrb(canvas, w * 0.24, h * 0.76, w * 0.38, h * 0.36, "#2dd4bf", 0.34)
  }

  // Sweeping Sonoma/Sequoia silk wave 1 (upper horizon ribbon)
  canvas.beginPath()
  canvas.moveTo(0, h * 0.48)
  canvas.bezierTo(w * 0.24, h * 0.24, w * 0.56, h * 0.64, w, h * 0.34)
  canvas.lineTo(w, h)
  canvas.lineTo(0, h)
  canvas.closePath()
  canvas.fill({
    from: [0, h * 0.28],
    to: [w, h * 0.92],
    stops: dark
      ? [
          [0, rawColor("#0ea5e970")],
          [0.45, rawColor("#6366f178")],
          [1, rawColor("#ec489968")],
        ]
      : [
          [0, rawColor("#38bdf866")],
          [0.5, rawColor("#a78bfa62")],
          [1, rawColor("#fb71855c")],
        ],
  })

  // Silk wave 2 (mid luminous fold)
  canvas.beginPath()
  canvas.moveTo(0, h * 0.68)
  canvas.bezierTo(w * 0.28, h * 0.44, w * 0.62, h * 0.84, w, h * 0.54)
  canvas.lineTo(w, h)
  canvas.lineTo(0, h)
  canvas.closePath()
  canvas.fill({
    from: [0, h * 0.46],
    to: [w, h],
    stops: dark
      ? [
          [0, rawColor("#0891b2b0")],
          [0.46, rawColor("#4f46e5a8")],
          [0.82, rawColor("#db277796")],
          [1, rawColor("#f9731680")],
        ]
      : [
          [0, rawColor("#0ea5e958")],
          [0.48, rawColor("#6366f14a")],
          [1, rawColor("#f9731652")],
        ],
  })

  // Crisp crest rim light on wave 2
  canvas.beginPath()
  canvas.moveTo(0, h * 0.68)
  canvas.bezierTo(w * 0.28, h * 0.44, w * 0.62, h * 0.84, w, h * 0.54)
  canvas.stroke(rawColor(dark ? "#7dd3fc66" : "#ffffff99"), { width: 2 })

  // Silk wave 3 (foreground deep ridge)
  canvas.beginPath()
  canvas.moveTo(0, h * 0.84)
  canvas.bezierTo(w * 0.34, h * 0.62, w * 0.70, h * 0.94, w, h * 0.72)
  canvas.lineTo(w, h)
  canvas.lineTo(0, h)
  canvas.closePath()
  canvas.fill({
    from: [0, h * 0.65],
    to: [w, h],
    stops: dark
      ? [
          [0, rawColor("#0b2447d4")],
          [0.55, rawColor("#1e1b4bd8")],
          [1, rawColor("#3b1542d4")],
        ]
      : [
          [0, rawColor("#0284c740")],
          [0.55, rawColor("#4f46e532")],
          [1, rawColor("#ea580c34")],
        ],
  })

  // Subtle highlight rim on wave 3
  canvas.beginPath()
  canvas.moveTo(0, h * 0.84)
  canvas.bezierTo(w * 0.34, h * 0.62, w * 0.70, h * 0.94, w, h * 0.72)
  canvas.stroke(rawColor(dark ? "#e879f950" : "#ffffffaa"), { width: 1.5 })

  // Crisp subtle stars in dark sky
  if (dark) {
    const stars = [
      [0.08, 0.12, 1.3], [0.19, 0.09, 1.0], [0.31, 0.16, 1.4], [0.44, 0.11, 1.1],
      [0.58, 0.08, 1.2], [0.71, 0.14, 1.5], [0.84, 0.10, 1.1], [0.92, 0.21, 1.3],
      [0.24, 0.28, 0.9], [0.64, 0.22, 1.0], [0.78, 0.30, 1.1],
    ] as const
    for (const [sx, sy, r] of stars) {
      canvas.beginPath()
      canvas.ellipse(sx * w, sy * h, r, r)
      canvas.fill(rawColor("#ffffff88"))
    }
  }
}

function drawWindowsWallpaper(canvas: CanvasContext, w: number, h: number, dark: boolean): void {
  canvas.beginPath()
  canvas.rect(0, 0, w, h)
  canvas.fill({
    from: [0, 0],
    to: [w, h],
    stops: dark
      ? [
          [0, rawColor("#040b1d")],
          [0.5, rawColor("#091b3d")],
          [1, rawColor("#050d21")],
        ]
      : [
          [0, rawColor("#dbeafe")],
          [0.52, rawColor("#eef6ff")],
          [1, rawColor("#cfe4ff")],
        ],
  })

  const cx = w * 0.5
  const cy = h * 0.5
  const s = Math.min(w, h)

  drawGlowOrb(canvas, cx, cy, s * 0.56, s * 0.52, dark ? "#2563eb" : "#3b82f6", dark ? 0.36 : 0.26)
  drawGlowOrb(canvas, cx + s * 0.18, cy - s * 0.1, s * 0.38, s * 0.36, "#38bdf8", dark ? 0.30 : 0.28)
  drawGlowOrb(canvas, cx - s * 0.2, cy + s * 0.14, s * 0.36, s * 0.32, "#6366f1", dark ? 0.28 : 0.22)

  // Windows 11 Bloom folded glass petals
  const petals: readonly {
    readonly dx: number
    readonly dy: number
    readonly rx: number
    readonly ry: number
    readonly rot: number
    readonly from: HexColor
    readonly to: HexColor
    readonly rim: HexColor
  }[] = dark
    ? [
        { dx: -0.14, dy: 0.06, rx: 0.30, ry: 0.18, rot: -0.45, from: "#1d4ed8cc", to: "#38bdf8aa", rim: "#93c5fd66" },
        { dx: 0.14, dy: -0.05, rx: 0.31, ry: 0.19, rot: 0.38, from: "#2563ebd0", to: "#60a5facc", rim: "#bae6fd77" },
        { dx: -0.04, dy: -0.14, rx: 0.24, ry: 0.15, rot: -0.18, from: "#3b82f6d4", to: "#818cf8b8", rim: "#dbeafe66" },
        { dx: 0.06, dy: 0.14, rx: 0.26, ry: 0.14, rot: 0.22, from: "#0284c7cc", to: "#22d3eeaa", rim: "#7dd3fc77" },
      ]
    : [
        { dx: -0.14, dy: 0.06, rx: 0.30, ry: 0.18, rot: -0.45, from: "#2563eb99", to: "#60a5fa88", rim: "#ffffffbb" },
        { dx: 0.14, dy: -0.05, rx: 0.31, ry: 0.19, rot: 0.38, from: "#3b82f6aa", to: "#38bdf899", rim: "#ffffffcc" },
        { dx: -0.04, dy: -0.14, rx: 0.24, ry: 0.15, rot: -0.18, from: "#6366f188", to: "#93c5fd99", rim: "#ffffffaa" },
        { dx: 0.06, dy: 0.14, rx: 0.26, ry: 0.14, rot: 0.22, from: "#0ea5e988", to: "#7dd3fc99", rim: "#ffffffcc" },
      ]

  for (const p of petals) {
    canvas.save()
    canvas.translate(cx + p.dx * s, cy + p.dy * s)
    canvas.rotate(p.rot)
    const rx = p.rx * s
    const ry = p.ry * s
    canvas.beginPath()
    canvas.ellipse(0, 0, rx, ry)
    canvas.fill({
      from: [-rx, -ry],
      to: [rx, ry],
      stops: [
        [0, rawColor(p.from)],
        [1, rawColor(p.to)],
      ],
    })
    canvas.stroke(rawColor(p.rim), { width: 1.5 })
    canvas.restore()
  }
}

function drawLinuxWallpaper(canvas: CanvasContext, w: number, h: number, dark: boolean): void {
  canvas.beginPath()
  canvas.rect(0, 0, w, h)
  canvas.fill({
    from: [0, 0],
    to: [w, h],
    stops: dark
      ? [
          [0, rawColor("#1c0d24")],
          [0.48, rawColor("#2d1436")],
          [1, rawColor("#13111f")],
        ]
      : [
          [0, rawColor("#fff5eb")],
          [0.5, rawColor("#fceef8")],
          [1, rawColor("#ebe8ff")],
        ],
  })

  if (dark) {
    drawGlowOrb(canvas, w * 0.20, h * 0.25, w * 0.42, h * 0.44, "#f97316", 0.34)
    drawGlowOrb(canvas, w * 0.80, h * 0.72, w * 0.44, h * 0.44, "#c026d3", 0.34)
    drawGlowOrb(canvas, w * 0.56, h * 0.34, w * 0.34, h * 0.34, "#6366f1", 0.26)
  } else {
    drawGlowOrb(canvas, w * 0.20, h * 0.25, w * 0.42, h * 0.44, "#fb923c", 0.36)
    drawGlowOrb(canvas, w * 0.80, h * 0.72, w * 0.44, h * 0.44, "#c084fc", 0.34)
    drawGlowOrb(canvas, w * 0.52, h * 0.50, w * 0.34, h * 0.32, "#f472b6", 0.24)
  }

  // Sweeping GNOME geometric ribbon 1
  canvas.beginPath()
  canvas.moveTo(0, h * 0.58)
  canvas.lineTo(w * 0.44, h * 0.22)
  canvas.lineTo(w, h * 0.52)
  canvas.lineTo(w, h)
  canvas.lineTo(0, h)
  canvas.closePath()
  canvas.fill({
    from: [0, h * 0.22],
    to: [w, h],
    stops: dark
      ? [
          [0, rawColor("#e9542078")],
          [0.55, rawColor("#9333ea70")],
          [1, rawColor("#312e8178")],
        ]
      : [
          [0, rawColor("#fb923c4a")],
          [0.55, rawColor("#c084fc42")],
          [1, rawColor("#818cf840")],
        ],
  })

  // Sweeping GNOME geometric ribbon 2
  canvas.beginPath()
  canvas.moveTo(0, h * 0.78)
  canvas.lineTo(w * 0.62, h * 0.44)
  canvas.lineTo(w, h * 0.68)
  canvas.lineTo(w, h)
  canvas.lineTo(0, h)
  canvas.closePath()
  canvas.fill({
    from: [0, h * 0.44],
    to: [w, h],
    stops: dark
      ? [
          [0, rawColor("#77216fa8")],
          [0.52, rawColor("#4c1d95a4")],
          [1, rawColor("#1e1b4bb0")],
        ]
      : [
          [0, rawColor("#e9542034")],
          [0.55, rawColor("#9333ea2e")],
          [1, rawColor("#4f46e52a")],
        ],
  })

  canvas.beginPath()
  canvas.moveTo(0, h * 0.78)
  canvas.lineTo(w * 0.62, h * 0.44)
  canvas.lineTo(w, h * 0.68)
  canvas.stroke(rawColor(dark ? "#fb923c66" : "#ffffffaa"), { width: 1.75 })
}

function drawWallpaper(
  canvas: CanvasContext,
  width: number,
  height: number,
  platform: DesktopPlatform,
  theme: SimulatorThemeMode,
): void {
  if (width <= 0 || height <= 0) return
  const dark = theme === "dark"
  if (platform === "macos") drawMacOSWallpaper(canvas, width, height, dark)
  else if (platform === "windows") drawWindowsWallpaper(canvas, width, height, dark)
  else drawLinuxWallpaper(canvas, width, height, dark)
}

export interface DesktopWallpaperProps {
  readonly platform: () => DesktopPlatform
  readonly themeMode: () => SimulatorThemeMode
  /** Use `"root"` when mounted as a standalone canvas root, or `"layer"` inside `<Layers>`. Defaults to `"root"`. */
  readonly fill?: "root" | "layer"
}

export function DesktopWallpaper(props: DesktopWallpaperProps): Child {
  const draw = (canvas: CanvasContext, { width, height }: { width: number; height: number }) => {
    drawWallpaper(canvas, width, height, props.platform(), props.themeMode())
  }
  if (props.fill === "layer") {
    return <Canvas width="100%" height="100%" accessibility={false} draw={draw} />
  }
  return <Canvas grow={1} width="100%" accessibility={false} draw={draw} />
}
