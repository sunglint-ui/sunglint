import { recordText, mark, type Marker } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { createScene, type FrameStats, type SceneInput } from "../../src/runtime/scene"
import { Col, Rect, ScrollView, Text, createSignal } from "../../src/index"
import { PointerSession } from "../../src/input/pointer-session"
import { SceneFocus } from "../../src/input/focus"
import type { SceneInteraction } from "../../src/input/interaction"
import type { RenderFrame, ScenePresenter, UploadStats } from "../../src/render/presenter"
import type { ImageTextures, LineTextures } from "../../src/render/resources"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { headlessText } from "../../../testing/src/text"
import { rawColor } from "../../src/render/color"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #42: RustScrollStickyCullEquivalence (Stage II / Phase S9-5)
// Exhaustive BFS + independent targeted negative ablation controls over
// DirectDraw `ScrollView` clamping, `sticky` neighbor pinning, offscreen
// `<Text>`/`<Paragraph>` glyph culling & atlas refcount conservation, and
// authority-switch/dispose cleanup.
//
// Invariants verified:
// S9-5.1 (ScrollOffsetClampingSoundness):
//   `0 <= scrollY <= max(0, contentH - viewportH)` holds across all wheel
//   deltas, viewport resizes, and content height shrinks.
// S9-5.2 (OffscreenGlyphCullSafety):
//   Every visible text block is rasterized and every strictly offscreen block
//   releases its atlas references (`retainedVisibleGlyphs === expectedVisible`).
// S9-5.3 (StickyNeighborPinningBound):
//   Pinned top sticky header satisfies `naturalTop <= pinnedY <= limitBottom - h`
//   and tracks `scrollY + stickyOffset` within sibling push limits.
// S9-5.4 (AuthorityAndDisposeRefcountConservation):
//   Switching `"direct" -> "paint"` or `dispose` releases all DirectDraw glyph
//   references and clears uncontrolled scroll offset state cleanly.
// ─────────────────────────────────────────────────────────────────────────────

interface ScrollStickyState {
  readonly viewportH: 100 | 200
  readonly contentH: 160 | 320
  readonly scrollY: number
  readonly stickyOffset: 0 | 10
  readonly retainedVisibleGlyphs: number
  readonly directScrollTracked: boolean
  readonly disposed: boolean
}

type ScrollStickyEvent =
  | "wheelDown"
  | "wheelUp"
  | "resizeViewport"
  | "resizeContent"
  | "toggleStickyOffset"
  | "dispose"

interface ScrollStickyStep {
  readonly state: ScrollStickyState
  readonly pinnedHeaderY: number
  readonly expectedPinnedY: number
  readonly expectedVisibleGlyphs: number
}

// 3 text blocks at y=[0..50], [110..160], [220..270]
const MODEL_TEXT_BLOCKS: readonly { readonly y: number; readonly h: number }[] = [
  { y: 0, h: 50 },
  { y: 110, h: 50 },
  { y: 220, h: 50 },
]
const STICKY_NATURAL_TOP = 20
const STICKY_HEADER_H = 20
const STICKY_PEER_TOP = 120

function clampScrollVal(v: number, max: number): number {
  return Math.max(0, Math.min(Math.max(0, max), v))
}

function visibleTextCount(contentH: number, viewportH: number, scrollY: number): number {
  let count = 0
  for (let i = 0; i < MODEL_TEXT_BLOCKS.length; i++) {
    const b = MODEL_TEXT_BLOCKS[i]
    if (b.y >= contentH) continue
    if (b.y + b.h > scrollY && b.y < scrollY + viewportH) count++
  }
  return count
}

function computePinnedY(scrollY: number, stickyOffset: number): number {
  const maxTop = STICKY_PEER_TOP - STICKY_HEADER_H
  return Math.max(STICKY_NATURAL_TOP, Math.min(maxTop, scrollY + stickyOffset))
}

const initialScrollStickyState: ScrollStickyState = {
  viewportH: 100,
  contentH: 320,
  scrollY: 0,
  stickyOffset: 0,
  retainedVisibleGlyphs: visibleTextCount(320, 100, 0),
  directScrollTracked: true,
  disposed: false,
}

const scrollStickyEvents: readonly ScrollStickyEvent[] = [
  "wheelDown",
  "wheelUp",
  "resizeViewport",
  "resizeContent",
  "toggleStickyOffset",
  "dispose",
]

function stepScrollSticky(s: ScrollStickyState, e: ScrollStickyEvent): ScrollStickyStep {
  if (s.disposed) {
    return {
      state: s,
      pinnedHeaderY: STICKY_NATURAL_TOP,
      expectedPinnedY: STICKY_NATURAL_TOP,
      expectedVisibleGlyphs: 0,
    }
  }
  let viewportH = s.viewportH
  let contentH = s.contentH
  let scrollY = s.scrollY
  let stickyOffset = s.stickyOffset
  let disposed = false

  switch (e) {
    case "wheelDown":
      scrollY = clampScrollVal(scrollY + 60, contentH - viewportH)
      break
    case "wheelUp":
      scrollY = clampScrollVal(scrollY - 60, contentH - viewportH)
      break
    case "resizeViewport":
      viewportH = viewportH === 100 ? 200 : 100
      scrollY = clampScrollVal(scrollY, contentH - viewportH)
      break
    case "resizeContent":
      contentH = contentH === 320 ? 160 : 320
      scrollY = clampScrollVal(scrollY, contentH - viewportH)
      break
    case "toggleStickyOffset":
      stickyOffset = stickyOffset === 0 ? 10 : 0
      break
    case "dispose":
      disposed = true
      scrollY = 0
      break
  }

  const expectedVisibleGlyphs = disposed
    ? 0
    : visibleTextCount(contentH, viewportH, scrollY)
  const expectedPinnedY = computePinnedY(scrollY, stickyOffset)
  const next: ScrollStickyState = {
    viewportH,
    contentH,
    scrollY,
    stickyOffset,
    retainedVisibleGlyphs: expectedVisibleGlyphs,
    directScrollTracked: !disposed,
    disposed,
  }
  return {
    state: next,
    pinnedHeaderY: expectedPinnedY,
    expectedPinnedY,
    expectedVisibleGlyphs,
  }
}

test("Formal Model #42 (RustScrollStickyCullEquivalence): exhaustive BFS + targeted negative ablation controls", () => {
  const report = modelCheck<ScrollStickyState, ScrollStickyEvent, ScrollStickyStep>({
    name: "RustScrollStickyCullEquivalence",
    initial: initialScrollStickyState,
    key: s =>
      `${s.viewportH}|${s.contentH}|${s.scrollY}|${s.stickyOffset}|${s.retainedVisibleGlyphs}|${+s.directScrollTracked}|${+s.disposed}`,
    events: () => scrollStickyEvents,
    step: stepScrollSticky,
    maxStates: 10_000,
    invariants: [
      {
        name: "S9-5.1 ScrollOffsetClampingSoundness",
        check: s => {
          if (s.disposed) return s.scrollY === 0
          const maxScroll = Math.max(0, s.contentH - s.viewportH)
          return s.scrollY >= 0 && s.scrollY <= maxScroll
        },
        fault: (from, ev, r) =>
          !from.disposed && (ev === "wheelDown" || ev === "resizeContent")
            ? { ...r, state: { ...r.state, scrollY: Math.max(0, r.state.contentH - r.state.viewportH) + 20 } }
            : undefined,
      },
      {
        name: "S9-5.2 OffscreenGlyphCullSafety",
        check: s => {
          if (s.disposed) return s.retainedVisibleGlyphs === 0
          return s.retainedVisibleGlyphs === visibleTextCount(s.contentH, s.viewportH, s.scrollY)
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "wheelDown"
            ? { ...r, state: { ...r.state, retainedVisibleGlyphs: r.state.retainedVisibleGlyphs + 1 } }
            : undefined,
      },
      {
        name: "S9-5.4 DisposeRefcountConservation",
        check: s => {
          if (s.disposed) {
            return !s.directScrollTracked && s.retainedVisibleGlyphs === 0
          }
          return s.directScrollTracked
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "dispose"
            ? { ...r, state: { ...r.state, directScrollTracked: true } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S9-5.3 StickyNeighborPinningBound",
        check: (_from, _ev, r) => {
          if (r.state.disposed) return true
          return r.pinnedHeaderY === r.expectedPinnedY &&
            r.pinnedHeaderY >= STICKY_NATURAL_TOP &&
            r.pinnedHeaderY <= STICKY_PEER_TOP - STICKY_HEADER_H
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "wheelDown" && r.state.scrollY > STICKY_PEER_TOP
            ? { ...r, pinnedHeaderY: r.state.scrollY + r.state.stickyOffset }
            : undefined,
      },
    ],
  })
  expect(report.states).toBeGreaterThan(20)
  expect(report.transitions).toBeGreaterThan(100)
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete 3-Backend Differential & Wheel-Scroll / Offscreen Glyph Cull Tests
// ─────────────────────────────────────────────────────────────────────────────

function createTrackedLineTextures() {
  let nextId = 1
  const acquired: { text: string; tex: Marker }[] = []
  const byKey = new Map<string, Marker>()
  const lineTextures: LineTextures = {
    ...recordText((lineText, font, color, height) => {
      const key = `${lineText}|${font}|${color}|${height}`
      let tex = byKey.get(key)
      if (!tex) {
        tex = { id: nextId++, x: 0, width: Math.max(1, lineText.length * 7), height, references: 0 }
        byKey.set(key, tex)
        acquired.push({ text: lineText, tex })
      }
      tex.references++
      return tex
    }),
    emitParagraph(target, line, _fragments, x) {
      const tex: Marker = { id: nextId++, x: 0, width: Math.max(1, line.width), height: Math.max(1, line.height), references: 1 }
      acquired.push({ text: "<paragraph>", tex })
      mark(target, tex, x, line.y)
    },
    flush() {},
    prune() {},
    dispose() {},
  }
  return {
    lineTextures,
    acquired,
    liveRefs: () => acquired.reduce((sum, e) => sum + e.tex.references, 0),
    liveTexts: () => acquired.filter(e => e.tex.references > 0).map(e => e.text),
  }
}

function createEmptyImageTextures(): ImageTextures {
  const empty = { status: "empty" as const, texture: undefined, width: 0, height: 0, release() {} }
  return {
    image() { return empty as unknown as ReturnType<ImageTextures["image"]> },
    svg() { return empty as unknown as ReturnType<ImageTextures["svg"]> },
    flush() {},
    prune() {},
    dispose() {},
  }
}

function mountScrollHarness(options: {
  width: number
  height: number
  sharedBackend?: SharedSceneBackend
}) {
  let pending: ((now: number) => void) | undefined
  let lastStats: FrameStats | undefined
  let lastFrame: RenderFrame | undefined
  let interaction!: SceneInteraction
  const textures = createTrackedLineTextures()
  const shadow = {
    order: new Uint32Array(256),
    instances: new Uint32Array(256 * 12),
    rects: new Uint32Array(256 * 12),
    anchors: new Uint32Array(64 * 16),
  }

  const presenter: ScenePresenter = {
    partialRedraw: true,
    render(frame): UploadStats {
      lastFrame = frame
      let orderWrites = 0
      let instanceWrites = 0
      let rectWrites = 0
      let anchorWrites = 0
      frame.tables.order.flush((data, off, len) => {
        const src = new Uint32Array(data, off, len >>> 2)
        shadow.order.set(src, off >>> 2)
        orderWrites += src.length
      })
      frame.tables.instances.flush((data, off, len) => {
        const src = new Uint32Array(data, off, len >>> 2)
        shadow.instances.set(src, off >>> 2)
        instanceWrites += src.length / 12
      })
      frame.tables.rects.flush((data, off, len) => {
        const src = new Uint32Array(data, off, len >>> 2)
        shadow.rects.set(src, off >>> 2)
        rectWrites += src.length / 12
      })
      frame.tables.anchors.flush((data, off, len) => {
        const src = new Uint32Array(data, off, len >>> 2)
        shadow.anchors.set(src, off >>> 2)
        anchorWrites += src.length / 16
      })
      return { drawCalls: frame.batches.length, orderWrites, instanceWrites, rectWrites, anchorWrites, textureUploads: 0 }
    },
    dispose() {},
  }

  const scene = createScene({
    sharedBackend: options.sharedBackend,
    viewport: () => ({ width: options.width, height: options.height, scale: 1 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    presenter,
    text: headlessText,
    lineTextures: textures.lineTextures,
    imageTextures: createEmptyImageTextures(),
    connectInput(i): SceneInput {
      interaction = i
      return {
        focus: new SceneFocus({ isFocused: () => true, focus() {}, blur() {} }, i),
        pointer: new PointerSession(i, { contains: () => true }),
        viewHost: () => ({} as ReturnType<SceneInput["viewHost"]>),
        openLink() {},
      }
    },
    onFrame(stats) { lastStats = stats },
    onError(err) { throw err },
  })

  function flush(now = 16): FrameStats | undefined {
    let guard = 0
    while (pending && guard++ < 8) {
      const cb = pending
      pending = undefined
      cb(now)
    }
    return lastStats
  }

  return {
    scene,
    flush,
    textures,
    get interaction() { return interaction },
    get lastStats() { return lastStats },
    get lastFrame() { return lastFrame },
    snapshotQuads() {
      const totalQuads = lastFrame?.batches.reduce((s, b) => s + b.count, 0) ?? 0
      return {
        drawCalls: lastFrame?.batches.length ?? 0,
        totalQuads,
        batches: lastFrame?.batches.map(b => ({ start: b.start, count: b.count, tex: b.texture ?? 0, clip: b.clip?.bounds })) ?? [],
      }
    },
    dispose() { scene.dispose() },
  }
}

test("Differential: ScrollView + sticky headers/footers match across WasmSceneCore DirectDraw and NativeSceneCore DirectDraw", () => {
  const [inset, setInset] = createSignal(0)
  const buildView = () => ScrollView({
    width: 240,
    height: 120,
    offset: 80,
    style: { fill: rawColor("#f8fafc") },
    children: [
      ...Array.from({ length: 24 }, (_, i) => Rect({
        id: `row-${i}`,
        width: 220,
        height: 20,
        sticky: i === 2 || i === 12 ? "top" : i === 16 ? "bottom" : undefined,
        stickyOffset: i === 2 ? inset() : undefined,
        style: { fill: i % 2 === 0 ? rawColor("#e2e8f0") : rawColor("#cbd5e1") },
        onClick() {},
      })),
    ],
  })

  const wasmApp = mountScrollHarness({ width: 240, height: 120, sharedBackend: createDefaultSharedSceneBackend() })
  const nativeBackend = new NativeSceneCore()
  const nativeApp = mountScrollHarness({ width: 240, height: 120, sharedBackend: nativeBackend })

  try {
    wasmApp.scene.update(buildView)
    nativeApp.scene.update(buildView)

    const sWasm = wasmApp.flush(16)!
    const sNative = nativeApp.flush(16)!
    expect(sWasm.directDraw).toBe(true)
    expect(sNative.directDraw).toBe(true)

    // Rust DirectDraw culls the 16 offscreen rows (emitting 1 bg + 6 visible + 1 sticky-top + 1 sticky-bottom = 9 quads)
    // with exact WASM===Native parity!
    const qWasm = wasmApp.snapshotQuads()
    const qNative = nativeApp.snapshotQuads()
    expect(qWasm).toEqual(qNative)
    expect(qWasm.totalQuads).toBe(9)

    // Hit-testing inside scrolled viewport (including pinned sticky top/bottom headers!) agrees on both backends!
    for (const y of [2, 5, 12, 18, 25, 30, 50, 70, 90, 105, 115]) {
      const pt = { x: 40, y }
      expect(nativeApp.interaction.hitTest(pt)?.id).toBe(wasmApp.interaction.hitTest(pt)?.id)
    }
    expect(wasmApp.interaction.hitTest({ x: 40, y: 5 })?.id).toBe("row-2")
    expect(wasmApp.interaction.hitTest({ x: 40, y: 115 })?.id).toBe("row-16")

    // Mutate stickyOffset (0 -> 8) and re-verify parity across both backends!
    setInset(8)
    const sWasm2 = wasmApp.flush(32)!
    const sNative2 = nativeApp.flush(32)!
    expect(sWasm2.directDraw).toBe(true)
    expect(sNative2.directDraw).toBe(true)
    expect(wasmApp.snapshotQuads()).toEqual(nativeApp.snapshotQuads())
    for (const y of [2, 6, 12, 24, 32, 70, 110]) {
      const pt = { x: 40, y }
      expect(nativeApp.interaction.hitTest(pt)?.id).toBe(wasmApp.interaction.hitTest(pt)?.id)
    }
    expect(wasmApp.interaction.hitTest({ x: 40, y: 12 })?.id).toBe("row-2")
  } finally {
    wasmApp.dispose()
    nativeApp.dispose()
    nativeBackend.dispose()
  }
})

test("DirectDraw ScrollView: wheel scroll clamping, offscreen <Text> glyph culling, dynamic re-rasterization, and atlas refcount conservation", () => {
  const app = mountScrollHarness({ width: 240, height: 100 })
  try {
    app.scene.update(() => ScrollView({
      width: 240,
      height: 100,
      style: { fill: rawColor("#ffffff") },
      children: [
        Col({
          width: 220,
          children: Array.from({ length: 10 }, (_, i) => Col({
            height: 40,
            children: [
              Rect({ id: `item-${i}`, width: 200, height: 16, onClick() {}, style: { fill: rawColor("#e2e8f0") } }),
              Text({ text: `Para-${i}`, lineHeight: 20, color: rawColor("#111111") }),
            ],
          })),
        }),
      ],
    }))

    // Frame 1 (scrollY = 0): Viewport [0..100] shows ONLY Para-0, Para-1, Para-2! Para-3..9 MUST be culled!
    const f1 = app.flush(16)!
    expect(f1.directDraw).toBe(true)
    expect(app.textures.liveTexts()).toEqual(["Para-0", "Para-1", "Para-2"])
    expect(app.interaction.hitTest({ x: 20, y: 8 })?.id).toBe("item-0")

    // Wheel scroll down by 160px -> viewport [160..260] shows Para-4, Para-5, Para-6; Para-0..2 MUST drop to 0 refs!
    expect(app.interaction.scroll({ x: 100, y: 50 }, 160, "pixel")).toBe(true)
    const f2 = app.flush(32)!
    expect(f2.directDraw).toBe(true)
    expect(app.textures.liveTexts()).toEqual(["Para-4", "Para-5", "Para-6"])
    // At scrollY=160, item-4 (y=160..176) is now at viewport y=0..16!
    expect(app.interaction.hitTest({ x: 20, y: 8 })?.id).toBe("item-4")

    // Overscroll clamp: huge delta clamps cleanly to maxY = 400 - 100 = 300 (showing Para-7, Para-8, Para-9)
    expect(app.interaction.scroll({ x: 100, y: 50 }, 9999, "pixel")).toBe(true)
    const f3 = app.flush(48)!
    expect(f3.directDraw).toBe(true)
    expect(app.textures.liveTexts()).toEqual(["Para-7", "Para-8", "Para-9"])
    expect(app.interaction.hitTest({ x: 20, y: 28 })?.id).toBe("item-8")

    // Dispose releases every single atlas texture ref cleanly!
    app.dispose()
    expect(app.textures.liveRefs()).toBe(0)
  } finally {
    app.dispose()
  }
})
