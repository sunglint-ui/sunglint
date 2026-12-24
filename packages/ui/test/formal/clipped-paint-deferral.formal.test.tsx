import { recordText } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { createTestWasmWebText } from "../wasm-text-helper"
import { createScene, FineTree, type ImageTextures, type LineTextures, type ScenePresenter } from "../../src/host"
import { Col, ScrollView, Text, createScrollController, createSignal, type Child } from "../../src/index"
import { ClusterLayout, ClusterRenderer, PackedGlyphBuffer } from "../../src/host"
import { modelCheck } from "./model-checker"

// ---------------------------------------------------------------------------
// Synthetic OffscreenCanvas + Font Measurement Harness (isolated per file)
// ---------------------------------------------------------------------------

interface SyntheticFontMetrics {
  readonly charWidth: number
  readonly ascent: number
  readonly descent: number
  readonly tallChar?: string
  readonly tallAscent?: number
  readonly tallDescent?: number
}

function createSyntheticCanvas(spec: SyntheticFontMetrics = { charWidth: 7, ascent: 10, descent: 3 }) {
  let measureCalls = 0
  const measureText = (text: string) => {
    measureCalls++
    const hasTall = Boolean(spec.tallChar && text.includes(spec.tallChar))
    return {
      width: text.length * spec.charWidth,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: text.length * spec.charWidth,
      actualBoundingBoxAscent: hasTall ? (spec.tallAscent ?? spec.ascent) : spec.ascent,
      actualBoundingBoxDescent: hasTall ? (spec.tallDescent ?? spec.descent) : spec.descent,
      fontBoundingBoxAscent: spec.ascent,
      fontBoundingBoxDescent: spec.descent,
    }
  }
  const ctx = {
    font: "13px sans-serif",
    direction: "ltr" as const,
    textAlign: "left" as const,
    textBaseline: "alphabetic" as const,
    measureText,
  }
  return {
    ctx,
    get calls() { return measureCalls },
    resetCalls() { measureCalls = 0 },
  }
}

function installSyntheticOffscreen(ctx: ReturnType<typeof createSyntheticCanvas>["ctx"]): () => void {
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const previous = runtime.OffscreenCanvas
  runtime.OffscreenCanvas = class {
    getContext(kind: string) {
      return kind === "2d" ? ctx : null
    }
  }
  return () => {
    runtime.OffscreenCanvas = previous
  }
}

function makeStubInput(): Parameters<typeof createScene>[0]["connectInput"] {
  return () => ({
    focus: {
      register: () => ({ focus: () => false, blur() {}, dispose() {} }),
      hasTarget: () => false,
      remove() {},
      reconcile() {},
      dispose() {},
    },
    pointer: {
      reconcile() {},
      dispose() {},
    },
    removePointerTarget() {},
    viewHost: () => ({} as never),
    openLink() {},
  })
}

const stubImages: ImageTextures = {
  image: () => { throw new Error("Unused image stub") },
  svg: () => { throw new Error("Unused svg stub") },
  flush() {},
  prune() {},
  dispose() {},
}

// ---------------------------------------------------------------------------
// Formal Model #17: ClippedPaintDeferral (Exhaustive BFS + Live Scene Replay)
// ---------------------------------------------------------------------------

type ClipVisibility = "visible" | "offscreen" | "empty"

interface DeferralState {
  readonly clip: ClipVisibility
  readonly composition: boolean
  readonly contentRev: 0 | 1
  readonly recordedRev: -1 | 0 | 1
  readonly dirty: boolean
  readonly deferred: boolean
  readonly disposed: boolean
}

type DeferralEvent =
  | "editText"
  | "scrollVisible"
  | "scrollOffscreen"
  | "collapseClip"
  | "toggleComposition"
  | "flush"
  | "dispose"

interface DeferralStepResult {
  readonly state: DeferralState
  readonly recordCalls: number
  readonly clearedGpu: boolean
}

const deferralEvents: readonly DeferralEvent[] = [
  "editText",
  "scrollVisible",
  "scrollOffscreen",
  "collapseClip",
  "toggleComposition",
  "flush",
  "dispose",
]

function canDeferInModel(clip: ClipVisibility, composition: boolean): boolean {
  return !composition && (clip === "offscreen" || clip === "empty")
}

function stepDeferralModel(from: DeferralState, event: DeferralEvent): DeferralStepResult {
  if (from.disposed) {
    return { state: from, recordCalls: 0, clearedGpu: false }
  }
  switch (event) {
    case "editText": {
      const nextRev: 0 | 1 = from.contentRev === 0 ? 1 : 0
      return {
        state: { ...from, contentRev: nextRev, dirty: true },
        recordCalls: 0,
        clearedGpu: false,
      }
    }
    case "scrollVisible":
      return { state: { ...from, clip: "visible" }, recordCalls: 0, clearedGpu: false }
    case "scrollOffscreen":
      return { state: { ...from, clip: "offscreen" }, recordCalls: 0, clearedGpu: false }
    case "collapseClip":
      return { state: { ...from, clip: "empty" }, recordCalls: 0, clearedGpu: false }
    case "toggleComposition":
      return { state: { ...from, composition: !from.composition }, recordCalls: 0, clearedGpu: false }
    case "dispose":
      return {
        state: {
          ...from,
          dirty: false,
          deferred: false,
          recordedRev: -1,
          disposed: true,
        },
        recordCalls: 0,
        clearedGpu: from.recordedRev !== -1,
      }
    case "flush": {
      const defer = canDeferInModel(from.clip, from.composition)
      const needsProcess = from.dirty || (from.deferred && !defer)
      if (!needsProcess) {
        return { state: from, recordCalls: 0, clearedGpu: false }
      }
      if (defer) {
        const clearedGpu = from.recordedRev !== -1
        return {
          state: { ...from, dirty: false, deferred: true, recordedRev: -1 },
          recordCalls: 0,
          clearedGpu,
        }
      }
      return {
        state: { ...from, dirty: false, deferred: false, recordedRev: from.contentRev },
        recordCalls: 1,
        clearedGpu: false,
      }
    }
  }
}

function replayDeferralOnScene(trace: readonly DeferralEvent[]): DeferralStepResult {
  const synth = createSyntheticCanvas()
  const restore = installSyntheticOffscreen(synth.ctx)
  try {
    const [clipMode, setClipMode] = createSignal<ClipVisibility>("visible")
    const [composed, setComposed] = createSignal(false)
    const [rev, setRev] = createSignal<0 | 1>(0)

    let pending: ((now: number) => void) | undefined
    let now = 0
    let frameRecordCalls = 0
    let recordedRev: -1 | 0 | 1 = -1
    let lastDrawnCount = 0
    let disposed = false

    const tree = new FineTree(() => {}, () => {})
    const textEngine = createTestWasmWebText(() => synth.ctx)
    const sharedTexture = { id: 1, references: 0 }
    const lineTextures: LineTextures = {
      ...recordText(() => {
        throw new Error("Expected glyph atlas path")
      }),
      emitParagraph: () => {
        throw new Error("Expected glyph atlas path")
      },
      emitTextLine(target, lineText) {
        frameRecordCalls++
        recordedRev = lineText.includes("REV1") ? 1 : 0
        target.beginLine()
        target.push(0, 0, 10, 12, 0, 0, 1, 1, 0xff000000, false, sharedTexture)
        target.commitLine()
      },
      flush() {},
      prune() {},
      dispose() {},
    }

    const presenter: ScenePresenter = {
      partialRedraw: true,
      damageStage: "paint",
      maxDamageRects: 8,
      render(frame) {
        let count = 0
        for (const b of frame.batches) {
          if (b.texture === 1) count += b.count
        }
        lastDrawnCount = count
        if (count === 0) recordedRev = -1
        return {
          orderWrites: 0,
          instanceWrites: count,
          rectWrites: 0,
          anchorWrites: 0,
          textureUploads: 0,
          drawCalls: frame.batches.length,
        }
      },
      dispose() {},
    }

    const scene = createScene({
      viewTree: tree,
      viewport: () => ({ width: 200, height: 100, scale: 1 }),
      requestFrame: cb => {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      presenter,
      text: textEngine,
      lineTextures,
      imageTextures: stubImages,
      connectInput: makeStubInput(),
      onError: error => { throw error },
    })

    const targetView = (): Child => (
      <ScrollView
        width={200}
        height={clipMode() === "empty" ? 0 : 100}
        offset={clipMode() === "visible" ? 300 : 0}
        opacity={composed() ? 0.5 : 1}
      >
        <Col width={200} padding={{ top: 300, left: 0, right: 0, bottom: 0 }}>
          <Text text={rev() === 0 ? "REV0" : "REV1"} font="13px sans-serif" lineHeight={16} />
        </Col>
      </ScrollView>
    )

    tree.mount(targetView)
    let modelState: DeferralState = {
      clip: "visible",
      composition: false,
      contentRev: 0,
      recordedRev: -1,
      dirty: true,
      deferred: false,
      disposed: false,
    }
    let lastResult: DeferralStepResult = { state: modelState, recordCalls: 0, clearedGpu: false }

    for (const event of trace) {
      frameRecordCalls = 0
      const prevDrawn = lastDrawnCount
      modelState = stepDeferralModel(modelState, event).state

      if (!disposed) {
        switch (event) {
          case "editText":
            setRev(rev() === 0 ? 1 : 0)
            break
          case "scrollVisible":
            setClipMode("visible")
            break
          case "scrollOffscreen":
            setClipMode("offscreen")
            break
          case "collapseClip":
            setClipMode("empty")
            break
          case "toggleComposition":
            setComposed(!composed())
            break
          case "dispose":
            scene.dispose()
            disposed = true
            recordedRev = -1
            lastDrawnCount = 0
            break
          case "flush":
            if (pending) {
              const cb = pending
              pending = undefined
              now += 16
              cb(now)
            }
            break
        }
      }

      const clearedGpu = prevDrawn > 0 && lastDrawnCount === 0
      lastResult = {
        state: {
          clip: modelState.clip,
          composition: modelState.composition,
          contentRev: modelState.contentRev,
          recordedRev: disposed ? -1 : recordedRev,
          dirty: modelState.dirty,
          deferred: modelState.deferred,
          disposed,
        },
        recordCalls: frameRecordCalls,
        clearedGpu,
      }
    }

    if (!disposed) scene.dispose()
    return lastResult
  } finally {
    restore()
  }
}

test("ClippedPaintDeferral exhaustive BFS verifies offscreen work-bound, visible equivalence, revival liveness, and disposal safety", () => {
  const initial: DeferralState = {
    clip: "visible",
    composition: false,
    contentRev: 0,
    recordedRev: -1,
    dirty: true,
    deferred: false,
    disposed: false,
  }

  const report = modelCheck<DeferralState, DeferralEvent, DeferralStepResult>({
    name: "ClippedPaintDeferral",
    initial,
    events: () => deferralEvents,
    step: stepDeferralModel,
    invariants: [
      {
        name: "deferred-never-holds-gpu-quads",
        check: s => !s.deferred || s.recordedRev === -1,
        fault: (_, ev, r) =>
          ev === "flush" && r.state.deferred
            ? { ...r, state: { ...r.state, recordedRev: r.state.contentRev } }
            : undefined,
      },
      {
        name: "disposed-holds-no-deferred-or-gpu-state",
        check: s => !s.disposed || (!s.dirty && !s.deferred && s.recordedRev === -1),
        fault: (_, ev, r) =>
          ev === "dispose" ? { ...r, state: { ...r.state, deferred: true } } : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "visible-or-composed-flushed-matches-content",
        check: (_, ev, r) =>
          ev !== "flush" ||
          r.state.disposed ||
          canDeferInModel(r.state.clip, r.state.composition) ||
          (!r.state.deferred && r.state.recordedRev === r.state.contentRev),
        fault: (_, ev, r) =>
          ev === "flush" && !r.state.disposed && !canDeferInModel(r.state.clip, r.state.composition)
            ? { ...r, state: { ...r.state, recordedRev: -1 } }
            : undefined,
      },
      {
        name: "composed-scope-never-defers-on-flush",
        check: (from, ev, r) =>
          ev !== "flush" || from.disposed || !from.composition || !r.state.deferred,
        fault: (from, ev, r) =>
          ev === "flush" && !from.disposed && from.composition && from.clip === "offscreen"
            ? { ...r, state: { ...r.state, deferred: true, recordedRev: -1 } }
            : undefined,
      },
      {
        name: "offscreen-work-bound-zero-records",
        check: (from, ev, r) =>
          ev !== "flush" || from.disposed || !canDeferInModel(from.clip, from.composition) || r.recordCalls === 0,
        fault: (from, ev, r) =>
          ev === "flush" && !from.disposed && canDeferInModel(from.clip, from.composition) && from.dirty
            ? { ...r, recordCalls: 1 }
            : undefined,
      },
      {
        name: "revival-re-records-when-entering-clip",
        check: (from, ev, r) =>
          ev !== "flush" || from.disposed || !from.deferred || canDeferInModel(from.clip, from.composition) ||
          (r.recordCalls === 1 && !r.state.deferred && r.state.recordedRev === from.contentRev),
        fault: (from, ev, r) =>
          ev === "flush" && !from.disposed && from.deferred && !canDeferInModel(from.clip, from.composition)
            ? { ...r, recordCalls: 0, state: { ...r.state, deferred: true, recordedRev: -1 } }
            : undefined,
      },
      {
        name: "disposed-is-strictly-absorbing",
        check: (from, _, r) => !from.disposed || (r.state.disposed && r.recordCalls === 0),
        fault: (from, ev, r) =>
          from.disposed && ev === "flush" ? { ...r, recordCalls: 1 } : undefined,
      },
    ],
    liveness: [
      {
        name: "deferred-or-dirty-visible-revives-on-flush",
        when: s => !s.disposed && !canDeferInModel(s.clip, s.composition) && (s.dirty || s.deferred),
        goal: s => s.disposed || canDeferInModel(s.clip, s.composition) || (!s.dirty && !s.deferred && s.recordedRev === s.contentRev),
        fair: (_, ev) => ev === "flush",
        fault: (from, ev, r) =>
          ev === "flush" && !from.disposed && !canDeferInModel(from.clip, from.composition) && (from.dirty || from.deferred)
            ? { ...r, state: from, recordCalls: 0 }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
  expect(report.transitions).toBeGreaterThan(100)

  // Live trace replay against production Scene + FineTree + ScrollView + PaintTree across representative BFS paths.
  const replayTraces: readonly (readonly DeferralEvent[])[] = [
    ["scrollOffscreen", "flush", "editText", "flush", "scrollVisible", "flush"],
    ["flush", "scrollOffscreen", "editText", "flush", "toggleComposition", "flush", "toggleComposition", "editText", "flush"],
    ["collapseClip", "flush", "editText", "flush", "scrollVisible", "flush"],
    ["scrollOffscreen", "flush", "dispose", "scrollVisible", "flush"],
    ["flush", "editText", "scrollOffscreen", "flush", "scrollVisible", "flush", "dispose", "flush"],
    ["scrollOffscreen", "flush", "toggleComposition", "flush", "scrollOffscreen", "editText", "flush"],
  ]
  for (const trace of replayTraces) {
    let model = { state: initial, recordCalls: 0, clearedGpu: false }
    for (const ev of trace) model = stepDeferralModel(model.state, ev)
    const live = replayDeferralOnScene(trace)
    expect(live.state.recordedRev).toBe(model.state.recordedRev)
    expect(live.recordCalls).toBe(model.recordCalls)
    expect(live.state.disposed).toBe(model.state.disposed)
  }
})

// ---------------------------------------------------------------------------
// Work-Bound & Differential Tests: 40-Paragraph Reflow + UniformVertical Proof
// ---------------------------------------------------------------------------

const VOCAB = [
  "window", "button", "layout", "render", "scroll", "update", "shadow", "cursor",
  "memory", "thread", "signal", "bitmap", "stroke", "column", "editor", "kernel",
  "packet", "vector", "syntax", "buffer", "format", "cipher", "socket", "module",
  "branch", "commit", "server", "client", "screen", "pointer", "display", "palette",
] as const

function generateBenchmarkParagraphs(count = 40, wordsPerParagraph = 70): readonly string[] {
  const out: string[] = []
  for (let p = 1; p <= count; p++) {
    let seed = p >>> 0
    const words: string[] = []
    for (let w = 0; w < wordsPerParagraph; w++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      words.push(VOCAB[(seed >>> 16) % 32]!)
    }
    out.push(words.join(" "))
  }
  return out
}

test("UniformVertical proof bounds measureText to O(|uniqueWords|) across 120 distinct reflow widths and matches per-line reference", () => {
  const synth = createSyntheticCanvas({ charWidth: 7, ascent: 10, descent: 3 })
  const restore = installSyntheticOffscreen(synth.ctx)
  try {
    const paragraphs = generateBenchmarkParagraphs(40, 70)
    const engine = createTestWasmWebText(() => synth.ctx)
    const caches = paragraphs.map(text => engine.prepareText(undefined, { text, font: "13px sans-serif" }, 0))

    // Initial wrap establishes segmentFit proof across all 32 unique words + "Hg".
    for (const c of caches) c.wrap(576, 16)
    const warmupMeasureCalls = synth.calls
    expect(warmupMeasureCalls).toBeLessThan(120)

    synth.resetCalls()
    let width = 450
    for (let step = 0; step < 120; step++) {
      width = 450 + ((step * 7) % 301)
      for (const c of caches) {
        c.wrap(width, 16)
        const wrapped = c.wrapped!
        expect(wrapped.lines.length).toBeGreaterThan(0)
        let expectedY = 0
        for (const line of wrapped.lines) {
          expect("baseline" in line).toBe(true)
          if ("baseline" in line) {
            expect(line.y).toBe(expectedY)
            expect(line.height).toBe(16)
            expect(line.baseline).toBe(11.5)
          }
          expectedY += 16
        }
        expect(wrapped.height).toBe(expectedY)
      }
    }
    expect(synth.calls).toBe(0)
  } finally {
    restore()
  }
})

test("UniformVertical soundness rejects tall ASCII glyphs and non-ASCII text, falling back to exact per-line measurement", () => {
  const synth = createSyntheticCanvas({
    charWidth: 7,
    ascent: 10,
    descent: 3,
    tallChar: "Q",
    tallAscent: 24,
    tallDescent: 6,
  })
  const restore = installSyntheticOffscreen(synth.ctx)
  try {
    const engine = createTestWasmWebText(() => synth.ctx)
    const tallPara = engine.prepareText(undefined, {
      text: "alpha beta gamma delta epsilon Qtall zeta eta theta iota",
      font: "13px sans-serif",
    }, 0)
    tallPara.wrap(120, 16)
    const lines = tallPara.wrapped!.lines
    expect(lines.length).toBeGreaterThan(1)
    let sawTall = false
    let sawNormal = false
    for (const line of lines) {
      if ("baseline" in line) {
        if (line.text.includes("Q")) {
          sawTall = true
          expect(line.height).toBe(30)
          expect(line.baseline).toBe(24)
        } else {
          sawNormal = true
          expect(line.height).toBe(16)
          expect(line.baseline).toBe(11.5)
        }
      }
    }
    expect(sawTall).toBe(true)
    expect(sawNormal).toBe(true)

    const nonAscii = engine.prepareText(undefined, {
      text: "café naïve résumé über 日本語",
      font: "13px sans-serif",
    }, 0)
    synth.resetCalls()
    nonAscii.wrap(80, 16)
    expect(synth.calls).toBeGreaterThan(0)
  } finally {
    restore()
  }
})

test("UniformVertical ink omission does not alter glyph placement", () => {
  const synth = createSyntheticCanvas({ charWidth: 7, ascent: 10, descent: 3 })
  const source = new ClusterRenderer({
    layout: new ClusterLayout((_, text) => synth.ctx.measureText(text)), maxTextureDimension2D: 512,
    upload: () => ({ id: 1, uv: [0, 0, 1, 1], release() {} }),
  })
  const draw = (ink?: { left: number; right: number }) => {
    const target = new PackedGlyphBuffer()
    const text = "window button"
    source.emitTextLine(target, text, "13px sans-serif", "#000000", 0, 0, 16, 2, 0,
      { text, y: 0, height: 16, baseline: 11.5, ink })
    const result = target.words.slice(0, target.count * 12)
    target.releaseAll()
    return result
  }
  const explicit = draw({ left: 0, right: 91 })
  expect(explicit.length).toBeGreaterThan(0)
  expect(draw()).toEqual(explicit)
  source.dispose()
})

test("40-paragraph ScrollView reflow bounds glyph shaping to visible viewport and revives identically via ScrollController", () => {
  const synth = createSyntheticCanvas({ charWidth: 7, ascent: 10, descent: 3 })
  const restore = installSyntheticOffscreen(synth.ctx)
  try {
    const paragraphs = generateBenchmarkParagraphs(40, 70)
    const [colWidth, setColWidth] = createSignal(600)
    const controller = createScrollController()

    let pending: ((now: number) => void) | undefined
    let now = 0
    let glyphLineCalls = 0
    const recordedLines = new Set<string>()
    const sharedTexture = { id: 1, references: 0 }

    const tree = new FineTree(() => {}, () => {})
    const textEngine = createTestWasmWebText(() => synth.ctx)
    const lineTextures: LineTextures = {
      ...recordText(() => { throw new Error("Expected glyph path") }),
      emitParagraph: () => { throw new Error("Expected glyph path") },
      emitTextLine(target, lineText) {
        glyphLineCalls++
        recordedLines.add(lineText)
        target.beginLine()
        target.push(0, 0, 7, 12, 0, 0, 1, 1, 0xff000000, false, sharedTexture)
        target.commitLine()
      },
      flush() {},
      prune() {},
      dispose() {},
    }

    let lastGlyphBatchCount = 0
    const presenter: ScenePresenter = {
      partialRedraw: true,
      damageStage: "paint",
      maxDamageRects: 8,
      render(frame) {
        let count = 0
        for (const b of frame.batches) if (b.texture === 1) count += b.count
        lastGlyphBatchCount = count
        return {
          orderWrites: 0, instanceWrites: count, rectWrites: 0, anchorWrites: 0,
          textureUploads: 0, drawCalls: frame.batches.length,
        }
      },
      dispose() {},
    }

    const scene = createScene({
      viewTree: tree,
      viewport: () => ({ width: 800, height: 600, scale: 2 }),
      requestFrame: cb => { pending = cb; return () => { if (pending === cb) pending = undefined } },
      presenter,
      text: textEngine,
      lineTextures,
      imageTextures: stubImages,
      connectInput: makeStubInput(),
      onError: error => { throw error },
    })

    const flush = () => {
      if (pending) {
        const cb = pending
        pending = undefined
        now += 16
        cb(now)
      }
    }

    tree.mount(() => (
      <ScrollView grow={1} width="100%" align="start" controller={controller}>
        <Col width={colWidth()} padding={12} gap={8} align="stretch">
          {paragraphs.map(p => (
            <Text text={p} font="13px sans-serif" lineHeight={16} />
          ))}
        </Col>
      </ScrollView>
    ))

    // Frame 1 at width=600, offset=0: only top ~6 paragraphs (<= 80 lines) should shape, not all 40 (~280 lines).
    flush()
    expect(glyphLineCalls).toBeGreaterThan(20)
    expect(glyphLineCalls).toBeLessThan(80)
    expect(lastGlyphBatchCount).toBe(glyphLineCalls)

    // Reflow across 20 distinct widths at offset=0: every single frame must stay bounded by visible viewport lines.
    synth.resetCalls()
    for (let i = 1; i <= 20; i++) {
      glyphLineCalls = 0
      setColWidth(450 + i * 15)
      flush()
      expect(glyphLineCalls).toBeLessThan(90)
      expect(lastGlyphBatchCount).toBeLessThan(90)
    }
    expect(synth.calls).toBe(0)

    // Scroll down to y=2000 via ScrollController: deferred middle paragraphs must immediately revive and record!
    glyphLineCalls = 0
    recordedLines.clear()
    controller.scrollToOffset({ y: 2000 })
    flush()
    expect(glyphLineCalls).toBeGreaterThan(20)
    expect(recordedLines.size).toBeGreaterThan(10)

    // Scroll to the bottom (y=4000): deferred bottom paragraphs must revive!
    glyphLineCalls = 0
    recordedLines.clear()
    controller.scrollToOffset({ y: 4000 })
    flush()
    expect(glyphLineCalls).toBeGreaterThan(10)

    scene.dispose()
  } finally {
    restore()
  }
})
