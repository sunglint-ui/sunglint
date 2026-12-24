import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { sameAffine } from "../../src/render/affine"
import { sameBox } from "../../src/render/box"
import {
  composeClassValues, mergeTwHostProps, unpackClassValue, unpackHostClassProps,
  type CompiledClassToken,
} from "../../src/runtime/class-token"
import { FineTree, For, Index } from "../../src/runtime/fine-tree"
import { append } from "../../src/runtime/fine-slots"
import { createHost } from "../../src/runtime/host-props"
import { createRoot, createSignal, onCleanup } from "../../src/runtime/reactive"
import { createScrollController, attachScrollController } from "../../src/runtime/scroll"
import { SharedCutoverState } from "../../src/runtime/shared-cutover-state"
import { createHostNode } from "../../src/runtime/tree-nodes"
import { createSpec } from "../../src/runtime/views"
import { createViewportChildren } from "../../src/runtime/viewport-children"
import {
  cellBox, hasNonWhitespace, hasTextInk, inkX, paragraphLineOffset,
} from "../../src/text/paragraph-geometry"
import type { ParagraphFragment, ParagraphLine } from "../../src/text/layout"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #48: ScrollStateAndViewportLifecycle
// Exhaustive BFS + targeted negative ablation controls over the unified
// 3-layer scroll & viewport architecture:
//   Layer 1 (`scroll.ts`): `ScrollController` request queue + revision-safe detach
//   Layer 2 (`DirectScrollCoordinator`): offset, `bounces`/overscroll, viewport refill
//   Layer 3 (`SharedCutoverState.directScrollSlots`): single per-handle presentation slot
// ─────────────────────────────────────────────────────────────────────────────

interface ScrollViewportState {
  readonly scrollPos: 0 | 1
  readonly coveragePos: 0 | 1
  readonly originShift: 0 | 1
  readonly bounces: boolean
  readonly overscroll: 0 | 1
  readonly pendingReq: boolean
  readonly slotSynced: boolean
  readonly syncedEff: number
  readonly controllerRev: 0 | 1 | 2
  readonly staleResetPending: boolean
  readonly controllerClobbered: boolean
}

type ScrollViewportEvent =
  | "wheelScroll"
  | "toggleBounces"
  | "enqueueRequest"
  | "toggleOrigin"
  | "syncAndPresent"
  | "tickSpring"
  | "reattachController"
  | "flushStaleReset"

interface ScrollViewportResult {
  readonly state: ScrollViewportState
  readonly handledRequest: boolean
  readonly refilledViewport: boolean
  readonly syncedPresentation: boolean
}

function expectedEff(s: Pick<ScrollViewportState, "scrollPos" | "overscroll" | "originShift">): number {
  return s.scrollPos + s.overscroll - s.originShift
}

function stepScrollViewport(s: ScrollViewportState, ev: ScrollViewportEvent): ScrollViewportResult {
  const idle = (state: ScrollViewportState): ScrollViewportResult => ({
    state,
    handledRequest: false,
    refilledViewport: false,
    syncedPresentation: false,
  })

  switch (ev) {
    case "wheelScroll": {
      if (s.scrollPos === 0) {
        return idle({ ...s, scrollPos: 1 })
      }
      // At scroll end: rubber-band only when `bounces` is enabled.
      return idle({ ...s, overscroll: s.bounces ? 1 : 0 })
    }

    case "toggleBounces": {
      const nextBounces = !s.bounces
      return idle({
        ...s,
        bounces: nextBounces,
        overscroll: nextBounces ? s.overscroll : 0,
      })
    }

    case "enqueueRequest": {
      if (s.controllerRev === 0) return idle(s)
      return idle({ ...s, pendingReq: true })
    }

    case "toggleOrigin": {
      return idle({ ...s, originShift: s.originShift === 0 ? 1 : 0 })
    }

    case "tickSpring": {
      if (s.overscroll === 0) return idle(s)
      return idle({ ...s, overscroll: 0 })
    }

    case "reattachController": {
      if (s.controllerRev === 0) {
        return idle({ ...s, controllerRev: 1, staleResetPending: false })
      }
      if (s.controllerRev === 1) {
        // Detaching rev 1 schedules a deferred reset while rev 2 attaches immediately.
        return idle({ ...s, controllerRev: 2, staleResetPending: true })
      }
      return idle(s)
    }

    case "flushStaleReset": {
      if (!s.staleResetPending) return idle(s)
      // Revision guard: rev 1's reset is a no-op once rev 2 has attached.
      const clobbered = s.controllerRev !== 1 ? false : false
      return idle({ ...s, staleResetPending: false, controllerClobbered: s.controllerClobbered || clobbered })
    }

    case "syncAndPresent": {
      const handledRequest = s.pendingReq
      const nextScrollPos: 0 | 1 = handledRequest ? 0 : s.scrollPos
      const nextOverscroll: 0 | 1 = handledRequest ? 0 : s.overscroll
      const refilledViewport = handledRequest || s.coveragePos !== nextScrollPos
      const nextCoveragePos: 0 | 1 = refilledViewport ? nextScrollPos : s.coveragePos
      const nextEff = expectedEff({
        scrollPos: nextScrollPos,
        overscroll: nextOverscroll,
        originShift: s.originShift,
      })
      return {
        state: {
          ...s,
          scrollPos: nextScrollPos,
          coveragePos: nextCoveragePos,
          overscroll: nextOverscroll,
          pendingReq: false,
          slotSynced: true,
          syncedEff: nextEff,
        },
        handledRequest,
        refilledViewport,
        syncedPresentation: true,
      }
    }
  }
}

const SCROLL_VIEWPORT_EVENTS: readonly ScrollViewportEvent[] = [
  "wheelScroll",
  "toggleBounces",
  "enqueueRequest",
  "toggleOrigin",
  "syncAndPresent",
  "tickSpring",
  "reattachController",
  "flushStaleReset",
]

function scrollViewportKey(s: ScrollViewportState): string {
  return [
    s.scrollPos,
    s.coveragePos,
    s.originShift,
    s.bounces ? 1 : 0,
    s.overscroll,
    s.pendingReq ? 1 : 0,
    s.slotSynced ? 1 : 0,
    s.syncedEff,
    s.controllerRev,
    s.staleResetPending ? 1 : 0,
    s.controllerClobbered ? 1 : 0,
  ].join("|")
}

function isSettledScrollState(s: ScrollViewportState): boolean {
  return (
    s.overscroll === 0 &&
    !s.pendingReq &&
    s.coveragePos === s.scrollPos &&
    s.slotSynced &&
    s.syncedEff === expectedEff(s)
  )
}

test("Formal Model #48 (ScrollStateAndViewportLifecycle): exhaustive BFS verifies single-authority scroll slot, viewport refill, overscroll, and revision-safe detach", () => {
  const initial: ScrollViewportState = {
    scrollPos: 0,
    coveragePos: 0,
    originShift: 0,
    bounces: false,
    overscroll: 0,
    pendingReq: false,
    slotSynced: false,
    syncedEff: 0,
    controllerRev: 0,
    staleResetPending: false,
    controllerClobbered: false,
  }

  const report = modelCheck<ScrollViewportState, ScrollViewportEvent, ScrollViewportResult>({
    name: "ScrollStateAndViewportLifecycle",
    initial,
    events: () => SCROLL_VIEWPORT_EVENTS,
    key: scrollViewportKey,
    step: stepScrollViewport,
    invariants: [
      {
        name: "SV-1_NoOverscrollWithoutBounces",
        check: s => s.bounces || s.overscroll === 0,
        fault: (from, ev, res) =>
          ev === "toggleBounces" && from.bounces && from.overscroll === 1
            ? { ...res, state: { ...res.state, bounces: false, overscroll: 1 } }
            : undefined,
      },
      {
        name: "SV-5_RevisionSafeControllerDetach",
        check: s => !s.controllerClobbered,
        fault: (from, ev, res) =>
          ev === "flushStaleReset" && from.staleResetPending && from.controllerRev === 2
            ? { ...res, state: { ...res.state, staleResetPending: false, controllerClobbered: true } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "SV-2_HandledRequestClearsOverscroll",
        check: (prev, ev, res) => {
          if (ev !== "syncAndPresent" || !prev.pendingReq) return true
          return res.handledRequest && !res.state.pendingReq && res.state.overscroll === 0
        },
        fault: (prev, ev, res) =>
          ev === "syncAndPresent" && prev.pendingReq && prev.overscroll === 1
            ? { ...res, state: { ...res.state, overscroll: 1 } }
            : undefined,
      },
      {
        name: "SV-3_SyncedPresentationMatchesResolvedMinusOrigin",
        check: (_prev, ev, res) => {
          if (ev !== "syncAndPresent") return true
          return res.syncedPresentation && res.state.slotSynced && res.state.syncedEff === expectedEff(res.state)
        },
        fault: (prev, ev, res) =>
          ev === "syncAndPresent" && prev.originShift === 1
            ? { ...res, state: { ...res.state, syncedEff: res.state.scrollPos + res.state.overscroll } }
            : undefined,
      },
      {
        name: "SV-4_ViewportRefillCoversVisibleAfterSync",
        check: (_prev, ev, res) => {
          if (ev !== "syncAndPresent") return true
          return res.state.coveragePos === res.state.scrollPos
        },
        fault: (prev, ev, res) =>
          ev === "syncAndPresent" && prev.coveragePos !== res.state.scrollPos
            ? { ...res, refilledViewport: false, state: { ...res.state, coveragePos: prev.coveragePos } }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "SV-6_SettlesOverscrollAndConvergesPresentation",
        when: s => !isSettledScrollState(s),
        goal: s => isSettledScrollState(s),
        fair: (s, ev) => (s.overscroll === 1 ? ev === "tickSpring" : ev === "syncAndPresent"),
        fault: (from, ev, res) =>
          ev === "tickSpring" && from.overscroll === 1
            ? { ...res, state: from }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
  expect(report.transitions).toBeGreaterThan(100)
  expect(report.controls.length).toBe(6)
})

test("SharedCutoverState.directScrollSlots unifies resolved, synced, and viewport presentation state with zero stale leaks", () => {
  const state = new SharedCutoverState()
  const tree = new FineTree()
  tree.mount(() => createHost("scroll", {}))
  const scrollNode = tree.root
  const handle = (0 << 8) | 1
  state.main.paintSynced = true
  state.main.islandNodes.add(scrollNode)

  // 1. Resolved offset write & read
  state.setDirectScrollResolved(handle, 40, 120)
  expect(state.getDirectScrollResolved(handle)?.resolvedX).toBe(40)
  expect(state.getDirectScrollResolved(handle)?.resolvedY).toBe(120)
  expect(state.getDirectScrollSynced(handle)).toBeUndefined()
  expect(state.needsDirectScrollBoxPaint(handle, 30, 100, 320, 240)).toBe(true)

  // 2. Sync effective presentation offset (after committedOrigin) + viewport
  state.syncDirectScrollPresentation(handle, scrollNode, 30, 100, 320, 240, true)
  const tupleRef = state.getDirectScrollSynced(handle)
  expect(tupleRef).toEqual([30, 100])
  expect(state.directSpatialChanged).toBe(true)
  expect(state.directScrollChanged).toBe(true)
  expect(state.scratchScrollGlyphRoots).toEqual([scrollNode])
  expect(state.needsDirectScrollBoxPaint(handle, 30, 100, 320, 240)).toBe(false)

  // 3. No-op sync on identical offset & viewport does not re-dirty
  state.directSpatialChanged = false
  state.directScrollChanged = false
  state.scratchScrollGlyphRoots.length = 0
  state.syncDirectScrollPresentation(handle, scrollNode, 30, 100, 320, 240, true)
  expect(state.directSpatialChanged).toBe(false)
  expect(state.directScrollChanged).toBe(false)
  expect(state.scratchScrollGlyphRoots).toEqual([])

  // 4. Viewport-only resize triggers glyph resync & needsBoxPaint without flipping scrollChanged
  expect(state.needsDirectScrollBoxPaint(handle, 30, 100, 360, 240)).toBe(true)
  state.syncDirectScrollPresentation(handle, scrollNode, 30, 100, 360, 240, true)
  expect(state.directScrollChanged).toBe(false)
  expect(state.scratchScrollGlyphRoots).toEqual([scrollNode])
  // In-place tuple stability (zero per-frame allocation)
  expect(state.getDirectScrollSynced(handle)).toBe(tupleRef)

  // 5. Custom-offset non-scroll host clear removes synced slot cleanly
  const layoutHandle = (0 << 8) | 2
  const layoutNode = createHostNode(createSpec("layout", {}))
  state.directScrollChanged = false
  state.syncDirectScrollPresentation(layoutHandle, layoutNode, -12, -24, 0, 0, false)
  expect(state.getDirectScrollSynced(layoutHandle)).toEqual([-12, -24])
  state.directScrollChanged = false
  state.clearDirectScrollPresentation(layoutHandle)
  expect(state.getDirectScrollSynced(layoutHandle)).toBeUndefined()
  expect(state.directScrollSlots.has(layoutHandle)).toBe(false)
  expect(state.directScrollChanged).toBe(true)

  // 6. ScrollController revision-safe detach (runtime verification of SV-5)
  const controller = createScrollController()
  let active1 = true
  const b1 = controller[attachScrollController](() => {}, () => active1)
  b1.publish(
    { offset: 50, maxOffset: 200, viewportHeight: 100, contentHeight: 300 },
    { offset: 0, maxOffset: 0, viewportWidth: 100, contentWidth: 100 },
    false,
  )
  expect(controller.metrics.get().offset).toBe(50)
  active1 = false
  const reset1 = b1.detach()
  expect(reset1).toBeDefined()
  const b2 = controller[attachScrollController](() => {}, () => true)
  b2.publish(
    { offset: 90, maxOffset: 200, viewportHeight: 100, contentHeight: 300 },
    { offset: 0, maxOffset: 0, viewportWidth: 100, contentWidth: 100 },
    false,
  )
  // Executing stale detach reset from attachment #1 MUST NOT clobber attachment #2.
  reset1!()
  expect(controller.metrics.get().offset).toBe(90)
  b2.detach()
  tree.dispose()
})

test("createViewportChildren rolls back atomically on row setup throw and For/Index share exact fallback lifecycle", () => {
  // 1. Transactional rollback in createViewportChildren
  let disposedKeys: string[] = []
  const tree = new FineTree()
  tree.mount(() => {
    const scroll = createHost("scroll", {})
    let shouldThrowOnKey: string | undefined
    const rows = createViewportChildren(scroll, (render: (item: string) => ReturnType<typeof createHost>, item: string, key) => {
      onCleanup(() => disposedKeys.push(String(key)))
      if (String(key) === shouldThrowOnKey) throw new Error("boom")
      return { child: render(item), data: item }
    })
    const render = (item: string) => createHost("rect", { id: item })
    rows.project(["a", "b", "c"], render, [{ key: "a", index: 0 }, { key: "b", index: 1 }], "col")
    expect(scroll.children.map(c => c.spec.props.id)).toEqual(["a", "b"])
    expect(disposedKeys).toEqual([])

    // Attempt window refill where "c" mounts then "d" throws -> "c" MUST be rolled back, ["a", "b"] preserved!
    shouldThrowOnKey = "d"
    expect(() =>
      rows.project(["a", "b", "c", "d"], render, [
        { key: "b", index: 1 },
        { key: "c", index: 2 },
        { key: "d", index: 3 },
      ], "col"),
    ).toThrow("boom")
    expect(scroll.children.map(c => c.spec.props.id)).toEqual(["a", "b"])
    expect(disposedKeys.sort()).toEqual(["c", "d"])
    return scroll
  })
  tree.dispose()
  expect(disposedKeys.sort()).toEqual(["a", "b", "c", "d"])

  // 2. Shared fallback lifecycle across For & Index (empty -> populated -> empty -> dispose)
  const [items, setItems] = createSignal<string[]>([])
  let forFallbackMounts = 0
  let forFallbackDisposes = 0
  let indexFallbackMounts = 0
  let indexFallbackDisposes = 0
  let listCol!: ReturnType<typeof createHost>
  const listTree = new FineTree()
  listTree.mount(() => {
    listCol = createHost("col", {})
    append(
      listCol,
      For({
        get each() { return items() },
        get fallback() {
          forFallbackMounts++
          onCleanup(() => { forFallbackDisposes++ })
          return createHost("rect", { id: "for-empty" })
        },
        children: item => createHost("rect", { id: `for-${item}` }),
      }),
      Index({
        get each() { return items() },
        get fallback() {
          indexFallbackMounts++
          onCleanup(() => { indexFallbackDisposes++ })
          return createHost("rect", { id: "index-empty" })
        },
        children: item => createHost("rect", { id: `index-${item()}` }),
      }),
    )
    return listCol
  })

  expect(forFallbackMounts).toBe(1)
  expect(indexFallbackMounts).toBe(1)
  expect(listCol.children.map(c => c.spec.props.id)).toEqual(["for-empty", "index-empty"])

  // Repeated empty updates reuse existing fallback branch without remounting.
  setItems([])
  expect(forFallbackMounts).toBe(1)
  expect(indexFallbackMounts).toBe(1)

  // Populating list retires both fallbacks cleanly.
  setItems(["x", "y"])
  expect(forFallbackDisposes).toBe(1)
  expect(indexFallbackDisposes).toBe(1)
  expect(listCol.children.map(c => c.spec.props.id)).toEqual(["for-x", "for-y", "index-x", "index-y"])

  // Emptying again mounts fresh fallbacks; dispose cleans them up.
  setItems([])
  expect(forFallbackMounts).toBe(2)
  expect(indexFallbackMounts).toBe(2)
  listTree.dispose()
  expect(forFallbackDisposes).toBe(2)
  expect(indexFallbackDisposes).toBe(2)
})

test("Tailwind class fold pipeline equivalence: mergeTwHostProps === unpackHostClassProps === unpackClassValue", () => {
  const tokenA: CompiledClassToken = {
    __sunglintTw: true,
    box: {
      padding: 8,
      opacity: { __sunglintVar: "--op", kind: "number", fallback: 0.5 },
      style: { fill: "surface", radius: 6, hover: { fill: "accent" } },
      transition: { colors: { durationMs: 120 } },
    },
    text: {
      color: "text",
      __font: { size: 14, weight: 600 },
    },
  }
  const tokenB: CompiledClassToken = {
    __sunglintTw: true,
    box: {
      paddingX: 12,
      style: { border: { width: 1, color: "border" } },
    },
    text: {
      color: "mutedText",
      __font: { size: 16 },
    },
  }
  const composed = composeClassValues([tokenA, tokenB])!

  // 1. Single ClassValue equivalence across both box & text channels
  for (const isText of [false, true]) {
    expect(unpackClassValue(composed, isText)).toEqual(mergeTwHostProps([composed], isText))
    expect(unpackClassValue(composed, isText, { "--op": 0.85 })).toEqual(
      mergeTwHostProps([composed, { vars: { "--op": 0.85 } }], isText),
    )
  }

  // 2. Host prop record equivalence (class + sibling props + vars)
  for (const isText of [false, true]) {
    const record = {
      class: composed,
      vars: { "--op": 0.75 },
      gap: 4,
      style: { radius: 10 },
    }
    expect(unpackHostClassProps(record, isText)).toEqual(mergeTwHostProps([record], isText))
  }

  // 3. Fast path returns original reference when no class/vars keys exist
  const plain = { gap: 8, width: 100 }
  expect(unpackHostClassProps(plain, false)).toBe(plain)
})

test("Co-located text/paragraph-geometry and structural equality helpers satisfy algebraic invariants", () => {
  const frag: ParagraphFragment = {
    text: "123",
    font: "14px sans-serif",
    x: 20,
    advance: 30,
    direction: "ltr",
    paintOffset: 1.5,
  }
  const line: ParagraphLine = {
    fragments: [frag],
    width: 60,
    y: 10,
    height: 18,
    baseline: 14,
    direction: "ltr",
    left: 0,
    right: 60,
  }

  // inkX includes tabular paintOffset
  expect(inkX(frag)).toBe(21.5)

  // hasTextInk elides ASCII space, NBSP, ZWSP; preserves visible ink
  expect(hasTextInk(" \t\r\n\u00a0\u200b")).toBe(false)
  expect(hasTextInk("  a  ")).toBe(true)
  expect(hasNonWhitespace(" \t\n")).toBe(false)
  expect(hasNonWhitespace(" x ")).toBe(true)

  // paragraphLineOffset LTR/RTL/center/insetLeft invariants
  expect(paragraphLineOffset(line, 100, "left", 10)).toBe(10)
  expect(paragraphLineOffset(line, 100, "center", 10)).toBe(25)
  expect(paragraphLineOffset(line, 100, "right", 10)).toBe(40)
  expect(paragraphLineOffset(line, 100, "end", 10)).toBe(40)
  const rtlLine: ParagraphLine = { ...line, direction: "rtl" }
  expect(paragraphLineOffset(rtlLine, 100, "start", 10)).toBe(40)
  expect(paragraphLineOffset(rtlLine, 100, "end", 10)).toBe(10)

  // cellBox stays clamped inside [insetLeft, width] x [0, height]
  const clipped = cellBox(line, frag, 10, 45, 22, 10)!
  expect(clipped).toEqual({ x: 30, y: 10, width: 15, height: 12 })
  expect(clipped.x).toBeGreaterThanOrEqual(10)
  expect(clipped.x + clipped.width).toBeLessThanOrEqual(45)
  expect(clipped.height).toBeLessThanOrEqual(line.height)

  // Structural equality laws: sameAffine & sameBox
  const m1 = [1, 0, 0, 1, 10, 20] as const
  const m2 = [1, 0, 0, 1, 10, 20] as const
  expect(sameAffine(m1, m2)).toBe(true)
  expect(sameAffine(undefined, undefined)).toBe(true)
  expect(sameAffine(undefined, m1)).toBe(false)
  expect(sameAffine(m1, undefined)).toBe(false)
  for (let i = 0; i < 6; i++) {
    const mutated: [number, number, number, number, number, number] = [...m1]
    mutated[i] += 1
    expect(sameAffine(m1, mutated)).toBe(false)
  }
  expect(sameBox({ x: 1, y: 2, width: 3, height: 4 }, { x: 1, y: 2, width: 3, height: 4 })).toBe(true)
  expect(sameBox({ x: 1, y: 2, width: 3, height: 4 }, { x: 1, y: 2, width: 3, height: 5 })).toBe(false)
  expect(sameBox(undefined, undefined)).toBe(true)
  expect(sameBox(undefined, { x: 0, y: 0, width: 0, height: 0 })).toBe(false)
})
