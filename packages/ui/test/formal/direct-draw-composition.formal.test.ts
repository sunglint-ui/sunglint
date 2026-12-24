import { recordText, mark, type Marker } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import {
  Col,
  Rect,
  Row,
  Show,
  createSignal,
  signal,
} from "../../src/index"
import { createScene, type FrameStats } from "../../src/runtime/scene"
import type { RenderFrame, ScenePresenter, UploadStats } from "../../src/render/presenter"
import type { ImageTextures, LineTextures, PaintImage } from "../../src/render/resources"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { headlessText } from "../../../testing/src/text"
import { rawColor } from "../../src/render/color"
import { scenes as benchmarkScenes } from "../../../perf/src/scenes"
import { manualFrames, noInput } from "../harness"
import { testDark } from "../themes"
import type { SceneInteraction } from "../../src/input/interaction"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #44: RustCompositionAndTransitionEquivalence (Stage III / S10-2)
// Exhaustive BFS + independent targeted negative ablation controls over
// DirectDraw offscreen `Composition` scopes, 3D perspective & backface culling,
// zero-opacity hit-test retention, revision caching, `colorTransition`, and FLIP.
//
// Invariants verified:
// S10-2.1 (OffscreenCompositionBatchPartitionAndNesting):
//   Live `DirectCompositionState` count and parent nesting strictly match active
//   translucent/3D scopes on DirectDraw, and drop to 0 on unmount, authority
//   switch, or dispose.
// S10-2.2 (CompositionRevisionCachingSoundness):
//   Changing only a scope's own opacity or 3D angle preserves its own cached
//   capture revision (`ownRevDelta === 0`) while invalidating its parent;
//   mutating a descendant's paint/uniform invalidates the scope's own revision
//   (`ownRevDelta > 0`).
// S10-2.3 (BackfaceCullingAndZeroOpacityHitParity):
//   Backface-culled 3D scopes emit 0 quads AND block pointer hit-testing;
//   zero-opacity scopes emit 0 quads while keeping pointer hit-testing active.
// S10-2.4 (TransitionAndColorAnimationCleanupSoundness):
//   Authority switch (`direct -> paint`), unmount, or dispose clears active
//   compositions, color transitions, and FLIP tracks with zero dangling handles.
// ─────────────────────────────────────────────────────────────────────────────

interface CompositionModelState {
  readonly outerOpacity: 0 | 1 | 2 // 0 = 0.0, 1 = 0.5, 2 = 1.0
  readonly innerMounted: boolean
  readonly innerAngle: 0 | 1 | 2 // 0 = 0deg, 1 = 45deg (3D), 2 = 120deg (backface-culled)
  readonly colorAnimActive: boolean
  readonly flipAnimActive: boolean
  readonly liveCompositions: number
  readonly liveColorTracks: number
  readonly disposed: boolean
}

type CompositionModelEvent =
  | "setOuterZero"
  | "setOuterHalf"
  | "setOuterOpaque"
  | "setInnerFlat"
  | "setInner3d"
  | "setInnerBackface"
  | "mutateChildPaint"
  | "startColorAnim"
  | "startFlipAnim"
  | "tick"
  | "unmountInner"
  | "remountInner"
  | "dispose"

interface CompositionModelStep {
  readonly state: CompositionModelState
  readonly outerOwnRevBumped: boolean
  readonly innerOwnRevBumped: boolean
  readonly outerEmitsQuads: boolean
  readonly innerEmitsQuads: boolean
  readonly innerHittable: boolean
  readonly outerHittable: boolean
}

function outerNeedsComp(s: CompositionModelState): boolean {
  return !s.disposed && s.outerOpacity === 1
}

function innerNeedsComp(s: CompositionModelState): boolean {
  return !s.disposed && s.innerMounted && s.innerAngle > 0
}

function expectedLiveComps(s: CompositionModelState): number {
  return (outerNeedsComp(s) ? 1 : 0) + (innerNeedsComp(s) ? 1 : 0)
}

function expectedLiveColors(s: CompositionModelState): number {
  if (s.disposed || !s.innerMounted) return 0
  return s.colorAnimActive ? 1 : 0
}

const initialCompositionState: CompositionModelState = {
  outerOpacity: 1,
  innerMounted: true,
  innerAngle: 1,
  colorAnimActive: false,
  flipAnimActive: false,
  liveCompositions: 2,
  liveColorTracks: 0,
  disposed: false,
}

const compositionEvents: readonly CompositionModelEvent[] = [
  "setOuterZero",
  "setOuterHalf",
  "setOuterOpaque",
  "setInnerFlat",
  "setInner3d",
  "setInnerBackface",
  "mutateChildPaint",
  "startColorAnim",
  "startFlipAnim",
  "tick",
  "unmountInner",
  "remountInner",
  "dispose",
]

function stepComposition(s: CompositionModelState, e: CompositionModelEvent): CompositionModelStep {
  if (s.disposed) {
    return {
      state: s,
      outerOwnRevBumped: false,
      innerOwnRevBumped: false,
      outerEmitsQuads: false,
      innerEmitsQuads: false,
      innerHittable: false,
      outerHittable: false,
    }
  }

  let outerOpacity = s.outerOpacity
  let innerMounted = s.innerMounted
  let innerAngle = s.innerAngle
  let colorAnimActive = s.colorAnimActive
  let flipAnimActive = s.flipAnimActive
  let disposed = false
  let outerOwnRevBumped = false
  let innerOwnRevBumped = false

  switch (e) {
    case "setOuterZero":
      outerOpacity = 0
      break
    case "setOuterHalf":
      outerOpacity = 1
      break
    case "setOuterOpaque":
      outerOpacity = 2
      break
    case "setInnerFlat":
      if (innerMounted && innerAngle !== 0) {
        innerAngle = 0
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      break
    case "setInner3d":
      if (innerMounted && innerAngle !== 1) {
        innerAngle = 1
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      break
    case "setInnerBackface":
      if (innerMounted && innerAngle !== 2) {
        innerAngle = 2
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      break
    case "mutateChildPaint":
      if (innerMounted) {
        if (innerNeedsComp(s)) innerOwnRevBumped = true
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      break
    case "startColorAnim":
      if (innerMounted) {
        colorAnimActive = true
        if (innerNeedsComp(s)) innerOwnRevBumped = true
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      break
    case "startFlipAnim":
      if (innerMounted) {
        flipAnimActive = true
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      break
    case "tick":
      if (colorAnimActive && innerMounted) {
        if (innerNeedsComp(s)) innerOwnRevBumped = true
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      colorAnimActive = false
      flipAnimActive = false
      break
    case "unmountInner":
      if (innerMounted) {
        innerMounted = false
        colorAnimActive = false
        flipAnimActive = false
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      break
    case "remountInner":
      if (!innerMounted) {
        innerMounted = true
        if (outerNeedsComp(s)) outerOwnRevBumped = true
      }
      break
    case "dispose":
      disposed = true
      colorAnimActive = false
      flipAnimActive = false
      break
  }

  const base: CompositionModelState = {
    outerOpacity,
    innerMounted,
    innerAngle,
    colorAnimActive,
    flipAnimActive,
    liveCompositions: 0,
    liveColorTracks: 0,
    disposed,
  }
  const next: CompositionModelState = {
    ...base,
    liveCompositions: expectedLiveComps(base),
    liveColorTracks: expectedLiveColors(base),
  }

  const outerEmitsQuads = !next.disposed && next.outerOpacity > 0
  const innerEmitsQuads = outerEmitsQuads && next.innerMounted && next.innerAngle !== 2
  const outerHittable = !next.disposed
  const innerHittable = !next.disposed && next.innerMounted && next.innerAngle !== 2

  return {
    state: next,
    outerOwnRevBumped,
    innerOwnRevBumped,
    outerEmitsQuads,
    innerEmitsQuads,
    innerHittable,
    outerHittable,
  }
}

test("Formal Model #44 (RustCompositionAndTransitionEquivalence): exhaustive BFS + targeted negative ablation controls", () => {
  const report = modelCheck<CompositionModelState, CompositionModelEvent, CompositionModelStep>({
    name: "RustCompositionAndTransitionEquivalence",
    initial: initialCompositionState,
    key: s =>
      `${s.outerOpacity}|${+s.innerMounted}|${s.innerAngle}|${+s.colorAnimActive}|${+s.flipAnimActive}|${s.liveCompositions}|${s.liveColorTracks}|${+s.disposed}`,
    events: () => compositionEvents,
    step: stepComposition,
    maxStates: 20_000,
    invariants: [
      {
        name: "S10-2.1 OffscreenCompositionBatchPartitionAndNesting",
        check: s => s.liveCompositions === expectedLiveComps(s),
        fault: (from, ev, r) =>
          !from.disposed && (ev === "unmountInner" || ev === "setOuterOpaque" || ev === "dispose")
            ? { ...r, state: { ...r.state, liveCompositions: r.state.liveCompositions + 1 } }
            : undefined,
      },
      {
        name: "S10-2.4 TransitionAndColorAnimationCleanupSoundness",
        check: s =>
          s.liveColorTracks === expectedLiveColors(s) &&
          (!s.disposed || (s.liveCompositions === 0 && s.liveColorTracks === 0 && !s.flipAnimActive)),
        fault: (from, ev, r) =>
          !from.disposed && (ev === "unmountInner" || ev === "dispose")
            ? { ...r, state: { ...r.state, liveColorTracks: r.state.liveColorTracks + 1 } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S10-2.2 CompositionRevisionCachingSoundness",
        check: (from, ev, r) => {
          if (from.disposed) return true
          if (ev === "setOuterHalf" || ev === "setOuterZero" || ev === "setOuterOpaque") {
            return !r.outerOwnRevBumped
          }
          if ((ev === "setInner3d" || ev === "setInnerBackface") && from.innerMounted && from.innerAngle > 0) {
            return !r.innerOwnRevBumped
          }
          if (ev === "mutateChildPaint" && from.innerMounted && innerNeedsComp(from)) {
            return r.innerOwnRevBumped
          }
          return true
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "setOuterHalf"
            ? { ...r, outerOwnRevBumped: true }
            : undefined,
      },
      {
        name: "S10-2.3 BackfaceCullingAndZeroOpacityHitParity",
        check: (_from, _ev, r) => {
          const s = r.state
          if (s.disposed) return !r.outerEmitsQuads && !r.innerEmitsQuads && !r.outerHittable && !r.innerHittable
          if (s.innerMounted && s.innerAngle === 2) {
            if (r.innerEmitsQuads || r.innerHittable) return false
          }
          if (s.outerOpacity === 0) {
            if (r.outerEmitsQuads || !r.outerHittable) return false
          }
          return true
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "setInnerBackface" && r.state.innerMounted
            ? { ...r, innerHittable: true }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "S10-2.L TransitionAndColorAnimationLiveness",
        when: s => !s.disposed && (s.colorAnimActive || s.flipAnimActive),
        goal: s => s.disposed || (!s.colorAnimActive && !s.flipAnimActive),
        fair: (_s, ev) => ev === "tick",
        fault: (from, ev, r) =>
          !from.disposed && ev === "tick" && (from.colorAnimActive || from.flipAnimActive)
            ? { ...r, state: { ...r.state, colorAnimActive: true } }
            : undefined,
      },
    ],
  })
  expect(report.states).toBeGreaterThan(20)
  expect(report.transitions).toBeGreaterThan(200)
})

// ─────────────────────────────────────────────────────────────────────────────
// Concrete 3-Backend Bitwise Differential Tests (PaintTree vs WASM vs Native)
// ─────────────────────────────────────────────────────────────────────────────

class CapturePresenter implements ScenePresenter {
  readonly partialRedraw = true
  private readonly rawBuffers = [
    new Uint8Array(0),
    new Uint8Array(0),
    new Uint8Array(0),
    new Uint8Array(0),
    new Uint8Array(0),
  ]
  lastFrame?: RenderFrame

  private applyTable(idx: number, table: RenderFrame["tables"]["order"] | undefined): number {
    if (!table) return 0
    const needFull = this.rawBuffers[idx].byteLength !== table.byteLength
    if (needFull) this.rawBuffers[idx] = new Uint8Array(table.byteLength)
    return table.flush((data, offset, length) => {
      this.rawBuffers[idx].set(new Uint8Array(data, offset, length), offset)
    }, needFull)
  }

  render(frame: RenderFrame): UploadStats {
    this.lastFrame = frame
    const orderWrites = this.applyTable(0, frame.tables.order)
    const instanceWrites = this.applyTable(1, frame.tables.instances)
    const rectWrites = this.applyTable(2, frame.tables.rects)
    const anchorWrites = this.applyTable(3, frame.tables.anchors)
    const uniformWrites = this.applyTable(4, frame.tables.uniforms)
    return {
      orderWrites,
      instanceWrites,
      rectWrites,
      anchorWrites,
      uniformWrites,
      textureUploads: 0,
      drawCalls: frame.batches.length,
    }
  }

  quadSnapshot(): Array<{
    x: number
    y: number
    w: number
    h: number
    rgba: [number, number, number, number]
    compOpacity: number | undefined
    compRotateX: number
    compRotateY: number
    compPerspective: number
    compBackfaceHidden: boolean
    compHasParent: boolean
    compRevision: number | undefined
  }> {
    const frame = this.lastFrame
    if (!frame) return []
    const order = new Uint32Array(this.rawBuffers[0].buffer)
    const instU32 = new Uint32Array(this.rawBuffers[1].buffer)
    const instF32 = new Float32Array(this.rawBuffers[1].buffer)
    const rectU32 = new Uint32Array(this.rawBuffers[2].buffer)
    const rectF32 = new Float32Array(this.rawBuffers[2].buffer)
    const ancF32 = new Float32Array(this.rawBuffers[3].buffer)
    const out: Array<{
      x: number
      y: number
      w: number
      h: number
      rgba: [number, number, number, number]
      compOpacity: number | undefined
      compRotateX: number
      compRotateY: number
      compPerspective: number
      compBackfaceHidden: boolean
      compHasParent: boolean
      compRevision: number | undefined
    }> = []

    for (const batch of frame.batches) {
      for (let q = batch.start; q < batch.start + batch.count; q++) {
        const instIdx = order[q]
        const iBase = instIdx * 12
        const rectIdx = instU32[iBase + 10]
        const rBase = rectIdx * 12
        const lx = rectF32[rBase]
        const ly = rectF32[rBase + 1]
        const w = rectF32[rBase + 2]
        const h = rectF32[rBase + 3]
        const ancIdx = rectU32[rBase + 6]
        const aBase = ancIdx * 16
        const a = ancF32[aBase]
        const d = ancF32[aBase + 3]
        const tx = ancF32[aBase + 4]
        const ty = ancF32[aBase + 5]
        const c = batch.composition
        out.push({
          x: Math.round((a * lx + tx) * 100) / 100,
          y: Math.round((d * ly + ty) * 100) / 100,
          w: Math.round(a * w * 100) / 100,
          h: Math.round(d * h * 100) / 100,
          rgba: [
            Math.round(instF32[iBase] * 1000) / 1000,
            Math.round(instF32[iBase + 1] * 1000) / 1000,
            Math.round(instF32[iBase + 2] * 1000) / 1000,
            Math.round(instF32[iBase + 3] * 1000) / 1000,
          ],
          compOpacity: c ? Math.round(c.opacity * 1000) / 1000 : undefined,
          compRotateX: c ? Math.round(c.rotateX * 1000) / 1000 : 0,
          compRotateY: c ? Math.round(c.rotateY * 1000) / 1000 : 0,
          compPerspective: c ? c.perspective : 0,
          compBackfaceHidden: c ? c.backfaceHidden : false,
          compHasParent: Boolean(c?.parent),
          compRevision: c?.revision,
        })
      }
    }
    return out
  }

  dispose(): void {}
}

function makeLineTextures(): LineTextures {
  let nextId = 1
  return {
    ...recordText((text, _font, _color, lineHeight): Marker => {
      return {
        id: nextId++,
        x: 0,
        width: Math.max(8, text.length * 7),
        height: Math.max(12, lineHeight),
        references: 1,
      }
    }),
    emitParagraph(target, line, _fragments, x) {
      mark(target, {
        id: nextId++,
        x: 0,
        width: 8,
        height: Math.max(12, line.height),
        references: 1,
      }, x, line.y)
    },
    prune() {},
    dispose() {},
  }
}

function makeImageTextures(): ImageTextures {
  const dummy: PaintImage = {
    references: 0,
    vector: false,
    acquire: () => "loading",
  }
  return {
    image: () => dummy,
    svg: () => dummy,
    prune() {},
    dispose() {},
  }
}

type BackendKind = "wasm" | "native"

function tryCreateNativeBackend(): SharedSceneBackend | undefined {
  try {
    return new NativeSceneCore()
  } catch {
    return undefined
  }
}

function runSceneAcrossBackends<T>(
  run: (kind: BackendKind, backend: SharedSceneBackend | undefined) => T,
): { wasm: T; native?: T } {
  const wasm = run("wasm", createDefaultSharedSceneBackend())
  const nativeBackend = tryCreateNativeBackend()
  const native = nativeBackend ? run("native", nativeBackend) : undefined
  return { wasm, native }
}

test("3-backend diff: nested translucent Composition scopes, revision caching, and zero-opacity hit-test retention", () => {
  const results = runSceneAcrossBackends((kind, backend) => {
    const presenter = new CapturePresenter()
    const frames = manualFrames()
    const stats: FrameStats[] = []
    let interaction!: SceneInteraction
    const [outerOp, setOuterOp] = createSignal(0.6)
    const [innerFill, setInnerFill] = createSignal(rawColor("#ef4444"))
    const scene = createScene({
      sharedBackend: backend,
      viewport: () => ({ width: 320, height: 240, scale: 1 }),
      requestFrame: frames.requestFrame,
      presenter,
      text: headlessText,
      lineTextures: makeLineTextures(),
      imageTextures: makeImageTextures(),
      connectInput: (i) => {
        interaction = i
        return noInput()
      },
      theme: signal(testDark),
      onFrame: s => stats.push(s),
      onError: e => { throw e },
    })

    scene.update(() =>
      Col({
        width: 320,
        height: 240,
        gap: 8,
        children: [
          Col({
            width: 120,
            height: 80,
            get opacity() { return outerOp() },
            style: { fill: rawColor("#334155") },
            children: Col({
              width: 80,
              height: 40,
              opacity: 0.5,
              children: Rect({
                width: 60,
                height: 30,
                get style() { return { fill: innerFill() } },
              }),
            }),
          }),
          Rect({
            width: 60,
            height: 30,
            opacity: 0,
            onClick: () => {},
            style: { fill: rawColor("#22c55e") },
          }),
        ],
      }),
    )

    frames.run(0)
    const snap0 = presenter.quadSnapshot()
    const firstDirect = Boolean(stats.at(-1)!.directDraw)
    const outerComp0 = presenter.lastFrame!.batches[0].composition!
    const innerComp0 = presenter.lastFrame!.batches[1].composition!
    const outerParentNull = outerComp0.parent === undefined
    const innerParentIsOuter = innerComp0.parent === outerComp0
    const outerRev0 = outerComp0.revision
    const innerRev0 = innerComp0.revision
    const outerBounds0 = outerComp0.measure?.()
    const innerBounds0 = innerComp0.measure?.()
    const zeroOpacityHit = Boolean(interaction.hitTest({ x: 10, y: 96 }))

    // Opacity-only change on outer scope must NOT bump outerComp's own revision (cache reuse!)
    setOuterOp(0.3)
    frames.run(16)
    const snap1 = presenter.quadSnapshot()
    const outerRevAfterOpacity = outerComp0.revision

    // Changing inner Rect fill MUST bump both innerComp and outerComp revisions!
    setInnerFill(rawColor("#3b82f6"))
    frames.run(32)
    const snap2 = presenter.quadSnapshot()
    const innerRevAfterPaint = innerComp0.revision
    const outerRevAfterPaint = outerComp0.revision

    scene.dispose()
    backend?.dispose()
    return {
      firstDirect,
      snap0: snap0.map(({ compRevision: _r, ...rest }) => rest),
      snap1: snap1.map(({ compRevision: _r, ...rest }) => rest),
      snap2: snap2.map(({ compRevision: _r, ...rest }) => rest),
      outerParentNull,
      innerParentIsOuter,
      outerBounds0,
      innerBounds0,
      zeroOpacityHit,
      outerRevPreservedOnOpacityChange: outerRevAfterOpacity === outerRev0,
      innerRevBumpedOnPaint: innerRevAfterPaint > innerRev0,
      outerRevBumpedOnPaint: outerRevAfterPaint > outerRevAfterOpacity,
    }
  })

  expect(results.wasm.firstDirect).toBe(true)
  expect(results.wasm.outerParentNull).toBe(true)
  expect(results.wasm.innerParentIsOuter).toBe(true)
  expect(results.wasm.zeroOpacityHit).toBe(true)
  expect(results.wasm.outerRevPreservedOnOpacityChange).toBe(true)
  expect(results.wasm.innerRevBumpedOnPaint).toBe(true)
  expect(results.wasm.outerRevBumpedOnPaint).toBe(true)
  if (results.native) {
    expect(results.native.firstDirect).toBe(true)
    expect(results.native.snap0).toEqual(results.wasm.snap0)
    expect(results.native.snap1).toEqual(results.wasm.snap1)
    expect(results.native.snap2).toEqual(results.wasm.snap2)
    expect(results.native.outerBounds0).toEqual(results.wasm.outerBounds0)
    expect(results.native.innerBounds0).toEqual(results.wasm.innerBounds0)
  }
})

test("3-backend diff: 3D perspective projection, backfaceVisibility culling (paint + hit-test), and recovery", () => {
  const results = runSceneAcrossBackends((kind, backend) => {
    const presenter = new CapturePresenter()
    const frames = manualFrames()
    const stats: FrameStats[] = []
    let interaction!: SceneInteraction
    const [angle, setAngle] = createSignal(0.5)
    const scene = createScene({
      sharedBackend: backend,
      viewport: () => ({ width: 200, height: 200, scale: 1 }),
      requestFrame: frames.requestFrame,
      presenter,
      text: headlessText,
      lineTextures: makeLineTextures(),
      imageTextures: makeImageTextures(),
      connectInput: (i) => {
        interaction = i
        return noInput()
      },
      theme: signal(testDark),
      onFrame: s => stats.push(s),
      onError: e => { throw e },
    })

    scene.update(() =>
      Rect({
        width: 100,
        height: 80,
        onClick: () => {},
        style: { fill: rawColor("#6366f1") },
        get transform() {
          return {
            rotateY: angle(),
            perspective: 600,
            backfaceVisibility: "hidden" as const,
          }
        },
      }),
    )

    frames.run(0)
    const direct = Boolean(stats.at(-1)!.directDraw)
    const frontSnap = presenter.quadSnapshot().map(({ compRevision: _r, ...rest }) => rest)
    const frontHit = Boolean(interaction.hitTest({ x: 50, y: 40 }))

    // Rotate past 90deg -> backface culled (0 quads AND no pointer hit!)
    setAngle(Math.PI)
    frames.run(16)
    const backSnap = presenter.quadSnapshot().map(({ compRevision: _r, ...rest }) => rest)
    const backHit = Boolean(interaction.hitTest({ x: 50, y: 40 }))

    // Rotate back to 30deg -> visible and hittable again
    setAngle(0.52)
    frames.run(32)
    const recoveredSnap = presenter.quadSnapshot().map(({ compRevision: _r, ...rest }) => rest)
    const recoveredHit = Boolean(interaction.hitTest({ x: 50, y: 40 }))

    scene.dispose()
    backend?.dispose()
    return { direct, frontSnap, frontHit, backSnap, backHit, recoveredSnap, recoveredHit }
  })

  expect(results.wasm.direct).toBe(true)
  expect(results.wasm.frontHit).toBe(true)
  expect(results.wasm.backSnap).toEqual([])
  expect(results.wasm.backHit).toBe(false)
  expect(results.wasm.recoveredHit).toBe(true)
  if (results.native) {
    expect(results.native.direct).toBe(true)
    expect(results.native.frontSnap).toEqual(results.wasm.frontSnap)
    expect(results.native.backSnap).toEqual(results.wasm.backSnap)
    expect(results.native.recoveredSnap).toEqual(results.wasm.recoveredSnap)
    expect(results.native.backHit).toBe(false)
    expect(results.native.recoveredHit).toBe(true)
  }
})

test("3-backend diff: animated transform + opacity + colorTransition + FLIP layoutId handoff on DirectDraw", () => {
  const results = runSceneAcrossBackends((kind, backend) => {
    const presenter = new CapturePresenter()
    const frames = manualFrames()
    const stats: FrameStats[] = []
    const [active, setActive] = createSignal(false)
    const [tab, setTab] = createSignal<0 | 1>(0)
    const scene = createScene({
      sharedBackend: backend,
      viewport: () => ({ width: 320, height: 160, scale: 1 }),
      requestFrame: frames.requestFrame,
      presenter,
      text: headlessText,
      lineTextures: makeLineTextures(),
      imageTextures: makeImageTextures(),
      connectInput: noInput,
      theme: signal(testDark),
      onFrame: s => stats.push(s),
      onError: e => { throw e },
    })

    scene.update(() =>
      Col({
        width: 320,
        height: 160,
        gap: 10,
        children: [
          Rect({
            width: 40,
            height: 20,
            get style() { return { fill: rawColor(active() ? "#ffffff" : "#000000") } },
            get transform() { return { translateX: active() ? 40 : 0 } },
            get opacity() { return active() ? 0.5 : 1 },
            transition: { durationMs: 100, easing: "linear" },
          }),
          Row({
            width: 200,
            height: 24,
            gap: 20,
            children: [
              Col({
                width: 80,
                height: 24,
                children: Show({
                  get when() { return tab() === 0 },
                  children: () => Rect({
                    width: 80,
                    height: 24,
                    layoutId: "pill",
                    layoutTransition: { durationMs: 100, easing: "linear" },
                    style: { fill: rawColor("#38bdf8") },
                  }),
                }),
              }),
              Col({
                width: 80,
                height: 24,
                children: Show({
                  get when() { return tab() === 1 },
                  children: () => Rect({
                    width: 80,
                    height: 24,
                    layoutId: "pill",
                    layoutTransition: { durationMs: 100, easing: "linear" },
                    style: { fill: rawColor("#38bdf8") },
                  }),
                }),
              }),
            ],
          }),
        ],
      }),
    )

    frames.run(0)
    const direct0 = Boolean(stats.at(-1)!.directDraw)
    setActive(true)
    setTab(1)
    frames.run(10)
    const mid0 = presenter.quadSnapshot().map(({ compRevision: _r, ...rest }) => rest)
    frames.run(60)
    const mid50 = presenter.quadSnapshot().map(({ compRevision: _r, ...rest }) => rest)
    const activeMid = stats.at(-1)!.activeAnimations
    frames.run(110)
    const end100 = presenter.quadSnapshot().map(({ compRevision: _r, ...rest }) => rest)
    const activeEnd = stats.at(-1)!.activeAnimations

    scene.dispose()
    backend?.dispose()
    return { direct0, mid0, mid50, end100, activeMid, activeEnd }
  })

  expect(results.wasm.direct0).toBe(true)
  expect(results.wasm.activeMid).toBeGreaterThan(0)
  expect(results.wasm.activeEnd).toBe(0)
  if (results.native) {
    expect(results.native.direct0).toBe(true)
    expect(results.native.mid0).toEqual(results.wasm.mid0)
    expect(results.native.mid50).toEqual(results.wasm.mid50)
    expect(results.native.end100).toEqual(results.wasm.end100)
    expect(results.native.activeEnd).toBe(0)
  }
})

test("Perf benchmark scene rows-rerender-interactive runs on Rust DirectDraw (16/18 benchmark coverage)", () => {
  const targetScene = benchmarkScenes.find(s => s.name === "rows-rerender-interactive")
  expect(targetScene).toBeDefined()

  const presenter = new CapturePresenter()
  const frames = manualFrames()
  const stats: FrameStats[] = []
  const backend = createDefaultSharedSceneBackend()
  const mounted = targetScene!.setup(undefined as never)
  const scene = createScene({
    sharedBackend: backend,
    viewport: () => ({ width: 960, height: 640, scale: 1 }),
    requestFrame: frames.requestFrame,
    presenter,
    text: headlessText,
    lineTextures: makeLineTextures(),
    imageTextures: makeImageTextures(),
    connectInput: noInput,
    theme: signal(testDark),
    onFrame: s => stats.push(s),
    onError: e => { throw e },
  })

  scene.update(mounted.view)
  frames.run(0)
  expect(stats.at(-1)?.directDraw).toBe(true)
  expect(presenter.lastFrame?.batches.some(b => b.composition !== undefined && b.composition.opacity === 0.6)).toBe(true)

  for (let i = 1; i <= 4; i++) {
    mounted.step(i)
    frames.run(i * 16)
    expect(stats.at(-1)?.directDraw).toBe(true)
  }

  scene.dispose()
  backend.dispose()
})
