import type { LineBox } from "./layout"

export interface GlyphMetrics {
  readonly width: number
  readonly actualBoundingBoxLeft: number
  readonly actualBoundingBoxRight: number
  readonly actualBoundingBoxAscent: number
  readonly actualBoundingBoxDescent: number
  readonly fontBoundingBoxAscent?: number
  readonly fontBoundingBoxDescent?: number
}

/** Union above and below the common baseline independently. Extra leading is split equally. */
export class LineExtents {
  private constructor(readonly ascent: number, readonly descent: number) {}

  static font(base: GlyphMetrics): LineExtents {
    return new LineExtents(base.fontBoundingBoxAscent ?? base.actualBoundingBoxAscent,
      base.fontBoundingBoxDescent ?? base.actualBoundingBoxDescent)
  }

  withRun(run: GlyphMetrics): LineExtents {
    return this.grow(Math.max(run.fontBoundingBoxAscent ?? 0, run.actualBoundingBoxAscent),
      Math.max(run.fontBoundingBoxDescent ?? 0, run.actualBoundingBoxDescent))
  }

  union(other: LineExtents): LineExtents {
    return this === other ? this : this.grow(other.ascent, other.descent)
  }

  private grow(above: number, below: number): LineExtents {
    if (above <= this.ascent && below <= this.descent) return this
    return new LineExtents(Math.max(this.ascent, above), Math.max(this.descent, below))
  }

  box(y: number, minimum: number): LineBox {
    const height = Math.max(minimum, this.ascent + this.descent)
    return { y, height, baseline: this.ascent + (height - this.ascent - this.descent) / 2 }
  }
}
