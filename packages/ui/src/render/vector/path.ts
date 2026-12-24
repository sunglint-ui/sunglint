export type PathCommand =
  | readonly ["M" | "L", number, number]
  | readonly ["Q", number, number, number, number]
  | readonly ["C", number, number, number, number, number, number]
  | readonly ["Z"]

const tau = 2 * Math.PI
const quarter = (4 / 3) * Math.tan(Math.PI / 8)

/**
 * Shared 2D vector path builder used by both `Recorder` (`VectorCanvas`) and `CanvasContextImpl`.
 * Non-finite coordinates are ignored; `snapshot()` returns a defensive copy for queueing/recording.
 */
export class PathBuilder {
  private commands: PathCommand[] = []

  get length(): number {
    return this.commands.length
  }

  get isEmpty(): boolean {
    return this.commands.length === 0
  }

  beginPath(): void {
    this.commands = []
  }

  moveTo(x: number, y: number): void {
    if (Number.isFinite(x) && Number.isFinite(y)) this.commands.push(["M", x, y])
  }

  lineTo(x: number, y: number): void {
    if (Number.isFinite(x) && Number.isFinite(y)) this.commands.push(["L", x, y])
  }

  quadTo(cx: number, cy: number, x: number, y: number): void {
    if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(x) && Number.isFinite(y)) {
      this.commands.push(["Q", cx, cy, x, y])
    }
  }

  bezierTo(cx1: number, cy1: number, cx2: number, cy2: number, x: number, y: number): void {
    if (Number.isFinite(cx1) && Number.isFinite(cy1) && Number.isFinite(cx2) &&
        Number.isFinite(cy2) && Number.isFinite(x) && Number.isFinite(y)) {
      this.commands.push(["C", cx1, cy1, cx2, cy2, x, y])
    }
  }

  closePath(): void {
    this.commands.push(["Z"])
  }

  rect(x: number, y: number, width: number, height: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return
    this.commands.push(
      ["M", x, y],
      ["L", x + width, y],
      ["L", x + width, y + height],
      ["L", x, y + height],
      ["Z"],
    )
  }

  roundedRect(x: number, y: number, width: number, height: number, rx: number, ry = rx): void {
    if (!(width > 0 && height > 0) || !Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(width) || !Number.isFinite(height)) return
    rx = Number.isFinite(rx) ? Math.min(Math.max(0, rx), width / 2) : 0
    ry = Number.isFinite(ry) ? Math.min(Math.max(0, ry), height / 2) : 0
    if (!(rx > 0 && ry > 0)) {
      this.rect(x, y, width, height)
      return
    }
    const right = x + width
    const bottom = y + height
    const dx = rx * (1 - quarter)
    const dy = ry * (1 - quarter)
    this.commands.push(
      ["M", x + rx, y],
      ["L", right - rx, y],
      ["C", right - dx, y, right, y + dy, right, y + ry],
      ["L", right, bottom - ry],
      ["C", right, bottom - dy, right - dx, bottom, right - rx, bottom],
      ["L", x + rx, bottom],
      ["C", x + dx, bottom, x, bottom - dy, x, bottom - ry],
      ["L", x, y + ry],
      ["C", x, y + dy, x + dx, y, x + rx, y],
      ["Z"],
    )
  }

  circle(cx: number, cy: number, radius: number): void {
    this.ellipse(cx, cy, radius, radius)
  }

  ellipse(cx: number, cy: number, rx: number, ry: number): void {
    if (!(rx > 0 && ry > 0) || !Number.isFinite(cx) || !Number.isFinite(cy) ||
        !Number.isFinite(rx) || !Number.isFinite(ry)) return
    this.commands.push(["M", cx + rx, cy])
    this.arcCurves(cx, cy, rx, ry, 0, tau)
    this.commands.push(["Z"])
  }

  arc(cx: number, cy: number, radius: number, start: number, end: number, counterclockwise = false): void {
    if (!(radius > 0) || !Number.isFinite(cx) || !Number.isFinite(cy) ||
        !Number.isFinite(radius) || !Number.isFinite(start) || !Number.isFinite(end)) return
    const delta = end - start
    const startAngle = start % tau
    const sx = cx + Math.cos(startAngle) * radius
    const sy = cy + Math.sin(startAngle) * radius
    this.commands.push(this.commands.length === 0 ? ["M", sx, sy] : ["L", sx, sy])
    if (delta === 0) return
    let sweep: number
    if (Math.abs(delta) >= tau) {
      sweep = counterclockwise ? -tau : tau
    } else if (counterclockwise) {
      sweep = delta < 0 ? delta : delta - tau
    } else {
      sweep = delta > 0 ? delta : delta + tau
    }
    this.arcCurves(cx, cy, radius, radius, startAngle, sweep)
  }

  snapshot(): PathCommand[] {
    return this.commands.slice()
  }

  private arcCurves(cx: number, cy: number, rx: number, ry: number, start: number, sweep: number): void {
    const count = Math.ceil(Math.abs(sweep) / (Math.PI / 2))
    const step = sweep / count
    const k = (4 / 3) * Math.tan(step / 4)
    for (let index = 0; index < count; index++) {
      const a = start + index * step
      const b = index === count - 1 && Math.abs(sweep) === tau ? start : a + step
      const ax = Math.cos(a)
      const ay = Math.sin(a)
      const bx = Math.cos(b)
      const by = Math.sin(b)
      this.commands.push([
        "C",
        cx + (ax - k * ay) * rx, cy + (ay + k * ax) * ry,
        cx + (bx + k * by) * rx, cy + (by - k * bx) * ry,
        cx + bx * rx, cy + by * ry,
      ])
    }
  }
}
