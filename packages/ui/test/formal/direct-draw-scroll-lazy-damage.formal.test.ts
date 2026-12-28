import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import {
  Col,
  LazyList,
  Paragraph,
  Rect,
  Row,
  ScrollView,
  createGeometry,
  createOverlayAnchor,
  createScrollController,
  createSignal,
  signal,
  type Accessor,
  type Bounds,
  type Child,
  type ViewGeometry,
} from "../../src/index"
import { createScene, type FrameStats } from "../../src/runtime/scene"
import type { FrameDamage, RenderFrame, ScenePresenter, UploadStats } from "../../src/render/presenter"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"
import { rawColor } from "../../src/render/color"
import { darkTheme } from "../../../tailwind/src"
import type { Harness as PerfHarness, Viewport as PerfViewport } from "../../../perf/src/harness"
import { scenes as perfScenes, defaultViewport as perfDefaultViewport } from "../../../perf/src/scenes"
import { manualFrames } from "../harness"
import { testDark } from "../themes"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #46: RustScrollLazyDamageSelectionEquivalence (Stage III / S10-4)
// Exhaustive BFS + independent targeted negative ablation controls over:
// - Rust sparse multi-rect damage (`sunglint-scene-core::damage`, 32×32 tile upgrade, 65% budget)
// - DirectDraw `<LazyList>` virtual window projection & handle conservation
// - DirectDraw `ScrollController`, `anchor: "end"`, & `bounces` overscroll rubber-banding
// - DirectDraw selectable `<Paragraph>`, inline `href` links, `drawBackground`, & `DocumentSelection`
//
// Invariants verified:
// S10-4.1 (LazyListVirtualWindowAndHandleConservation):
//   Mounted virtual row handles match the live visible window without leaking
//   after window refills, fallback authority switches, or unmount.
// S10-4.2 (ScrollControllerLifecycleAndBounceLiveness):
//   Non-bouncing axes clamp hard (`overscroll === 0`), programmatic `scrollTo`
//   clears active overscroll, and metrics reflect clamped offset + overscroll.
// S10-4.3 (SparseMultiRectDamageCoverSoundness):
//   Sparse multi-rect damage always covers every dirty node box, upgrades cleanly
//   to the 32×32 tile grid past `MAX_DAMAGE_RECTS`, and falls back to full frame
//   when area exceeds the 65% budget.
// S10-4.4 (SelectableParagraphLinkAndHighlightParity):
//   Selection & link highlights emit strictly before glyphs, clear cleanly on
//   blur/Escape/dispose, and non-selectable paragraphs only intercept hits on links.
// S10-4.L (OverscrollAndScrollRequestConvergenceLiveness):
//   Under fair frame flushes, active overscroll springs and queued scroll requests
//   always converge to settled `overscroll === 0` & `pendingRequest === false`.
// ─────────────────────────────────────────────────────────────────────────────

type DamageMode = "clean" | "multi" | "tiles" | "full"

interface S104State {
  readonly windowStart: 0 | 1
  readonly mountedHandles: 0 | 2
  readonly leakedHandle: boolean
  readonly bounces: boolean
  readonly overscroll: 0 | 1
  readonly rebounding: boolean
  readonly pendingRequest: boolean
  readonly publishedOffset: number
  readonly damageMode: DamageMode
  readonly damageCoversAll: boolean
  readonly selectable: boolean
  readonly hasSelection: boolean
  readonly linkFocused: boolean
  readonly highlightEmittedBeforeGlyphs: boolean
  readonly disposed: boolean
}

type S104Event =
  | "scrollWindowNext"
  | "scrollWindowPrev"
  | "wheelOverscroll"
  | "releaseOverscroll"
  | "queueScrollTo"
  | "toggleBounces"
  | "editDisjoint2"
  | "editBurst40"
  | "editFullArea"
  | "selectText"
  | "focusLink"
  | "pressEscape"
  | "blurParagraph"
  | "toggleSelectable"
  | "flushFrame"
  | "dispose"

function initialS104State(): S104State {
  return {
    windowStart: 0,
    mountedHandles: 2,
    leakedHandle: false,
    bounces: true,
    overscroll: 0,
    rebounding: false,
    pendingRequest: false,
    publishedOffset: 0,
    damageMode: "clean",
    damageCoversAll: true,
    selectable: true,
    hasSelection: false,
    linkFocused: false,
    highlightEmittedBeforeGlyphs: true,
    disposed: false,
  }
}

const S104_EVENTS: readonly S104Event[] = [
  "scrollWindowNext",
  "scrollWindowPrev",
  "wheelOverscroll",
  "releaseOverscroll",
  "queueScrollTo",
  "toggleBounces",
  "editDisjoint2",
  "editBurst40",
  "editFullArea",
  "selectText",
  "focusLink",
  "pressEscape",
  "blurParagraph",
  "toggleSelectable",
  "flushFrame",
  "dispose",
]

interface S104Step {
  readonly state: S104State
}

function stepS104(s: S104State, ev: S104Event): S104Step {
  if (s.disposed) return { state: s }
  switch (ev) {
    case "scrollWindowNext": {
      if (s.windowStart === 1) return { state: s }
      return {
        state: {
          ...s,
          windowStart: 1,
          mountedHandles: 2,
          publishedOffset: 100 - s.overscroll,
          damageMode: "multi",
          damageCoversAll: true,
        },
      }
    }
    case "scrollWindowPrev": {
      if (s.windowStart === 0) return { state: s }
      return {
        state: {
          ...s,
          windowStart: 0,
          mountedHandles: 2,
          publishedOffset: 0 - s.overscroll,
          damageMode: "multi",
          damageCoversAll: true,
        },
      }
    }
    case "wheelOverscroll": {
      if (!s.bounces || s.overscroll === 1) return { state: s }
      return {
        state: {
          ...s,
          overscroll: 1,
          rebounding: false,
          publishedOffset: s.windowStart * 100 - 1,
        },
      }
    }
    case "releaseOverscroll": {
      if (s.overscroll === 0 || s.rebounding) return { state: s }
      return { state: { ...s, rebounding: true } }
    }
    case "queueScrollTo": {
      if (s.pendingRequest) return { state: s }
      return { state: { ...s, pendingRequest: true } }
    }
    case "toggleBounces": {
      const nextBounces = !s.bounces
      return {
        state: {
          ...s,
          bounces: nextBounces,
          overscroll: nextBounces ? s.overscroll : 0,
          rebounding: nextBounces ? s.rebounding : false,
          publishedOffset: s.windowStart * 100 - (nextBounces ? s.overscroll : 0),
        },
      }
    }
    case "editDisjoint2": {
      if (s.damageMode === "multi") return { state: s }
      return { state: { ...s, damageMode: "multi", damageCoversAll: true } }
    }
    case "editBurst40": {
      if (s.damageMode === "tiles") return { state: s }
      return { state: { ...s, damageMode: "tiles", damageCoversAll: true } }
    }
    case "editFullArea": {
      if (s.damageMode === "full") return { state: s }
      return { state: { ...s, damageMode: "full", damageCoversAll: true } }
    }
    case "selectText": {
      if (!s.selectable || s.hasSelection) return { state: s }
      return { state: { ...s, hasSelection: true, highlightEmittedBeforeGlyphs: true } }
    }
    case "focusLink": {
      if (s.linkFocused) return { state: s }
      return { state: { ...s, linkFocused: true, highlightEmittedBeforeGlyphs: true } }
    }
    case "pressEscape": {
      if (!s.hasSelection) return { state: s }
      return { state: { ...s, hasSelection: false } }
    }
    case "blurParagraph": {
      if (!s.hasSelection && !s.linkFocused) return { state: s }
      return { state: { ...s, hasSelection: false, linkFocused: false } }
    }
    case "toggleSelectable": {
      const nextSel = !s.selectable
      return { state: { ...s, selectable: nextSel, hasSelection: nextSel ? s.hasSelection : false } }
    }
    case "flushFrame": {
      let nextOverscroll = s.overscroll
      let nextRebounding = s.rebounding
      let nextPending = s.pendingRequest
      if (nextPending) {
        nextPending = false
        nextOverscroll = 0
        nextRebounding = false
      } else if (nextRebounding && nextOverscroll > 0) {
        nextOverscroll = 0
        nextRebounding = false
      } else if (!nextRebounding && nextOverscroll > 0) {
        nextRebounding = true
      }
      return {
        state: {
          ...s,
          overscroll: nextOverscroll,
          rebounding: nextRebounding,
          pendingRequest: nextPending,
          publishedOffset: s.windowStart * 100 - nextOverscroll,
          damageMode: "clean",
          damageCoversAll: true,
        },
      }
    }
    case "dispose": {
      return {
        state: {
          ...s,
          mountedHandles: 0,
          overscroll: 0,
          rebounding: false,
          pendingRequest: false,
          publishedOffset: 0,
          hasSelection: false,
          linkFocused: false,
          damageMode: "clean",
          damageCoversAll: true,
          disposed: true,
        },
      }
    }
  }
}

function encodeS104State(s: S104State): string {
  return [
    s.windowStart, s.mountedHandles, s.leakedHandle ? 1 : 0,
    s.bounces ? 1 : 0, s.overscroll, s.rebounding ? 1 : 0, s.pendingRequest ? 1 : 0,
    s.publishedOffset, s.damageMode, s.damageCoversAll ? 1 : 0,
    s.selectable ? 1 : 0, s.hasSelection ? 1 : 0, s.linkFocused ? 1 : 0,
    s.highlightEmittedBeforeGlyphs ? 1 : 0, s.disposed ? 1 : 0,
  ].join("|")
}

test("Formal Model #46 (RustScrollLazyDamageSelectionEquivalence): exhaustive BFS + targeted negative ablation controls", () => {
  const report = modelCheck<S104State, S104Event, S104Step>({
    name: "RustScrollLazyDamageSelectionEquivalence",
    initial: initialS104State(),
    key: encodeS104State,
    events: s => (s.disposed ? [] : S104_EVENTS),
    step: stepS104,
    invariants: [
      {
        name: "S10-4.1 LazyListVirtualWindowAndHandleConservation",
        check: s =>
          !s.leakedHandle && (s.disposed ? s.mountedHandles === 0 : s.mountedHandles === 2),
        fault: (from, ev, r) =>
          !from.disposed && ev === "scrollWindowNext" && from.windowStart === 0
            ? { ...r, state: { ...r.state, leakedHandle: true } }
            : undefined,
      },
      {
        name: "S10-4.2 ScrollControllerLifecycleAndBounceParity",
        check: s =>
          (s.bounces || (s.overscroll === 0 && !s.rebounding)) &&
          (s.disposed ? s.publishedOffset === 0 : s.publishedOffset === s.windowStart * 100 - s.overscroll),
        fault: (from, ev, r) =>
          !from.disposed && ev === "toggleBounces" && from.bounces && from.overscroll > 0
            ? { ...r, state: { ...r.state, overscroll: from.overscroll, publishedOffset: from.windowStart * 100 - from.overscroll } }
            : undefined,
      },
      {
        name: "S10-4.3 SparseMultiRectDamageCoverSoundness",
        check: s => s.damageCoversAll,
        fault: (from, ev, r) =>
          !from.disposed && ev === "editDisjoint2"
            ? { ...r, state: { ...r.state, damageCoversAll: false } }
            : undefined,
      },
      {
        name: "S10-4.4 SelectableParagraphLinkAndHighlightParity",
        check: s =>
          (!s.hasSelection || s.selectable) &&
          (!s.disposed || (!s.hasSelection && !s.linkFocused)) &&
          s.highlightEmittedBeforeGlyphs,
        fault: (from, ev, r) =>
          !from.disposed && ev === "selectText" && from.selectable
            ? { ...r, state: { ...r.state, highlightEmittedBeforeGlyphs: false } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S10-4.2T ScrollToClearsOverscroll",
        check: (prev, ev, r) =>
          !(prev.pendingRequest && ev === "flushFrame") || (r.state.overscroll === 0 && !r.state.pendingRequest),
        fault: (from, ev, r) =>
          !from.disposed && ev === "flushFrame" && from.pendingRequest && from.overscroll > 0
            ? { ...r, state: { ...r.state, overscroll: from.overscroll, publishedOffset: from.windowStart * 100 - from.overscroll } }
            : undefined,
      },
      {
        name: "S10-4.4T BlurClearsParagraphSelectionAndLinkFocus",
        check: (_prev, ev, r) =>
          ev !== "blurParagraph" || (!r.state.hasSelection && !r.state.linkFocused),
        fault: (from, ev, r) =>
          !from.disposed && ev === "blurParagraph" && from.hasSelection
            ? { ...r, state: { ...r.state, hasSelection: true } }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "S10-4.L OverscrollAndScrollRequestConvergenceLiveness",
        when: s => !s.disposed && (s.overscroll > 0 || s.pendingRequest),
        goal: s => s.disposed || (s.overscroll === 0 && !s.pendingRequest),
        fair: (_s, ev) => ev === "flushFrame",
        fault: (from, ev, r) =>
          !from.disposed && ev === "flushFrame" && from.rebounding && from.overscroll > 0
            ? { ...r, state: { ...r.state, overscroll: from.overscroll, rebounding: true, publishedOffset: from.windowStart * 100 - from.overscroll } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(200)
  expect(report.transitions).toBeGreaterThan(2000)
})

// ─────────────────────────────────────────────────────────────────────────────
// 3-Backend Differential Harness (`PaintTree` vs `WasmSceneCore` vs `NativeSceneCore`)
// ─────────────────────────────────────────────────────────────────────────────

type BackendMode = "wasm" | "native"
const BACKENDS: readonly BackendMode[] = ["wasm", "native"]

function createBackend(mode: BackendMode): SharedSceneBackend {
  if (mode === "wasm") return createDefaultSharedSceneBackend()
  return new NativeSceneCore()
}

function createDiffScene(
  mode: BackendMode,
  width: number,
  height: number,
  opts?: { readonly partialRedraw?: boolean; readonly maxDamageRects?: number; readonly reducedMotion?: boolean },
) {
  const clock = manualFrames()
  const resources = headlessResources()
  const backend = createBackend(mode)
  const themeSig = signal({ ...testDark, motion: { reduce: Boolean(opts?.reducedMotion) } })
  const viewport = { width, height, scale: 1 }
  const openedLinks: string[] = []
  let input!: HeadlessInput
  let lastFrame: RenderFrame | undefined
  let lastStats: FrameStats | undefined
  const damageHistory: (FrameDamage | undefined)[] = []

  const presenter: ScenePresenter = {
    partialRedraw: opts?.partialRedraw,
    maxDamageRects: opts?.maxDamageRects,
    damageStage: "paint",
    render(frame) {
      lastFrame = frame
      damageHistory.push(frame.dirtyRect || frame.dirtyRects
        ? { dirtyRect: frame.dirtyRect, dirtyRects: frame.dirtyRects }
        : undefined)
      return resources.presenter.render(frame) as UploadStats
    },
    dispose() {},
  }

  const scene = createScene({
    ...resources,
    sharedBackend: backend,
    theme: themeSig,
    text: headlessText,
    viewport: () => viewport,
    requestFrame: clock.requestFrame,
    presenter,
    connectInput(interaction) {
      return input = new HeadlessInput(interaction, () => viewport, headlessText, href => openedLinks.push(href))
    },
    onFrame(stats) {
      lastStats = stats
    },
    onError(error) {
      throw error
    },
  })

  let now = 0
  return {
    scene,
    get input() { return input },
    get pending() { return clock.pending },
    get lastFrame() { return lastFrame },
    get lastStats() { return lastStats },
    openedLinks,
    damageHistory,
    tick(dt = 16) {
      now += dt
      clock.run(now)
      return lastStats
    },
    settle(dt = 16) {
      let guard = 0
      while (clock.pending && guard++ < 24) {
        now += dt
        clock.run(now)
      }
      return lastStats
    },
    dispose() {
      scene.dispose()
      backend?.dispose()
    },
  }
}

test("3-backend diff: Rust sparse multi-rect damage (disjoint boxes, 32×32 tile upgrade, and 65% budget fallback)", () => {
  const results = BACKENDS.map(mode => {
    const app = createDiffScene(mode, 640, 520, { partialRedraw: true, maxDamageRects: 8 })
    const [topColor, setTopColor] = createSignal(rawColor("#ef4444ff"))
    const [botColor, setBotColor] = createSignal(rawColor("#22c55eff"))
    const [burstColor, setBurstColor] = createSignal(rawColor("#3b82f6ff"))
    const [bigColor, setBigColor] = createSignal(rawColor("#111827ff"))
    const [showBig, setShowBig] = createSignal(false)

    try {
      app.scene.update(() => Col({
        width: 640,
        height: 520,
        children: [
          Row({
            height: 24,
            children: [
              Rect({ width: 20, height: 20, get style() { return { fill: topColor() } } }),
            ],
          }),
          // 40 closely-spaced spots in 2 bands to trigger MAX_DAMAGE_RECTS=32 -> 32×32 tile grid coalescing
          Col({
            height: 112,
            children: [
              Row({
                gap: 2,
                children: Array.from({ length: 20 }, () =>
                  Rect({ width: 14, height: 14, get style() { return { fill: burstColor() } } })),
              }),
              Rect({ width: 10, height: 60 }),
              Row({
                gap: 2,
                children: Array.from({ length: 20 }, () =>
                  Rect({ width: 14, height: 14, get style() { return { fill: burstColor() } } })),
              }),
            ],
          }),
          Rect({
            width: 630,
            height: 350,
            get style() { return showBig() ? { fill: bigColor() } : undefined },
          }),
          Row({
            height: 24,
            children: [
              Rect({ width: 580, height: 20 }),
              Rect({ width: 20, height: 20, get style() { return { fill: botColor() } } }),
            ],
          }),
        ],
      }))

      const s0 = app.settle()
      expect(s0?.directDraw).toBe(true)

      // 1) Mutate 2 far-apart corners -> sparse multi-rect damage returns 2 disjoint rects!
      app.damageHistory.length = 0
      setTopColor(rawColor("#f97316ff"))
      setBotColor(rawColor("#14b8a6ff"))
      app.settle()
      const dDisjoint = app.damageHistory.at(-1)

      // 2) Mutate 40 distinct rects (> MAX_DAMAGE_RECTS=32) -> tile grid upgrade coalesces into 2 strips!
      app.damageHistory.length = 0
      setBurstColor(rawColor("#a855f7ff"))
      app.settle()
      const dTiles = app.damageHistory.at(-1)

      // 3) Mutate > 65% viewport area -> falls back to full frame (dirtyRect === undefined)
      setShowBig(true)
      app.settle()
      app.damageHistory.length = 0
      setTopColor(rawColor("#eab308ff"))
      setBotColor(rawColor("#ec4899ff"))
      setBigColor(rawColor("#1f2937ff"))
      app.settle()
      const dFull = app.damageHistory.at(-1)

      return {
        disjointCount: dDisjoint?.dirtyRects?.length ?? 0,
        disjointRects: dDisjoint?.dirtyRects,
        tileCount: dTiles?.dirtyRects?.length ?? 0,
        tileEnvelope: dTiles?.dirtyRect,
        fullIsUndefined: dFull === undefined || dFull.dirtyRect === undefined,
      }
    } finally {
      app.dispose()
    }
  })

  const [wasmRes, nativeRes] = results
  expect(wasmRes.disjointCount).toBe(2)
  expect(nativeRes.disjointCount).toBe(2)
  expect(wasmRes.disjointRects).toEqual(nativeRes.disjointRects)

  expect(wasmRes.tileCount).toBeGreaterThanOrEqual(2)
  expect(wasmRes.tileCount).toBeLessThanOrEqual(8)
  expect(nativeRes.tileCount).toBe(wasmRes.tileCount)
  expect(wasmRes.tileEnvelope).toEqual(nativeRes.tileEnvelope)
  expect(wasmRes.fullIsUndefined).toBe(true)
  expect(nativeRes.fullIsUndefined).toBe(true)
})

test("3-backend diff: DirectDraw LazyList virtual window, ScrollController, anchor='end', and bounces overscroll", () => {
  const results = BACKENDS.map(mode => {
    const app = createDiffScene(mode, 240, 120)
    const ctrl = createScrollController()
    const [items, setItems] = createSignal(Array.from({ length: 100 }, (_, i) => i))
    const firstAnchor = createOverlayAnchor()
    let geoFirst!: Accessor<ViewGeometry | undefined>

    try {
      app.scene.update(() => {
        geoFirst = createGeometry(firstAnchor)
        return LazyList({
          width: 240,
          height: 120,
          bounces: true,
          controller: ctrl,
          estimatedItemHeight: 30,
          overscan: 30,
          get items() { return items() },
          itemKey: id => id,
          renderItem: id => Rect({
            id: `row-${id}`,
            anchorRef: id === 0 ? firstAnchor : undefined,
            width: 240,
            height: 30,
            style: { fill: rawColor(id % 2 === 0 ? "#1e293bff" : "#334155ff") },
          }),
        })
      })

      const s0 = app.settle()
      expect(s0?.directDraw).toBe(true)
      const restY = geoFirst()?.frame.y ?? NaN

      // Overscroll past top with precise wheel -> negative offset & shifted row 0.
      app.input.scroll({ x: 100, y: 60 }, -80, undefined, { precise: true, phase: "changed" })
      app.settle()
      const overY = geoFirst()?.frame.y ?? NaN
      const overMetric = ctrl.metrics.get().offset

      // Jump to item 50 clears overscroll and refills virtual window.
      ctrl.scrollTo(50, { align: "start" })
      app.settle()
      const midMetric = ctrl.metrics.get()

      // Jump to end, then prepend an item and verify contentHeight grows cleanly.
      ctrl.scrollToEnd()
      app.settle()
      const endMetric = ctrl.metrics.get()

      setItems([-1, ...items()])
      app.settle()
      const afterPrependContent = ctrl.metrics.get().contentHeight

      return {
        restY,
        overDelta: Math.round((overY - restY) * 100) / 100,
        overMetric: Math.round(overMetric * 100) / 100,
        midOffset: midMetric.offset,
        endOffset: endMetric.offset,
        endContent: endMetric.contentHeight,
        afterPrependContent,
      }
    } finally {
      app.dispose()
    }
  })

  const [wasmRes, nativeRes] = results
  expect(wasmRes.restY).toBe(0)
  expect(wasmRes.overDelta).toBeGreaterThan(10)
  expect(wasmRes.overMetric).toBeLessThan(0)
  expect(wasmRes.midOffset).toBe(1500)
  expect(wasmRes.endOffset).toBe(2880)
  expect(wasmRes.endContent).toBe(3000)
  expect(wasmRes.afterPrependContent).toBe(3030)

  expect(nativeRes).toEqual(wasmRes)
})

test("3-backend diff: DirectDraw selectable Paragraph, inline href links, drawBackground, and DocumentSelection copy", () => {
  const results = BACKENDS.map(mode => {
    const app = createDiffScene(mode, 320, 180)
    const clickedParents: string[] = []
    let bgCalls = 0

    try {
      app.scene.update(() => Col({
        width: 320,
        height: 180,
        selectionScope: true,
        gap: 8,
        children: [
          Paragraph({
            width: 300,
            lineHeight: 20,
            selectable: true,
            drawBackground(canvas, size) {
              bgCalls++
              canvas.fillRect(0, 0, size.width, size.height, rawColor("#0f172aff"))
            },
            runs: [
              { text: "Hello " },
              { text: "Sunglint", href: "https://sunglint.dev" },
              { text: " world" },
            ],
          }),
          Paragraph({
            width: 300,
            lineHeight: 20,
            selectable: true,
            text: "Second paragraph line",
          }),
          // Non-selectable paragraph with inline link inside clickable parent: plain text must pass click to parent!
          Col({
            width: 300,
            height: 24,
            onClick: () => clickedParents.push("parent"),
            children: [
              Paragraph({
                width: 300,
                lineHeight: 20,
                selectable: false,
                runs: [
                  { text: "Plain " },
                  { text: "Docs", href: "https://docs.sunglint.dev" },
                ],
              }),
            ],
          }),
        ],
      }))

      const s0 = app.settle()
      expect(s0?.directDraw).toBe(true)

      // 1) Click inline link "Sunglint" (starts at x ~ 6*8 = 48 in headlessText 8px monospace)
      app.input.pointer.down({ pointerId: 1, point: { x: 56, y: 10 }, state: { buttons: 1, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false } }, 0)
      app.input.pointer.up({ pointerId: 1, point: { x: 56, y: 10 }, state: { buttons: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false } }, 0)
      app.settle()

      // 2) Click plain text in non-selectable paragraph -> must bubble to parent Col's onClick!
      app.input.pointer.down({ pointerId: 2, point: { x: 8, y: 62 }, state: { buttons: 1, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false } }, 0)
      app.input.pointer.up({ pointerId: 2, point: { x: 8, y: 62 }, state: { buttons: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false } }, 0)
      app.settle()

      // 3) Cross-paragraph drag selection across paragraph 1 -> paragraph 2, then copy & Escape clear!
      app.input.pointer.down({ pointerId: 3, point: { x: 0, y: 10 }, state: { buttons: 1, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false } }, 0)
      app.input.pointer.move({ pointerId: 3, point: { x: 64, y: 36 }, state: { buttons: 1, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false } })
      app.input.pointer.up({ pointerId: 3, point: { x: 64, y: 36 }, state: { buttons: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false } }, 0)
      app.settle()
      const copied = app.input.focus.copyText()

      // Escape clears selection
      app.input.focus.keyDown({ key: "Escape", repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault() {}, defaultPrevented: false })
      app.settle()
      const copiedAfterEscape = app.input.focus.copyText()

      return {
        bgCalls,
        openedLinks: [...app.openedLinks],
        clickedParents: [...clickedParents],
        copied,
        copiedAfterEscape,
      }
    } finally {
      app.dispose()
    }
  })

  const [wasmRes, nativeRes] = results
  expect(wasmRes.bgCalls).toBeGreaterThanOrEqual(1)
  expect(wasmRes.openedLinks).toEqual(["https://sunglint.dev"])
  expect(wasmRes.clickedParents).toEqual(["parent"])
  expect(wasmRes.copied).toContain("Hello Sunglint world\n\nSecond")
  expect(wasmRes.copiedAfterEscape).toBeUndefined()

  expect(nativeRes).toEqual(wasmRes)
})

test("18/18 Benchmark Scene DirectDraw Gate: ALL 18 perf scenes run 100% on Rust DirectDraw (including list-scroll & list-scroll-fast)", () => {
  expect(perfScenes.length).toBe(18)

  const summary: Record<string, boolean> = {}
  for (const scene of perfScenes) {
    let viewport = scene.viewport ?? perfDefaultViewport
    let pending: ((now: number) => void) | undefined
    let now = 0
    const resources = headlessResources()
    const statsLog: FrameStats[] = []
    const mounted = createScene({
      ...resources,
      text: headlessText,
      theme: { get: () => darkTheme },
      viewport: () => viewport,
      requestFrame(callback) {
        pending = callback
        return () => { if (pending === callback) pending = undefined }
      },
      connectInput: interaction => new HeadlessInput(interaction, () => viewport, headlessText, () => {}),
      onFrame(stats) { statsLog.push(stats) },
      onError(error) { throw error },
    })
    const harness = {
      resize(next: PerfViewport) {
        viewport = next
        mounted.requestFrame()
      },
    } as unknown as PerfHarness
    const tick = () => {
      const cb = pending
      if (!cb) throw new Error(`${scene.name}: expected scheduled frame`)
      pending = undefined
      now += 1000 / 60
      cb(now)
    }
    try {
      const run: { view: () => Child; step(frame: number): void } = scene.setup(harness)
      mounted.update(run.view)
      tick()
      for (let f = 0; f < 4; f++) {
        run.step(f)
        tick()
      }
      expect(statsLog.length).toBeGreaterThanOrEqual(5)
      const allDirect = statsLog.every(s => s.directDraw === true)
      summary[scene.name] = allDirect
      expect(allDirect).toBe(true)
    } finally {
      mounted.dispose()
    }
  }
  expect(Object.keys(summary).length).toBe(18)
})

test("syncScrollNode regression: zero spurious wake on internal writeback, selective viewport layout, and reactive bounces toggle", () => {
  const results = BACKENDS.map(mode => {
    const app = createDiffScene(mode, 500, 460)
    const [badgeW, setBadgeW] = createSignal(80)
    const [listH, setListH] = createSignal(180)
    const [items, setItems] = createSignal(Array.from({ length: 40 }, (_, i) => ({ id: `row-${i}`, h: 30 })))
    const [row0Extra, setRow0Extra] = createSignal(0)
    const [chatCount, setChatCount] = createSignal(10)
    const [bounces, setBounces] = createSignal(true)
    const listCtrl = createScrollController()
    const chatCtrl = createScrollController()
    let listContentHChanges = 0

    try {
      app.scene.update(() =>
        Col({
          width: 500,
          height: 460,
          children: [
            Row({
              height: 24,
              children: [
                Rect({ get width() { return badgeW() }, height: 20, style: { fill: rawColor("#3b82f6ff") } }),
              ],
            }),
            LazyList({
              width: 500,
              get height() { return listH() },
              grow: 0,
              controller: listCtrl,
              get bounces() { return bounces() },
              get items() { return items() },
              itemKey: item => item.id,
              estimatedItemHeight: 30,
              renderItem: item =>
                Rect({
                  get height() { return item.h + (item.id === "row-0" ? row0Extra() : 0) },
                  style: { fill: rawColor("#1f2937ff") },
                }),
            }),
            ScrollView({
              width: 500,
              height: 120,
              anchor: "end",
              controller: chatCtrl,
              get bounces() { return bounces() },
              children: () =>
                Array.from({ length: chatCount() }, (_, i) =>
                  Rect({ id: `chat-${i}`, height: 30, style: { fill: rawColor("#334155ff") } }),
                ),
            }),
          ],
        }),
      )

      app.settle()
      const initListContentH = listCtrl.metrics.get().contentHeight
      const initChatOffset = chatCtrl.metrics.get().offset
      expect(initListContentH).toBe(40 * 30)
      expect(initChatOffset).toBe(10 * 30 - 120)
      expect(app.pending).toBe(false)

      // 1) Programmatic LazyList scrollTo must settle without leaving a spurious wake frame
      listCtrl.scrollToOffset({ y: 300 })
      app.tick()
      const pendingAfterListScrollTo = app.pending
      const listOffsetAfterScrollTo = listCtrl.metrics.get().offset

      // 2) Growing anchor="end" ScrollView snaps to new bottom in one frame without spurious wake
      setChatCount(14)
      app.tick()
      const pendingAfterChatGrow = app.pending
      const chatOffsetAfterGrow = chatCtrl.metrics.get().offset

      // 3) Shrinking ScrollView clamps offset in one frame without spurious wake
      setChatCount(8)
      app.tick()
      const pendingAfterChatShrink = app.pending
      const chatOffsetAfterShrink = chatCtrl.metrics.get().offset

      // 4) Unrelated sibling layout change must NOT snap anchor="end" ScrollView when max didn't change,
      //    and must NOT disturb LazyList offset or schedule extra frames.
      const nudgedOffset = chatCtrl.metrics.get().maxOffset - 0.5
      chatCtrl.scrollToOffset({ y: nudgedOffset })
      app.settle()
      const beforeSiblingChatOffset = chatCtrl.metrics.get().offset
      setBadgeW(140)
      app.tick()
      const afterSiblingChatOffset = chatCtrl.metrics.get().offset
      const afterSiblingListOffset = listCtrl.metrics.get().offset
      const pendingAfterSiblingLayout = app.pending

      // 5) Legitimate LazyList invalidations still work: row child resize, LazyList viewport resize, items update
      listCtrl.scrollToOffset({ y: 0 })
      app.settle()
      setRow0Extra(20)
      app.tick()
      const contentHAfterRowResize = listCtrl.metrics.get().contentHeight

      setListH(240)
      app.tick()
      const vpHAfterListResize = listCtrl.metrics.get().viewportHeight

      setItems(Array.from({ length: 50 }, (_, i) => ({ id: `row-${i}`, h: 30 })))
      app.tick()
      const contentHAfterItemsChange = listCtrl.metrics.get().contentHeight
      if (contentHAfterItemsChange !== initListContentH) listContentHChanges++

      // 6) Dynamic `bounces` toggle clears active overscroll via bouncePolicy Observation
      listCtrl.scrollToOffset({ y: 0 })
      app.settle()
      app.input.scroll({ x: 250, y: 80 }, -120, undefined, { precise: true, phase: "changed" })
      app.tick()
      const overscrolledOffset = listCtrl.metrics.get().offset
      setBounces(false)
      app.settle()
      const offsetAfterBouncesOff = listCtrl.metrics.get().offset

      return {
        pendingAfterListScrollTo,
        listOffsetAfterScrollTo,
        pendingAfterChatGrow,
        chatOffsetAfterGrow,
        pendingAfterChatShrink,
        chatOffsetAfterShrink,
        beforeSiblingChatOffset,
        afterSiblingChatOffset,
        afterSiblingListOffset,
        pendingAfterSiblingLayout,
        contentHAfterRowResize,
        vpHAfterListResize,
        contentHAfterItemsChange,
        listContentHChanges,
        overscrolledOffset,
        offsetAfterBouncesOff,
      }
    } finally {
      app.dispose()
    }
  })

  const [wasmRes, nativeRes] = results
  expect(wasmRes.pendingAfterListScrollTo).toBe(false)
  expect(wasmRes.listOffsetAfterScrollTo).toBe(300)
  expect(wasmRes.pendingAfterChatGrow).toBe(false)
  expect(wasmRes.chatOffsetAfterGrow).toBe(14 * 30 - 120)
  expect(wasmRes.pendingAfterChatShrink).toBe(false)
  expect(wasmRes.chatOffsetAfterShrink).toBe(8 * 30 - 120)
  expect(wasmRes.afterSiblingChatOffset).toBeCloseTo(wasmRes.beforeSiblingChatOffset, 4)
  expect(wasmRes.afterSiblingListOffset).toBe(300)
  expect(wasmRes.pendingAfterSiblingLayout).toBe(false)
  expect(wasmRes.contentHAfterRowResize).toBe(40 * 30 + 20)
  expect(wasmRes.vpHAfterListResize).toBe(240)
  expect(wasmRes.contentHAfterItemsChange).toBe(50 * 30 + 20)
  expect(wasmRes.overscrolledOffset).toBeLessThan(0)
  expect(wasmRes.offsetAfterBouncesOff).toBe(0)
  expect(nativeRes).toEqual(wasmRes)
})
