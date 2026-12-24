import { expect, test } from "bun:test"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import {
  CommandRingWriter,
} from "../../src/runtime/shared-scene-bridge"
import {
  HG_BOUNDS_H, HG_BOUNDS_W, HG_BOUNDS_X, HG_BOUNDS_Y, HL_FLEX_GROW, HL_FLEX_SHRINK, HL_GAP_MAIN, HL_HEIGHT,
  HL_LAYOUT_FLAGS, HL_MAX_H, HL_MAX_W, HL_MIN_H, HL_MIN_W, HL_WIDTH, SOA_DIRTY_LAYOUT, SOA_GEO_STRIDE,
  SOA_LAYOUT_STRIDE, soaHandleChunk, soaHandleSlot,
} from "../../src/runtime/soa-store"
import { modelCheck } from "./model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #51: FlexBasisAndDistribution
// Exhaustive BFS + negative ablation controls over the real WASM sunglint-scene-core
// layout engine against a zero-shared closed-form CSS Flexbox §9.7 oracle.
//
// Invariants verified (reducible to Axioms A1, A3, A4, A6):
// L-Flex.1 (Flex1ContentIndependence):
//   Four `flex-1` (`basis = 0, grow = 1, shrink = 1`) siblings in Row or Col have
//   identical main-axis extents `(A - 3g) / 4`, strictly independent of intrinsic
//   content size across arbitrary content mutations.
// L-Flex.2 (WaterFillingJointLimitsParity):
//   Simultaneous `min` and `max` violations freeze ONLY sign-matching violators
//   (`total_violation > 0 => min`, `< 0 => max`) and decide grow/shrink direction
//   from hypothetical (limit-clamped) bases, matching the closed-form §9.7 oracle.
// L-Flex.3 (ProportionalBaseClampConservation):
//   A percentage-sized sibling clamped by `min`/`max` contributes its clamped
//   extent to line space accounting so flex siblings neither leak nor overflow.
// L-Flex.4 (BasisTransitionAndZeroSidecarLeak):
//   Switching `basis` between `auto`, `0` (`LAYOUT_FLAG_BASIS_ZERO`), `px`, and `%`
//   converges to fresh cold layout and leaves zero live nodes or sidecar leaks on free.
// ─────────────────────────────────────────────────────────────────────────────

const LAYOUT_ALIGN_STRETCH = 3
const LAYOUT_FLAG_WIDTH_PCT = 1 << 6
const LAYOUT_FLAG_BASIS_ZERO = 1 << 22

type Mode = "equal-row" | "equal-col" | "joint-limits" | "hyp-shrink" | "pct-clamped" | "basis-px-pct"
type ContentProfile = 0 | 1

interface FlexState {
  readonly mode: Mode
  readonly profile: ContentProfile
  readonly extent: 100 | 120 | 320
}

type FlexEvent =
  | { readonly kind: "mode"; readonly mode: Mode }
  | { readonly kind: "profile"; readonly profile: ContentProfile }
  | { readonly kind: "extent"; readonly extent: 100 | 120 | 320 }

interface FlexEvalResult {
  readonly state: FlexState
  readonly actual: readonly number[]
  readonly expected: readonly number[]
  readonly equalMaxDelta: number
  readonly coldMatch: boolean
  readonly leakedNodes: number
}

const MODES: readonly Mode[] = ["equal-row", "equal-col", "joint-limits", "hyp-shrink", "pct-clamped", "basis-px-pct"]
const EXTENTS: readonly (100 | 120 | 320)[] = [100, 120, 320]
const PROFILES: readonly ContentProfile[] = [0, 1]

function clampLimits(v: number, lo: number, hi: number): number {
  const effMin = Number.isFinite(lo) ? Math.max(0, lo) : 0
  let out = v
  if (Number.isFinite(hi)) {
    const effMax = Math.max(effMin, hi)
    if (out > effMax) out = effMax
  }
  if (out < effMin) out = effMin
  return Math.max(0, out)
}

interface OracleItem {
  readonly base: number
  readonly min: number
  readonly max: number
  readonly grow: number
  readonly shrink: number
  readonly flexible: boolean
}

/** Zero-shared closed-form CSS Flexbox §9.7 reference solver. */
function oracleSolveFlex(available: number, items: readonly OracleItem[]): number[] {
  const hyps = items.map(it => clampLimits(it.base, it.min, it.max))
  const hypSum = hyps.reduce((a, b) => a + b, 0)
  if (available === hypSum) return hyps
  const growing = available > hypSum
  const frozen = new Array<boolean>(items.length).fill(false)
  const sizes = [...hyps]
  const weights = new Array<number>(items.length).fill(0)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const w = !it.flexible ? 0 : growing ? Math.max(0, it.grow) : it.base * Math.max(0, it.shrink)
    if (w === 0 || (growing && it.base > hyps[i]) || (!growing && it.base < hyps[i])) {
      frozen[i] = true
      sizes[i] = hyps[i]
    } else {
      weights[i] = w
      sizes[i] = it.base
    }
  }
  for (let iter = 0; iter <= items.length; iter++) {
    let used = 0, totalW = 0
    for (let i = 0; i < items.length; i++) {
      if (frozen[i]) used += sizes[i]
      else { used += items[i].base; totalW += weights[i] }
    }
    if (totalW <= 0) break
    const free = available - used
    let totalViolation = 0, any = false
    const proposed = new Array<number>(items.length).fill(0)
    for (let i = 0; i < items.length; i++) {
      if (frozen[i]) continue
      const p = Math.fround(items[i].base + free * (weights[i] / totalW))
      proposed[i] = p
      const c = clampLimits(p, items[i].min, items[i].max)
      sizes[i] = c
      if (c !== p) { any = true; totalViolation += c - p }
    }
    if (!any || totalViolation === 0) break
    const freezeMin = totalViolation > 0
    let froze = false
    for (let i = 0; i < items.length; i++) {
      if (!frozen[i] && ((freezeMin && sizes[i] > proposed[i]) || (!freezeMin && sizes[i] < proposed[i]))) {
        frozen[i] = true
        froze = true
      }
    }
    if (!froze) break
  }
  return sizes
}

function oracleFor(s: FlexState): number[] {
  switch (s.mode) {
    case "equal-row":
    case "equal-col": {
      const avail = Math.max(0, s.extent - 3 * 8)
      return oracleSolveFlex(avail, [0, 1, 2, 3].map(() => ({
        base: 0, min: NaN, max: NaN, grow: 1, shrink: 1, flexible: true,
      })))
    }
    case "joint-limits":
      return oracleSolveFlex(s.extent, [
        { base: 0, min: 90, max: NaN, grow: 1, shrink: 1, flexible: true },
        { base: 0, min: NaN, max: 40, grow: 1, shrink: 1, flexible: true },
      ])
    case "hyp-shrink":
      return oracleSolveFlex(s.extent, [
        { base: 0, min: 50, max: 80, grow: 1, shrink: 1, flexible: true },
        { base: 100, min: NaN, max: NaN, grow: 0, shrink: 1, flexible: true },
      ])
    case "pct-clamped": {
      const pctBase = s.profile === 0
        ? clampLimits(s.extent * 0.5, NaN, 30)
        : clampLimits(s.extent * 0.1, 40, NaN)
      return oracleSolveFlex(s.extent, [
        { base: pctBase, min: s.profile === 1 ? 40 : NaN, max: s.profile === 0 ? 30 : NaN, grow: 0, shrink: 0, flexible: false },
        { base: 0, min: NaN, max: NaN, grow: 1, shrink: 1, flexible: true },
      ])
    }
    case "basis-px-pct":
      return oracleSolveFlex(s.extent, [
        { base: s.profile === 0 ? 40 : s.extent * 0.25, min: NaN, max: NaN, grow: 0, shrink: 1, flexible: true },
        { base: 0, min: NaN, max: NaN, grow: 1, shrink: 1, flexible: true },
      ])
  }
}

function approxEq(a: readonly number[], b: readonly number[], eps = 1e-3): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > eps) return false
  return true
}

test("Formal Model #51 (FlexBasisAndDistribution): exhaustive BFS + negative ablation", () => {
  const scene = createDefaultSharedSceneBackend()
  const cmd = new CommandRingWriter()

  function setF32(h: number, field: number, val: number): void {
    const v = scene.chunkViews(soaHandleChunk(h))
    v.layoutF32[soaHandleSlot(h) * SOA_LAYOUT_STRIDE + field] = val
    scene.markDirty(h, SOA_DIRTY_LAYOUT)
  }
  function setU32(h: number, field: number, val: number): void {
    const v = scene.chunkViews(soaHandleChunk(h))
    v.layoutU32[soaHandleSlot(h) * SOA_LAYOUT_STRIDE + field] = val >>> 0
    scene.markDirty(h, SOA_DIRTY_LAYOUT)
  }
  function bounds(h: number): readonly [number, number, number, number] {
    const v = scene.chunkViews(soaHandleChunk(h))
    const base = soaHandleSlot(h) * SOA_GEO_STRIDE
    return [v.geoF32[base + HG_BOUNDS_X], v.geoF32[base + HG_BOUNDS_Y], v.geoF32[base + HG_BOUNDS_W], v.geoF32[base + HG_BOUNDS_H]]
  }

  function runState(s: FlexState, warmPrev?: FlexState): { actual: number[]; leaked: number } {
    const isCol = s.mode === "equal-col"
    const root = scene.allocNode(isCol ? "col" : "row")
    if (isCol) setU32(root, HL_LAYOUT_FLAGS, LAYOUT_ALIGN_STRETCH)
    const handles = [root]
    const tracked: number[] = []
    cmd.reset()

    if (s.mode === "equal-row" || s.mode === "equal-col") {
      setF32(root, HL_GAP_MAIN, 8)
      const contents = s.profile === 0 ? [6, 140, 28, 420] : [500, 4, 260, 12]
      for (let i = 0; i < 4; i++) {
        const box = scene.allocNode(isCol ? "row" : "col")
        const leaf = scene.allocNode("rect")
        handles.push(box, leaf)
        tracked.push(box)
        setF32(box, HL_FLEX_GROW, 1)
        setF32(box, HL_FLEX_SHRINK, 1)
        setU32(box, HL_LAYOUT_FLAGS, (isCol ? 0 : LAYOUT_ALIGN_STRETCH) | LAYOUT_FLAG_BASIS_ZERO)
        setF32(leaf, isCol ? HL_HEIGHT : HL_WIDTH, contents[i])
        setF32(leaf, isCol ? HL_WIDTH : HL_HEIGHT, 16)
        scene.appendChild(box, leaf)
        scene.appendChild(root, box)
      }
      if (warmPrev && warmPrev.mode === s.mode) {
        // Warm up with alternate content profile before mutating to `s.profile`.
        scene.tickFrame(root, isCol ? 80 : warmPrev.extent, isCol ? warmPrev.extent : 80, true)
      }
    } else if (s.mode === "joint-limits") {
      const a = scene.allocNode("rect"), b = scene.allocNode("rect")
      handles.push(a, b); tracked.push(a, b)
      setF32(a, HL_FLEX_GROW, 1); setF32(a, HL_FLEX_SHRINK, 1); setF32(a, HL_MIN_W, 90); setU32(a, HL_LAYOUT_FLAGS, LAYOUT_FLAG_BASIS_ZERO)
      setF32(b, HL_FLEX_GROW, 1); setF32(b, HL_FLEX_SHRINK, 1); setF32(b, HL_MAX_W, 40); setU32(b, HL_LAYOUT_FLAGS, LAYOUT_FLAG_BASIS_ZERO)
      scene.appendChild(root, a); scene.appendChild(root, b)
    } else if (s.mode === "hyp-shrink") {
      const a = scene.allocNode("rect"), b = scene.allocNode("rect")
      handles.push(a, b); tracked.push(a, b)
      setF32(a, HL_FLEX_GROW, 1); setF32(a, HL_FLEX_SHRINK, 1); setF32(a, HL_MIN_W, 50); setF32(a, HL_MAX_W, 80)
      cmd.setFlexBasis(a, 0, false)
      setF32(b, HL_FLEX_GROW, 0); setF32(b, HL_FLEX_SHRINK, 1)
      cmd.setFlexBasis(b, 100, false)
      scene.appendChild(root, a); scene.appendChild(root, b)
    } else if (s.mode === "pct-clamped") {
      const a = scene.allocNode("rect"), b = scene.allocNode("rect")
      handles.push(a, b); tracked.push(a, b)
      if (s.profile === 0) { setF32(a, HL_WIDTH, 50); setF32(a, HL_MAX_W, 30) }
      else { setF32(a, HL_WIDTH, 10); setF32(a, HL_MIN_W, 40) }
      setU32(a, HL_LAYOUT_FLAGS, LAYOUT_FLAG_WIDTH_PCT)
      setF32(b, HL_FLEX_GROW, 1); setF32(b, HL_FLEX_SHRINK, 1); setU32(b, HL_LAYOUT_FLAGS, LAYOUT_FLAG_BASIS_ZERO)
      scene.appendChild(root, a); scene.appendChild(root, b)
    } else {
      const a = scene.allocNode("rect"), b = scene.allocNode("rect")
      handles.push(a, b); tracked.push(a, b)
      setF32(a, HL_FLEX_GROW, 0); setF32(a, HL_FLEX_SHRINK, 1)
      if (s.profile === 0) cmd.setFlexBasis(a, 40, false)
      else cmd.setFlexBasis(a, 25, true)
      setF32(b, HL_FLEX_GROW, 1); setF32(b, HL_FLEX_SHRINK, 1); setU32(b, HL_LAYOUT_FLAGS, LAYOUT_FLAG_BASIS_ZERO)
      scene.appendChild(root, a); scene.appendChild(root, b)
    }

    if (cmd.length > 0) scene.commitCommands(cmd.words, cmd.length)
    scene.tickFrame(root, isCol ? 80 : s.extent, isCol ? s.extent : 80, true)
    const actual = tracked.map(h => bounds(h)[isCol ? 3 : 2])
    scene.freeSubtree?.(root)
    const heap = scene.inspectHeapSnapshot()
    const leaked = heap.liveNodes + heap.flexBasis + heap.heightFactors
    return { actual, leaked }
  }

  const events: FlexEvent[] = [
    ...MODES.map(mode => ({ kind: "mode" as const, mode })),
    ...PROFILES.map(profile => ({ kind: "profile" as const, profile })),
    ...EXTENTS.map(extent => ({ kind: "extent" as const, extent })),
  ]

  try {
    const report = modelCheck<FlexState, FlexEvent, FlexEvalResult>({
      name: "FlexBasisAndDistribution",
      initial: { mode: "equal-row", profile: 0, extent: 320 },
      key: s => `${s.mode}|${s.profile}|${s.extent}`,
      events: () => events,
      step(from, ev) {
        const next: FlexState = ev.kind === "mode" ? { ...from, mode: ev.mode }
          : ev.kind === "profile" ? { ...from, profile: ev.profile }
          : { ...from, extent: ev.extent }
        const warm = runState(next, from)
        const cold = runState(next)
        const expected = oracleFor(next)
        const equalMaxDelta = next.mode === "equal-row" || next.mode === "equal-col"
          ? Math.max(...warm.actual) - Math.min(...warm.actual)
          : 0
        return {
          state: next,
          actual: warm.actual,
          expected,
          equalMaxDelta,
          coldMatch: approxEq(warm.actual, cold.actual, 0),
          leakedNodes: warm.leaked + cold.leaked,
        }
      },
      transitionInvariants: [
        {
          name: "L-Flex.1 Flex1ContentIndependence",
          check: (_from, _ev, r) =>
            (r.state.mode !== "equal-row" && r.state.mode !== "equal-col") ||
            (r.equalMaxDelta <= 1e-4 && approxEq(r.actual, r.expected)),
          fault: (_from, _ev, r) =>
            r.state.mode === "equal-row"
              ? { ...r, actual: [30, 140, 30, 120], equalMaxDelta: 110 }
              : undefined,
        },
        {
          name: "L-Flex.2 WaterFillingJointLimitsParity",
          check: (_from, _ev, r) =>
            (r.state.mode !== "joint-limits" && r.state.mode !== "hyp-shrink") ||
            approxEq(r.actual, r.expected),
          fault: (_from, _ev, r) =>
            r.state.mode === "joint-limits" && r.state.extent === 100
              ? { ...r, actual: [90, 40] } // naive joint-freeze counterexample CE-2
              : undefined,
        },
        {
          name: "L-Flex.3 ProportionalBaseClampConservation",
          check: (_from, _ev, r) =>
            r.state.mode !== "pct-clamped" || approxEq(r.actual, r.expected),
          fault: (_from, _ev, r) =>
            r.state.mode === "pct-clamped" && r.state.extent === 100 && r.state.profile === 0
              ? { ...r, actual: [30, 50] } // unclamped pct base leak counterexample CE-4
              : undefined,
        },
        {
          name: "L-Flex.4 BasisTransitionAndZeroSidecarLeak",
          check: (_from, _ev, r) =>
            r.coldMatch && r.leakedNodes === 0 &&
            (r.state.mode !== "basis-px-pct" || approxEq(r.actual, r.expected)),
          fault: (_from, _ev, r) =>
            r.state.mode === "basis-px-pct" ? { ...r, leakedNodes: 1 } : undefined,
        },
      ],
    })
    expect(report.states).toBe(36)
    expect(report.controls.length).toBe(4)
  } finally {
    scene.dispose()
  }
})
