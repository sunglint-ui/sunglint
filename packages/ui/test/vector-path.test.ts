import { expect, test } from "bun:test"
import { drawIconNodes, drawVectorSvg, type Color } from "../src"
import { runCanvasDraw } from "../src/render/canvas-context"
import { PathBuilder, recordVector, type VectorDrawing } from "../src/render/vector/canvas"
import type { DrawCanvas } from "../src/runtime/views"
import { noText, noop } from "./harness"
import { testDark as darkTheme } from "./themes"

const tau = 2 * Math.PI
const resolveColor = (color: string): Color => (color.startsWith("#") ? color as Color : "#ffffff")

function captureCanvasDrawing(
  width: number,
  height: number,
  draw: Parameters<typeof runCanvasDraw>[3],
  onVector?: (vector: Parameters<Parameters<DrawCanvas["drawVector"]>[4]>[0]) => void,
): VectorDrawing {
  let captured: VectorDrawing | undefined
  const base: DrawCanvas = {
    textRevision: 1,
    theme: darkTheme,
    text: noText,
    resolveColor,
    fillRect: noop,
    fillText: noop,
    drawImage: () => "ready",
    drawVideo: () => "ready",
    drawSvg: () => "ready",
    drawVector(x, y, w, h, fn) {
      expect(x).toBe(0)
      expect(y).toBe(0)
      captured = recordVector(w, h, vector => {
        onVector?.(vector)
        fn(vector)
      }, resolveColor)
      return "ready"
    },
    animated: (_k, target) => target,
  }
  runCanvasDraw(base, width, height, draw)
  if (!captured) throw new Error("Expected drawVector to be called")
  return captured
}

test("PathBuilder.arc emits M on empty path and L on non-empty path", () => {
  const emptyPath = new PathBuilder()
  emptyPath.arc(50, 50, 20, 0, Math.PI / 2)
  const emptyCmds = emptyPath.snapshot()
  expect(emptyCmds[0]).toEqual(["M", 70, 50])
  expect(emptyCmds.length).toBe(2) // M + 1 cubic quadrant
  expect(emptyCmds[1][0]).toBe("C")

  const continued = new PathBuilder()
  continued.moveTo(10, 10)
  continued.arc(50, 50, 20, 0, Math.PI / 2)
  const contCmds = continued.snapshot()
  expect(contCmds[0]).toEqual(["M", 10, 10])
  expect(contCmds[1]).toEqual(["L", 70, 50])
  expect(contCmds.length).toBe(3)
})

test("PathBuilder.arc keeps end === start as zero sweep and clamps |end - start| >= 2π to a full circle", () => {
  // Zero sweep (CW and CCW): only M at start, no curves.
  for (const ccw of [false, true]) {
    const p = new PathBuilder()
    p.arc(10, 20, 15, 0.5, 0.5, ccw)
    const cmds = p.snapshot()
    expect(cmds.length).toBe(1)
    expect(cmds[0][0]).toBe("M")
    expect(cmds[0][1]).toBeCloseTo(10 + Math.cos(0.5) * 15, 6)
    expect(cmds[0][2]).toBeCloseTo(20 + Math.sin(0.5) * 15, 6)
  }

  // Full circle clamp for |end - start| >= 2π (both exact 2π and > 2π, both directions).
  const fullCases: readonly [number, number, boolean][] = [
    [0, tau, false],
    [0, 3 * Math.PI, false],
    [0, -tau, true],
    [0, -3 * Math.PI, true],
    [0, tau, true],
    [tau, 0, false],
  ]
  for (const [start, end, ccw] of fullCases) {
    const p = new PathBuilder()
    p.arc(40, 30, 10, start, end, ccw)
    const cmds = p.snapshot()
    expect(cmds.length).toBe(5) // M + 4 quadrant cubics
    expect(cmds[0]).toEqual(["M", 50, 30])
    const last = cmds[4]
    expect(last[0]).toBe("C")
    expect(last[5]).toBeCloseTo(50, 6)
    expect(last[6]).toBeCloseTo(30, 6)
    // First quadrant goes downward (+y) for CW, upward (-y) for CCW.
    const first = cmds[1]
    expect(first[0]).toBe("C")
    expect(first[6]).toBeCloseTo(ccw ? 20 : 40, 6)
  }

  // Partial sweeps: 0 -> π/2 CW is 1 quadrant; CCW is 3 quadrants.
  const cw = new PathBuilder()
  cw.arc(0, 0, 10, 0, Math.PI / 2, false)
  expect(cw.snapshot().length).toBe(2)

  const ccw = new PathBuilder()
  ccw.arc(0, 0, 10, 0, Math.PI / 2, true)
  expect(ccw.snapshot().length).toBe(4)
})

test("PathBuilder.roundedRect clamps negative and NaN radii to a sharp rect and oversized radii to half dimensions", () => {
  const expectedRect = new PathBuilder()
  expectedRect.rect(10, 20, 100, 50)
  const rectCmds = expectedRect.snapshot()

  for (const [rx, ry] of [[-10, -10], [-5, 12], [12, -5], [0, 10], [Number.NaN, 10]] as const) {
    const p = new PathBuilder()
    p.roundedRect(10, 20, 100, 50, rx, ry)
    expect(p.snapshot()).toEqual(rectCmds)
  }

  // Oversized radii clamp to width/2 and height/2.
  const clamped = new PathBuilder()
  clamped.roundedRect(0, 0, 40, 20, 999, 999)
  const exact = new PathBuilder()
  exact.roundedRect(0, 0, 40, 20, 20, 10)
  expect(clamped.snapshot()).toEqual(exact.snapshot())
})

test("PathBuilder.snapshot is isolated from later mutations and ignores non-finite inputs", () => {
  const p = new PathBuilder()
  p.moveTo(1, 2)
  p.lineTo(Number.NaN, 5)
  p.lineTo(3, 4)
  const first = p.snapshot()
  p.beginPath()
  p.rect(0, 0, 10, 10)
  expect(first).toEqual([["M", 1, 2], ["L", 3, 4]])
})

test("Recorder and CanvasContextImpl produce identical paths and flushVectors skips command replay on Recorder", () => {
  const buildShapes = (target: Pick<PathBuilder, "beginPath" | "moveTo" | "arc" | "roundedRect" | "circle" | "closePath">) => {
    target.beginPath()
    target.roundedRect(5, 5, 40, 20, -4)
    target.roundedRect(10, 30, 50, 30, 8, 6)
    target.arc(80, 40, 15, 0, 0)
    target.arc(80, 40, 15, 0, Math.PI * 1.5, true)
    target.circle(20, 80, 10)
    target.closePath()
  }

  const direct = recordVector(200, 120, v => {
    v.translate(12, 8)
    buildShapes(v)
    v.fill("#38bdf8", "evenodd")
    v.stroke("#f43f5e", { width: 2, dash: [4, 2] })
  }, resolveColor)

  let replayedCommands = 0
  const viaCanvas = captureCanvasDrawing(200, 120, ctx => {
    ctx.translate(12, 8)
    buildShapes(ctx)
    ctx.fill("#38bdf8", "evenodd")
    ctx.stroke("#f43f5e", { width: 2, dash: [4, 2] })
  }, vector => {
    const origMoveTo = vector.moveTo.bind(vector)
    const origLineTo = vector.lineTo.bind(vector)
    const origBezierTo = vector.bezierTo.bind(vector)
    vector.moveTo = (x, y) => { replayedCommands++; origMoveTo(x, y) }
    vector.lineTo = (x, y) => { replayedCommands++; origLineTo(x, y) }
    vector.bezierTo = (a, b, c, d, e, f) => { replayedCommands++; origBezierTo(a, b, c, d, e, f) }
  })

  expect(replayedCommands).toBe(0)
  expect(viaCanvas).toEqual(direct)
})

test("drawIconNodes renders Lucide-style IconNode arrays with theme PaintColor and absoluteStrokeWidth", () => {
  const resolveTheme = (c: string): Color => (c === "accent" ? "#38bdf8" : c.startsWith("#") ? (c as Color) : "#fafafa")
  const drawing = recordVector(
    16,
    16,
    v =>
      drawIconNodes(
        v,
        16,
        16,
        [
          ["path", { d: "m15 18-6-6 6-6" }],
          ["circle", { cx: 12, cy: 12, r: 1, fill: "currentColor" }],
        ],
        { color: "accent", strokeWidth: 2, absoluteStrokeWidth: true },
      ),
    resolveTheme,
  )

  expect(drawing.operations.length).toBe(3)
  expect(drawing.operations[0]?.paint).toBe("#38bdf8")
  expect("stroke" in drawing.operations[0]!).toBe(true)
  if ("stroke" in drawing.operations[0]!) {
    // 2 * 24 / 16 = 3 in 24x24 viewBox space -> ~2px visual stroke at 16px size
    expect(drawing.operations[0].stroke.width).toBeCloseTo(3, 5)
    expect(drawing.operations[0].stroke.cap).toBe("round")
    expect(drawing.operations[0].stroke.join).toBe("round")
  }
  expect(drawing.operations[1]?.paint).toBe("#38bdf8")
  expect("rule" in drawing.operations[1]!).toBe(true)
})

test("drawVectorSvg binds currentColor to theme PaintColor and returns false for unsupported SVG features", () => {
  const resolveTheme = (c: string): Color => (c === "mutedText" ? "#a1a1aa" : c.startsWith("#") ? (c as Color) : "#ffffff")
  const svgMarkup = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false"><path d="M5 12h14"/></svg>`
  const drawing = recordVector(
    20,
    20,
    v => {
      const ok = drawVectorSvg(v, 20, 20, svgMarkup, { color: "mutedText", strokeWidth: 1.5 })
      expect(ok).toBe(true)
    },
    resolveTheme,
  )
  expect(drawing.operations.length).toBe(1)
  expect(drawing.operations[0]?.paint).toBe("#a1a1aa")
  if ("stroke" in drawing.operations[0]!) {
    expect(drawing.operations[0].stroke.width).toBe(1.5)
  }

  const bad = recordVector(20, 20, v => {
    expect(drawVectorSvg(v, 20, 20, `<svg><filter id="x"/></svg>`)).toBe(false)
  }, resolveTheme)
  expect(bad.operations.length).toBe(0)
})
