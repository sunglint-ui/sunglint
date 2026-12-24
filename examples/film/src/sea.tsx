import { Canvas, rawColor } from "@sunglint/ui"
import { drawingFor, glints, gold } from "../../../scripts/sunglint-mark"
import { clamp } from "./time"

export interface SeaState {
  /** Where the middle of the S is, and half the size of its tile, in pixels. */
  x: number
  y: number
  unit: number
  /** When in its loop the sea is. */
  moment: number
  /** 0 is open water, and 1 the full path of light. */
  path: number
  alpha: number
  /** A place that dots stay out of, for words, and how much. */
  quiet?: { x: number; y: number; width: number; height: number; amount: number }
}

const mark = drawingFor(1024)
export const markMoment = mark.moment

export function Sea(props: { width: number; height: number; state: SeaState }) {
  return <Canvas width={props.width} height={props.height} draw={(canvas, { width, height }) => {
    const { x, y, unit, moment, path, alpha, quiet } = props.state
    const drawing = { ...mark, moment, threshold: 2.4 + (mark.threshold - 2.4) * path }
    for (const dot of glints(drawing, { left: -x / unit, right: (width - x) / unit, top: -y / unit, bottom: (height - y) / unit })) {
      const px = x + dot.x * unit, py = y + dot.y * unit
      let shown = alpha
      if (quiet?.amount) {
        const beside = Math.hypot(Math.max(0, Math.abs(px - quiet.x) - quiet.width / 2), Math.max(0, Math.abs(py - quiet.y) - quiet.height / 2))
        shown *= 1 - quiet.amount * (1 - clamp(beside / 60))
      }
      if (shown < 0.01) continue
      canvas.setAlpha(dot.light ? shown : shown * clamp(0.25 + dot.dim * 2))
      canvas.fillCircle(px, py, dot.radius * unit, rawColor(dot.light ? gold(Math.ceil(dot.light * 40) / 40) : "#6096aa"))
    }
    canvas.setAlpha(1)
  }} />
}
