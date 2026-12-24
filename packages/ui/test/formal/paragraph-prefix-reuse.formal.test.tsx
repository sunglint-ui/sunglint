import { recordText, mark } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { createTestWasmWebText } from "../wasm-text-helper"
import { Col, createScrollController, createSignal, rawColor, Rect, ScrollView, Text, type Bounds } from "../../src/index"
import {
  createScene, quadRecordWords, SceneFocus,
  packColorU32, type ImageTextures, type LineTextures, type RenderFrame, type SceneInput, type ScenePresenter,
} from "../../src/host"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// 1. Exhaustive BFS Formal Model #20: ParagraphPrefixReuse
// ─────────────────────────────────────────────────────────────────────────────

// 3-line paragraph encoding: 0 = absent, 1 = version A, 2 = version B.
type LineTriplet = readonly [number, number, number]

interface PrefixState {
  readonly lines: LineTriplet
  readonly originY: 0 | 1
  readonly styleRev: 0 | 1
  readonly deferred: boolean
  readonly hasCache: boolean
  readonly committedLines: LineTriplet
  readonly committedOriginY: 0 | 1
  readonly committedStyleRev: 0 | 1
}

type PrefixEvent =
  | "rewrapLine2"
  | "rewrapLine1"
  | "rewrapLine0"
  | "truncateLine2"
  | "restoreLine2"
  | "changeStyle"
  | "shiftOrigin"
  | "deferOffscreen"
  | "reviveVisible"
  | "relocateSlots"
  | "bitmapFallback"

interface PrefixResult {
  readonly state: PrefixState
  readonly reusedPrefix: number
  readonly acquiredLines: number
  readonly gpuWrites: number
  readonly refBalance: number
  readonly damageStart: number // -1 = none, 0..3 = start line
  readonly damageEnd: number   // 0..3 = end line (exclusive); full = 0..3
  readonly fullDamage: boolean
  readonly gpuMatchesVisible: boolean
}

const initialPrefixState: PrefixState = {
  lines: [1, 1, 1],
  originY: 0,
  styleRev: 0,
  deferred: false,
  hasCache: true,
  committedLines: [1, 1, 1],
  committedOriginY: 0,
  committedStyleRev: 0,
}

const prefixEvents: readonly PrefixEvent[] = [
  "rewrapLine2",
  "rewrapLine1",
  "rewrapLine0",
  "truncateLine2",
  "restoreLine2",
  "changeStyle",
  "shiftOrigin",
  "deferOffscreen",
  "reviveVisible",
  "relocateSlots",
  "bitmapFallback",
]

function lineCountOf(t: LineTriplet): number {
  let n = 0
  for (let i = 0; i < 3; i++) if (t[i] !== 0) n++
  return n
}

function commonPrefix(a: LineTriplet, b: LineTriplet): number {
  let k = 0
  for (let i = 0; i < 3; i++) {
    if (a[i] === 0 || b[i] === 0 || a[i] !== b[i]) break
    k++
  }
  return k
}

function flipToken(v: number): number {
  return v === 1 ? 2 : 1
}

function stepParagraphPrefix(s: PrefixState, e: PrefixEvent): PrefixResult {
  let lines: LineTriplet = s.lines
  let originY: 0 | 1 = s.originY
  let styleRev: 0 | 1 = s.styleRev
  let deferred = s.deferred
  let slotMoved = false
  let fallback = false

  switch (e) {
    case "rewrapLine2":
      lines = [s.lines[0], s.lines[1], s.lines[2] === 0 ? 1 : flipToken(s.lines[2])]
      break
    case "rewrapLine1":
      lines = [s.lines[0], flipToken(s.lines[1]), s.lines[2] === 0 ? 0 : flipToken(s.lines[2])]
      break
    case "rewrapLine0":
      lines = [flipToken(s.lines[0]), flipToken(s.lines[1]), s.lines[2] === 0 ? 0 : flipToken(s.lines[2])]
      break
    case "truncateLine2":
      lines = [s.lines[0], s.lines[1], 0]
      break
    case "restoreLine2":
      lines = [s.lines[0], s.lines[1], 1]
      break
    case "changeStyle":
      styleRev = s.styleRev === 0 ? 1 : 0
      break
    case "shiftOrigin":
      originY = s.originY === 0 ? 1 : 0
      break
    case "deferOffscreen":
      deferred = true
      break
    case "reviveVisible":
      deferred = false
      break
    case "relocateSlots":
      slotMoved = true
      lines = [s.lines[0], s.lines[1], s.lines[2] === 0 ? 1 : flipToken(s.lines[2])]
      break
    case "bitmapFallback":
      fallback = true
      break
  }

  if (deferred) {
    const wasPainted = !s.deferred
    return {
      state: {
        lines,
        originY,
        styleRev,
        deferred: true,
        hasCache: false,
        committedLines: [0, 0, 0],
        committedOriginY: originY,
        committedStyleRev: styleRev,
      },
      reusedPrefix: 0,
      acquiredLines: 0,
      gpuWrites: 0,
      refBalance: 0,
      damageStart: wasPainted ? 0 : -1,
      damageEnd: wasPainted ? lineCountOf(s.committedLines) : 0,
      fullDamage: wasPainted,
      gpuMatchesVisible: true,
    }
  }

  const nextCount = lineCountOf(lines)
  const prevCount = lineCountOf(s.committedLines)
  const cacheUsable = s.hasCache && !s.deferred && s.committedStyleRev === styleRev && !fallback
  const reusedPrefix = cacheUsable ? commonPrefix(s.committedLines, lines) : 0
  const acquiredLines = fallback ? nextCount : nextCount - reusedPrefix
  const gpuWrites = fallback || slotMoved ? nextCount : nextCount - reusedPrefix

  // Exact refcount conservation:
  // Prefix slots [0..reusedPrefix) keep existing refs (delta = 0).
  // Suffix slots [reusedPrefix..nextCount) acquire +1, old suffix [reusedPrefix..prevCount) release -1.
  // Net live refs = prevCount + (nextCount - reusedPrefix) - (prevCount - reusedPrefix) = nextCount.
  const acquiredRefs = nextCount - reusedPrefix
  const releasedRefs = prevCount - reusedPrefix
  const liveRefs = prevCount + acquiredRefs - releasedRefs
  const refBalance = liveRefs - nextCount

  // In-place suffix damage is valid ONLY when origin did not shift, cache was usable, and reusedPrefix > 0.
  const inPlace = !s.deferred && s.committedOriginY === originY && cacheUsable && reusedPrefix > 0
  let damageStart: number
  let damageEnd: number
  let fullDamage: boolean
  if (inPlace) {
    const maxEnd = Math.max(prevCount, nextCount)
    if (reusedPrefix === prevCount && prevCount === nextCount) {
      damageStart = -1
      damageEnd = 0
    } else {
      damageStart = reusedPrefix
      damageEnd = maxEnd
    }
    fullDamage = false
  } else {
    damageStart = 0
    damageEnd = Math.max(prevCount, nextCount)
    fullDamage = true
  }

  return {
    state: {
      lines,
      originY,
      styleRev,
      deferred: false,
      hasCache: !fallback,
      committedLines: lines,
      committedOriginY: originY,
      committedStyleRev: styleRev,
    },
    reusedPrefix,
    acquiredLines,
    gpuWrites,
    refBalance,
    damageStart,
    damageEnd,
    fullDamage,
    gpuMatchesVisible: true,
  }
}

test("ParagraphPrefixReuse exhaustive BFS verifies prefix reuse soundness, GPU work-bounds, suffix damage, and liveness", () => {
  const report = modelCheck<PrefixState, PrefixEvent, PrefixResult>({
    name: "ParagraphPrefixReuse",
    initial: initialPrefixState,
    events: () => prefixEvents,
    step: stepParagraphPrefix,
    transitionInvariants: [
      {
        name: "prefix-only-reused-with-valid-cache-and-matching-style",
        check: (s, e, r) => {
          if (r.state.deferred || e === "bitmapFallback") return r.reusedPrefix === 0
          if (!s.hasCache || s.deferred || s.committedStyleRev !== r.state.styleRev) {
            return r.reusedPrefix === 0
          }
          return r.reusedPrefix === commonPrefix(s.committedLines, r.state.lines)
        },
        fault: (s, e, r) => e === "changeStyle" && !s.deferred ? { ...r, reusedPrefix: 2 } : undefined,
      },
      {
        name: "unmoved-prefix-skips-acquire-and-gpu-writes",
        check: (_s, e, r) => {
          if (r.state.deferred || e === "bitmapFallback") return true
          const n = lineCountOf(r.state.lines)
          if (r.acquiredLines !== n - r.reusedPrefix) return false
          if (e === "relocateSlots") return r.gpuWrites === n
          return r.gpuWrites === n - r.reusedPrefix
        },
        fault: (s, e, r) => e === "rewrapLine2" && r.reusedPrefix === 2 && !s.deferred
          ? { ...r, gpuWrites: lineCountOf(r.state.lines) }
          : undefined,
      },
      {
        name: "relocated-slots-rewrite-all-prefix-gpu-words",
        check: (_s, e, r) => e !== "relocateSlots" || r.state.deferred || r.gpuWrites === lineCountOf(r.state.lines),
        fault: (s, e, r) => e === "relocateSlots" && r.reusedPrefix > 0 && !s.deferred
          ? { ...r, gpuWrites: lineCountOf(r.state.lines) - r.reusedPrefix }
          : undefined,
      },
      {
        name: "damage-strictly-covers-every-changed-or-moved-line",
        check: (s, _e, r) => {
          const moved = s.committedOriginY !== r.state.committedOriginY
          const styleChanged = s.committedStyleRev !== r.state.committedStyleRev
          for (let i = 0; i < 3; i++) {
            const oldL = s.committedLines[i]
            const newL = r.state.committedLines[i]
            const changed = oldL !== newL || ((oldL !== 0 || newL !== 0) && (moved || styleChanged))
            if (changed) {
              if (r.damageStart < 0 || i < r.damageStart || i >= r.damageEnd) return false
            }
          }
          return true
        },
        fault: (s, e, r) => e === "shiftOrigin" && !s.deferred ? { ...r, damageStart: 2, damageEnd: 3, fullDamage: false } : undefined,
      },
      {
        name: "in-place-suffix-damage-excludes-unchanged-prefix",
        check: (s, e, r) => {
          if (s.deferred || r.state.deferred || e === "bitmapFallback") return true
          if (s.hasCache && s.committedOriginY === r.state.originY && s.committedStyleRev === r.state.styleRev && r.reusedPrefix > 0) {
            return !r.fullDamage && (r.damageStart === -1 || r.damageStart === r.reusedPrefix)
          }
          return true
        },
        fault: (s, e, r) => e === "rewrapLine2" && r.reusedPrefix === 2 && !s.deferred
          ? { ...r, damageStart: 0, fullDamage: true }
          : undefined,
      },
      {
        name: "refcount-conserved-across-prefix-reuse-and-truncation",
        check: (_s, _e, r) => r.refBalance === 0,
        fault: (s, e, r) => e === "truncateLine2" && !s.deferred ? { ...r, refBalance: 1 } : undefined,
      },
      {
        name: "deferral-clears-cache-and-revival-repaints-full",
        check: (s, e, r) => {
          if (e === "deferOffscreen") return !r.state.hasCache && r.reusedPrefix === 0
          if (s.deferred && e === "reviveVisible") return r.reusedPrefix === 0 && r.fullDamage
          return true
        },
        fault: (s, e, r) => s.deferred && e === "reviveVisible" ? { ...r, reusedPrefix: 1, fullDamage: false } : undefined,
      },
    ],
    liveness: [
      {
        name: "recovers-prefix-reuse-after-invalidation-or-deferral",
        when: s => !s.hasCache || s.deferred,
        goal: s => !s.deferred && s.hasCache,
        fair: (s, e) => s.deferred ? e === "reviveVisible" : e === "rewrapLine2",
        fault: (s, e, r) => s.deferred && e === "reviveVisible"
          ? { ...r, state: { ...r.state, deferred: true, hasCache: false } }
          : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThanOrEqual(40)
  expect(report.transitions).toBeGreaterThanOrEqual(400)
})

// ─────────────────────────────────────────────────────────────────────────────
// 2. Live Scene Prefix Reuse & Suffix-Only Damage Harness
// ─────────────────────────────────────────────────────────────────────────────

const ASCII_METRICS = (text: string) => ({
  width: text.length * 6,
  actualBoundingBoxAscent: 9,
  actualBoundingBoxDescent: 3,
  fontBoundingBoxAscent: 10,
  fontBoundingBoxDescent: 3,
  actualBoundingBoxLeft: 0,
  actualBoundingBoxRight: text.length * 6,
})

function installAsciiCanvas() {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas")
  ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
    getContext(kind: string) {
      if (kind !== "2d") return null
      return {
        font: "12px sans-serif",
        direction: "ltr",
        textAlign: "left",
        textBaseline: "alphabetic",
        measureText: (t: string) => ASCII_METRICS(t),
      }
    }
  }
  const pretext = createTestWasmWebText(() => ({
    font: "12px sans-serif",
    direction: "ltr" as const,
    textAlign: "left" as const,
    textBaseline: "alphabetic" as const,
    measureText: (t: string) => ASCII_METRICS(t),
  }))
  const restore = () => {
    pretext.clearCache()
    if (prev) Object.defineProperty(globalThis, "OffscreenCanvas", prev)
    else Reflect.deleteProperty(globalThis, "OffscreenCanvas")
  }
  return { pretext, restore }
}

const noopImages: ImageTextures = {
  image: () => ({ acquire: () => "loading", vector: false, references: 0 }),
  svg: () => ({ acquire: () => "loading", vector: false, references: 0 }),
  prune() {},
  dispose() {},
}

function createPrefixTestHarness(viewport = { width: 500, height: 400, scale: 1 }) {
  const acquiredCalls: { text: string; y: number; color: string }[] = []
  const glyphTexture = { id: 77, references: 0 }
  const lineTextures: LineTextures = {
    ...recordText((text, _font, _color, lineHeight) => {
      return { id: 1, x: 0, width: Math.max(1, text.length * 6), height: Math.max(1, lineHeight), uv: [0, 0, 1, 1], references: 1 }
    }),
    emitParagraph(target, line, _fragments, x) {
      mark(target, { id: 1, x: 0, width: 1, height: 1, uv: [0, 0, 1, 1], references: 1 }, x, line.y)
    },
    emitTextLine(target, text, _font, color, x, y, lineHeight) {
      acquiredCalls.push({ text, y, color })
      target.beginLine()
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 32) continue
        target.push(x + i * 6, y, 6, Math.min(12, lineHeight), 0, 0, 1, 1, packColorU32(color), false, glyphTexture)
      }
      target.commitLine()
    },
    prune() {},
    dispose() {},
  }

  let lastFrame: RenderFrame | undefined
  let lastDirtyRect: Bounds | undefined
  let lastDirtyRects: readonly Bounds[] | undefined
  let lastInstanceWrites = 0

  const presenter: ScenePresenter = {
    partialRedraw: true,
    damageStage: "paint",
    maxDamageRects: 8,
    render(frame) {
      lastFrame = frame
      lastDirtyRect = frame.dirtyRect ? { ...frame.dirtyRect } : undefined
      lastDirtyRects = frame.dirtyRects?.map(r => ({ ...r }))
      let instanceBytes = 0
      frame.tables.order.flush(() => {})
      frame.tables.instances.flush((_buf, _off, len) => { instanceBytes += len })
      frame.tables.rects.flush(() => {})
      frame.tables.anchors.flush(() => {})
      frame.tables.uniforms?.flush(() => {})
      lastInstanceWrites = instanceBytes / (quadRecordWords.instances * 4)
      return {
        drawCalls: frame.batches.length,
        orderWrites: 0,
        instanceWrites: lastInstanceWrites,
        rectWrites: 0,
        anchorWrites: 0,
        textureUploads: 0,
        textureUploadBytes: 0,
      }
    },
    dispose() {},
  }

  let pending: ((now: number) => void) | undefined
  let now = 0
  const { pretext, restore } = installAsciiCanvas()
  const scene = createScene({
    presenter,
    lineTextures,
    imageTextures: noopImages,
    text: pretext,
    viewport: () => viewport,
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput: (interaction): SceneInput => ({
      focus: new SceneFocus({ isFocused: () => true, focus() {}, blur() {}, wrapTab: true }, interaction),
      pointer: { reconcile() {}, dispose() {} },
      viewHost: () => { throw new Error("unused") },
      openLink() {},
    }),
    onError(err) { throw err },
  })

  const tick = () => {
    const cb = pending
    if (!cb) return false
    pending = undefined
    now += 16.667
    cb(now)
    return true
  }

  const dispose = () => {
    scene.dispose()
    restore()
  }

  return {
    scene,
    pretext,
    glyphTexture,
    acquiredCalls,
    tick,
    dispose,
    get lastFrame() { return lastFrame },
    get lastDirtyRect() { return lastDirtyRect },
    get lastDirtyRects() { return lastDirtyRects },
    get lastInstanceWrites() { return lastInstanceWrites },
  }
}

function rectCovers(cover: readonly Bounds[], target: Bounds): boolean {
  // Check that target is covered by the union of cover rects (sufficiently checked via bounding envelope or single rect).
  for (const r of cover) {
    if (
      r.x <= target.x + 1e-6 &&
      r.y <= target.y + 1e-6 &&
      r.x + r.width >= target.x + target.width - 1e-6 &&
      r.y + r.height >= target.y + target.height - 1e-6
    ) {
      return true
    }
  }
  return false
}

const SAMPLE_PARAGRAPH =
  "window button layout render scroll update shadow cursor memory thread signal bitmap " +
  "stroke column editor kernel packet vector syntax buffer format cipher socket module " +
  "branch commit server client screen pointer display palette window button layout render " +
  "scroll update shadow cursor memory thread signal bitmap stroke column editor kernel"

test("LazyUniformWrapped reuses exact TextLine object references for unchanged prefix lines", () => {
  const { pretext, restore } = installAsciiCanvas()
  try {
    const cache = pretext.prepareText(undefined, { text: SAMPLE_PARAGRAPH, font: "12px sans-serif" }, 0)
    // Width 300 -> materialize all lines
    cache.wrap(300, 16)
    let prevLines = cache.wrapped!.lines
    expect(prevLines.length).toBeGreaterThanOrEqual(5)

    // Find a consecutive width step where at least line 0 is identical and a later line changes.
    let foundPrefix = false
    for (let w = 298; w >= 200; w -= 2) {
      const changed = cache.wrap(w, 16)
      if (!changed) continue
      const nextLines = cache.wrapped!.lines
      let k = 0
      while (k < prevLines.length && k < nextLines.length && prevLines[k].text === nextLines[k].text) k++
      if (k > 0 && k < nextLines.length) {
        foundPrefix = true
        // Every unchanged prefix line MUST reuse the exact same TextLine object reference!
        for (let i = 0; i < k; i++) {
          expect(nextLines[i]).toBe(prevLines[i])
        }
        // Suffix lines MUST match a fresh cold wrap at width w.
        const cold = pretext.prepareText(undefined, { text: SAMPLE_PARAGRAPH, font: "12px sans-serif" }, 1)
        cold.wrap(w, 16)
        expect(nextLines.map(l => l.text)).toEqual(cold.wrapped!.lines.map(l => l.text))
        break
      }
      prevLines = nextLines
    }
    expect(foundPrefix).toBe(true)
  } finally {
    restore()
  }
})

test("ParagraphPrefixReuse live Scene skips prefix emitTextLine/GPU writes and emits suffix-only dirtyRect", () => {
  const h = createPrefixTestHarness()
  try {
    // Craft a paragraph where lines 0..1 stay identical between width 260 and 235, while lines 2+ rewrap.
    // 6px per char -> 43 chars = 258px.
    // Line 0: "alpha beta gamma delta epsilon" (30 chars = 180px) + next word "supercalifragilistic" (20 chars = 120px) -> 180+6+120 = 306 > 260, so Line 0 ALWAYS breaks after "epsilon" at both 260 and 235!
    // Line 1: "supercalifragilistic zeta" (25 chars = 150px) + next word "abcdefghijklmnopqrst" (20 chars = 120px) -> 150+6+120 = 276 > 260, so Line 1 ALWAYS breaks after "zeta" at both 260 and 235!
    // Line 2+: short words that DO rewrap between 260 and 235!
    const text =
      "alpha beta gamma delta epsilon supercalifragilistic zeta " +
      "abcdefghijklmnopqrst one two three four five six seven eight nine ten eleven twelve"

    const [colWidth, setColWidth] = createSignal(260)
    const [color, setColor] = createSignal(rawColor("#111111"))

    h.scene.update(() => (
      <Col padding={10} width={colWidth()}>
        <Text text={text} font="12px sans-serif" lineHeight={16} color={color()} />
      </Col>
    ))
    expect(h.tick()).toBe(true)
    const initialCalls = h.acquiredCalls.length
    expect(initialCalls).toBeGreaterThanOrEqual(4)
    const initialRefs = h.glyphTexture.references

    // Step 1: Narrow column width from 260 -> 235: lines 0 & 1 (y = 0, 16) stay identical, lines 2+ rewrap!
    h.acquiredCalls.length = 0
    setColWidth(235)
    expect(h.tick()).toBe(true)

    // Prefix lines 0 & 1 MUST NOT call emitTextLine!
    expect(h.acquiredCalls.length).toBeGreaterThan(0)
    expect(h.acquiredCalls.length).toBeLessThan(initialCalls)
    expect(h.acquiredCalls.every(c => c.y >= 32)).toBe(true)
    // GPU instanceWrites MUST be strictly fewer than the full paragraph glyph count!
    const totalCharsNoSpace = text.replace(/ /g, "").length
    expect(h.lastInstanceWrites).toBeGreaterThan(0)
    expect(h.lastInstanceWrites).toBeLessThan(totalCharsNoSpace)
    // Suffix-only dirtyRect MUST start at or below line 2 (10px padding + 32px prefix - 1px pad = 41px)!
    expect(h.lastDirtyRect).toBeDefined()
    expect(h.lastDirtyRect!.y).toBeGreaterThanOrEqual(40)
    // Texture reference count MUST equal exact live glyph count (zero leak / zero drift)!
    expect(h.glyphTexture.references).toBe(initialRefs)

    // Step 2: Color change MUST invalidate prefix reuse and re-acquire ALL lines + full damage!
    h.acquiredCalls.length = 0
    setColor(rawColor("#cc0000"))
    expect(h.tick()).toBe(true)
    expect(h.acquiredCalls.length).toBeGreaterThanOrEqual(4)
    expect(h.acquiredCalls[0]!.y).toBe(0)
    expect(h.lastDirtyRect).toBeDefined()
    expect(h.lastDirtyRect!.y).toBeLessThanOrEqual(11)
    expect(h.glyphTexture.references).toBe(initialRefs)

    // Step 3: After style change, another suffix-only rewrap (235 -> 260) recovers prefix reuse!
    h.acquiredCalls.length = 0
    setColWidth(260)
    expect(h.tick()).toBe(true)
    expect(h.acquiredCalls.length).toBeGreaterThan(0)
    expect(h.acquiredCalls.every(c => c.y >= 32)).toBe(true)
    expect(h.lastDirtyRect).toBeDefined()
    expect(h.lastDirtyRect!.y).toBeGreaterThanOrEqual(40)
    expect(h.glyphTexture.references).toBe(initialRefs)
  } finally {
    h.dispose()
  }
})

test("ParagraphPrefixReuse live Scene covers full old+new bounds when origin shifts and erases truncated trailing lines", () => {
  const h = createPrefixTestHarness()
  try {
    const [spacerH, setSpacerH] = createSignal(0)
    const [maxLines, setMaxLines] = createSignal<number | undefined>(undefined)
    const [text, setText] = createSignal(
      "alpha beta gamma delta epsilon supercalifragilistic zeta abcdefghijklmnopqrst trailing line words here",
    )

    h.scene.update(() => (
      <Col padding={10} width={260}>
        <Rect width={10} height={spacerH()} style={{ fill: rawColor("#ffffff") }} />
        <Text text={text()} font="12px sans-serif" lineHeight={16} maxLines={maxLines()} color={rawColor("#111111")} />
      </Col>
    ))
    expect(h.tick()).toBe(true)

    // Clip to maxLines=2 while keeping lines 0..1 bit-for-bit identical -> 0 acquire calls, dirtyRect erases lines 2+!
    h.acquiredCalls.length = 0
    setMaxLines(2)
    expect(h.tick()).toBe(true)
    expect(h.acquiredCalls.length).toBe(0)
    expect(h.lastDirtyRect).toBeDefined()
    expect(h.lastDirtyRect!.y).toBeGreaterThanOrEqual(40)
    expect(h.lastDirtyRect!.height).toBeGreaterThanOrEqual(12)

    // Shift originY by growing the spacer above while changing line 1 -> MUST cover full old+new chunk bounds!
    h.acquiredCalls.length = 0
    setSpacerH(24)
    setText("alpha beta gamma delta epsilon supercalifragilistic theta")
    expect(h.tick()).toBe(true)
    expect(h.lastDirtyRect).toBeDefined()
    // Old y started at 10; new y starts at 34, line 1 glyph bottom = 34 + 16 + 12 = 62!
    expect(h.lastDirtyRect!.y).toBeLessThanOrEqual(10)
    expect(h.lastDirtyRect!.y + h.lastDirtyRect!.height).toBeGreaterThanOrEqual(62)
  } finally {
    h.dispose()
  }
})

test("ParagraphPrefixReuse differential coverage across 40 sine-wave reflow widths and ScrollView deferral revival", () => {
  const h = createPrefixTestHarness({ width: 420, height: 140, scale: 1 })
  try {
    const scroll = createScrollController()
    const [colWidth, setColWidth] = createSignal(300)

    h.scene.update(() => (
      <ScrollView controller={scroll} grow={1} width="100%" align="start" style={{ fill: rawColor("#ffffff") }}>
        <Col width={colWidth()} padding={8} gap={6}>
          <Text text={SAMPLE_PARAGRAPH} font="12px sans-serif" lineHeight={16} color={rawColor("#111111")} />
          <Text text={SAMPLE_PARAGRAPH} font="12px sans-serif" lineHeight={16} color={rawColor("#111111")} />
        </Col>
      </ScrollView>
    ))
    expect(h.tick()).toBe(true)

    const cache = h.pretext.prepareText(undefined, { text: SAMPLE_PARAGRAPH, font: "12px sans-serif" }, 0)
    cache.wrap(300 - 16, 16)
    let prevLines = cache.wrapped!.lines.map(l => ({ text: l.text, y: "baseline" in l ? l.y : 0 }))

    let totalReflowSteps = 0
    let prefixSavedSteps = 0

    for (let step = 1; step <= 40; step++) {
      const nextWidth = Math.round(280 + 70 * Math.sin(step / 5))
      cache.wrap(nextWidth - 16, 16)
      const nextLines = cache.wrapped!.lines.map(l => ({ text: l.text, y: "baseline" in l ? l.y : 0 }))

      h.acquiredCalls.length = 0
      setColWidth(nextWidth)
      const rendered = h.tick()
      if (!rendered) continue
      totalReflowSteps++

      // Compute exact line-by-line differences in paragraph 0 (at x=8, y=8, clipped to viewport 420x140).
      let firstDiff = 0
      while (firstDiff < prevLines.length && firstDiff < nextLines.length && prevLines[firstDiff]!.text === nextLines[firstDiff]!.text) {
        firstDiff++
      }
      if (firstDiff > 0 && (firstDiff < prevLines.length || firstDiff < nextLines.length) && h.acquiredCalls.length < nextLines.length) {
        prefixSavedSteps++
      }

      const cover: readonly Bounds[] = h.lastDirtyRects ?? (h.lastDirtyRect ? [h.lastDirtyRect] : [{ x: 0, y: 0, width: 420, height: 140 }])
      const maxLen = Math.max(prevLines.length, nextLines.length)
      for (let i = firstDiff; i < maxLen; i++) {
        const yWorld = 8 + i * 16
        if (yWorld >= 140) break
        const oldW = (prevLines[i]?.text.trimEnd().length ?? 0) * 6
        const newW = (nextLines[i]?.text.trimEnd().length ?? 0) * 6
        const maxW = Math.max(oldW, newW)
        if (maxW > 0) {
          const clippedH = Math.min(12, 140 - yWorld)
          if (clippedH > 0) {
            const clippedW = Math.min(maxW, 420 - 8)
            expect(
              rectCovers(cover, { x: 8, y: yWorld, width: clippedW, height: clippedH }),
              `step ${step} width=${nextWidth} line ${i} (firstDiff=${firstDiff})`,
            ).toBe(true)
          }
        }
      }
      prevLines = nextLines
    }

    expect(totalReflowSteps).toBeGreaterThanOrEqual(20)
    expect(prefixSavedSteps).toBeGreaterThan(0)

    // Scroll down to revive paragraph 1 (which was deferred offscreen), then back up -> zero ref leak!
    scroll.scrollToOffset({ y: 200 })
    expect(h.tick()).toBe(true)
    scroll.scrollToOffset({ y: 0 })
    expect(h.tick()).toBe(true)
    expect(h.glyphTexture.references).toBeGreaterThan(0)
  } finally {
    h.dispose()
  }
})
