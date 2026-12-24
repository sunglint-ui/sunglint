import { recordText } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { createTestWasmWebText } from "../wasm-text-helper"
import {
  createScene,
  FineTree,
  type ImageTextures,
  type LineTextures,
  type ScenePresenter,
} from "../../src/host"
import { Col, Index, Rect, ScrollView, Show, Text, createScrollController, createSignal, rawColor, type Bounds } from "../../src/index"
import { modelCheck } from "./model-checker"

// ---------------------------------------------------------------------------
// Synthetic OffscreenCanvas + Font Measurement Harness (isolated per file)
// ---------------------------------------------------------------------------

function createSyntheticCanvas(charWidth = 7, ascent = 10, descent = 3) {
  let measureCalls = 0
  const measureText = (text: string) => {
    measureCalls++
    return {
      width: text.length * charWidth,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: text.length * charWidth,
      actualBoundingBoxAscent: ascent,
      actualBoundingBoxDescent: descent,
      fontBoundingBoxAscent: ascent,
      fontBoundingBoxDescent: descent,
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
    pointer: { reconcile() {}, dispose() {} },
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

function makeLineTextures(onAcquire?: (line: string) => void): LineTextures {
  const sharedTexture = { id: 1, references: 0 }
  return {
    ...recordText(() => { throw new Error("Expected glyph atlas path") }),
    emitParagraph: () => { throw new Error("Expected glyph atlas path") },
    emitTextLine(target, lineText, _font, _color, x, y, lineHeight) {
      onAcquire?.(lineText)
      target.beginLine()
      target.push(x, y, Math.max(1, lineText.length * 7), lineHeight, 0, 0, 1, 1, 0xff000000, false, sharedTexture)
      target.commitLine()
    },
    flush() {},
    prune() {},
    dispose() {},
  }
}

const okRenderResult = {
  orderWrites: 0,
  instanceWrites: 0,
  rectWrites: 0,
  anchorWrites: 0,
  clipWrites: 0,
  glyphUploads: 0,
  textureUploads: 0,
  drawCalls: 0,
  batches: 0,
  submitTimeMs: 0,
}

// ---------------------------------------------------------------------------
// Formal Model #18: LayoutPartialDamage (Exhaustive BFS + Ablation + Replay)
// ---------------------------------------------------------------------------

type Slot = "a" | "b" | "offscreen"
type SlotPixel = -1 | 0 | 1 // -1 = background/empty, 0/1 = chunk revision painted at slot
type DamageKind = "none" | "scoped" | "full"

interface DamageModelState {
  readonly surfaceTrusted: boolean
  readonly chunkBox: Slot
  readonly chunkRev: 0 | 1
  readonly surfaceA: SlotPixel
  readonly surfaceB: SlotPixel
  readonly groupStable: boolean
  readonly dirty: boolean
  readonly damagedA: boolean
  readonly damagedB: boolean
  readonly forceFull: boolean
  readonly disposed: boolean
}

type DamageEvent =
  | "moveToA"
  | "moveToB"
  | "moveOffscreen"
  | "mutateContent"
  | "widthOnlyUnchangedText"
  | "breakTopology"
  | "commitSuccess"
  | "commitFail"
  | "dispose"

interface DamageStepResult {
  readonly state: DamageModelState
  readonly emittedDamage: DamageKind
  readonly committed: boolean
}

const damageEvents: readonly DamageEvent[] = [
  "moveToA",
  "moveToB",
  "moveOffscreen",
  "mutateContent",
  "widthOnlyUnchangedText",
  "breakTopology",
  "commitSuccess",
  "commitFail",
  "dispose",
]

function expectedSlotPixel(slot: "a" | "b", chunkBox: Slot, chunkRev: 0 | 1): SlotPixel {
  return chunkBox === slot ? chunkRev : -1
}

function stepDamageModel(from: DamageModelState, event: DamageEvent): DamageStepResult {
  if (from.disposed) {
    return { state: from, emittedDamage: "none", committed: false }
  }
  switch (event) {
    case "moveToA":
    case "moveToB":
    case "moveOffscreen": {
      const nextBox: Slot = event === "moveToA" ? "a" : event === "moveToB" ? "b" : "offscreen"
      if (nextBox === from.chunkBox) {
        return { state: from, emittedDamage: "none", committed: false }
      }
      const markA = from.damagedA || from.chunkBox === "a" || nextBox === "a"
      const markB = from.damagedB || from.chunkBox === "b" || nextBox === "b"
      return {
        state: {
          ...from,
          chunkBox: nextBox,
          dirty: true,
          damagedA: markA,
          damagedB: markB,
        },
        emittedDamage: "none",
        committed: false,
      }
    }
    case "mutateContent": {
      const nextRev: 0 | 1 = from.chunkRev === 0 ? 1 : 0
      return {
        state: {
          ...from,
          chunkRev: nextRev,
          dirty: true,
          damagedA: from.damagedA || from.chunkBox === "a",
          damagedB: from.damagedB || from.chunkBox === "b",
        },
        emittedDamage: "none",
        committed: false,
      }
    }
    case "widthOnlyUnchangedText": {
      // Uniform-vertical text width change whose wrapped line ranges did not change:
      // zero visual mutation, zero damage.
      return { state: from, emittedDamage: "none", committed: false }
    }
    case "breakTopology": {
      return {
        state: {
          ...from,
          groupStable: false,
          dirty: true,
          forceFull: true,
        },
        emittedDamage: "none",
        committed: false,
      }
    }
    case "commitSuccess": {
      if (!from.dirty && from.surfaceTrusted && from.groupStable && !from.forceFull) {
        return { state: from, emittedDamage: "none", committed: false }
      }
      const full = !from.surfaceTrusted || !from.groupStable || from.forceFull
      const emittedDamage: DamageKind = full
        ? "full"
        : (from.damagedA || from.damagedB ? "scoped" : "none")
      const truthA = expectedSlotPixel("a", from.chunkBox, from.chunkRev)
      const truthB = expectedSlotPixel("b", from.chunkBox, from.chunkRev)
      const nextSurfaceA = full || from.damagedA ? truthA : from.surfaceA
      const nextSurfaceB = full || from.damagedB ? truthB : from.surfaceB
      return {
        state: {
          ...from,
          surfaceTrusted: true,
          surfaceA: nextSurfaceA,
          surfaceB: nextSurfaceB,
          groupStable: true,
          dirty: false,
          damagedA: false,
          damagedB: false,
          forceFull: false,
        },
        emittedDamage,
        committed: emittedDamage !== "none",
      }
    }
    case "commitFail": {
      // Presenter rejected submission: surface trust is lost, next frame must full-redraw.
      return {
        state: {
          ...from,
          surfaceTrusted: false,
          dirty: true,
          forceFull: true,
        },
        emittedDamage: "none",
        committed: false,
      }
    }
    case "dispose": {
      return {
        state: {
          ...from,
          surfaceTrusted: false,
          dirty: false,
          damagedA: false,
          damagedB: false,
          forceFull: false,
          disposed: true,
        },
        emittedDamage: "none",
        committed: false,
      }
    }
  }
}

test("LayoutPartialDamage exhaustive BFS verifies scoped partial damage soundness, conservative fallback, failed-submit reset, and liveness", () => {
  const initial: DamageModelState = {
    surfaceTrusted: false,
    chunkBox: "a",
    chunkRev: 0,
    surfaceA: -1,
    surfaceB: -1,
    groupStable: true,
    dirty: true,
    damagedA: false,
    damagedB: false,
    forceFull: true,
    disposed: false,
  }

  const report = modelCheck<DamageModelState, DamageEvent, DamageStepResult>({
    name: "LayoutPartialDamage",
    initial,
    events: () => damageEvents,
    step: stepDamageModel,
    invariants: [
      {
        name: "trusted-clean-surface-matches-ground-truth",
        check: s =>
          s.disposed ||
          !s.surfaceTrusted ||
          s.dirty ||
          (s.surfaceA === expectedSlotPixel("a", s.chunkBox, s.chunkRev) &&
            s.surfaceB === expectedSlotPixel("b", s.chunkBox, s.chunkRev)),
        fault: (from, ev, r) =>
          // Ablation: drop old-bounds marking when moving away from "a" -> stale pixels at A after commit
          ev === "moveToB" && from.chunkBox === "a"
            ? { ...r, state: { ...r.state, damagedA: false } }
            : undefined,
      },
      {
        name: "disposed-holds-no-pending-damage",
        check: s => !s.disposed || (!s.dirty && !s.damagedA && !s.damagedB && !s.forceFull),
        fault: (_, ev, r) =>
          ev === "dispose" ? { ...r, state: { ...r.state, dirty: true } } : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "untrusted-or-unstable-commit-forces-full-damage",
        check: (from, ev, r) =>
          ev !== "commitSuccess" ||
          from.disposed ||
          (from.surfaceTrusted && from.groupStable && !from.forceFull) ||
          r.emittedDamage === "full",
        fault: (from, ev, r) =>
          ev === "commitSuccess" && !from.disposed && !from.groupStable
            ? { ...r, emittedDamage: "scoped" }
            : undefined,
      },
      {
        name: "trusted-stable-chunk-move-uses-scoped-damage",
        check: (from, ev, r) =>
          ev !== "commitSuccess" ||
          from.disposed ||
          !from.surfaceTrusted ||
          !from.groupStable ||
          from.forceFull ||
          !(from.damagedA || from.damagedB) ||
          r.emittedDamage === "scoped",
        fault: (from, ev, r) =>
          ev === "commitSuccess" && !from.disposed && from.surfaceTrusted && from.groupStable && !from.forceFull &&
          (from.damagedA || from.damagedB)
            ? { ...r, emittedDamage: "full" }
            : undefined,
      },
      {
        name: "width-only-unchanged-text-creates-zero-damage",
        check: (from, ev, r) =>
          ev !== "widthOnlyUnchangedText" ||
          from.disposed ||
          (r.state.dirty === from.dirty && r.state.damagedA === from.damagedA && r.state.damagedB === from.damagedB),
        fault: (from, ev, r) =>
          ev === "widthOnlyUnchangedText" && !from.disposed
            ? { ...r, state: { ...r.state, dirty: true, damagedA: true } }
            : undefined,
      },
      {
        name: "failed-commit-drops-surface-trust",
        check: (from, ev, r) =>
          ev !== "commitFail" || from.disposed || (!r.state.surfaceTrusted && r.state.forceFull),
        fault: (from, ev, r) =>
          ev === "commitFail" && !from.disposed
            ? { ...r, state: { ...r.state, surfaceTrusted: true, forceFull: false } }
            : undefined,
      },
      {
        name: "commit-never-leaves-stale-or-missing-pixels",
        check: (from, ev, r) =>
          ev !== "commitSuccess" ||
          from.disposed ||
          (r.state.surfaceA === expectedSlotPixel("a", r.state.chunkBox, r.state.chunkRev) &&
            r.state.surfaceB === expectedSlotPixel("b", r.state.chunkBox, r.state.chunkRev)),
        fault: (from, ev, r) =>
          // Ablation: drop new-bounds marking on moveToB -> missing pixels at B after commit
          ev === "commitSuccess" && !from.disposed && from.surfaceTrusted && from.groupStable &&
          !from.forceFull && from.chunkBox === "b" && from.damagedB
            ? { ...r, state: { ...r.state, surfaceB: -1 } }
            : undefined,
      },
      {
        name: "disposed-is-strictly-absorbing",
        check: (from, _, r) => !from.disposed || (r.state.disposed && !r.committed && r.emittedDamage === "none"),
        fault: (from, ev, r) =>
          from.disposed && ev === "commitSuccess" ? { ...r, committed: true } : undefined,
      },
    ],
    liveness: [
      {
        name: "dirty-or-untrusted-reaches-clean-trusted-surface",
        when: s => !s.disposed && (s.dirty || !s.surfaceTrusted || !s.groupStable),
        goal: s =>
          s.disposed ||
          (s.surfaceTrusted &&
            s.groupStable &&
            !s.dirty &&
            s.surfaceA === expectedSlotPixel("a", s.chunkBox, s.chunkRev) &&
            s.surfaceB === expectedSlotPixel("b", s.chunkBox, s.chunkRev)),
        fair: (_, ev) => ev === "commitSuccess",
        fault: (from, ev, r) =>
          ev === "commitSuccess" && !from.disposed
            ? { ...r, state: { ...r.state, dirty: true, surfaceTrusted: false } }
            : undefined,
      },
    ],
    maxStates: 2048,
  })

  expect(report.states).toBeGreaterThan(20)
  expect(report.transitions).toBeGreaterThan(100)
})

// ---------------------------------------------------------------------------
// Live Scene Differential Soundness & Work-Bound Tests
// ---------------------------------------------------------------------------

function rectContains(outer: Bounds, inner: Bounds, eps = 0.01): boolean {
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.width <= outer.x + outer.width + eps &&
    inner.y + inner.height <= outer.y + outer.height + eps
  )
}

function rectsCover(rects: readonly Bounds[], target: Bounds): boolean {
  if (target.width <= 0 || target.height <= 0) return true
  if (rects.some(r => rectContains(r, target))) return true
  // Also verify union coverage by checking the bounding envelope of intersecting rects
  // via exact 1D-sweep over y-intervals.
  const ys = new Set<number>([target.y, target.y + target.height])
  for (const r of rects) {
    if (r.y > target.y && r.y < target.y + target.height) ys.add(r.y)
    if (r.y + r.height > target.y && r.y + r.height < target.y + target.height) ys.add(r.y + r.height)
  }
  const sortedY = [...ys].sort((a, b) => a - b)
  const eps = 0.01
  for (let i = 0; i < sortedY.length - 1; i++) {
    const yMid = (sortedY[i]! + sortedY[i + 1]!) / 2
    const spans: [number, number][] = []
    for (const r of rects) {
      if (r.y <= yMid + eps && r.y + r.height >= yMid - eps) {
        const x0 = Math.max(target.x, r.x)
        const x1 = Math.min(target.x + target.width, r.x + r.width)
        if (x1 > x0) spans.push([x0, x1])
      }
    }
    spans.sort((a, b) => a[0] - b[0])
    let covered = target.x
    for (const [x0, x1] of spans) {
      if (x0 > covered + eps) return false
      if (x1 > covered) covered = x1
    }
    if (covered < target.x + target.width - eps) return false
  }
  return true
}

function assertCovered(rects: readonly Bounds[], target: Bounds, label: string): void {
  if (!rectsCover(rects, target)) {
    throw new Error(`${label}: target ${JSON.stringify(target)} not covered by ${JSON.stringify(rects)}`)
  }
}
function intersectRect(a: Bounds, b: Bounds): Bounds {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
}

test("LayoutPartialDamage live Scene: scoped layout changes emit sound partial damage and fall back on structural/clip/failed-submit changes", () => {
  const synth = createSyntheticCanvas(7, 10, 3)
  const restore = installSyntheticOffscreen(synth.ctx)
  try {
    const [topHeight, setTopHeight] = createSignal(40)
    const [boxWidth, setBoxWidth] = createSignal(120)
    const [textWidth, setTextWidth] = createSignal(220)
    const [showExtra, setShowExtra] = createSignal(false)
    const [boxFill, setBoxFill] = createSignal<`#${string}`>("#112233")
    const scroll = createScrollController()

    const viewport = { width: 800, height: 600 }
    let rejectNext = false
    let lastDirtyRect: Bounds | undefined
    let lastDirtyRects: readonly Bounds[] | undefined
    let presents = 0

    const presenter: ScenePresenter = {
      partialRedraw: true,
      damageStage: "paint",
      maxDamageRects: 8,
      render(frame) {
        presents++
        if (rejectNext) {
          rejectNext = false
          return undefined
        }
        lastDirtyRect = frame.dirtyRect
        lastDirtyRects = frame.dirtyRects
        return okRenderResult
      },
      dispose() {},
    }

    let pending: ((now: number) => void) | undefined
    let now = 0
    const scene = createScene({
      presenter,
      text: createTestWasmWebText(() => synth.ctx),
      lineTextures: makeLineTextures(),
      imageTextures: stubImages,
      viewport: () => ({ ...viewport, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput: makeStubInput(),
      onError(err) { throw err },
    })

    scene.update(() => (
      <ScrollView grow={1} width="100%" align="start" controller={scroll} style={{ fill: rawColor("#ffffff") }}>
        <Col width={400} padding={10} gap={10} align="start">
          <Rect width={100} height={topHeight()} style={{ fill: rawColor("#eeeeee") }} />
          <Rect width={boxWidth()} height={30} style={{ fill: rawColor(boxFill()) }} />
          <Col width={textWidth()} align="stretch">
            <Text
              text="alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu"
              font="13px sans-serif"
              lineHeight={16}
              color={rawColor("#000000")}
            />
          </Col>
          <Show when={showExtra()}>
            <Rect width={80} height={20} style={{ fill: rawColor("#ff0000") }} />
          </Show>
          <Rect width={10} height={600} style={{ fill: rawColor("#ffffff") }} />
        </Col>
      </ScrollView>
    ))

    const flush = () => {
      if (!pending) return
      const cb = pending
      pending = undefined
      now += 16
      cb(now)
    }

    // Frame 0: initial mount -> full redraw
    flush()
    expect(presents).toBe(1)
    expect(lastDirtyRect).toBeUndefined()
    expect(lastDirtyRects).toBeUndefined()

    // Frame 1: pure chunk resize (boxWidth 120 -> 180) inside stable groups -> scoped partial damage!
    setBoxWidth(180)
    flush()
    expect(lastDirtyRect).toBeDefined()
    expect(lastDirtyRect!.width * lastDirtyRect!.height).toBeLessThan(viewport.width * viewport.height * 0.65)
    // Must cover both old [10..130] and new [10..190] at y=[60..90]
    assertCovered(lastDirtyRects ?? [lastDirtyRect!], { x: 10, y: 60, width: 180, height: 30 }, "frame1-box-resize")

    // Frame 2: pure layout shift (topHeight 40 -> 60) -> moves box & text down, scoped partial damage!
    setTopHeight(60)
    flush()
    expect(lastDirtyRect).toBeDefined()
    // Old box y=60..90, new box y=80..110; both must be covered
    assertCovered(lastDirtyRects ?? [lastDirtyRect!], { x: 10, y: 60, width: 180, height: 50 }, "frame2-shift")

    // Frame 3: same-height Text width shrink that DOES change line breaks (220 -> 196):
    // Must cover BOTH old ink width [10..220] (30 trimmed chars * 7px = 210px > 196px!) and new height (32px).
    // text y = 10 (pad) + 60 (top) + 10 (gap) + 30 (box) + 10 (gap) = 120
    setTextWidth(196)
    flush()
    expect(lastDirtyRect).toBeDefined()
    assertCovered(lastDirtyRects ?? [lastDirtyRect!], { x: 10, y: 120, width: 210, height: 32 }, "frame3-text-shrink")

    // Frame 4: structural add (Show -> true) -> either falls back to full damage OR tightly covers the newly added node!
    const presentsBeforeShow = presents
    setShowExtra(true)
    flush()
    expect(presents).toBe(presentsBeforeShow + 1)
    if (lastDirtyRect !== undefined) {
      assertCovered(lastDirtyRects ?? [lastDirtyRect], { x: 10, y: 180, width: 80, height: 24 }, "frame4-show-add")
    }

    // Frame 5: pure prop paint update after full commit -> back to scoped partial damage!
    setBoxFill("#445566")
    flush()
    expect(lastDirtyRect).toBeDefined()

    // Frame 6: failed presenter submission -> next frame MUST conservatively fall back to full damage!
    rejectNext = true
    setBoxWidth(140)
    flush()
    setBoxWidth(150)
    flush()
    expect(lastDirtyRect).toBeUndefined()
    expect(lastDirtyRects).toBeUndefined()

    // Frame 7: scroll offset change + layout change -> either full damage OR sound coverage of the scrolled column!
    setBoxWidth(160)
    flush()
    expect(lastDirtyRect).toBeDefined()
    scroll.scrollToOffset({ y: 10 })
    // Force a layout+scroll frame simultaneously
    setBoxWidth(170)
    flush()
    if (lastDirtyRect !== undefined) {
      assertCovered(lastDirtyRects ?? [lastDirtyRect], { x: 10, y: 0, width: 170, height: 600 }, "frame7-scroll-layout")
    }

    scene.dispose()
  } finally {
    restore()
  }
})

test("LayoutPartialDamage differential coverage: every mutated or moved chunk's old and new clipped bounds are 100% covered across 40 reflow steps", () => {
  const synth = createSyntheticCanvas(7, 10, 3)
  const restore = installSyntheticOffscreen(synth.ctx)
  try {
    const VOCAB = [
      "window", "button", "layout", "render", "scroll", "update", "shadow", "cursor",
      "memory", "thread", "signal", "bitmap", "stroke", "column", "editor", "kernel",
    ] as const
    const paragraphs = Array.from({ length: 40 }, (_, i) => {
      let seed = (i + 1) >>> 0
      const words: string[] = []
      for (let w = 0; w < 50; w++) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
        words.push(VOCAB[(seed >>> 16) % VOCAB.length]!)
      }
      return words.join(" ")
    })

    const [colWidth, setColWidth] = createSignal(600)
    const viewport: Bounds = { x: 0, y: 0, width: 800, height: 600 }
    let partialFrames = 0
    let fullFrames = 0
    let lastDirty: readonly Bounds[] | undefined

    const tree = new FineTree(() => {}, () => {})
    const textEngine = createTestWasmWebText(() => synth.ctx)

    const presenter: ScenePresenter = {
      partialRedraw: true,
      damageStage: "paint",
      maxDamageRects: 8,
      render(frame) {
        if (frame.dirtyRect === undefined && frame.dirtyRects === undefined) {
          fullFrames++
          lastDirty = undefined
        } else {
          partialFrames++
          lastDirty = frame.dirtyRects ?? (frame.dirtyRect ? [frame.dirtyRect] : [])
        }
        return okRenderResult
      },
      dispose() {},
    }

    let pending: ((now: number) => void) | undefined
    let now = 0
    const scene = createScene({
      viewTree: tree,
      presenter,
      text: textEngine,
      lineTextures: makeLineTextures(),
      imageTextures: stubImages,
      viewport: () => ({ width: viewport.width, height: viewport.height, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput: makeStubInput(),
      onError(err) { throw err },
    })

    scene.update(() => (
      <ScrollView grow={1} width="100%" align="start" offset={0} style={{ fill: rawColor("#ffffff") }}>
        <Col width={colWidth()} padding={12} gap={8} align="stretch">
          <Index each={paragraphs}>
            {p => (
              <Text
                text={p()}
                font="13px sans-serif"
                lineHeight={16}
                color={rawColor("#000000")}
              />
            )}
          </Index>
        </Col>
      </ScrollView>
    ))

    const flush = () => {
      if (!pending) return
      const cb = pending
      pending = undefined
      now += 16
      cb(now)
    }

    // Collect every <Text> node's visible clipped ink bounds + wrapped line snapshot
    const collectTextNodes = () => {
      const nodes: { node: any; bounds: Bounds; sig: string }[] = []
      const walk = (node: any) => {
        if (node.spec.kind === "text") {
          const boxClipped = intersectRect(node.bounds, viewport)
          const visible = boxClipped.width > 0 && boxClipped.height > 0
          // Only read lines for visible nodes so we do not force-materialize offscreen paragraphs!
          if (visible) {
            const lines = (node.textCache?.wrapped?.lines ?? []) as readonly { text: string; y: number; height: number }[]
            let maxW = 0
            let maxH = 0
            for (const l of lines) {
              const w = l.text.length * 7
              if (w > maxW) maxW = w
              if (l.y + l.height > maxH) maxH = l.y + l.height
            }
            const inkBounds = intersectRect(
              { x: node.bounds.x, y: node.bounds.y, width: maxW, height: Math.min(node.bounds.height, maxH) },
              viewport,
            )
            const sig = lines.map(l => `${l.y}:${l.text}`).join("|")
            nodes.push({ node, bounds: inkBounds, sig })
          } else {
            nodes.push({ node, bounds: { x: 0, y: 0, width: 0, height: 0 }, sig: "offscreen" })
          }
        }
        for (const child of node.layoutChildren) walk(child)
      }
      walk(tree.root)
      return nodes
    }

    flush()
    let prevSnap = collectTextNodes()
    expect(prevSnap.length).toBe(40)

    for (let step = 1; step <= 40; step++) {
      const nextWidth = Math.round(600 + 150 * Math.sin(step / 6))
      if (nextWidth === colWidth()) continue
      setColWidth(nextWidth)
      flush()
      const currSnap = collectTextNodes()

      if (lastDirty !== undefined) {
        for (let i = 0; i < currSnap.length; i++) {
          const prev = prevSnap[i]!
          const curr = currSnap[i]!
          const changed =
            prev.sig !== curr.sig ||
            prev.bounds.x !== curr.bounds.x ||
            prev.bounds.y !== curr.bounds.y ||
            prev.bounds.height !== curr.bounds.height
          if (changed) {
            if (prev.bounds.width > 0 && prev.bounds.height > 0) {
              assertCovered(lastDirty, prev.bounds, `step=${step} p=${i} prev`)
            }
            if (curr.bounds.width > 0 && curr.bounds.height > 0) {
              assertCovered(lastDirty, curr.bounds, `step=${step} p=${i} curr`)
            }
          }
        }
      }
      prevSnap = currSnap
    }

    // Must actually achieve partial redraws on reflow (not always degenerate to full redraw)
    expect(partialFrames).toBeGreaterThan(0)
    expect(fullFrames).toBeGreaterThan(0)

    scene.dispose()
  } finally {
    restore()
  }
})

// ---------------------------------------------------------------------------
// Lazy Pretext Line-Range Materialization & Allocation Work-Bound Tests
// ---------------------------------------------------------------------------

test("PretextTextCache lazy uniform-vertical wrap: exact height with zero line materialization offscreen, exact lines on demand, and zero re-materialization on unchanged breaks", () => {
  const synth = createSyntheticCanvas(7, 10, 3)
  const restore = installSyntheticOffscreen(synth.ctx)
  try {
    const engine = createTestWasmWebText(() => synth.ctx)
    const sample =
      "window button layout render scroll update shadow cursor memory thread signal bitmap stroke column editor kernel packet vector syntax buffer format cipher socket module branch commit server client screen pointer display palette " +
      "window button layout render scroll update shadow cursor memory thread signal bitmap stroke column editor kernel packet vector syntax buffer"

    const lazyCache = engine.prepareText(undefined, { text: sample, font: "13px sans-serif" }, 1)
    const eagerCache = engine.prepareText(undefined, { text: sample, font: "13px sans-serif" }, 1)

    // Sweep 60 distinct widths WITHOUT reading .lines on lazyCache -> must stay unmaterialized
    // while matching eagerCache height bit-for-bit on every width.
    for (let w = 220; w <= 692; w += 8) {
      lazyCache.wrap(w, 16, Infinity)
      eagerCache.wrap(w, 16, Infinity)
      const eagerLines = eagerCache.wrapped!.lines
      expect(lazyCache.wrapped!.height).toBe(eagerCache.wrapped!.height)
      expect((lazyCache.wrapped as { materialized?: boolean }).materialized).toBe(false)
      expect(eagerLines.length).toBeGreaterThan(1)
    }

    // Now simulate scrolling into view: reading .lines lazily materializes exact lines
    const lazyLines = lazyCache.wrapped!.lines
    const eagerLines = eagerCache.wrapped!.lines
    expect((lazyCache.wrapped as { materialized?: boolean }).materialized).toBe(true)
    expect(lazyLines.length).toBe(eagerLines.length)
    for (let i = 0; i < eagerLines.length; i++) {
      expect(lazyLines[i]).toEqual(eagerLines[i])
    }

    // Small width tweak (+1px) that preserves all line breaks: wrap() must return false
    // and retain the exact same wrapped object without re-materializing.
    const materializedBefore = lazyCache.wrapped
    const changed = lazyCache.wrap(693, 16, Infinity)
    expect(changed).toBe(false)
    expect(lazyCache.wrapped).toBe(materializedBefore)

    // Large width change that DOES change line breaks: returns true and produces exact new lines
    const changedLarge = lazyCache.wrap(300, 16, Infinity)
    eagerCache.wrap(300, 16, Infinity)
    expect(changedLarge).toBe(true)
    expect((lazyCache.wrapped as { materialized?: boolean }).materialized).toBe(false)
    expect(lazyCache.wrapped!.height).toBe(eagerCache.wrapped!.height)
    expect(lazyCache.wrapped!.lines).toEqual(eagerCache.wrapped!.lines)
  } finally {
    restore()
  }
})

test("ClippedPaintDeferral + LazyUniformWrapped integration: offscreen paragraphs never materialize lines across reflow and match fresh mount on scroll-in", () => {
  const synth = createSyntheticCanvas(7, 10, 3)
  const restore = installSyntheticOffscreen(synth.ctx)
  try {
    const paragraphs = Array.from({ length: 30 }, (_, i) =>
      `paragraph${i} ` + "window button layout render scroll update shadow cursor memory thread signal bitmap stroke column editor kernel ".repeat(4),
    )

    const [colWidth, setColWidth] = createSignal(560)
    const scroll = createScrollController()
    const tree = new FineTree(() => {}, () => {})
    const acquiredLines: string[] = []
    let pending: ((now: number) => void) | undefined
    let now = 0

    const scene = createScene({
      viewTree: tree,
      presenter: { partialRedraw: true, damageStage: "paint", maxDamageRects: 8, render: () => okRenderResult, dispose() {} },
      text: createTestWasmWebText(() => synth.ctx),
      lineTextures: makeLineTextures(line => acquiredLines.push(line)),
      imageTextures: stubImages,
      viewport: () => ({ width: 800, height: 300, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput: makeStubInput(),
      onError(err) { throw err },
    })

    scene.update(() => (
      <ScrollView grow={1} width="100%" align="start" controller={scroll} style={{ fill: rawColor("#ffffff") }}>
        <Col width={colWidth()} padding={12} gap={8} align="stretch">
          <Index each={paragraphs}>
            {p => <Text text={p()} font="13px sans-serif" lineHeight={16} color={rawColor("#000000")} />}
          </Index>
        </Col>
      </ScrollView>
    ))

    const flush = () => {
      if (!pending) return
      const cb = pending
      pending = undefined
      now += 16
      cb(now)
    }

    flush()
    for (let i = 0; i < 20; i++) {
      setColWidth(460 + i * 10)
      flush()
    }

    // Collect text nodes: bottom paragraphs (y > 600) must NEVER have materialized .lines!
    const textNodes: any[] = []
    const walk = (n: any) => {
      if (n.spec.kind === "text") textNodes.push(n)
      for (const c of n.layoutChildren) walk(c)
    }
    walk(tree.root)
    expect(textNodes.length).toBe(30)

    const offscreenTail = textNodes.slice(15)
    for (const node of offscreenTail) {
      expect(node.bounds.y).toBeGreaterThan(350)
      expect((node.textCache?.wrapped as { materialized?: boolean } | undefined)?.materialized).not.toBe(true)
    }

    // Now scroll down to reveal the tail paragraph -> it must revive, materialize exact lines, and rasterize them
    const targetNode = textNodes[20]!
    acquiredLines.length = 0
    scroll.scrollToOffset({ y: targetNode.bounds.y - 20 })
    flush()
    expect((targetNode.textCache?.wrapped as { materialized?: boolean } | undefined)?.materialized).toBe(true)
    expect(acquiredLines.some(line => line.includes("paragraph20"))).toBe(true)

    scene.dispose()
  } finally {
    restore()
  }
})
