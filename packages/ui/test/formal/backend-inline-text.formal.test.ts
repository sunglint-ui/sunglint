import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import { createLayout } from "../../src/layout/engine"
import { fallbackTheme } from "../../src/render/theme"
import { ClusterLayout } from "../../src/text/cluster-layout"
import { ClusterRenderer } from "../../src/render/text/cluster-renderer"
import type { GlyphMetrics } from "../../src/text/metrics"
import { FineTree } from "../../src/runtime/fine-tree"
import { append } from "../../src/runtime/fine-slots"
import { createHost } from "../../src/runtime/host-props"
import { createHostNode, type HostNode, type OverlayNode } from "../../src/runtime/tree-nodes"
import { createSpec } from "../../src/runtime/views"
import {
  createDefaultSharedSceneBackend, defaultSceneWasmUrl, loadDefaultWasmSceneModule, setDefaultWasmSceneModule,
  type WasmSceneCore,
} from "../../src/runtime/scene-wasm"
import { runSharedDirectDrawFrame, SharedCutoverState } from "../../src/runtime/shared-layout-cutover"
import { runSharedOverlayLayout } from "../../src/runtime/shared-layout-sync"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { headlessText } from "../../../testing/src/text"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #47 (Track 1 Narrowed): BackendGlyphPublicationAndDisposal
// Exhaustive BFS + targeted negative ablation controls over the unified
// single-channel host glyph publication contract (`CMD_SET_NODE_GLYPHS`)
// shared identically by `WasmSceneCore` and `NativeSceneCore` after Track 1
// retired the cross-heap WASM inline text bridge:
//
//   B1 (SingleChannelHostGlyphPublication):
//     Both Web (`WasmSceneCore`) and Native (`NativeSceneCore`) publish visible
//     text strictly through `CMD_SET_NODE_GLYPHS` with zero dual-tier inline
//     fallback branches.
//   B2 (VisibilityCullingReclaimsGlyphs):
//     Offscreen or zero-sized text nodes release retained glyph runs and issue
//     `CMD_CLEAR_NODE_GLYPHS` so atlas refcounts return to 0.
//   B3 (DisposeConservationAndRejection):
//     Disposing the backend releases all retained glyphs (`glyphsHeld === false`)
//     and rejects further layout/draw mutations without mutating state.
// ─────────────────────────────────────────────────────────────────────────────

type BackendKind = "wasm" | "native"

interface GlyphPubState {
  readonly backend: BackendKind
  readonly visible: boolean
  readonly hasContent: boolean
  readonly glyphsHeld: boolean
  readonly disposed: boolean
}

type GlyphPubEvent =
  | "toggleVisible"
  | "toggleContent"
  | "syncAndEmit"
  | "disposeBackend"

interface GlyphPubResult {
  readonly state: GlyphPubState
  readonly emitted: boolean
  readonly cleared: boolean
}

function stepGlyphPub(s: GlyphPubState, ev: GlyphPubEvent): GlyphPubResult {
  const idle = (next: GlyphPubState): GlyphPubResult => ({
    state: next,
    emitted: false,
    cleared: false,
  })
  if (s.disposed) return idle(s)

  switch (ev) {
    case "toggleVisible":
      return idle({ ...s, visible: !s.visible })
    case "toggleContent":
      return idle({ ...s, hasContent: !s.hasContent })
    case "disposeBackend":
      return {
        state: { ...s, glyphsHeld: false, disposed: true },
        emitted: false,
        cleared: s.glyphsHeld,
      }
    case "syncAndEmit": {
      if (!s.visible || !s.hasContent) {
        return {
          state: { ...s, glyphsHeld: false },
          emitted: true,
          cleared: s.glyphsHeld,
        }
      }
      return {
        state: { ...s, glyphsHeld: true },
        emitted: true,
        cleared: false,
      }
    }
  }
}

const EVENTS: readonly GlyphPubEvent[] = ["toggleVisible", "toggleContent", "syncAndEmit", "disposeBackend"]

for (const backend of ["wasm", "native"] as const) {
  test(`BackendGlyphPublicationAndDisposal (${backend}): exhaustive BFS verifies single-channel CMD_SET_NODE_GLYPHS publication, offscreen culling release, and disposal conservation`, () => {
    const initial: GlyphPubState = {
      backend,
      visible: true,
      hasContent: true,
      glyphsHeld: false,
      disposed: false,
    }

    const report = modelCheck<GlyphPubState, GlyphPubEvent, GlyphPubResult>({
      name: `BackendGlyphPublicationAndDisposal(${backend})`,
      initial,
      key: s => `${s.backend}|${Number(s.visible)}|${Number(s.hasContent)}|${Number(s.glyphsHeld)}|${Number(s.disposed)}`,
      events: () => EVENTS,
      step: stepGlyphPub,
      invariants: [
        {
          name: "B3-disposed-holds-zero-glyphs",
          check: s => !s.disposed || !s.glyphsHeld,
          fault: (from, ev, res) =>
            ev === "disposeBackend" && from.glyphsHeld
              ? { ...res, state: { ...res.state, glyphsHeld: true } }
              : undefined,
        },
      ],
      transitionInvariants: [
        {
          name: "B1-visible-content-emits-host-glyphs",
          check: (from, ev, res) =>
            ev !== "syncAndEmit" || from.disposed || !from.visible || !from.hasContent || (res.emitted && res.state.glyphsHeld),
          fault: (from, ev, res) =>
            ev === "syncAndEmit" && !from.disposed && from.visible && from.hasContent
              ? { ...res, state: { ...res.state, glyphsHeld: false } }
              : undefined,
        },
        {
          name: "B2-offscreen-or-empty-clears-retained-glyphs",
          check: (from, ev, res) =>
            ev !== "syncAndEmit" || from.disposed || (from.visible && from.hasContent) || (!res.state.glyphsHeld && res.cleared === from.glyphsHeld),
          fault: (from, ev, res) =>
            ev === "syncAndEmit" && !from.disposed && (!from.visible || !from.hasContent) && from.glyphsHeld
              ? { ...res, state: { ...res.state, glyphsHeld: true }, cleared: false }
              : undefined,
        },
      ],
    })

    expect(report.states).toBe(12)
    expect(report.controls.length).toBe(3)
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// Contract & Runtime Integration Tests: SharedSceneBackend + WASM Loader + Unified Text
// ─────────────────────────────────────────────────────────────────────────────

test("SharedSceneBackend mandatory contract holds identically on WasmSceneCore and NativeSceneCore, and disposed layoutOverlay throws", () => {
  const backends: readonly [string, SharedSceneBackend][] = [
    ["WasmSceneCore", createDefaultSharedSceneBackend()],
    ["NativeSceneCore", new NativeSceneCore()],
  ]

  const requiredMethods: readonly (keyof SharedSceneBackend)[] = [
    "allocNode", "freeNode", "isAlive", "appendChild", "insertBefore", "removeChild",
    "markDirty", "setIslandMetrics", "invalidateIslandMetrics",
    "chunkViews", "tickFrame", "allocNodesBatch", "commitCommands", "commitAndTick",
    "layoutOverlay", "layoutSubtree", "emitDrawTables", "markDirectDrawFullUpload",
    "hitTest", "locateNodePoint", "queryNodeWorldBounds", "queryOverlayPaintedBounds", "queryCompositionState",
    "queryNodeSpatial", "computeNodeSpatial", "queryRelativeMatrix", "queryDragRegions", "queryDamageRects", "dispose",
  ]

  for (const [, b] of backends) {
    for (const m of requiredMethods) {
      expect(typeof b[m]).toBe("function")
    }
    b.markDirectDrawFullUpload()
    b.dispose()
    expect(b.disposed).toBe(true)

    const ovRoot = createHostNode(createSpec("col", {}))
    const ovPanel = createHostNode(createSpec("rect", {}))
    const ovBackdrop = createHostNode(createSpec("rect", {}))
    const ov: OverlayNode = {
      kind: "overlay",
      spec: { kind: "overlay", props: { open: true, placement: { kind: "center" } } },
      root: ovRoot,
      panel: ovPanel,
      backdrop: ovBackdrop,
      children: [ovRoot, ovPanel, ovBackdrop],
    }
    expect(() =>
      runSharedOverlayLayout(
        ov,
        { x: 0, y: 0, width: 400, height: 300 },
        { kind: "center" },
        undefined,
        b,
        undefined,
        new SharedCutoverState(),
        headlessText,
        1,
        undefined,
        false,
      ),
    ).toThrow("SharedSceneBackend is disposed.")
  }
})

test("WasmSceneCore default URL/module loader caches module and isolates sibling backends across setDefaultWasmSceneModule", () => {
  const url = defaultSceneWasmUrl()
  expect(url).toBeDefined()
  expect(url!.href.endsWith("/wasm/sunglint-scene-core.wasm")).toBe(true)

  const mod1 = loadDefaultWasmSceneModule()
  const mod2 = loadDefaultWasmSceneModule()
  expect(mod2).toBe(mod1)

  const a: WasmSceneCore = createDefaultSharedSceneBackend()
  const b: WasmSceneCore = createDefaultSharedSceneBackend()
  const ha = a.allocNode("rect")
  expect(a.nodeCount).toBe(1)
  expect(b.nodeCount).toBe(0)
  a.freeNode(ha)
  a.dispose()
  b.dispose()

  // Re-registering module invalidates cached shared instance cleanly without breaking subsequent creation
  setDefaultWasmSceneModule(mod1)
  const c = createDefaultSharedSceneBackend()
  expect(c.disposed).toBe(false)
  c.dispose()
})

test("Single-channel DirectDraw text emission publishes ASCII, Unicode, and maxLines nodes uniformly via CMD_SET_NODE_GLYPHS and releases all atlas refs on dispose", () => {
  const backend = createDefaultSharedSceneBackend()
  const tree = new FineTree()
  tree.attachSharedBackend(backend)
  const theme = { get: () => fallbackTheme }

  const makeMetrics = (s: string): GlyphMetrics => ({
    width: s.length * 8,
    actualBoundingBoxLeft: 0,
    actualBoundingBoxRight: s.length * 8,
    actualBoundingBoxAscent: 10,
    actualBoundingBoxDescent: 3,
    fontBoundingBoxAscent: 10,
    fontBoundingBoxDescent: 3,
  })
  const clusterLayout = new ClusterLayout((_font, slice) => makeMetrics(slice))
  const liveRefs = new Map<number, number>()
  const rasterizer = new ClusterRenderer({
    maxTextureDimension2D: 256,
    layout: clusterLayout,
    upload() {
      const id = 1
      liveRefs.set(id, (liveRefs.get(id) ?? 0) + 1)
      return {
        id,
        uv: [0.1, 0.2, 0.8, 0.9],
        release() {
          const prev = liveRefs.get(id) ?? 0
          if (prev <= 1) liveRefs.delete(id)
          else liveRefs.set(id, prev - 1)
        },
      }
    },
  })

  let asciiNode!: HostNode
  let unicodeNode!: HostNode
  let boundedNode!: HostNode
  tree.mount(() => {
    const col = createHost("col", { gap: 4 })
    asciiNode = createHost("text", { text: "alpha beta alpha beta", lineHeight: 16 })
    unicodeNode = createHost("text", { text: "你好世界 hello", lineHeight: 16 })
    boundedNode = createHost("text", { text: "alpha beta gamma", lineHeight: 16, maxLines: 1 })
    append(col, asciiNode, unicodeNode, boundedNode)
    return col
  })

  const js1 = createLayout(1, tree.dirtyPaint, headlessText, tree.layoutValues, tree.layoutCache, backend)
  const f1 = runSharedDirectDrawFrame(
    tree.root, 320, 200, true, backend, theme, tree.sharedCutover!, tree.layoutValues,
    headlessText, 1, rasterizer, 1, js1, tree.dirtyPaint, false,
  )
  tree.dirtyPaint.clear()

  const cut = tree.sharedCutover!
  expect(cut.directTextGlyphs.has(asciiNode.sharedHandle!)).toBe(true)
  expect(cut.directTextGlyphs.has(unicodeNode.sharedHandle!)).toBe(true)
  expect(cut.directTextGlyphs.has(boundedNode.sharedHandle!)).toBe(true)
  expect(f1.draw.quadCount).toBeGreaterThan(20)
  expect(f1.draw.batches.length).toBe(1)

  // Reflow at narrower width updates glyph runs cleanly in single draw pass
  const js2 = createLayout(1, tree.dirtyPaint, headlessText, tree.layoutValues, tree.layoutCache, backend)
  const f2 = runSharedDirectDrawFrame(
    tree.root, 120, 200, true, backend, theme, tree.sharedCutover!, tree.layoutValues,
    headlessText, 1, rasterizer, 1, js2, tree.dirtyPaint, false,
  )
  expect(f2.draw.quadCount).toBeGreaterThan(20)
  expect(f2.draw.batches.length).toBe(1)

  tree.dispose()
  rasterizer.dispose()
  backend.dispose()
  expect(liveRefs.size).toBe(0)
})
