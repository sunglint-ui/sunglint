import type { GlyphMetrics, ParagraphCache, ParagraphFragment, ResolvedDirection } from "@sunglint/ui/host"

export interface CanvasMeasureContext {
  fontKerning?: "auto" | "none" | "normal"
  font: string
  direction: ResolvedDirection | "inherit"
  textAlign: "center" | "end" | "left" | "right" | "start"
  textBaseline: "alphabetic" | "bottom" | "hanging" | "ideographic" | "middle" | "top"
  measureText(text: string): GlyphMetrics
  measureTextCarets?(text: string): ArrayLike<number> | undefined
}

export type FontRequest = (font: string, text: string) => void
export type MetricRequest = Pick<ParagraphFragment, "font" | "text" | "direction">
export interface MeasurementBatches {
  hasAdvance?(font: string, locale: string, text: string): boolean
  prefetch?(requests: readonly MetricRequest[], locale: string): void
  /** A true result from prime means metrics also populated the host advance table. */
  withAdvances?<T>(
    font: string, locale: string, source: string, prepare: () => T,
    prime?: (texts: readonly string[]) => boolean,
  ): T
  metrics?(font: string, locale: string, rtl: boolean, texts: readonly string[]): readonly GlyphMetrics[] | undefined
}

export interface ParagraphMeasure {
  prepareRows?(owner: object): MeasurementBatches["withAdvances"]
  placeRows?(owner: object): (() => void) | undefined
  batch?(requests: readonly ParagraphFragment[], place: () => void): void
  (font: string, text: string, direction?: ResolvedDirection): GlyphMetrics
  caretAdvances?: ParagraphCache["caretAdvances"]
}
