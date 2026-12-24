import { expect, test } from "bun:test"
import { isDeepStrictEqual } from "node:util"
import { signal } from "@sunglint/ui"
import {
  ClusterRenderer,
  FineTree,
  PackedGlyphBuffer,
  ParagraphSelection,
  createDefaultSharedSceneBackend,
  createLayout,
  runSharedDirectDrawFrame,
  type ClusterPaint,
  type ParagraphCache,
} from "@sunglint/ui/host"
import { append } from "../../../ui/src/runtime/fine-slots"
import { createHost } from "../../../ui/src/runtime/host-props"
import { fallbackTheme } from "../../../ui/src/render/theme"
import { geometryFor } from "../../../ui/src/text/paragraph-geometry"
import { checkVisibleRows } from "../../../ui/test/text-flow-cases"
import { modelCheck } from "../../../ui/test/formal/model-checker"
import { createPureWebText } from "../../src/text/web-text-engine"
import type { CanvasMeasureContext } from "../../src/text/metrics"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #51: LazySegmentParagraphEquivalence (Axiom A1 + T2/T3/T4/T9 · Track 1)
// Exhaustive BFS + non-vacuous negative ablation controls over the Tier-2
// FlatParagraphDoc lazy-segmentation state machine:
//
//   LS-1 (FastSlowPathEquivalence):
//     Phase 1 whole-line fast path produces identical visible lines, ellipsis,
//     and T9 `fitWidth` as full cold Phase 2 slow-path segmentation.
//   LS-2 (DiffBoundaryAndCrlfSeamGuard):
//     Prefix/suffix `lineWidths` reuse is permitted only on closed hard-break
//     boundaries with no CRLF merge/split across the seam; every reused width
//     matches the cold oracle.
//   LS-3 (WidthAtMostWitnessedEarlyStop):
//     `widthAtMost(cap)` returns exact `min(oracleIdealWidth, cap)` and stops
//     scanning immediately once `witnessedMax >= cap`.
//   LS-4 (SingleLineEllipsisLookahead):
//     When `maxLines === 1 && overflow === "ellipsis"`, ellipsis is emitted iff
//     line 0 overflows `width` OR a subsequent visible line exists after the
//     first hard break.
//   LS-5 (LazyHiddenTailZeroMeasure):
//     Without an eager full `idealWidth` read, blocks strictly beyond the
//     visible prefix + 1 lookahead block remain unmeasured/unsegmented.
//   LS-6 (SameWidthIdentityAndT9FitProof):
//     Repeating `wrap` at the same `(docId, slowMode, width, maxLines, overflow)`
//     preserves the exact `wrappedToken` (reference identity), and any width
//     `w >= f32Ceil(fitWidth)` preserves the exact line geometry.
// ─────────────────────────────────────────────────────────────────────────────

// Small exact document corpus covering:
// 0: 3 normal blocks ("aa\nbbbb\ncc") -> block widths [10, 20, 10]
// 1: middle edit preserving prefix/suffix hard-break boundaries ("aa\nxx\ncc") -> [10, 10, 10]
// 2: single block with trailing empty break ("aa\n") -> 1 visible line [10] (no hidden visible tail!)
// 3: CRLF seam split/merge variant ("aa\r\nbbbb\ncc") -> [10, 20, 10], seam at block 0/1 is \r\n!
// 4: CRLF broken seam ("aa\r\r\nbbbb\ncc") -> [10, 0, 20, 10] (splitting \r\n adds an extra blank line!)
type DocId = 0 | 1 | 2 | 3 | 4
type WidthChoice = 10 | 15 | 25
type MaxLinesChoice = 1 | 2 | 4
type OverflowChoice = "clip" | "ellipsis"

const DOC_TEXTS: Record<DocId, string> = {
  0: "aa\nbbbb\ncc",
  1: "aa\nxx\ncc",
  2: "aa\n",
  3: "aa\r\nbbbb\ncc",
  4: "aa\r\r\nbbbb\ncc",
}

const CHAR_WIDTH = 5

interface OracleBlock {
  readonly start: number
  readonly end: number
  readonly sepEnd: number
  readonly text: string
  readonly width: number
}

function splitHardBlocks(text: string): OracleBlock[] {
  const blocks: OracleBlock[] = []
  let start = 0
  let i = 0
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (c === 10 || c === 13 || c === 12) {
      const sepEnd = c === 13 && i + 1 < text.length && text.charCodeAt(i + 1) === 10 ? i + 2 : i + 1
      const slice = text.slice(start, i)
      blocks.push({ start, end: i, sepEnd, text: slice, width: slice.length * CHAR_WIDTH })
      start = sepEnd
      i = sepEnd
      continue
    }
    i++
  }
  if (start < text.length) {
    const slice = text.slice(start)
    blocks.push({ start, end: text.length, sepEnd: text.length, text: slice, width: slice.length * CHAR_WIDTH })
  }
  return blocks
}

interface OracleWrap {
  readonly lines: readonly string[]
  readonly truncated: boolean
  readonly ellipsis: boolean
  readonly fitWidth: number | undefined
  readonly idealWidth: number
}

function coldOracle(
  docId: DocId,
  width: number,
  maxLines: number,
  overflow: OverflowChoice,
): OracleWrap {
  const blocks = splitHardBlocks(DOC_TEXTS[docId])
  const idealWidth = blocks.reduce((m, b) => Math.max(m, b.width), 0)
  const cols = Math.max(1, Math.floor(width / CHAR_WIDTH))
  const allRows: string[] = []
  let allSingleNaturalLine = true
  for (const b of blocks) {
    if (b.text.length === 0) {
      allRows.push("")
    } else if (b.width <= width) {
      allRows.push(b.text)
    } else {
      allSingleNaturalLine = false
      for (let off = 0; off < b.text.length; off += cols) {
        allRows.push(b.text.slice(off, off + cols))
      }
    }
  }
  const truncated = allRows.length > maxLines
  const visible = allRows.slice(0, maxLines)
  const ellipsis = truncated && overflow === "ellipsis"
  if (ellipsis && visible.length > 0) {
    const last = visible[visible.length - 1]
    const keep = Math.max(0, Math.min(last.length, cols - 1))
    visible[visible.length - 1] = last.slice(0, keep) + "…"
  }
  const fitWidth = !truncated && !ellipsis && allSingleNaturalLine ? idealWidth : undefined
  return { lines: visible, truncated, ellipsis, fitWidth, idealWidth }
}

function f32Ceil(v: number): number {
  const f = Math.fround(v)
  if (f >= v) return f
  const buf = new ArrayBuffer(4)
  const f32 = new Float32Array(buf)
  const u32 = new Uint32Array(buf)
  f32[0] = f
  u32[0] = (u32[0] + 1) >>> 0
  return f32[0]
}

// Compute safe prefix/suffix block reuse count with strict hard-break + CRLF seam guard.
function computeSafeReuse(prevText: string, nextText: string): { prefix: number; suffix: number } {
  const prevBlocks = splitHardBlocks(prevText)
  const nextBlocks = splitHardBlocks(nextText)
  let prefix = 0
  while (
    prefix < prevBlocks.length &&
    prefix < nextBlocks.length &&
    prevBlocks[prefix].text === nextBlocks[prefix].text &&
    // Exact separator equality guards against \r vs \r\n seam merges/splits.
    prevText.slice(prevBlocks[prefix].end, prevBlocks[prefix].sepEnd) ===
      nextText.slice(nextBlocks[prefix].end, nextBlocks[prefix].sepEnd)
  ) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < prevBlocks.length - prefix &&
    suffix < nextBlocks.length - prefix
  ) {
    const pb = prevBlocks[prevBlocks.length - 1 - suffix]
    const nb = nextBlocks[nextBlocks.length - 1 - suffix]
    if (
      pb.text === nb.text &&
      prevText.slice(pb.end, pb.sepEnd) === nextText.slice(nb.end, nb.sepEnd)
    ) {
      suffix++
    } else {
      break
    }
  }
  return { prefix, suffix }
}

interface LazyParagraphState {
  readonly docId: DocId
  readonly slowMode: boolean
  readonly measuredMask: number // bit i = block i has cached lineWidth
  readonly scannedUpTo: number
  readonly witnessedMax: number
  readonly lastWrapKey: string
  readonly wrapToken: number
  readonly lastFitWidth: number | undefined
}

type LazyEvent =
  | { readonly kind: "edit"; readonly nextDoc: DocId }
  | { readonly kind: "toggleSlow" }
  | { readonly kind: "widthAtMost"; readonly cap: WidthChoice }
  | { readonly kind: "wrap"; readonly width: WidthChoice; readonly maxLines: MaxLinesChoice; readonly overflow: OverflowChoice }

interface LazyStepResult {
  readonly state: LazyParagraphState
  readonly usedFastPath: boolean
  readonly reusedBlocks: number
  readonly widthAtMostResult?: number
  readonly scannedDelta: number
  readonly wrapped?: OracleWrap
  readonly preservedIdentity: boolean
}

function stepLazyParagraph(s: LazyParagraphState, ev: LazyEvent): LazyStepResult {
  switch (ev.kind) {
    case "toggleSlow":
      return {
        state: {
          ...s,
          slowMode: !s.slowMode,
          lastWrapKey: "",
          wrapToken: 0,
          lastFitWidth: undefined,
        },
        usedFastPath: false,
        reusedBlocks: 0,
        scannedDelta: 0,
        preservedIdentity: false,
      }

    case "edit": {
      const prevText = DOC_TEXTS[s.docId]
      const nextText = DOC_TEXTS[ev.nextDoc]
      const prevBlocks = splitHardBlocks(prevText)
      const nextBlocks = splitHardBlocks(nextText)
      const { prefix, suffix } = computeSafeReuse(prevText, nextText)
      let nextMask = 0
      let reusedBlocks = 0
      for (let i = 0; i < prefix; i++) {
        if (s.measuredMask & (1 << i)) {
          nextMask |= 1 << i
          reusedBlocks++
        }
      }
      for (let j = 0; j < suffix; j++) {
        const prevIdx = prevBlocks.length - 1 - j
        const nextIdx = nextBlocks.length - 1 - j
        if (s.measuredMask & (1 << prevIdx)) {
          nextMask |= 1 << nextIdx
          reusedBlocks++
        }
      }
      return {
        state: {
          docId: ev.nextDoc,
          slowMode: s.slowMode,
          measuredMask: nextMask,
          scannedUpTo: 0,
          witnessedMax: 0,
          lastWrapKey: "",
          wrapToken: 0,
          lastFitWidth: undefined,
        },
        usedFastPath: false,
        reusedBlocks,
        scannedDelta: 0,
        preservedIdentity: false,
      }
    }

    case "widthAtMost": {
      const blocks = splitHardBlocks(DOC_TEXTS[s.docId])
      let scannedUpTo = s.scannedUpTo
      let witnessedMax = s.witnessedMax
      let measuredMask = s.measuredMask
      let scannedDelta = 0
      while (witnessedMax < ev.cap && scannedUpTo < blocks.length) {
        const w = blocks[scannedUpTo].width
        measuredMask |= 1 << scannedUpTo
        if (w > witnessedMax) witnessedMax = w
        scannedUpTo++
        scannedDelta++
      }
      return {
        state: {
          ...s,
          measuredMask,
          scannedUpTo,
          witnessedMax,
        },
        usedFastPath: false,
        reusedBlocks: 0,
        widthAtMostResult: Math.min(ev.cap, witnessedMax),
        scannedDelta,
        preservedIdentity: false,
      }
    }

    case "wrap": {
      const wrapKey = `${s.docId}|${Number(s.slowMode)}|${ev.width}|${ev.maxLines}|${ev.overflow}`
      const oracle = coldOracle(s.docId, ev.width, ev.maxLines, ev.overflow)
      if (s.lastWrapKey === wrapKey) {
        return {
          state: s,
          usedFastPath: false,
          reusedBlocks: 0,
          scannedDelta: 0,
          wrapped: oracle,
          preservedIdentity: true,
        }
      }

      const blocks = splitHardBlocks(DOC_TEXTS[s.docId])
      let measuredMask = s.measuredMask
      let usedFastPath = !s.slowMode
      const cols = Math.max(1, Math.floor(ev.width / CHAR_WIDTH))
      const rows: string[] = []
      let hasHiddenTail = false
      let allSingle = true
      let maxSeenWidth = 0

      // Lazy walk: stop as soon as `maxLines` is reached; for `ellipsis` at `maxLines`,
      // look ahead at most 1 block (or remainder of current block) to detect hidden visible content.
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i]
        if (rows.length >= ev.maxLines) {
          hasHiddenTail = true
          break
        }
        measuredMask |= 1 << i
        if (b.width > maxSeenWidth) maxSeenWidth = b.width
        if (!s.slowMode && b.width <= ev.width) {
          rows.push(b.text)
        } else {
          usedFastPath = false
          if (b.text.length === 0) {
            rows.push("")
          } else if (b.width <= ev.width) {
            rows.push(b.text)
          } else {
            allSingle = false
            for (let off = 0; off < b.text.length; off += cols) {
              if (rows.length >= ev.maxLines) {
                hasHiddenTail = true
                break
              }
              rows.push(b.text.slice(off, off + cols))
            }
          }
        }
      }

      const ellipsis = hasHiddenTail && ev.overflow === "ellipsis"
      if (ellipsis && rows.length > 0) {
        const last = rows[rows.length - 1]
        const keep = Math.max(0, Math.min(last.length, cols - 1))
        rows[rows.length - 1] = last.slice(0, keep) + "…"
      }
      const fitWidth = !hasHiddenTail && !ellipsis && allSingle ? maxSeenWidth : undefined
      const nextToken = s.lastWrapKey ? (s.wrapToken === 1 ? 2 : 1) : 1
      return {
        state: {
          ...s,
          measuredMask,
          lastWrapKey: wrapKey,
          wrapToken: nextToken,
          lastFitWidth: fitWidth,
        },
        usedFastPath,
        reusedBlocks: 0,
        scannedDelta: 0,
        wrapped: {
          lines: rows,
          truncated: hasHiddenTail,
          ellipsis,
          fitWidth,
          idealWidth: oracle.idealWidth,
        },
        preservedIdentity: false,
      }
    }
  }
}

const initial: LazyParagraphState = {
  docId: 0,
  slowMode: false,
  measuredMask: 0,
  scannedUpTo: 0,
  witnessedMax: 0,
  lastWrapKey: "",
  wrapToken: 0,
  lastFitWidth: undefined,
}

const ALL_EVENTS: readonly LazyEvent[] = [
  { kind: "edit", nextDoc: 1 },
  { kind: "edit", nextDoc: 2 },
  { kind: "edit", nextDoc: 3 },
  { kind: "edit", nextDoc: 4 },
  { kind: "toggleSlow" },
  { kind: "widthAtMost", cap: 10 },
  { kind: "widthAtMost", cap: 15 },
  { kind: "widthAtMost", cap: 25 },
  { kind: "wrap", width: 10, maxLines: 1, overflow: "clip" },
  { kind: "wrap", width: 10, maxLines: 1, overflow: "ellipsis" },
  { kind: "wrap", width: 15, maxLines: 2, overflow: "ellipsis" },
  { kind: "wrap", width: 25, maxLines: 4, overflow: "clip" },
]

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

test("LazySegmentParagraphEquivalence: exhaustive BFS verifies Phase 1/2 equivalence, CRLF seam diff guard, widthAtMost early-stop, single-line ellipsis lookahead, lazy hidden tail, and T9 fitWidth", () => {
  const report = modelCheck<LazyParagraphState, LazyEvent, LazyStepResult>({
    name: "LazySegmentParagraphEquivalence",
    initial,
    key: s => `${s.docId}|${Number(s.slowMode)}|${s.measuredMask}|${s.scannedUpTo}|${s.witnessedMax}|${s.lastWrapKey}|${s.wrapToken}|${s.lastFitWidth ?? "n"}`,
    events: () => ALL_EVENTS,
    step: stepLazyParagraph,
    transitionInvariants: [
      {
        name: "LS-1-fast-slow-path-equivalence",
        check: (s, ev, r) => {
          if (ev.kind !== "wrap" || !r.wrapped) return true
          const oracle = coldOracle(s.docId, ev.width, ev.maxLines, ev.overflow)
          return sameLines(r.wrapped.lines, oracle.lines) &&
            r.wrapped.truncated === oracle.truncated &&
            r.wrapped.ellipsis === oracle.ellipsis &&
            r.wrapped.fitWidth === oracle.fitWidth
        },
        fault: (s, ev, r) => ev.kind === "wrap" && r.usedFastPath && r.wrapped
          ? { ...r, wrapped: { ...r.wrapped, lines: [...r.wrapped.lines, "corrupt"] } }
          : undefined,
      },
      {
        name: "LS-2-diff-boundary-and-crlf-seam-guard",
        check: (s, ev, r) => {
          if (ev.kind !== "edit") return true
          const safe = computeSafeReuse(DOC_TEXTS[s.docId], DOC_TEXTS[ev.nextDoc])
          const prevBlocks = splitHardBlocks(DOC_TEXTS[s.docId])
          const nextBlocks = splitHardBlocks(DOC_TEXTS[ev.nextDoc])
          // Reused mask bits must be a subset of safe prefix/suffix blocks and match cold oracle widths.
          for (let i = 0; i < nextBlocks.length; i++) {
            if (!(r.state.measuredMask & (1 << i))) continue
            const inPrefix = i < safe.prefix
            const inSuffix = i >= nextBlocks.length - safe.suffix
            if (!inPrefix && !inSuffix) return false
            const prevIdx = inPrefix ? i : prevBlocks.length - (nextBlocks.length - i)
            if (prevBlocks[prevIdx].width !== nextBlocks[i].width) return false
          }
          // Editing between doc 3 ("aa\r\nbbbb\ncc") and doc 4 ("aa\r\r\nbbbb\ncc") breaks CRLF seam at block 0!
          if ((s.docId === 3 && ev.nextDoc === 4) || (s.docId === 4 && ev.nextDoc === 3)) {
            if ((r.state.measuredMask & 1) !== 0) return false
          }
          return true
        },
        fault: (s, ev, r) => ev.kind === "edit" && s.docId === 3 && ev.nextDoc === 4 && (s.measuredMask & 1) !== 0
          ? {
            // Fault: naively reuse block 0 across a broken \r\n -> \r\r\n seam.
            ...r,
            state: { ...r.state, measuredMask: r.state.measuredMask | 1 },
          }
          : undefined,
      },
      {
        name: "LS-3-width-at-most-witnessed-early-stop",
        check: (s, ev, r) => {
          if (ev.kind !== "widthAtMost") return true
          const blocks = splitHardBlocks(DOC_TEXTS[s.docId])
          const oracleIdeal = blocks.reduce((m, b) => Math.max(m, b.width), 0)
          if (r.widthAtMostResult !== Math.min(oracleIdeal, ev.cap)) return false
          // If already saturated before this query, zero additional blocks may be scanned.
          if (s.witnessedMax >= ev.cap && r.scannedDelta !== 0) return false
          // Never scan strictly past the first block that saturates `cap`.
          if (r.scannedDelta > 0) {
            const lastScanned = r.state.scannedUpTo - 1
            for (let i = s.scannedUpTo; i < lastScanned; i++) {
              if (blocks[i].width >= ev.cap) return false
            }
          }
          return true
        },
        fault: (s, ev, r) => ev.kind === "widthAtMost" && s.scannedUpTo === 0 && s.docId === 0 && ev.cap === 10
          ? {
            // Fault: scan all blocks instead of stopping at block 0 (width 10 >= cap 10).
            ...r,
            state: { ...r.state, scannedUpTo: 3 },
            scannedDelta: 3,
          }
          : undefined,
      },
      {
        name: "LS-4-single-line-ellipsis-lookahead",
        check: (s, ev, r) => {
          if (ev.kind !== "wrap" || ev.maxLines !== 1 || ev.overflow !== "ellipsis" || !r.wrapped) return true
          const blocks = splitHardBlocks(DOC_TEXTS[s.docId])
          const firstOverflows = blocks.length > 0 && blocks[0].width > ev.width
          const hasNextVisibleLine = blocks.length > 1
          return r.wrapped.ellipsis === (firstOverflows || hasNextVisibleLine)
        },
        fault: (s, ev, r) => ev.kind === "wrap" && ev.maxLines === 1 && ev.overflow === "ellipsis" && s.docId === 0 && ev.width === 10 && r.wrapped
          ? {
            // Fault: forget to look ahead past the first hard break when block 0 fits width 10.
            ...r,
            wrapped: { ...r.wrapped, ellipsis: false },
          }
          : undefined,
      },
      {
        name: "LS-5-lazy-hidden-tail-zero-measure",
        check: (s, ev, r) => {
          if (ev.kind !== "wrap" || ev.maxLines !== 1) return true
          const blocks = splitHardBlocks(DOC_TEXTS[s.docId])
          if (blocks.length < 3) return true
          // Block 2 (index 2) must not be newly measured by a maxLines=1 wrap.
          const wasMeasured = (s.measuredMask & (1 << 2)) !== 0
          const nowMeasured = (r.state.measuredMask & (1 << 2)) !== 0
          return !(!wasMeasured && nowMeasured)
        },
        fault: (s, ev, r) => ev.kind === "wrap" && ev.maxLines === 1 && s.docId === 0 && (s.measuredMask & (1 << 2)) === 0
          ? {
            // Fault: eagerly measure hidden tail block 2 on a maxLines=1 wrap.
            ...r,
            state: { ...r.state, measuredMask: r.state.measuredMask | (1 << 2) },
          }
          : undefined,
      },
      {
        name: "LS-6-same-width-identity-and-t9-fit-proof",
        check: (s, ev, r) => {
          if (ev.kind !== "wrap" || !r.wrapped) return true
          const expectedKey = `${s.docId}|${Number(s.slowMode)}|${ev.width}|${ev.maxLines}|${ev.overflow}`
          if (s.lastWrapKey === expectedKey) {
            if (!r.preservedIdentity || r.state.wrapToken !== s.wrapToken) return false
          }
          if (r.wrapped.fitWidth !== undefined) {
            const ceilW = f32Ceil(r.wrapped.fitWidth)
            const wider = coldOracle(s.docId, Math.max(ceilW, ev.width + 5), ev.maxLines, ev.overflow)
            if (!sameLines(wider.lines, r.wrapped.lines)) return false
          }
          return true
        },
        fault: (s, ev, r) => ev.kind === "wrap" && s.lastWrapKey === `${s.docId}|${Number(s.slowMode)}|${ev.width}|${ev.maxLines}|${ev.overflow}`
          ? { ...r, preservedIdentity: false, state: { ...r.state, wrapToken: (s.wrapToken + 1) % 4 } }
          : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
  expect(report.controls.length).toBe(6)
  expect(report.controls.every(c => c.counterexample.length > 0)).toBe(true)
})

// ─────────────────────────────────────────────────────────────────────────────
// Live `createPureWebText` Exhaustive Replay & Conformance Suites
// (Replaces legacy `WasmBatchTextProtocol` with pure JS two-tier engine replay)
// ─────────────────────────────────────────────────────────────────────────────

const LIVE_FONT = "10px sans-serif"
const LIVE_SOURCE = "אבגד\r\nabcd\fהוזח"
const LIVE_BASE_PROPS = { font: LIVE_FONT, lineHeight: 10, runs: [{ text: LIVE_SOURCE }], whiteSpace: "pre-wrap" } as const

function makeFixedCellContext(calls: Set<string>, charWidth = 5): CanvasMeasureContext {
  return {
    font: LIVE_FONT,
    direction: "ltr",
    textAlign: "left",
    textBaseline: "alphabetic",
    fontKerning: "auto",
    measureText(text) {
      calls.add(text)
      const width = text.replace(/[\u00ad\r\n\f\u200e\u200f\u2066-\u2069]/g, "").length * charWidth
      return {
        width,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: width,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }
    },
  }
}

type LiveBfsState = { columns: number; limit: number; mark: boolean; eager: boolean }
const liveInitial: LiveBfsState = { columns: 1, limit: 1, mark: false, eager: false }
const liveEvents = ["resize", "limit", "overflow", "measure"] as const
type LiveEvent = (typeof liveEvents)[number]

function liveUpdate(state: LiveBfsState, event: LiveEvent): LiveBfsState {
  switch (event) {
    case "resize": return { ...state, columns: (state.columns % 4) + 1 }
    case "limit": return { ...state, limit: (state.limit % 3) + 1 }
    case "overflow": return { ...state, mark: !state.mark }
    case "measure": return { ...state, eager: true }
  }
}

function liveReference({ columns, limit, mark }: LiveBfsState) {
  const full = []
  for (const [start, end, rtl] of [[0, 6, true], [6, 11, false], [11, 15, true]] as const) {
    for (let at = start; at < start + 4; at += columns) {
      const stop = Math.min(start + 4, at + columns)
      full.push({ at, stop, end: stop === start + 4 ? end : stop, rtl })
    }
  }
  return full.slice(0, limit).map(({ at, stop, end, rtl }, i) => {
    const ellipsis = mark && i + 1 === limit && full.length > limit
    const visible = Math.min(stop, at + columns - Number(ellipsis))
    return {
      text: LIVE_SOURCE.slice(at, visible),
      rtl,
      marker: ellipsis ? (rtl ? 0 : (visible - at) * 5) : undefined,
      span: visible > at ? [at, visible, visible === stop ? end : visible] : undefined,
    }
  })
}

function observeLive(cache: ParagraphCache, measureText: (font: string, text: string, direction?: "ltr" | "rtl") => number) {
  const layout = cache.wrapped!
  const geom = geometryFor(cache, layout, measureText)
  return layout.lines.map((line, i) => {
    const part = line.fragments.find(f => f.source)
    const marker = line.fragments.find(f => !f.source)
    if (marker && marker.text !== "…") throw new Error("Unexpected synthetic fragment")
    const row = geom.rows[i]
    return {
      text: part?.text ?? "",
      rtl: line.direction === "rtl",
      marker: marker?.x,
      span: row && [row.start, row.paintEnd, part?.source?.end ?? row.copyEnd],
    }
  })
}

test("PureWebTextParagraphProtocol: exhaustive BFS verifies live pure JS two-tier engine projection, lazy hidden tail, RTL ellipsis, and T9 fitWidth", () => {
  const calls = new Set<string>()
  const ctx = makeFixedCellContext(calls)
  const engine = createPureWebText(() => ctx)
  let revision = 0

  try {
    function replay(seed: LiveBfsState, trace: readonly LiveEvent[]) {
      engine.clearCache()
      calls.clear()
      const cache = engine.prepareParagraph(undefined, LIVE_BASE_PROPS, ++revision)
      const render = (s: LiveBfsState) => {
        if (s.eager) void cache.idealWidth
        cache.wrap(5 * s.columns, { ...LIVE_BASE_PROPS, maxLines: s.limit, overflow: s.mark ? "ellipsis" : "clip" })
      }
      let state = seed
      render(state)
      for (const event of trace) {
        state = liveUpdate(state, event)
        render(state)
      }
      const hiddenTouched = calls.has("abcd") || calls.has("הוזח")
      const fullUncapped = state.columns === 4 && state.limit === 3
      const fitWidth = cache.fitWidth
      return { state, rows: observeLive(cache, engine.measureText), hiddenTouched, fullUncapped, fitWidth }
    }

    const report = modelCheck<LiveBfsState, LiveEvent, ReturnType<typeof replay>>({
      name: "PureWebTextParagraphProtocol",
      initial: liveInitial,
      events: () => liveEvents,
      step: (s, e) => replay(s, [e]),
      transitionInvariants: [
        {
          name: "visible-prefix",
          check: (_, __, r) => isDeepStrictEqual(r.rows.map(row => row.text), liveReference(r.state).map(row => row.text)),
          fault: (_, __, r) => r.rows.length > 1
            ? { ...r, rows: r.rows.map((row, i) => (i ? row : { ...row, text: row.text.slice(1) })) }
            : undefined,
        },
        {
          name: "marker-at-visual-end",
          check: (_, __, r) => isDeepStrictEqual(
            r.rows.map(row => [row.rtl, row.marker]),
            liveReference(r.state).map(row => [row.rtl, row.marker]),
          ),
          fault: (_, __, r) => r.rows.some(row => row.marker === 0)
            ? { ...r, rows: r.rows.map(row => (row.marker === 0 ? { ...row, marker: 5 } : row)) }
            : undefined,
        },
        {
          name: "source-ownership",
          check: (_, __, r) => isDeepStrictEqual(r.rows.map(row => row.span), liveReference(r.state).map(row => row.span)),
          fault: (_, __, r) => r.rows[0]?.span
            ? { ...r, rows: r.rows.map((row, i) => (i ? row : { ...row, span: [0, 1, 1] })) }
            : undefined,
        },
        {
          name: "lazy-hidden-tail-never-measured",
          check: (before, _, r) => {
            const stayedInBlock0 = !before.eager && !r.state.eager && before.limit === 1 && r.state.limit === 1
            return !stayedInBlock0 || !r.hiddenTouched
          },
          fault: (before, _, r) => (!before.eager && !r.state.eager && before.limit === 1 && r.state.limit === 1)
            ? { ...r, hiddenTouched: true }
            : undefined,
        },
        {
          name: "fit-width-only-when-untruncated-and-unwrapped",
          check: (_, __, r) => (r.fullUncapped ? r.fitWidth === 20 : r.fitWidth === undefined),
          fault: (_, __, r) => (r.fullUncapped ? { ...r, fitWidth: undefined } : { ...r, fitWidth: 20 }),
        },
      ],
    })
    expect(report.states).toBe(48)
    expect(report.transitions).toBe(192)
  } finally {
    engine.dispose()
  }
})

test("PureWebText reproduces Chrome 159 Futura ffi contextual positions identically for Text and Paragraph", () => {
  const normal: Record<string, number> = { Hg: 18, f: 9.5, i: 7.96875, ff: 20.0625, fi: 16.984375, ffi: 26.484375 }
  const futFont = "32px Futura"
  const ctx: CanvasMeasureContext = {
    font: futFont,
    direction: "ltr",
    textAlign: "left",
    textBaseline: "alphabetic",
    fontKerning: "auto",
    measureText(value) {
      const width = value === "ff" && this.fontKerning === "none" ? 19 : normal[value]
      if (width === undefined) throw new Error("Unexpected demand " + value)
      return {
        width,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: width,
        actualBoundingBoxAscent: 24,
        actualBoundingBoxDescent: 4,
      }
    },
  }
  const engine = createPureWebText(() => ctx)
  const cells: ClusterPaint[] = []
  const renderer = new ClusterRenderer({
    layout: engine.clusters,
    maxTextureDimension2D: 256,
    upload: p => ({ id: cells.push(p), uv: [0, 0, 1, 1], release() {} }),
  })
  const target = new PackedGlyphBuffer()
  try {
    const tc = engine.prepareText(undefined, { text: "ffi", font: futFont, lineHeight: 40 }, 1)
    tc.wrap(200, 40)
    const box = tc.wrapped!.lines[0]!
    const pc = engine.prepareParagraph(undefined, { font: futFont, lineHeight: 40, runs: [{ text: "ffi" }] }, 1)
    pc.wrap(200, { font: futFont, lineHeight: 40, runs: [{ text: "ffi" }] })
    const row = pc.wrapped!.lines[0]!
    const fragment = row.fragments[0]!
    expect(fragment.advance).toBe(normal.ffi)

    for (const scale of [1, 1.5, 2, 4]) {
      renderer.emitTextLine(target, box.text, futFont, "#ffffff", 0, 0, 40, scale, 0, "baseline" in box ? box : undefined)
      const words = target.words.slice(0, target.count * 12)
      const last = cells[target.runTextures[target.runCount - 1]!.id - 1]!
      const end = target.floats[(target.count - 1) * 12] - last.left / scale + normal[last.text]
      expect(Math.abs(end - normal.ffi) * scale).toBeLessThanOrEqual(0.50001)
      if (scale === 4) expect(end).toBe(normal.ffi)
      target.releaseAll()
      renderer.emitParagraph(target, row, [{ ...fragment, fragment, color: "#ffffff", underline: 0 }], 0, scale, 0)
      expect(target.words.slice(0, target.count * 12)).toEqual(words)
      expect(ctx.fontKerning).toBe("auto")
      target.releaseAll()
    }
  } finally {
    renderer.dispose()
    engine.dispose()
  }
})

test("PureWebText handles multi-run rich paragraphs, textTransform sourceOffsets, tabularNums, letterSpacing, selection, wrapEditorText, and non-uniform TextCache", () => {
  const calls = new Set<string>()
  const ctx = makeFixedCellContext(calls, 6)
  const engine = createPureWebText(() => ctx)
  try {
    const runs = [{ text: "straße " }, { text: "123", font: "12px monospace" }]
    const pProps = {
      font: LIVE_FONT,
      lineHeight: 16,
      runs,
      textTransform: "uppercase" as const,
      tabularNums: true,
      letterSpacing: 1,
    }
    const para = engine.prepareParagraph(undefined, pProps, 1)
    expect(para.wrap(400, pProps)).toBe(true)
    expect(para.fitWidth).toBeGreaterThan(0)
    const lines = para.wrapped!.lines
    expect(lines.length).toBe(1)
    expect(lines[0]!.fragments.map(f => f.text).join("")).toBe("STRASSE 123")
    const sel = new ParagraphSelection(
      () => ({ cache: para, size: { width: 400, height: 16 }, align: "start" }),
      engine.measureText,
    )
    sel.setRange(0, { offset: para.text.length })
    expect(sel.copy()).toBe("straße 123")
    expect(sel.highlights().length).toBeGreaterThan(0)

    calls.clear()
    const lazyRuns = [{ text: "alpha beta\ngamma delta\nomega hidden" }]
    const lazyPara = engine.prepareParagraph(undefined, { font: LIVE_FONT, lineHeight: 14, runs: lazyRuns, whiteSpace: "pre-wrap" }, 2)
    expect(lazyPara.widthAtMost!(40)).toBe(40)
    expect(calls.has("omega hidden")).toBe(false)
    expect(calls.has("omega")).toBe(false)
    expect(lazyPara.idealWidth).toBe(12 * 6)

    const breaks = engine.wrapEditorText("super\u00adcali\nabcdefgh", 36, LIVE_FONT, 16)
    expect(breaks.length).toBeGreaterThanOrEqual(4)
    expect(breaks[0]).toEqual({ end: 6, hyphen: true })
    expect(breaks.at(-1)?.end).toBe("super\u00adcali\nabcdefgh".length)

    const beforeCalls = calls.size
    const breaks2 = engine.wrapEditorText("super\u00adcali\nabcdefgh", 36, LIVE_FONT, 16)
    expect(breaks2).toEqual(breaks)
    expect(calls.size).toBe(beforeCalls)

    const tallCtx: CanvasMeasureContext = {
      font: LIVE_FONT,
      direction: "ltr",
      textAlign: "left",
      textBaseline: "alphabetic",
      measureText(t) {
        const tall = t.includes("🚀")
        const w = t.length * 6
        return {
          width: w,
          actualBoundingBoxLeft: tall ? -1 : 0,
          actualBoundingBoxRight: w + (tall ? 2 : 0),
          actualBoundingBoxAscent: tall ? 14 : 8,
          actualBoundingBoxDescent: tall ? 4 : 2,
        }
      },
    }
    const tallEngine = createPureWebText(() => tallCtx)
    try {
      const tc = tallEngine.prepareText(undefined, { text: "hello 🚀 world", font: LIVE_FONT, lineHeight: 12 }, 1)
      expect(tc.wrap(45, 12)).toBe(true)
      const tLines = tc.wrapped!.lines
      expect(tLines.length).toBeGreaterThanOrEqual(2)
      const rocketLine = tLines.find(l => l.text.includes("🚀"))!
      expect("height" in rocketLine && rocketLine.height).toBeGreaterThanOrEqual(18)
      expect("ink" in rocketLine && rocketLine.ink).toBeDefined()
    } finally {
      tallEngine.dispose()
    }
  } finally {
    engine.dispose()
  }
})

test("Mixed <Text> + <Paragraph> DirectDraw scene coalesces into 1 glyph batch via CMD_SET_NODE_GLYPHS without WASM text bridge", () => {
  const sceneBackend = createDefaultSharedSceneBackend()
  const calls = new Set<string>()
  const ctx = makeFixedCellContext(calls, 7)
  const textEngine = createPureWebText(() => ctx)
  const renderer = new ClusterRenderer({
    layout: textEngine.clusters,
    maxTextureDimension2D: 256,
    upload: () => ({ id: 1, uv: [0.1, 0.1, 0.9, 0.9], release() {} }),
  })
  const theme = signal(fallbackTheme)
  const tree = new FineTree(() => {})
  tree.attachSharedBackend(sceneBackend)
  const jsLayout = createLayout(0, tree.dirtyPaint, textEngine, tree.layoutValues, tree.layoutCache, sceneBackend)
  const colW = signal(240)

  try {
    tree.mount(() => {
      const col = createHost("col", { width: colW, padding: 8, gap: 6, align: "stretch", style: { fill: "#ffffff" } })
      append(tree.root, col)
      append(col, createHost("text", { text: "window layout render scroll update shadow cursor", font: "13px sans-serif", lineHeight: 16, color: "#000000" }))
      append(col, createHost("paragraph", {
        font: "13px sans-serif",
        lineHeight: 16,
        color: "#000000",
        runs: [{ text: "Rich " }, { text: "שלום " }, { text: "paragraph with ellipsis", font: "14px monospace" }],
        maxLines: 2,
        overflow: "ellipsis",
      }))
    })

    for (const width of [240, 140, 300]) {
      colW.set(width)
      const frame = runSharedDirectDrawFrame(
        tree.root, 400, 300, true, sceneBackend, theme, tree.sharedCutover!, tree.layoutValues,
        textEngine, 0, renderer, 2, jsLayout, tree.dirtyPaint, false,
      )
      expect(frame.draw.quadCount).toBeGreaterThan(20)
      expect(frame.draw.batches.length).toBe(1)
      expect(frame.draw.batches[0]?.texture).toBe(1)
    }
  } finally {
    renderer.dispose()
    tree.dispose()
    textEngine.dispose()
    sceneBackend.dispose()
  }
})

test("a preserved break is atomic across run seams, neutral prefixes isolate direction, bounded mixed-script rows (512) and 1024-line incremental edits match cold layout", () => {
  const calls = new Set<string>()
  const ctx = makeFixedCellContext(calls, 5)
  const engine = createPureWebText(() => ctx)
  try {
    // 1. Atomic preserved breaks across run seams & hidden paragraphs never measured
    for (const br of ["\n", "\r", "\f", "\r\n"]) for (let split = 0; split <= br.length; split++) {
      engine.clearCache()
      calls.clear()
      const runs = [{ text: "a" + br.slice(0, split) }, { text: br.slice(split) + "ClosedNextWitness" + br + "HiddenWitness" }]
      const options = { ...LIVE_BASE_PROPS, runs, maxLines: 1 }
      const cache = engine.prepareParagraph(undefined, options, 0)
      cache.wrap(100, options)
      const selection = new ParagraphSelection(() => ({ cache, align: undefined, size: { width: 100, height: 10 } }), engine.measureText)
      expect(selection.textRange()?.end).toBe(1 + br.length)
      cache.wrap(100, { ...options, overflow: "ellipsis" })
      expect(selection.textRange()?.end).toBe(1)
      expect(calls.has("ClosedNextWitness")).toBe(false)
      expect(calls.has("HiddenWitness")).toBe(false)
    }

    // 2. Neutral prefixes resolve direction from their own logical paragraph
    for (const [suffix, direction] of [["אב\nabc", "rtl"], ["abc\nאב", "ltr"], ["\u2067אב\u2069 abc\nאב", "ltr"]] as const) {
      const options = { ...LIVE_BASE_PROPS, runs: [{ text: "12345 " + suffix }], maxLines: 1, overflow: "ellipsis" } as const
      const cache = engine.prepareParagraph(undefined, options, 0)
      for (const width of [5, 10]) {
        cache.wrap(width, options)
        const row = cache.wrapped!.lines[0]!
        expect(row.direction).toBe(direction)
        expect(row.fragments.find(f => !f.source)?.x).toBe(direction === "rtl" ? 0 : width - 5)
      }
    }

    // 3. 512 randomized mixed-script bounded rows parity
    for (const br of ["\n", "\r", "\f", "\r\n"]) for (const hidden of [0, 1, 5]) {
      const runs = [{ text: ("-" + br).repeat(hidden + 1) + "ب" }, { text: "end" }]
      const options = { ...LIVE_BASE_PROPS, runs, letterSpacing: 1 }
      const eager = engine.prepareParagraph(undefined, options, 1)
      eager.wrap(100, options)
      const bounded = engine.prepareParagraph(undefined, options, 2)
      bounded.wrap(100, { ...options, maxLines: 1 })
      expect(bounded.wrapped!.lines).toEqual(eager.wrapped!.lines.slice(0, 1))
    }
    checkVisibleRows(engine, LIVE_FONT, 512)

    // 4. Successively saturated widthAtMost queries stop before hidden tail
    calls.clear()
    const satOpts = { ...LIVE_BASE_PROPS, runs: [{ text: "a\nbbb\nccccc\nHiddenTail" }] }
    const satCache = engine.prepareParagraph(undefined, satOpts, 0)
    for (const cap of [0, 4, 5, 1, 12, 10, 15, 25, 24, 1]) expect(satCache.widthAtMost!(cap)).toBe(cap)
    expect(calls.has("HiddenTail")).toBe(false)
    expect(satCache.idealWidth).toBe(50)
    expect(satCache.widthAtMost!(90)).toBe(50)

    // 5. 1024-line PreWrap incremental prefix/suffix edits & CRLF seam edits match cold layout
    const rows = Array.from({ length: 1024 }, (_, i) => `row ${i} hello אבגד ${String(i).padStart(3, "0")}\n`)
    const doc = rows.join("")
    const props = { ...LIVE_BASE_PROPS, runs: [{ text: doc }] }
    const base = engine.prepareParagraph(undefined, props, 0)
    expect(base.idealWidth).toBe(120)
    base.wrap(300, props)
    expect(base.wrapped!.lines).toHaveLength(1024)

    const edits = [
      doc + "tail",
      doc.replace("512\n", "x07\n"),
      "head\n" + doc,
      doc.slice(rows[0].length),
      doc.replace("512\n", "512\r\n"),
      rows.slice(0, 510).join("") + rows.slice(515).join(""),
    ]
    for (const nextText of edits) {
      const nextProps = { ...LIVE_BASE_PROPS, runs: [{ text: nextText }] }
      const inc = engine.prepareParagraph(base, nextProps, 0)
      const cold = engine.prepareParagraph(undefined, nextProps, 1)
      expect(inc.hasBidi).toBe(cold.hasBidi)
      expect(inc.idealWidth).toBe(cold.idealWidth)
      inc.wrap(300, nextProps)
      cold.wrap(300, nextProps)
      expect(inc.fitWidth).toBe(cold.fitWidth)
      expect(inc.wrapped!.height).toBe(cold.wrapped!.height)
      expect(inc.wrapped!.lines).toEqual(cold.wrapped!.lines)
    }

    // Epoch safety: stale `previous` after clearCache() recovers cleanly
    engine.clearCache()
    const afterClearProps = { ...LIVE_BASE_PROPS, runs: [{ text: doc + "safe" }] }
    const recovered = engine.prepareParagraph(base, afterClearProps, 0)
    recovered.wrap(300, afterClearProps)
    expect(recovered.wrapped!.lines).toHaveLength(1025)
    expect(recovered.wrapped!.lines[1024].fragments[0].text).toBe("safe")
  } finally {
    engine.dispose()
  }
})

test("Axiom A1/A4 & T2/§4.2 invariants: wrapEditorText hard breaks, revision witness isolation, resolvedFont canonicalization, cold-vs-incremental fitWidth, Phase 1/2 hyphen kerning, and fastLineCache abort rollback", () => {
  // 1. wrapEditorText preserves hard breaks at wide/infinite widths and clamps finite width <= 0 to 1px (Native parity)
  const fixedCalls = new Set<string>()
  const fixedEngine = createPureWebText(() => makeFixedCellContext(fixedCalls, 6))
  try {
    expect(fixedEngine.wrapEditorText("ab\ncd", 200, LIVE_FONT, 16)).toEqual([
      { end: 3, hyphen: false },
      { end: 5, hyphen: false },
    ])
    expect(fixedEngine.wrapEditorText("ab\r\ncd", Infinity, LIVE_FONT, 16)).toEqual([
      { end: 4, hyphen: false },
      { end: 6, hyphen: false },
    ])
    expect(fixedEngine.wrapEditorText("abc", 0, LIVE_FONT, 16)).toEqual([
      { end: 1, hyphen: false },
      { end: 2, hyphen: false },
      { end: 3, hyphen: false },
    ])
  } finally {
    fixedEngine.dispose()
  }

  // 2. Axiom A1 revision witness isolation (without clearCache()) & §4.3 resolvedFont canonicalization
  let scaleFactor = 1
  let rawFont = "12px sans-serif"
  let measureCount = 0
  const revCtx: CanvasMeasureContext = {
    get font() { return rawFont },
    set font(v: string) {
      if (v === "invalid-css-font") return // Browser Canvas2D ignores invalid CSS font assignments
      rawFont = v.replace(/^bold\s+12px\/20px\s+/, "700 12px ")
    },
    direction: "ltr",
    textAlign: "left",
    textBaseline: "alphabetic",
    measureText(t) {
      measureCount++
      const w = t.length * 6 * scaleFactor
      return { width: w, actualBoundingBoxLeft: 0, actualBoundingBoxRight: w, actualBoundingBoxAscent: 8 * scaleFactor, actualBoundingBoxDescent: 2 * scaleFactor }
    },
  }
  const revEngine = createPureWebText(() => revCtx)
  try {
    const p1 = revEngine.prepareParagraph(undefined, { font: "12px sans-serif", runs: [{ text: "hello\nworld" }], whiteSpace: "pre-wrap" }, 1)
    expect(p1.idealWidth).toBe(30)
    scaleFactor = 2
    const p2 = revEngine.prepareParagraph(p1, { font: "12px sans-serif", runs: [{ text: "hello\nworld" }], whiteSpace: "pre-wrap" }, 2)
    expect(p2.idealWidth).toBe(60)
    const t2 = revEngine.prepareText(undefined, { font: "12px sans-serif", text: "hello" }, 2)
    expect(t2.idealWidth).toBe(60)

    // Invalid CSS font assignment must not poison activeFont memoization, and shorthand canonicalizes to resolvedFont
    revEngine.measureText("invalid-css-font", "a")
    revEngine.prepareParagraph(undefined, { font: "bold 12px/20px sans-serif", runs: [{ text: "canon" }], whiteSpace: "pre-wrap" }, 2).wrap(200, { font: "bold 12px/20px sans-serif", runs: [{ text: "canon" }], whiteSpace: "pre-wrap" })
    const beforeCanon = measureCount
    const pCanon = revEngine.prepareParagraph(undefined, { font: "700 12px sans-serif", runs: [{ text: "canon" }], whiteSpace: "pre-wrap" }, 2)
    pCanon.wrap(200, { font: "700 12px sans-serif", runs: [{ text: "canon" }], whiteSpace: "pre-wrap" })
    expect(measureCount).toBe(beforeCanon)
  } finally {
    revEngine.dispose()
  }

  // 3. Cold vs Incremental fitWidth parity when a single unbreakable grapheme overflows maxWidth
  const emojiEngine = createPureWebText(() => ({
    font: LIVE_FONT,
    direction: "ltr",
    textAlign: "left",
    textBaseline: "alphabetic",
    measureText(t) {
      const w = t.includes("🚀") ? 30 : t.length * 5
      return { width: w, actualBoundingBoxLeft: 0, actualBoundingBoxRight: w, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
    },
  }))
  try {
    const baseProps = { font: LIVE_FONT, lineHeight: 14, whiteSpace: "pre-wrap" as const, runs: [{ text: "aa\nbb\ncc" }] }
    const base = emojiEngine.prepareParagraph(undefined, baseProps, 1)
    base.wrap(25, baseProps)
    const editProps = { ...baseProps, runs: [{ text: "aa\n🚀\ncc" }] }
    const inc = emojiEngine.prepareParagraph(base, editProps, 1)
    inc.wrap(25, editProps)
    const cold = emojiEngine.prepareParagraph(undefined, editProps, 2)
    cold.wrap(25, editProps)
    expect(inc.fitWidth).toBeUndefined()
    expect(inc.fitWidth).toBe(cold.fitWidth)
  } finally {
    emojiEngine.dispose()
  }

  // 4. T2 equivalent spellings & Phase 1/2 hyphen-kerning parity + Axiom A4 fastLineCache rollback on abort
  let failOnBoom = false
  const kernEngine = createPureWebText(() => ({
    font: LIVE_FONT,
    direction: "ltr",
    textAlign: "left",
    textBaseline: "alphabetic",
    measureText(t) {
      if (failOnBoom && t === "boom") throw new Error("boom")
      const table: Record<string, number> = { Hg: 16, "F-A": 18, "F-": 12, A: 8, "…": 5, b: 5 }
      const w = table[t] ?? t.length * 5
      return { width: w, actualBoundingBoxLeft: 0, actualBoundingBoxRight: w, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
    },
  }))
  try {
    const r1 = kernEngine.prepareParagraph(undefined, { font: LIVE_FONT, whiteSpace: "pre-wrap", runs: [{ text: "F-A" }] }, 1)
    r1.wrap(100, { font: LIVE_FONT, whiteSpace: "pre-wrap", runs: [{ text: "F-A" }] })
    const r2 = kernEngine.prepareParagraph(undefined, { font: LIVE_FONT, whiteSpace: "pre-wrap", runs: [{ text: "F-A" }, { text: "" }] }, 1)
    r2.wrap(100, { font: LIVE_FONT, whiteSpace: "pre-wrap", runs: [{ text: "F-A" }, { text: "" }] })
    const r3 = kernEngine.prepareParagraph(undefined, { font: LIVE_FONT, whiteSpace: "pre-wrap", runs: [{ text: "" }, { text: "F-A" }] }, 1)
    r3.wrap(100, { font: LIVE_FONT, whiteSpace: "pre-wrap", runs: [{ text: "" }, { text: "F-A" }] })
    expect(r1.wrapped!.lines[0]!.width).toBe(18)
    expect(r2.wrapped!.lines[0]!.width).toBe(18)
    expect(r3.wrapped!.lines[0]!.width).toBe(18)
    expect(r3.wrapped!.lines[0]!.fragments[0]!.source?.run).toBe(1)

    // Single-run RTL island ("אב") inside explicit `direction: "ltr"` line preserves line.direction="ltr" AND fragment.direction="rtl"
    const hebInLtr = kernEngine.prepareParagraph(undefined, { font: LIVE_FONT, whiteSpace: "pre-wrap", direction: "ltr", runs: [{ text: "אב" }] }, 1)
    hebInLtr.wrap(100, { font: LIVE_FONT, whiteSpace: "pre-wrap", direction: "ltr", runs: [{ text: "אב" }] })
    expect(hebInLtr.wrapped!.lines[0]!.direction).toBe("ltr")
    expect(hebInLtr.wrapped!.lines[0]!.fragments[0]!.direction).toBe("rtl")

    failOnBoom = true
    const abortDoc = kernEngine.prepareParagraph(undefined, { font: LIVE_FONT, whiteSpace: "pre-wrap", runs: [{ text: "stagedLine\nboom" }] }, 1)
    expect(() => abortDoc.wrap(100, { font: LIVE_FONT, whiteSpace: "pre-wrap", runs: [{ text: "stagedLine\nboom" }] })).toThrow("boom")
    expect(kernEngine.lineCache.inPlacement).toBe(false)
    expect(kernEngine.fastLineCache.inPlacement).toBe(false)
    const bucket = `1|${LIVE_FONT}|ltr`
    expect(kernEngine.lineCache.get(bucket, "stagedLine")).toBeUndefined()
    expect(kernEngine.fastLineCache.get(`${bucket}|auto`, "stagedLine")).toBeUndefined()
  } finally {
    kernEngine.dispose()
  }
})
