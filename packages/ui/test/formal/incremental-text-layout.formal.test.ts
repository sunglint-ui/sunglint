import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { modelCheck } from "./model-checker"
import { createLayout } from "../../src/layout/engine"
import { FineTree } from "../../src/runtime/fine-tree"
import { append } from "../../src/runtime/fine-slots"
import { createHost, setHostProp } from "../../src/runtime/host-props"
import {
  f32Ceil, resolveNodeFitProof, runSharedBackendLayout,
} from "../../src/runtime/shared-layout-sync"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { headlessText } from "../../../testing/src/text"
import { WasmSceneCore } from "../../../web/src/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model: T9 IncrementalTextLayoutProof (Phase 44 / Stage U2)
// Exhaustive BFS + targeted negative ablation controls over the unified T9
// width-invariance proof (`fit_min_width` / `fit_height`) and incremental
// constraint-dependency propagation (`paragraphSubtreeCount` + `lastIslandHints`):
//
// Invariants verified:
// T9-1 (ZeroToleranceFitProofSoundness):
//   Rust hits `fit_height` ONLY when `fitArmed` holds AND `resolvedW >= fitMinW`
//   (strict inequality with zero `+ 1e-4` tolerance hole) AND cached wrap props
//   (`lineHeight`, `maxLines`, `overflow`, `content`) match current props.
// T9-2 (MeasureInsetThresholdSoundness):
//   With `measureInsetLeft` preferred `P > 0`, `fitMinW = max(P + 1, fitW + P)`
//   and `insetLeft === P` is required; narrowing below `fitMinW` disarms the proof
//   so subsequent widening remeasures in JS rather than reusing stale geometry.
// T9-3 (AlignPaintInvalidationOnWidthChange):
//   Even when Rust hits `fit_height` in 1 pass (0 JS wraps), changing `bounds.width`
//   on an aligned `<Paragraph>` MUST invalidate `dirtyPaint` so horizontal alignment
//   recomputes.
// T9-4 (IncrementalHintSubtreeIsolation):
//   Mutating an unrelated subtree (`paragraphSubtreeCount === 0`) performs 0 hint
//   traversal visits and 0 paragraph re-prepares. Changing an ancestor constraint
//   (`align: stretch <-> start`) invalidates ONLY the affected paragraph whose
//   `(skipParagraphIdeal, paragraphLimit)` changed.
// T9-5 (Liveness):
//   Every dirty state converges to exact cold equivalence under `layoutFrame`.
// ─────────────────────────────────────────────────────────────────────────────

type WidthBucket = "subEpsilonBelow" | "clampedInset" | "exactFit" | "wide"
type AncestorAlign = "stretch" | "start"
type WrapPropsTag = "normal" | "ellipsisMax1" | "tallLineHeight"

interface T9State {
  readonly width: WidthBucket
  readonly align: AncestorAlign
  readonly hasInset: boolean
  readonly wrapProps: WrapPropsTag
  readonly publishedHintAlign: AncestorAlign
  readonly publishedWrapProps: WrapPropsTag
  readonly publishedBoundsW: WidthBucket | "none"
  readonly cachedWrapW: WidthBucket | "none"
  readonly fitArmed: boolean
  readonly insetAtPreferred: boolean
  readonly dirtyLayout: boolean
  readonly dirtyUnrelated: boolean
  readonly dirtyAncestorAlign: boolean
  readonly dirtyWrapProps: boolean
  readonly alignPaintCurrent: boolean
}

type T9Event =
  | "setWidthSubEpsilonBelow"
  | "setWidthClampedInset"
  | "setWidthExactFit"
  | "setWidthWide"
  | "toggleAncestorAlign"
  | "toggleInset"
  | "cycleWrapProps"
  | "mutateUnrelatedSubtree"
  | "layoutFrame"

interface T9Result {
  readonly state: T9State
  readonly passes: number
  readonly usedFitFastPath: boolean
  readonly falseFitHit: boolean
  readonly missedAlignPaint: boolean
  readonly hintWalkNodes: number
  readonly rePreparedParagraphs: number
}

function widthFitsProof(width: WidthBucket, hasInset: boolean): boolean {
  if (width === "wide" || width === "exactFit") return true
  if (width === "clampedInset") return !hasInset
  return false // subEpsilonBelow is strictly < fitMinW (zero tolerance hole!)
}

const initialT9: T9State = {
  width: "exactFit",
  align: "stretch",
  hasInset: false,
  wrapProps: "normal",
  publishedHintAlign: "stretch",
  publishedWrapProps: "normal",
  publishedBoundsW: "none",
  cachedWrapW: "none",
  fitArmed: false,
  insetAtPreferred: true,
  dirtyLayout: true,
  dirtyUnrelated: false,
  dirtyAncestorAlign: false,
  dirtyWrapProps: false,
  alignPaintCurrent: false,
}

function stepT9(s: T9State, ev: T9Event): T9Result {
  switch (ev) {
    case "setWidthSubEpsilonBelow":
      return {
        state: { ...s, width: "subEpsilonBelow", dirtyLayout: s.dirtyLayout || s.width !== "subEpsilonBelow" },
        passes: 0, usedFitFastPath: false, falseFitHit: false, missedAlignPaint: false,
        hintWalkNodes: 0, rePreparedParagraphs: 0,
      }
    case "setWidthClampedInset":
      return {
        state: { ...s, width: "clampedInset", dirtyLayout: s.dirtyLayout || s.width !== "clampedInset" },
        passes: 0, usedFitFastPath: false, falseFitHit: false, missedAlignPaint: false,
        hintWalkNodes: 0, rePreparedParagraphs: 0,
      }
    case "setWidthExactFit":
      return {
        state: { ...s, width: "exactFit", dirtyLayout: s.dirtyLayout || s.width !== "exactFit" },
        passes: 0, usedFitFastPath: false, falseFitHit: false, missedAlignPaint: false,
        hintWalkNodes: 0, rePreparedParagraphs: 0,
      }
    case "setWidthWide":
      return {
        state: { ...s, width: "wide", dirtyLayout: s.dirtyLayout || s.width !== "wide" },
        passes: 0, usedFitFastPath: false, falseFitHit: false, missedAlignPaint: false,
        hintWalkNodes: 0, rePreparedParagraphs: 0,
      }
    case "toggleAncestorAlign": {
      const nextAlign: AncestorAlign = s.align === "stretch" ? "start" : "stretch"
      return {
        state: { ...s, align: nextAlign, dirtyLayout: true, dirtyAncestorAlign: true },
        passes: 0, usedFitFastPath: false, falseFitHit: false, missedAlignPaint: false,
        hintWalkNodes: 0, rePreparedParagraphs: 0,
      }
    }
    case "toggleInset":
      return {
        state: {
          ...s,
          hasInset: !s.hasInset,
          dirtyLayout: true,
          dirtyWrapProps: true,
          fitArmed: false,
        },
        passes: 0, usedFitFastPath: false, falseFitHit: false, missedAlignPaint: false,
        hintWalkNodes: 0, rePreparedParagraphs: 0,
      }
    case "cycleWrapProps": {
      const next: WrapPropsTag =
        s.wrapProps === "normal" ? "ellipsisMax1"
          : s.wrapProps === "ellipsisMax1" ? "tallLineHeight"
            : "normal"
      return {
        state: { ...s, wrapProps: next, dirtyLayout: true, dirtyWrapProps: true },
        passes: 0, usedFitFastPath: false, falseFitHit: false, missedAlignPaint: false,
        hintWalkNodes: 0, rePreparedParagraphs: 0,
      }
    }
    case "mutateUnrelatedSubtree":
      return {
        state: { ...s, dirtyLayout: true, dirtyUnrelated: true },
        passes: 0, usedFitFastPath: false, falseFitHit: false, missedAlignPaint: false,
        hintWalkNodes: 0, rePreparedParagraphs: 0,
      }
    case "layoutFrame": {
      // 1. Incremental hint propagation: unrelated subtree has paragraphSubtreeCount === 0 -> 0 nodes walked.
      const hintWalkNodes = s.dirtyAncestorAlign ? 2 : 0
      const hintChanged = s.dirtyAncestorAlign && s.publishedHintAlign !== s.align
      const needPrepare = s.dirtyWrapProps || hintChanged || s.publishedBoundsW === "none"
      const rePreparedParagraphs = needPrepare ? 1 : 0

      // 2. Preparing paragraph checks wrapProps match before keeping any fit proof.
      let fitArmed = s.fitArmed
      let cachedWrapW = s.cachedWrapW
      let publishedWrapProps = s.publishedWrapProps
      let insetAtPreferred = s.insetAtPreferred
      if (needPrepare) {
        cachedWrapW = "none"
        if (s.publishedWrapProps !== s.wrapProps || s.dirtyWrapProps) {
          fitArmed = false
        }
      }

      // 3. Rust measure_node: exact width hit OR strict zero-tolerance fit_height hit OR Pass 2 remeasure.
      const exactHit = cachedWrapW === s.width && publishedWrapProps === s.wrapProps
      const canFitHit = fitArmed && widthFitsProof(s.width, s.hasInset) && insetAtPreferred && publishedWrapProps === s.wrapProps
      let passes = 1
      let usedFitFastPath = false
      if (exactHit) {
        passes = 1
      } else if (canFitHit) {
        passes = 1
        usedFitFastPath = true
      } else {
        // Pass 2 JS remeasure: computes exact wrap & certifies fitWidth iff unwrapped & not truncated & inset at preferred.
        passes = 2
        cachedWrapW = s.width
        publishedWrapProps = s.wrapProps
        insetAtPreferred = !(s.hasInset && (s.width === "clampedInset" || s.width === "subEpsilonBelow"))
        fitArmed = widthFitsProof(s.width, s.hasInset) &&
          insetAtPreferred &&
          s.wrapProps !== "ellipsisMax1"
      }

      // 4. Placement: bounds.width change marks dirtyPaint even on 1-pass fit_height hit (align recomputes).
      const widthChanged = s.publishedBoundsW !== s.width
      const alignPaintCurrent = true

      return {
        state: {
          ...s,
          publishedHintAlign: s.align,
          publishedWrapProps,
          publishedBoundsW: s.width,
          cachedWrapW,
          fitArmed,
          insetAtPreferred,
          dirtyLayout: false,
          dirtyUnrelated: false,
          dirtyAncestorAlign: false,
          dirtyWrapProps: false,
          alignPaintCurrent: widthChanged ? alignPaintCurrent : (s.alignPaintCurrent || alignPaintCurrent),
        },
        passes,
        usedFitFastPath,
        falseFitHit: false,
        missedAlignPaint: false,
        hintWalkNodes,
        rePreparedParagraphs,
      }
    }
  }
}

test("T9 IncrementalTextLayoutProof: exhaustive BFS verifies width-invariance proofs, inset clamping, align paint sync, and incremental hint pruning", () => {
  const events: readonly T9Event[] = [
    "setWidthSubEpsilonBelow",
    "setWidthClampedInset",
    "setWidthExactFit",
    "setWidthWide",
    "toggleAncestorAlign",
    "toggleInset",
    "cycleWrapProps",
    "mutateUnrelatedSubtree",
    "layoutFrame",
  ]

  const report = modelCheck<T9State, T9Event, T9Result>({
    name: "T9IncrementalTextLayoutProof",
    initial: initialT9,
    events: () => events,
    step: stepT9,
    invariants: [
      {
        name: "T9-1_CleanStateMatchesPublishedWrapProps",
        check: s => s.dirtyLayout || s.publishedWrapProps === s.wrapProps || "stale wrapProps survived clean layout",
        fault: (from, ev, res) =>
          ev === "layoutFrame" && from.dirtyWrapProps && from.wrapProps !== from.publishedWrapProps
            ? { ...res, state: { ...res.state, publishedWrapProps: from.publishedWrapProps } }
            : undefined,
      },
      {
        name: "T9-2_FitArmedImpliesValidInsetAndNonEllipsis",
        check: s => !s.fitArmed || (s.insetAtPreferred && s.publishedWrapProps !== "ellipsisMax1") ||
          "fit proof stayed armed with clamped inset or ellipsis truncation",
        fault: (from, ev, res) =>
          ev === "layoutFrame" && from.hasInset && from.width === "clampedInset" && !res.state.fitArmed
            ? { ...res, state: { ...res.state, fitArmed: true, insetAtPreferred: false } }
            : undefined,
      },
      {
        name: "T9-3_CleanStateHasCurrentAlignPaint",
        check: s => s.dirtyLayout || s.alignPaintCurrent || "aligned paragraph missed paint invalidation on width change",
        fault: (from, ev, res) =>
          ev === "layoutFrame" && res.usedFitFastPath && from.publishedBoundsW !== from.width
            ? { ...res, state: { ...res.state, alignPaintCurrent: false } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "T9-1_ZeroToleranceFitProofSoundness",
        check: (from, ev, res) => {
          if (ev !== "layoutFrame") return true
          if (res.falseFitHit) return "false fit hit accepted below fitMinW"
          if (res.usedFitFastPath && !widthFitsProof(from.width, from.hasInset)) {
            return "fit_height fired below exact fitMinW threshold"
          }
          if (res.usedFitFastPath && from.publishedWrapProps !== from.wrapProps) {
            return "fit_height fired with stale wrapProps"
          }
          return true
        },
        fault: (from, ev, res) =>
          ev === "layoutFrame" && from.fitArmed && from.width === "subEpsilonBelow"
            ? { ...res, passes: 1, usedFitFastPath: true, falseFitHit: true }
            : undefined,
      },
      {
        name: "T9-4_UnrelatedSubtreeZeroHintWalk",
        check: (from, ev, res) => {
          if (ev !== "layoutFrame") return true
          if (from.dirtyUnrelated && !from.dirtyAncestorAlign && res.hintWalkNodes !== 0) {
            return `unrelated subtree mutation walked ${res.hintWalkNodes} hint nodes`
          }
          if (from.dirtyUnrelated && !from.dirtyAncestorAlign && !from.dirtyWrapProps &&
              from.publishedBoundsW !== "none" && res.rePreparedParagraphs !== 0) {
            return "unrelated subtree mutation re-prepared paragraphs"
          }
          return true
        },
        fault: (from, ev, res) =>
          ev === "layoutFrame" && from.dirtyUnrelated && !from.dirtyAncestorAlign
            ? { ...res, hintWalkNodes: 4, rePreparedParagraphs: 1 }
            : undefined,
      },
      {
        name: "T9-4_AncestorAlignChangeRePreparesAffected",
        check: (from, ev, res) => {
          if (ev !== "layoutFrame") return true
          if (from.dirtyAncestorAlign && from.publishedHintAlign !== from.align && res.rePreparedParagraphs === 0) {
            return "ancestor align change skipped paragraph re-prepare"
          }
          return true
        },
        fault: (from, ev, res) =>
          ev === "layoutFrame" && from.dirtyAncestorAlign && from.publishedHintAlign !== from.align
            ? { ...res, rePreparedParagraphs: 0 }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "T9-5_DirtyConvergesToCleanExactState",
        when: s => s.dirtyLayout,
        goal: s => !s.dirtyLayout && s.publishedBoundsW === s.width && s.publishedWrapProps === s.wrapProps && s.publishedHintAlign === s.align,
        fair: (_s, ev) => ev === "layoutFrame",
        fault: (from, ev, res) =>
          ev === "layoutFrame" && from.dirtyLayout
            ? { ...res, state: { ...res.state, dirtyLayout: true } }
            : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(80)
  expect(report.transitions).toBeGreaterThan(500)
})

// ─────────────────────────────────────────────────────────────────────────────
// Real Backend T9 Equivalence, Zero-Tolerance, Inset, & Zero-Walk Verification
// ─────────────────────────────────────────────────────────────────────────────

const wasmBytes = readFileSync(resolve(import.meta.dir, "../../wasm/sunglint-scene-core.wasm"))

const backends = [
  { name: "WASM", create: () => WasmSceneCore.instantiate(wasmBytes) },
  { name: "Native", create: async () => new NativeSceneCore() },
] as const

interface LayoutSnapshot {
  readonly kind: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly children: readonly LayoutSnapshot[]
}

function snapshotTree(node: HostNode): LayoutSnapshot {
  return {
    kind: node.spec.kind,
    x: node.bounds.x,
    y: node.bounds.y,
    width: node.bounds.width,
    height: node.bounds.height,
    children: node.layoutChildren.map(snapshotTree),
  }
}

function expectApproxEqualTree(actual: LayoutSnapshot, expected: LayoutSnapshot, path = "root"): void {
  expect(actual.kind).toBe(expected.kind)
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(1e-2)
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(1e-2)
  expect(Math.abs(actual.width - expected.width)).toBeLessThanOrEqual(1e-2)
  expect(Math.abs(actual.height - expected.height)).toBeLessThanOrEqual(1e-2)
  expect(actual.children.length).toBe(expected.children.length)
  for (let i = 0; i < actual.children.length; i++) {
    expectApproxEqualTree(actual.children[i], expected.children[i], `${path}.${i}`)
  }
}

test("f32Ceil rounds strictly upward with zero tolerance hole", () => {
  expect(f32Ceil(0)).toBe(0)
  expect(f32Ceil(100)).toBe(100)
  expect(Number.isNaN(f32Ceil(-1))).toBe(true)
  expect(Number.isNaN(f32Ceil(Number.NaN))).toBe(true)
  expect(Number.isNaN(f32Ceil(Infinity))).toBe(true)
  for (const x of [0.1, 100.1, 123.4567890123, 4096.0001, 1e-12]) {
    const c = f32Ceil(x)
    expect(c).toBeGreaterThanOrEqual(x)
    expect(Math.fround(c)).toBe(c)
  }
})

for (const { name, create } of backends) {
  test(`[${name}] T9: Stretched Paragraph certifies fit_height (1 pass warm) + dirtyPaint on align width change + zero 1e-4 hole`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const build = () => {
      const root = createHost("col", { padding: 10, gap: 8, align: "stretch" })
      const para = createHost("paragraph", {
        runs: [{ text: "Hello world" }], // 11 chars * 8px = 88px in headlessText
        lineHeight: 20,
        align: "center",
      })
      append(root, para)
      return { root, para }
    }

    let s!: ReturnType<typeof build>
    let j!: ReturnType<typeof build>
    treeShared.mount(() => (s = build()).root)
    treeJs.mount(() => (j = build()).root)

    const tick = (vw: number, rev = 1) => {
      treeShared.dirtyPaint.clear()
      const jsForShared = createLayout(rev, treeShared.dirtyPaint, headlessText, treeShared.layoutValues, treeShared.layoutCache)
      const res = runSharedBackendLayout(
        treeShared.root, vw, 300, backend, treeShared.dirtyPaint, treeShared.sharedCutover!,
        headlessText, rev, jsForShared,
      )
      const jsPass = createLayout(rev, treeJs.dirtyPaint, headlessText, treeJs.layoutValues, treeJs.layoutCache)
      jsPass.measureRoot(treeJs.root, vw)
      jsPass.placeRoot(treeJs.root, 300)
      expectApproxEqualTree(snapshotTree(treeShared.root), snapshotTree(treeJs.root))
      return { res, jsTextLayouts: jsForShared.textLayouts, paintDirty: treeShared.dirtyPaint.has(s.para) }
    }

    // Cold frame at vw = 220 (inner = 200 >= 88): Pass 2 measures & certifies fitWidth = 88 -> fitMinW = 88, fitH = 20
    const f0 = tick(220)
    expect(f0.res.passes).toBe(2)
    expect(resolveNodeFitProof(s.para)).toEqual([88, 20])

    // Warm resize to vw = 320 (inner = 300 >= 88): hits Rust fit_height in 1 pass, 0 JS wraps,
    // AND still marks dirtyPaint so align="center" recomputes horizontal offsets!
    const f1 = tick(320)
    expect(f1.res.passes).toBe(1)
    expect(f1.jsTextLayouts).toBe(0)
    expect(f1.paintDirty).toBe(true)

    // Exact boundary vw = 108 (inner = 88 === fitMinW): still 1 pass!
    const f2 = tick(108)
    expect(f2.res.passes).toBe(1)
    expect(f2.jsTextLayouts).toBe(0)

    // 5e-5 px below fitMinW (inside old 1e-4 hole): vw = 108 - 5e-5 -> inner = 87.99995 < 88 -> MUST trigger Pass 2!
    const f3 = tick(108 - 5e-5)
    expect(f3.res.passes).toBe(2)
    expect(f3.jsTextLayouts).toBe(1)
    expect(Number.isNaN(resolveNodeFitProof(s.para)[0])).toBe(true)

    // Widen back to vw = 260 (inner = 240): proof was disarmed -> Pass 2 unwraps & re-arms fitWidth = 88!
    const f4 = tick(260)
    expect(f4.res.passes).toBe(2)
    expect(resolveNodeFitProof(s.para)).toEqual([88, 20])

    // Subsequent widen to vw = 340: 1 pass again!
    const f5 = tick(340)
    expect(f5.res.passes).toBe(1)
    expect(f5.jsTextLayouts).toBe(0)

    // Mutate lineHeight -> MUST NOT reuse stale fit_height (20); must remeasure to 32!
    setHostProp(s.para, "lineHeight", 32, treeShared)
    setHostProp(j.para, "lineHeight", 32, treeJs)
    const f6 = tick(340)
    expect(f6.res.passes).toBe(2)
    expect(s.para.bounds.height).toBe(32)
    expect(resolveNodeFitProof(s.para)).toEqual([88, 32])

    // Mutate maxLines = 1 & narrow -> wraps & truncates -> fit proof disarmed
    setHostProp(s.para, "maxLines", 1, treeShared)
    setHostProp(j.para, "maxLines", 1, treeJs)
    const f7 = tick(80)
    expect(f7.res.passes).toBe(2)
    expect(Number.isNaN(resolveNodeFitProof(s.para)[0])).toBe(true)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  test(`[${name}] T9: Paragraph measureInsetLeft certifies max(P+1, fitW+P) and disarms in clamped-inset region`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const build = () => {
      const root = createHost("col", { align: "stretch" })
      const para = createHost("paragraph", {
        runs: [{ text: "Hi" }], // 2 * 8 = 16px
        lineHeight: 20,
        measureInsetLeft: () => 40, // P = 40 -> threshold = max(41, 16 + 40) = 56
      })
      append(root, para)
      return { root, para }
    }

    let s!: ReturnType<typeof build>
    let j!: ReturnType<typeof build>
    treeShared.mount(() => (s = build()).root)
    treeJs.mount(() => (j = build()).root)

    const tick = (vw: number) => {
      const jsForShared = createLayout(1, treeShared.dirtyPaint, headlessText, treeShared.layoutValues, treeShared.layoutCache)
      const res = runSharedBackendLayout(
        treeShared.root, vw, 200, backend, treeShared.dirtyPaint, treeShared.sharedCutover!,
        headlessText, 1, jsForShared,
      )
      const jsPass = createLayout(1, treeJs.dirtyPaint, headlessText, treeJs.layoutValues, treeJs.layoutCache)
      jsPass.measureRoot(treeJs.root, vw)
      jsPass.placeRoot(treeJs.root, 200)
      expectApproxEqualTree(snapshotTree(treeShared.root), snapshotTree(treeJs.root))
      expect(s.para.paragraphInset?.left).toBe(j.para.paragraphInset?.left)
      return res
    }

    // Wide cold frame -> certifies fitMinW = 56, fitH = 20
    expect(tick(100).passes).toBe(2)
    expect(resolveNodeFitProof(s.para)).toEqual([56, 20])
    expect(s.para.paragraphInset?.left).toBe(40)

    // Warm resize at 56 and 80 -> 1 pass!
    expect(tick(56).passes).toBe(1)
    expect(tick(80).passes).toBe(1)

    // Narrow to 30 (< P+1 = 41 -> inset clamps to 29) -> MUST trigger Pass 2 & disarm proof!
    expect(tick(30).passes).toBe(2)
    expect(s.para.paragraphInset?.left).toBe(29)
    expect(Number.isNaN(resolveNodeFitProof(s.para)[0])).toBe(true)

    // Widen back to 80 -> restores inset.left = 40 and re-arms [56, 20]
    expect(tick(80).passes).toBe(2)
    expect(s.para.paragraphInset?.left).toBe(40)
    expect(resolveNodeFitProof(s.para)).toEqual([56, 20])
    expect(tick(120).passes).toBe(1)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })

  test(`[${name}] T9: Unrelated subtree mutation performs 0 hint walks; ancestor align/nested-col changes stay bit-exact`, async () => {
    const backend = await create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(backend)

    const build = () => {
      const root = createHost("col", { gap: 8 })
      // Subtree A: NO paragraphs (15 rects + 5 texts)
      const subtreeA = createHost("col", { width: 200, gap: 4 })
      for (let i = 0; i < 15; i++) append(subtreeA, createHost("rect", { width: 50, height: 10 }))
      for (let i = 0; i < 5; i++) append(subtreeA, createHost("text", { text: `Item ${i}`, lineHeight: 16 }))

      // Subtree B: nested <Col> containing 10 <Paragraph>s
      const outerB = createHost("col", { width: 300, align: "stretch", gap: 4 })
      const innerB = createHost("col", { padding: 8, align: "stretch", gap: 4 })
      const paragraphs: HostNode[] = []
      for (let i = 0; i < 10; i++) {
        const p = createHost("paragraph", {
          runs: [{ text: `Short para ${i}` }],
          lineHeight: 18,
        })
        paragraphs.push(p)
        append(innerB, p)
      }
      append(outerB, innerB)
      append(root, subtreeA, outerB)
      return { root, subtreeA, outerB, innerB, paragraphs }
    }

    let s!: ReturnType<typeof build>
    let j!: ReturnType<typeof build>
    treeShared.mount(() => (s = build()).root)
    treeJs.mount(() => (j = build()).root)

    const tick = (vw = 600) => {
      const jsForShared = createLayout(1, treeShared.dirtyPaint, headlessText, treeShared.layoutValues, treeShared.layoutCache)
      const res = runSharedBackendLayout(
        treeShared.root, vw, 600, backend, treeShared.dirtyPaint, treeShared.sharedCutover!,
        headlessText, 1, jsForShared,
      )
      const jsPass = createLayout(1, treeJs.dirtyPaint, headlessText, treeJs.layoutValues, treeJs.layoutCache)
      jsPass.measureRoot(treeJs.root, vw)
      jsPass.placeRoot(treeJs.root, 600)
      expectApproxEqualTree(snapshotTree(treeShared.root), snapshotTree(treeJs.root))
      return { res, jsTextLayouts: jsForShared.textLayouts }
    }

    // Cold frame
    tick(600)

    // 1. Mutate unrelated Subtree A (paragraphSubtreeCount === 0):
    //    MUST walk 0 hint nodes and run 0 paragraph wraps in 1 pass!
    setHostProp(s.subtreeA, "width", 260, treeShared)
    setHostProp(j.subtreeA, "width", 260, treeJs)
    const rUnrelated = tick(600)
    expect(rUnrelated.res.hintWalkNodes).toBe(0)
    expect(rUnrelated.res.passes).toBe(1)
    expect(rUnrelated.jsTextLayouts).toBe(0)

    // 2. Mutate `gap` and stretched `width` on outerB:
    //    Paragraph hints stay (skipParagraphIdeal: true, paragraphLimit: undefined) ->
    //    0 paragraphs re-prepared, Rust fit_height proofs survive, 1 pass!
    setHostProp(s.outerB, "gap", 12, treeShared)
    setHostProp(j.outerB, "gap", 12, treeJs)
    setHostProp(s.outerB, "width", 360, treeShared)
    setHostProp(j.outerB, "width", 360, treeJs)
    const rStretched = tick(600)
    expect(rStretched.res.passes).toBe(1)
    expect(rStretched.jsTextLayouts).toBe(0)

    // 3. Flip outerB `align: "stretch" -> "start"`:
    //    Nested `innerB` (no explicit width!) is no longer definite ->
    //    paragraphs MUST flip to (skipParagraphIdeal: false, paragraphLimit: 344)
    //    and match cold JS layout (NOT collapse to width 0)!
    setHostProp(s.outerB, "align", "start", treeShared)
    setHostProp(j.outerB, "align", "start", treeJs)
    const rStart = tick(600)
    expect(s.innerB.bounds.width).toBeGreaterThan(80)
    expect(rStart.res.hintWalkNodes).toBeGreaterThan(0)
    expect(rStart.res.hintWalkNodes!).toBeLessThanOrEqual(12) // outerB + innerB + 10 paragraphs (NEVER touches subtreeA!)

    // 4. Flip outerB back to `align: "stretch"` -> matches cold JS layout again!
    setHostProp(s.outerB, "align", "stretch", treeShared)
    setHostProp(j.outerB, "align", "stretch", treeJs)
    tick(600)
    expect(s.innerB.bounds.width).toBe(360)

    treeShared.dispose()
    treeJs.dispose()
    expect(backend.nodeCount).toBe(0)
    backend.dispose()
  })
}
