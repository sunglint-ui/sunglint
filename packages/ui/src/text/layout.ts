import type { HostSpec, ParagraphSpecProps, TextRun } from "../runtime/views"
import type { ResolvedDirection, TextDirection } from "./bidi"
import type { GlyphMetrics } from "./metrics"

export const defaultFont = '14px "Helvetica Neue", "PingFang SC", sans-serif'

export type PlainTextProps = Extract<HostSpec, { kind: "text" }>["props"]

export interface LineBox {
  y: number
  height: number
  /** Offset from the top of this line, independent of preceding lines. */
  baseline: number
}

export interface TextLine extends LineBox {
  text: string
  /** Absent when a composed advance needs no whole-line measurement. */
  ink?: { left: number; right: number }
}

export interface TextCache {
  readonly text: string
  readonly font: string
  readonly revision: number
  readonly idealWidth: number
  /** Minimum width (logical px) at or above which the current `wrapped` snapshot is proven invariant. */
  readonly fitWidth?: number
  lineHeight?: number
  maxLines?: number
  /** A custom engine can still supply uniform rows using lineHeight and text alone. */
  wrapped?: {
    height: number
    lines: readonly (TextLine | { text: string })[]
    /** Lazy snapshots publish their count without materializing lines. */
    readonly lineCount?: number
  }
  /** Return true when the cached line geometry changes. */
  wrap(width: number, lineHeight: number, maxLines?: number): boolean
}

export interface ParagraphFragment {
  text: string
  font: string
  x: number
  advance: number
  direction: ResolvedDirection
  /** Offset of the ink within a tabular digit's cell. */
  paintOffset?: number
  /** Original UTF-16 offsets at displayed grapheme boundaries when spelling or whitespace changes. */
  sourceOffsets?: readonly number[]
  /** Offsets are relative to the concatenated paragraph source, in UTF-16. */
  source?: { run: number; start: number; end: number }
}

export interface ParagraphLine extends LineBox {
  /** Visual order, disjoint occupied cells with nonnegative advances. */
  fragments: readonly ParagraphFragment[]
  width: number
  direction: ResolvedDirection
  left: number
  right: number
}

export interface ParagraphCache {
  readonly runs: readonly TextRun[]
  readonly text: string
  readonly font: string
  readonly whiteSpace: NonNullable<ParagraphSpecProps["whiteSpace"]>
  readonly direction: TextDirection
  /** The layout supplies explicit gaps in visual order for bidirectional text. */
  readonly hasBidi?: boolean
  readonly revision: number
  readonly idealWidth: number
  /** Minimum content width (logical px) at or above which the current `wrapped` line geometry is proven invariant. */
  readonly fitWidth?: number
  /** Exact min(idealWidth, limit) for a parent that can only allocate up to limit. */
  widthAtMost?(limit: number, maxLines?: number): number
  /** Logical distances from the leading edge of a fragment, indexed by displayed UTF-16 offset. */
  readonly caretAdvances?: (fragment: ParagraphFragment, boundaries: readonly number[]) => ArrayLike<number>
  /** Places in `text` that hold a drawing, with the text to copy for each. */
  readonly boxes?: readonly { readonly start: number; readonly end: number; readonly text: string }[]
  /** Published line geometry is a snapshot. Other hosts may retain it after this node wraps at a new width. */
  wrapped?: {
    readonly width: number
    readonly lineHeight: number
    readonly maxLines: number
    readonly overflow: NonNullable<ParagraphSpecProps["overflow"]>
    readonly height: number
    /** Top to bottom. Source spans progress in logical order across rows. */
    readonly lines: readonly ParagraphLine[]
    /** Optional width-update clone preserving lazy `lines` getters on single-line snapshots. */
    withWidth?(width: number): NonNullable<ParagraphCache["wrapped"]>
  }
  /** Return true when the cached line geometry changes. */
  wrap(width: number, props: ParagraphSpecProps): boolean
}

export type MeasureText = (font: string, text: string, direction?: ResolvedDirection) => number

/** Fallback for hosts that expose only scalar measurement. The layout owns both endpoints. */
export function prefixAdvances(measure: MeasureText): NonNullable<ParagraphCache["caretAdvances"]> {
  return ({ font, text, direction }, ends) => {
    const widths: number[] = []
    for (let i = 1; i + 1 < ends.length; i++) widths[ends[i]] = measure(font, text.slice(0, ends[i]), direction)
    return widths
  }
}

export interface EditorLineBreak {
  /** UTF-16 end offset in this paragraph. */
  end: number
  hyphen: boolean
}

export interface EditorTextServices {
  measureText: MeasureText
  wrapEditorText(text: string, width: number, font: string, lineHeight: number): readonly EditorLineBreak[]
}

export interface TextLayoutEngine extends EditorTextServices {
  prepareText(previous: TextCache | undefined, props: PlainTextProps, revision: number): TextCache
  prepareParagraph(previous: ParagraphCache | undefined, props: ParagraphSpecProps, revision: number): ParagraphCache
  /** Optional scoped warmup of independent run advances before a wave of paragraph edits.
   * Returns an optional disposer invoked once the synchronous wave completes. */
  prefetchParagraphs?(changes: Iterable<readonly [ParagraphCache, ParagraphSpecProps]>): (() => void) | void
}

export function equalRunMetrics(a: readonly TextRun[], b: readonly TextRun[]): boolean {
  return a === b || (a.length === b.length && a.every((run, index) =>
    run.text === b[index].text && run.font === b[index].font && run.box === b[index].box))
}
