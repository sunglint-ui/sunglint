import { GlyphRenderer, type CachedTexture, type FragmentPaint, type GlyphMetrics, type LineTextures, type PackedGlyphBuffer } from "../src/host"

/** One synthetic probe per observed command. No pixel data or GPU allocation. */
export interface Marker extends CachedTexture {
  x: number
  width: number
  height: number
  uv?: readonly [number, number, number, number]
}

export function mark(target: PackedGlyphBuffer, marker: Marker, x: number, y: number): void {
  target.beginLine()
  target.push(x + marker.x, y, marker.width, marker.height, ...(marker.uv ?? [0, 0, 1, 1] as const), 0, true, marker)
  target.commitLine("transfer")
}

interface Trace {
  width: number
  height: number
  baseline: number
  scale: number
  fragments: readonly FragmentPaint[]
}

type Probe = (text: string, font: string, color: FragmentPaint["color"], h: number, scale: number, rev: number) => Marker

export function recordText(probe: Probe): Pick<LineTextures, "emitText" | "emitTextLine"> {
  return {
    emitText: GlyphRenderer.prototype.emitText,
    emitTextLine(target, text, font, color, x, y, h, scale, rev) {
      mark(target, probe(text, font, color, h, scale, rev), x, y)
    },
  }
}

/** Layout tests inspect the run as a unit, independently of the device font. */
export class RunTrace extends GlyphRenderer {
  private readonly events = new Map<string, Marker>()
  constructor(private readonly observer: {
    measure(font: string, text: string): GlyphMetrics
    observe(run: Trace): number
    release(id: number): void
    track?(marker: Marker): void
  }) { super() }

  private append(target: PackedGlyphBuffer, x: number, y: number, left: number, right: number, h: number,
    baseline: number, fragments: readonly FragmentPaint[], scale: number, revision: number) {
    const start = Math.floor(left * scale) - 1
    const width = Math.ceil(right * scale) + 1 - start
    const height = Math.ceil(h * scale)
    const event = { width, height, baseline, scale, fragments }
    const key = JSON.stringify([width, height, baseline, scale, start, revision,
      fragments.map(f => [f.text, f.font, f.direction, f.color, f.x, f.underline])])
    let marker = this.events.get(key)
    if (!marker) {
      marker = { id: this.observer.observe(event), x: start / scale, width: width / scale, height: height / scale, references: 0 }
      this.events.set(key, marker)
    }
    this.observer.track?.(marker)
    marker.references++
    mark(target, marker, x, y)
  }

  emitTextLine(...[target, text, font, color, x, y, h, scale, rev, box]: Parameters<LineTextures["emitTextLine"]>) {
    const m = box?.ink ? undefined : this.observer.measure(font, text)
    this.append(target, x, y, box?.ink?.left ?? Math.min(0, -m!.actualBoundingBoxLeft),
      box?.ink?.right ?? Math.max(m!.width, m!.actualBoundingBoxRight), h, box?.baseline ?? h / 2,
      [{ text, font, x: 0, color, direction: "ltr", underline: 0 }], scale, rev)
  }

  emitParagraph(...[target, line, fragments, x, scale, rev]: Parameters<LineTextures["emitParagraph"]>) {
    this.append(target, x, line.y, line.left, line.right, line.height, line.baseline, fragments, scale, rev)
  }

  prune() {}
  dispose() {
    for (const marker of this.events.values()) this.observer.release(marker.id)
    this.events.clear()
  }
}
export type { Trace }
