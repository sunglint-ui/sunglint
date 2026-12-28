import {
  defaultFont, maxCachedTextLength, needsBidi, PreparedEntries, type GlyphMetrics, type ResolvedDirection, type TextLayoutEngine,
} from "@sunglint/ui/host"
import type { CanvasMeasureContext, MeasurementBatches, MetricRequest, ParagraphMeasure } from "./metrics"

type ContextFor = (font: string, direction: ResolvedDirection) => CanvasMeasureContext
type ReadMany = NonNullable<MeasurementBatches["metrics"]>

function face(locale: string, font: string, rtl: boolean): string {
  return locale.length + ":" + locale + font.length + ":" + font + (rtl ? "R" : "L")
}

interface Group {
  font: string
  rtl: boolean
  texts: Set<string>
}

/** A placement pass reads a stable cache. Only after its last read may
 * admitting misses evict any hit still needed by a later fragment. */
export class MeasurementCache {
  private entries = new PreparedEntries<GlyphMetrics>()
  private prepared = new WeakMap<object, Map<string, GlyphMetrics>>()
  private readonly predictions = new Set<Map<string, GlyphMetrics>>()
  private pending?: Map<string, GlyphMetrics>

  constructor(
    private readonly contextFor: ContextFor, private readonly locale?: () => string,
    private readonly batches?: MeasurementBatches, private readonly resolveFont?: (font: string) => string,
  ) {}

  clear(): void {
    this.entries = new PreparedEntries<GlyphMetrics>()
    this.prepared = new WeakMap()
    this.predictions.clear()
    this.pending = undefined
  }

  private lookup(key: string): GlyphMetrics | undefined {
    const cached = this.entries.get(key) ?? this.pending?.get(key)
    if (cached) return cached
    if (this.predictions.size) for (const map of this.predictions) {
      const result = map.get(key)
      if (result) return result
    }
  }

  readonly measure: ParagraphMeasure = (font, text, direction = "ltr") => {
    const resolved = this.resolveFont ? this.resolveFont(font) : this.contextFor(font, direction).font
    if (resolved.length + text.length > maxCachedTextLength) return this.contextFor(font, direction).measureText(text)
    const key = face(this.locale?.() ?? "", resolved, direction === "rtl") + text
    const cached = this.entries.get(key) ?? this.pending?.get(key)
    if (cached) return cached
    const metrics = (this.predictions.size ? this.lookup(key) : undefined) ?? this.contextFor(font, direction).measureText(text)
    const target = this.pending ?? this.entries
    target.set(key, metrics)
    return metrics
  }

  /** Only a run previously painted intact predicts a whole-run demand. Actual
   * projection still owns the key, so truncation, transforms and splits can miss. */
  readonly prefetch = (changes: Parameters<NonNullable<TextLayoutEngine["prefetchParagraphs"]>>[0]) => {
    const generation = this.entries
    const locale = this.locale?.() ?? ""
    const requests: MetricRequest[] = []
    const whole: MetricRequest[] = []
    const prior: ResolvedDirection[] = []
    let units = 0
    edits: for (const [cache, props] of changes) {
      const base = props.font ?? props.style?.font ?? defaultFont
      let scanned = false
      prior.length = 0
      for (let i = 0; i < props.runs.length; i++) {
        const run = props.runs[i], old = cache.runs[i]
        const font = run.font ?? base, text = run.text
        if (!text || (old && old.text === text && (old.font ?? cache.font) === font)) continue
        // A multiline preparation supplies only the exact intervals it will read.
        if (props.whiteSpace === "pre-wrap" && /[\r\n\f]/.test(text)) continue
        if (this.batches?.hasAdvance?.(font, locale, text)) continue
        if (requests.length === 1024 || (units += text.length) > 65536) break edits
        if (!scanned && cache.wrapped && this.batches?.metrics) {
          scanned = true
          for (const line of cache.wrapped.lines) for (const fragment of line.fragments) {
            const owner = fragment.source?.run
            if (owner !== undefined && fragment.text === cache.runs[owner].text) prior[owner] = fragment.direction
          }
        }
        const direction = prior[i]
        const request = { font, text, direction: direction ?? "ltr" }
        requests.push(request)
        if (direction) whole.push(request)
      }
    }
    const predicted = whole.length > 1 && this.batches?.metrics ? this.collect(whole, this.batches.metrics) : undefined
    if (requests.length) this.batches?.prefetch?.(requests, locale)
    if (predicted?.size && generation === this.entries) return this.activate(predicted)
  }

  private activate(rows: Map<string, GlyphMetrics>): () => void {
    this.predictions.add(rows)
    return () => { this.predictions.delete(rows) }
  }

  private collect(fragments: readonly MetricRequest[], read: ReadMany): Map<string, GlyphMetrics> {
    const locale = this.locale?.() ?? ""
    const groups = new Map<string, Group>()
    for (const { font, text, direction } of fragments) {
      if (text.length + font.length > maxCachedTextLength) continue
      const rtl = direction === "rtl"
      const prefix = face(locale, font, rtl)
      if (this.lookup(prefix + text)) continue
      let group = groups.get(prefix)
      if (!group) groups.set(prefix, group = { font, rtl, texts: new Set() })
      group.texts.add(text)
    }
    const result = new Map<string, GlyphMetrics>()
    for (const [prefix, { font, rtl, texts }] of groups) {
      if (texts.size < 2) continue
      let inputs: string[] = [], units = 0
      const flush = () => {
        const measured = read(font, locale, rtl, inputs)
        if (measured?.length === inputs.length) {
          for (let i = 0; i < inputs.length; i++) result.set(prefix + inputs[i], measured[i])
        }
        inputs = []
        units = 0
      }
      for (const text of texts) {
        if (inputs.length === 1024 || units + text.length > 65536) flush()
        inputs.push(text)
        units += text.length
      }
      flush()
    }
    return result
  }

  reader(): ParagraphMeasure {
    const { measure, batches } = this
    const read = batches?.metrics
    const withAdvances = batches?.withAdvances
    if (withAdvances) measure.prepareRows = () => withAdvances
    if (read && withAdvances) measure.prepareRows = owner => (font, locale, source, prepare) => {
      const generation = this.prepared
      let pending: { texts: readonly string[]; values: readonly GlyphMetrics[] } | undefined
      const result = withAdvances(font, locale, source, prepare, texts => {
        // Called only on a real width miss. A whole LTR word can also be the
        // displayed row. Keep its ink only if preparation completes.
        if (/[^\S\r\n\f]/.test(source) || needsBidi(source) ||
            texts.some(text => text.length + font.length > maxCachedTextLength)) return false
        const values = read(font, locale, false, texts)
        if (values?.length !== texts.length || generation !== this.prepared) return false
        pending = { texts, values }
        return true
      })
      if (pending && generation === this.prepared) {
        const prefix = face(locale, font, false)
        const { texts, values } = pending
        let rows = generation.get(owner)
        if (!rows) generation.set(owner, rows = new Map())
        for (let i = 0; i < texts.length; i++) rows.set(prefix + texts[i], values[i])
      }
      return result
    }
    // Wider than the FIFO, a document can evict its own next rows. Offer
    // evidence through one placement and admit only what it actually reads.
    if (read && withAdvances) measure.placeRows = owner => {
      const rows = this.prepared.get(owner)
      if (!rows) return
      this.prepared.delete(owner)
      return this.activate(rows)
    }
    if (read) measure.batch = (fragments, place) => {
      if (fragments.length < 2) return place()
      const generation = this.entries
      const previous = this.pending
      const pending = this.collect(fragments, read)
      if (generation !== this.entries) return place()
      this.pending = pending
      try {
        place()
        if (this.pending === pending) {
          for (const [key, metrics] of pending) this.entries.set(key, metrics)
        }
      } finally {
        if (this.pending === pending) this.pending = previous
      }
    }
    return measure
  }
}
