import {
  ClusterLayout,
  defaultFont,
  equalRunMetrics,
  maxCachedTextLength,
  PreparedEntries,
  type EditorLineBreak,
  type GlyphMetrics,
  type ParagraphCache,
  type ParagraphSpecProps,
  type PlainTextProps,
  type ResolvedDirection,
  type TextCache,
  type TextLayoutEngine,
} from "@sunglint/ui/host"
import { MeasurementCache } from "./measurement-cache"
import type { CanvasMeasureContext, FontRequest, MeasurementBatches } from "./metrics"
import { TwoGenLineCache } from "./two-gen-cache"
import {
  preparePlainTextEntry,
  PureTextCache,
  wrapEditorParagraph,
  type FontVerticalMetrics,
  type PreparedPlainTextEntry,
} from "./line-break"
import {
  FlatParagraphDoc,
  PureParagraphLayout,
  resolveLetterSpacing,
  transformRuns,
  type FastLineEntry,
  type ParagraphMeasurementHost,
} from "./flat-paragraph"

export interface WebTextEngine extends TextLayoutEngine {
  readonly clusters: ClusterLayout
  readonly lineCache: TwoGenLineCache<GlyphMetrics>
  readonly fastLineCache: TwoGenLineCache<FastLineEntry>
  clearCache(): void
  dispose(): void
}

function paragraphKeyPart(value: string): string {
  return value.length + ":" + value
}

/** Two fonts that every canvas accepts, to tell a rejected font from one that is already set. */
const probeFont = "1px serif", otherProbeFont = "2px serif"

function sameDocStyle(
  d: FlatParagraphDoc,
  revision: number,
  locale: string,
  font: string,
  whiteSpace: string,
  direction: string,
  letterSpacingProp: unknown,
  tabularNums: boolean,
  textTransform: string,
): boolean {
  return d.revision === revision && d.locale === locale && d.font === font && d.whiteSpace === whiteSpace &&
    d.direction === direction && d.letterSpacingProp === letterSpacingProp &&
    d.tabularNums === tabularNums && d.textTransform === textTransform
}

/**
 * Host-aligned pure JS two-tier lazy-segmentation Web `TextLayoutEngine` (Axiom A3 / Track 1).
 *
 * - Co-located on the JS heap with `Canvas2D.measureText`, `ClusterLayout`, and `ParagraphGeometry`.
 * - Tier-1 `TwoGenLineCache`: zero-write hot hits, prev promotion, bounded rotation, long-line bypass,
 *   `fontEpoch` atomic invalidation, and Axiom A4 deferred placement admission.
 * - Tier-2 `FlatParagraphDoc`: lazy hard-break discovery, Phase 1 whole-line fast path,
 *   Phase 2 per-line lazy slow path, and O(log N) prefix/suffix edit reuse with CRLF seam guard.
 * - Zero `@chenglou/pretext` and zero WASM text bridge dependencies.
 */
export function createPureWebText(
  createMeasureContext: () => CanvasMeasureContext | null,
  requestFont?: FontRequest,
  getLocale?: () => string,
  batches?: MeasurementBatches,
): WebTextEngine {
  let context: CanvasMeasureContext | undefined
  let activeFont: string | undefined
  let activeDirection: ResolvedDirection | undefined
  let activeRevision: number | undefined
  const resolvedFontCache = new Map<string, string>()
  const measurements = new MeasurementCache(contextFor, getLocale, batches, resolveFont)
  const lineCache = new TwoGenLineCache<GlyphMetrics>()
  const fastLineCache = new TwoGenLineCache<FastLineEntry>()
  const entries = new PreparedEntries<PreparedPlainTextEntry>()
  const paragraphs = new PreparedEntries<FlatParagraphDoc>()
  const fontMetricsCache = new Map<string, FontVerticalMetrics>()
  const digitCellCache = new Map<string, number>()
  const ellipsisWidthCache = new Map<string, number>()
  let cacheEpoch = 1
  let lastText: {
    revision: number
    locale: string
    font: string
    prefix: string
    bucketKey: string
    measureFn: (font: string, text: string, direction?: ResolvedDirection) => GlyphMetrics
    entry?: PreparedPlainTextEntry
  } | undefined
  let lastParagraph: { doc: FlatParagraphDoc; prefix: string } | undefined
  let paraFastPrefix = ""
  const para1Cache = new Map<string, FlatParagraphDoc>()
  const para2Cache = new Map<string, Map<string, FlatParagraphDoc>>()
  let para2Count = 0

  function contextFor(font: string, direction: ResolvedDirection): CanvasMeasureContext {
    if (!context) {
      const canvasContext = createMeasureContext()
      if (!canvasContext) throw new Error("Canvas 2D unavailable for paragraph measurement.")
      canvasContext.textAlign = "left"
      canvasContext.textBaseline = "alphabetic"
      context = canvasContext
    }
    if (activeFont !== font) {
      if (resolvedFontCache.has(font)) {
        context.font = font
        activeFont = font
      } else activeFont = admitFont(context, font) ? font : undefined
    }
    if (activeDirection !== direction) {
      context.direction = direction
      activeDirection = direction
    }
    return context
  }

  /** A canvas ignores a font that it cannot parse and keeps the last one, so such a font has no resolved name to cache. */
  function admitFont(canvas: CanvasMeasureContext, font: string): boolean {
    const before = canvas.font
    canvas.font = font
    if (canvas.font === before) {
      canvas.font = before === probeFont ? otherProbeFont : probeFont
      const probe = canvas.font
      canvas.font = font
      if (canvas.font === probe) {
        canvas.font = before
        return false
      }
    }
    if (resolvedFontCache.size >= 256) resolvedFontCache.clear()
    resolvedFontCache.set(font, canvas.font)
    return true
  }

  function resolveFont(font: string): string {
    return resolvedFontCache.get(font) ?? contextFor(font, "ltr").font
  }

  function syncRevision(revision: number): void {
    clusters.useRevision(revision)
    if (activeRevision !== undefined && activeRevision !== revision) {
      measurements.clear()
    }
    activeRevision = revision
  }

  const measure = measurements.reader()
  const useBatches = Boolean(batches?.metrics || batches?.prefetch || batches?.withAdvances)
  const clusters = new ClusterLayout((font, text, rtl, kerning) => {
    const direction: ResolvedDirection = rtl ? "rtl" : "ltr"
    if (kerning) return measure(font, text, direction)
    const ctx = contextFor(font, direction)
    const previous = ctx.fontKerning
    ctx.fontKerning = "none"
    try { return ctx.measureText(text) }
    finally { ctx.fontKerning = previous }
  }, (font, text, rtl) => {
    if (context && !context.measureTextCarets) return
    return contextFor(font, rtl ? "rtl" : "ltr").measureTextCarets?.(text)
  })
  measure.caretAdvances = clusters.caretAdvances

  function bucketKeyFor(font: string, dir: ResolvedDirection, revision: number): string {
    const resolved = resolveFont(font)
    const locale = getLocale?.() ?? ""
    return locale ? `${revision}|${locale.length}:${locale}|${resolved}|${dir}` : `${revision}|${resolved}|${dir}`
  }

  function measureCached(font: string, text: string, dir: ResolvedDirection, revision: number): GlyphMetrics {
    if (useBatches) {
      syncRevision(revision)
      return measure(font, text, dir)
    }
    if (text.length === 0) {
      return { width: 0, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 0, actualBoundingBoxAscent: 0, actualBoundingBoxDescent: 0 }
    }
    const bk = bucketKeyFor(font, dir, revision)
    const hit = lineCache.get(bk, text)
    if (hit !== undefined) return hit
    const m = contextFor(font, dir).measureText(text)
    lineCache.set(bk, text, m)
    return m
  }

  function fontMetricsFor(font: string, revision: number): FontVerticalMetrics {
    const resolved = resolveFont(font)
    const key = `${revision}|${resolved}`
    let m = fontMetricsCache.get(key)
    if (m) return m
    const hg = measureCached(font, "Hg", "ltr", revision)
    const ascent = hg.fontBoundingBoxAscent ?? hg.actualBoundingBoxAscent
    const descent = hg.fontBoundingBoxDescent ?? hg.actualBoundingBoxDescent
    m = { ascent, descent }
    fontMetricsCache.set(key, m)
    return m
  }

  function digitCellFor(font: string, revision: number): number {
    const resolved = resolveFont(font)
    const key = `${revision}|${resolved}`
    let w = digitCellCache.get(key)
    if (w !== undefined) return w
    let maxW = 0
    for (let d = 0; d <= 9; d++) {
      const dw = measureCached(font, String(d), "ltr", revision).width
      if (dw > maxW) maxW = dw
    }
    digitCellCache.set(key, maxW)
    return maxW
  }

  function ellipsisWidthFor(font: string, dir: ResolvedDirection, revision: number): number {
    const resolved = resolveFont(font)
    const key = `${revision}|${resolved}${dir === "rtl" ? "\0R" : "\0L"}`
    let w = ellipsisWidthCache.get(key)
    if (w !== undefined) return w
    w = measureCached(font, "…", dir, revision).width
    ellipsisWidthCache.set(key, w)
    return w
  }

  const paragraphHost: ParagraphMeasurementHost = {
    measure: (font, text, dir, revision) => {
      if (useBatches) {
        syncRevision(revision)
        return measure(font, text, dir)
      }
      return contextFor(font, dir).measureText(text)
    },
    lineCache,
    fastLineCache,
    fontMetricsFor,
    digitCellFor,
    ellipsisWidthFor,
    bucketKeyFor,
  }

  function clearCache(): void {
    cacheEpoch++
    activeFont = undefined
    activeDirection = undefined
    resolvedFontCache.clear()
    activeRevision = undefined
    clusters.clear()
    measurements.clear()
    lineCache.invalidate()
    fastLineCache.invalidate()
    entries.clear()
    paragraphs.clear()
    fontMetricsCache.clear()
    digitCellCache.clear()
    ellipsisWidthCache.clear()
    lastText = undefined
    lastParagraph = undefined
    paraFastPrefix = ""
    para1Cache.clear()
    para2Cache.clear()
    para2Count = 0
  }

  return {
    clusters,
    lineCache,
    fastLineCache,
    prefetchParagraphs: batches?.prefetch ? measurements.prefetch : undefined,

    prepareText(previous: TextCache | undefined, props: PlainTextProps, revision: number): TextCache {
      if (activeRevision !== revision) syncRevision(revision)
      const font = props.font ?? props.style?.font ?? defaultFont
      requestFont?.(font, props.text)
      if (previous && previous.text === props.text && previous.font === font && previous.revision === revision) {
        return previous
      }
      const locale = getLocale?.() ?? ""
      let last = lastText
      if (last?.revision !== revision || last.font !== font || last.locale !== locale) {
        const resolved = resolveFont(font)
        const bucketKey = locale ? `${revision}|${locale.length}:${locale}|${resolved}|ltr` : `${revision}|${resolved}|ltr`
        const measureFn = useBatches
          ? (f: string, t: string, d: ResolvedDirection = "ltr") => {
              syncRevision(revision)
              return measure(f, t, d)
            }
          : (f: string, t: string, d: ResolvedDirection = "ltr") => {
              if (t.length === 0) {
                return { width: 0, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 0, actualBoundingBoxAscent: 0, actualBoundingBoxDescent: 0 }
              }
              const bk = f === font && d === "ltr" ? bucketKey : bucketKeyFor(f, d, revision)
              const hit = lineCache.get(bk, t)
              if (hit !== undefined) return hit
              const m = contextFor(f, d).measureText(t)
              lineCache.set(bk, t, m)
              return m
            }
        last = lastText = {
          revision,
          locale,
          font,
          prefix: `${revision}|${locale.length}:${locale}|${resolved.length}|${resolved}\0`,
          bucketKey,
          measureFn,
        }
      }
      if (last.entry && last.entry.text === props.text) {
        return new PureTextCache(props.text, font, revision, last.entry, last.measureFn)
      }
      const cacheKey = props.text.length <= maxCachedTextLength ? last.prefix + props.text : undefined
      let entry = cacheKey === undefined ? undefined : entries.get(cacheKey)
      if (!entry) {
        const fm = fontMetricsFor(font, revision)
        entry = preparePlainTextEntry(props.text, font, locale, revision, fm, last.measureFn)
        if (cacheKey !== undefined) entries.set(cacheKey, entry)
      }
      if (cacheKey !== undefined) last.entry = entry
      return new PureTextCache(props.text, font, revision, entry, last.measureFn)
    },

    prepareParagraph(
      previous: ParagraphCache | undefined,
      props: ParagraphSpecProps,
      revision: number,
    ): ParagraphCache {
      if (activeRevision !== revision) syncRevision(revision)
      const {
        runs,
        whiteSpace = "normal",
        direction = "auto",
        letterSpacing: letterSpacingProp = 0,
        textTransform = "none",
      } = props
      const font = props.font ?? props.style?.font ?? defaultFont
      const tabularNums = props.tabularNums === true
      const locale = getLocale?.() ?? ""

      if (requestFont) for (let i = 0; i < runs.length; i++) requestFont(runs[i].font || font, runs[i].text)

      if (previous instanceof PureParagraphLayout &&
          sameDocStyle(previous.doc, revision, locale, font, whiteSpace, direction, letterSpacingProp, tabularNums, textTransform) &&
          equalRunMetrics(previous.runs, runs)) {
        return previous
      }

      const runCount = runs.length
      let keyLen = font.length + runCount
      let allBaseFont = true
      for (let i = 0; i < runCount && keyLen <= maxCachedTextLength; i++) {
        const rf = runs[i].font
        if (rf && rf !== font) { allBaseFont = false; keyLen += rf.length }
        keyLen += runs[i].text.length
      }

      let cacheKey: string | undefined
      let prefix = ""
      let doc: FlatParagraphDoc | undefined
      let fastMode = 0
      if (keyLen <= maxCachedTextLength) {
        const last = lastParagraph
        prefix = last && sameDocStyle(last.doc, revision, locale, font, whiteSpace, direction, letterSpacingProp, tabularNums, textTransform) ? last.prefix :
          `${revision}|${tabularNums ? 1 : 0}|${paragraphKeyPart(whiteSpace)}${paragraphKeyPart(locale)}${paragraphKeyPart(direction)}${paragraphKeyPart(textTransform)}${paragraphKeyPart(String(letterSpacingProp))}${paragraphKeyPart(font)}`
        if (allBaseFont && runCount === 2) {
          fastMode = 2
          if (paraFastPrefix !== prefix) {
            paraFastPrefix = prefix
            para1Cache.clear()
            para2Cache.clear()
            para2Count = 0
          }
          const t0 = runs[0].text, t1 = runs[1].text
          doc = para2Cache.get(t0)?.get(t1)
          if (!doc) {
            cacheKey = `${prefix}${t0.length}:${t0}-${t1.length}:${t1}-`
            doc = paragraphs.get(cacheKey)
            if (doc) {
              if (para2Count >= 512) { para2Cache.clear(); para2Count = 0 }
              let inner = para2Cache.get(t0)
              if (!inner) { inner = new Map(); para2Cache.set(t0, inner) }
              inner.set(t1, doc)
              para2Count++
            }
          }
        } else if (allBaseFont && runCount === 1) {
          fastMode = 1
          if (paraFastPrefix !== prefix) {
            paraFastPrefix = prefix
            para1Cache.clear()
            para2Cache.clear()
            para2Count = 0
          }
          const t0 = runs[0].text
          doc = para1Cache.get(t0)
          if (!doc) {
            cacheKey = `${prefix}${t0.length}:${t0}-`
            doc = paragraphs.get(cacheKey)
            if (doc) {
              if (para1Cache.size >= 512) para1Cache.clear()
              para1Cache.set(t0, doc)
            }
          }
        } else {
          let key = prefix
          for (let i = 0; i < runCount; i++) {
            const rf = runs[i].font === font ? undefined : runs[i].font
            key += paragraphKeyPart(runs[i].text) + (rf === undefined ? "-" : paragraphKeyPart(rf))
          }
          cacheKey = key
          doc = paragraphs.get(cacheKey)
        }
      }

      if (!doc) {
        let source = ""
        if (runCount === 1) {
          source = runs[0].text
        } else {
          for (let i = 0; i < runCount; i++) source += runs[i].text
        }

        const fontNames: string[] = [font]
        const fontMap = new Map<string, number>([[font, 0]])
        const runFontSlots = new Int32Array(runCount)
        const runLetterSpacings = new Float64Array(runCount)
        const runStarts = new Int32Array(runCount)
        const runEnds = new Int32Array(runCount)

        let displayText: string
        let sourceOffsets: readonly number[] | undefined
        if (textTransform === "none") {
          displayText = source
          let pos = 0
          for (let i = 0; i < runCount; i++) {
            runStarts[i] = pos
            pos += runs[i].text.length
            runEnds[i] = pos
          }
        } else {
          const tr = transformRuns(runs, source, textTransform)
          displayText = tr.displayText
          sourceOffsets = tr.sourceOffsets
          let pos = 0
          for (let i = 0; i < runCount; i++) {
            runStarts[i] = pos
            pos += tr.texts[i].length
            runEnds[i] = pos
          }
        }

        for (let i = 0; i < runCount; i++) {
          const rf = runs[i].font ?? font
          let slot = fontMap.get(rf)
          if (slot === undefined) {
            slot = fontNames.length
            fontMap.set(rf, slot)
            fontNames.push(rf)
          }
          runFontSlots[i] = slot
          runLetterSpacings[i] = resolveLetterSpacing(letterSpacingProp, rf)
        }

        const prevDoc = previous instanceof PureParagraphLayout &&
          sameDocStyle(previous.doc, revision, locale, font, whiteSpace, direction, letterSpacingProp, tabularNums, textTransform)
          ? previous.doc
          : undefined

        doc = new FlatParagraphDoc(
          paragraphHost,
          {
            cacheEpoch,
            revision,
            locale,
            font,
            whiteSpace,
            direction,
            letterSpacingProp,
            tabularNums,
            textTransform,
            text: source,
            displayText,
            sourceOffsets,
            fontNames,
            runStarts,
            runEnds,
            runFontSlots,
            runLetterSpacings,
          },
          prevDoc,
        )
        if (cacheKey !== undefined) {
          paragraphs.set(cacheKey, doc)
          if (fastMode === 2) {
            if (para2Count >= 512) { para2Cache.clear(); para2Count = 0 }
            const t0 = runs[0].text
            let inner = para2Cache.get(t0)
            if (!inner) { inner = new Map(); para2Cache.set(t0, inner) }
            inner.set(runs[1].text, doc)
            para2Count++
          } else if (fastMode === 1) {
            if (para1Cache.size >= 512) para1Cache.clear()
            para1Cache.set(runs[0].text, doc)
          }
        }
      }

      if (prefix !== "" && lastParagraph?.prefix !== prefix) lastParagraph = { doc, prefix }
      return new PureParagraphLayout(runs, doc, clusters.caretAdvances)
    },

    measureText(font: string, text: string, direction?: ResolvedDirection): number {
      return measure(font, text, direction).width
    },

    wrapEditorText(paragraph: string, width: number, font: string): EditorLineBreak[] {
      if (!paragraph) return []
      requestFont?.(font, paragraph)
      return wrapEditorParagraph(paragraph, width, font, measure)
    },

    clearCache,

    dispose(): void {
      clearCache()
    },
  }
}
