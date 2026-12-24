import { TextRunCache, type ParagraphFragment, type TextLine, type WordRun, type WordRuns } from "@sunglint/ui/host"
import type { NativeGlyphAddon, NativeGlyphRun, NativeTextFont } from "../../gpu/addon"

type Owner = TextLine | ParagraphFragment | undefined
type Direction = ParagraphFragment["direction"]
interface ExactRun {
  readonly request: string
  readonly text: string
  readonly revision: number
  readonly direction: Direction
  readonly font: NativeTextFont
  readonly runs: readonly NativeGlyphRun[] | undefined
}

/** A placement belongs to one layout occurrence. Losing an entry in either
 * bounded lookup table cannot change a live occurrence's logical positions. */
export class GlyphRuns {
  private readonly shapes = new TextRunCache<ExactRun>(1024, 64 * 1024, run => run.text.length)
  private placements = new WeakMap<NonNullable<Owner>, ExactRun | WordRun<NativeTextFont>>()

  constructor(
    private readonly source: NativeGlyphAddon,
    private readonly fontFor: (font: string) => NativeTextFont,
    private readonly words?: WordRuns<NativeTextFont>,
  ) {}

  resolve(owner: Owner, request: string, text: string, direction: Direction, revision: number) {
    const old = owner && this.placements.get(owner)
    if (old && old.request === request && old.text === text && old.direction === direction && old.revision === revision) return old
    // A new occurrence can establish vocabulary reuse even if its complete
    // string is already known, e.g. repeated rows before a width change.
    const run = direction === "ltr" && this.words?.resolve(request, text, revision)
    if (!run) return this.exact(owner, request, text, direction, revision)
    if (owner) this.placements.set(owner, run)
    return run
  }

  exact(owner: Owner, request: string, text: string, direction: Direction, revision: number): ExactRun {
    const key = `${revision}|${direction}|${request.length}|${request}\0${text}`
    let run = this.shapes.get(key)
    if (!run) {
      const font = this.fontFor(request)
      run = { request, text, revision, direction, font, runs: this.source.shapeTextGlyphs(font, text, direction === "rtl") }
      this.shapes.add(key, run)
    }
    if (owner) this.placements.set(owner, run)
    return run
  }

  clear(): void {
    this.placements = new WeakMap()
    this.shapes.clear()
    this.words?.clear()
  }

  shrink(): void { this.shapes.shrinkTo(0.25) }
}
