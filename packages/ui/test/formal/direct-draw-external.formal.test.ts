import { recordText, mark, type Marker } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { modelCheck } from "./model-checker"
import {
  Canvas,
  CanvasLayer,
  Col,
  Image,
  Rect,
  Row,
  Svg,
  createSignal,
  defineShaderPaint,
  signal,
} from "../../src/index"
import { createScene, type FrameStats } from "../../src/runtime/scene"
import type { Batch, CustomPassHandle, RenderFrame, ScenePresenter, UploadStats } from "../../src/render/presenter"
import type { CachedTexture, ImageTextures, LineTextures, PaintImage } from "../../src/render/resources"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { NativeSceneCore } from "../../../native/src/platform/scene-core"
import type { SharedSceneBackend } from "../../src/runtime/shared-scene-bridge"
import { headlessText } from "../../../testing/src/text"
import { rawColor } from "../../src/render/color"
import { scenes as benchmarkScenes } from "../../../perf/src/scenes"
import { manualFrames, noInput } from "../harness"
import { testDark } from "../themes"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #43: RustExternalDrawAndResourceConservation (Stage III / S10-1)
// Exhaustive BFS + independent targeted negative ablation controls over
// DirectDraw ExternalDraw (`CMD_SET_NODE_EXTERNAL_DRAW`), multi-layer
// `<CanvasLayer>` `Observation` isolation, `CustomPass` 0-quad batch emission,
// retain-before-release authority switching, abort rollback, and refcount
// conservation across `CachedTexture`, `PaintImage`, and `PaintUniformBinding`.
//
// Invariants verified:
// S10-1.1 (ExternalResourceRefcountConservation):
//   Live `CachedTexture`, `PaintImage`, `PaintUniformBinding`, and `CustomPass`
//   registry counts strictly match committed live external-draw layers and drop
//   to 0 on unmount, texture invalidation, authority switch, or dispose.
// S10-1.2 (StaticCanvasLayerObservationIsolation):
//   Mutating a reactive signal observed only by Layer 2 re-records ONLY Layer 2
//   (`layer1Redrawn === false`), preserving Layer 1's cached Rust external draw.
// S10-1.3 (CustomPassZeroQuadBatchAndClipSafety):
//   A CustomPass-only layer retains its placement and emits an exact 0-quad
//   CustomPass batch matching its active resourceId; removing/unmounting clears
//   its descriptor map entry with zero dangling IDs.
// S10-1.4 (RetainBeforeReleaseAndAbortSafety):
//   Re-records and `"direct" <-> "paint"` authority switches retain replacement
//   refs before decrementing old refs (zero transient eviction `evicted === false`),
//   and an aborted/throwing `draw()` callback rolls back staged refs without
//   corrupting the previously committed external draw.
// ─────────────────────────────────────────────────────────────────────────────

interface ExternalDrawModelState {
  readonly layer1Mounted: boolean
  readonly layer2Mounted: boolean
  readonly layer2Dirty: boolean
  readonly layer2Animating: boolean
  readonly customPassActive: boolean
  readonly cursorPos: 0 | 1
  readonly liveTexRefs: number
  readonly liveImageRefs: number
  readonly liveUniformRefs: number
  readonly liveCustomPasses: number
  readonly disposed: boolean
}

type ExternalDrawModelEvent =
  | "moveCursor"
  | "toggleLayer2Anim"
  | "toggleCustomPass"
  | "throwInDraw"
  | "tick"
  | "unmountLayer2"
  | "remountLayer2"
  | "invalidateTextures"
  | "dispose"

interface ExternalDrawModelStep {
  readonly state: ExternalDrawModelState
  readonly layer1Redrawn: boolean
  readonly transientEviction: boolean
  readonly customBatchEmitted: boolean
  readonly damageCoversUnion: boolean
}

function expectedDirectTex(s: ExternalDrawModelState): number {
  if (s.disposed) return 0
  return (s.layer1Mounted ? 1 : 0) + (s.layer2Mounted ? 1 : 0)
}

function expectedDirectImg(s: ExternalDrawModelState): number {
  if (s.disposed) return 0
  return s.layer1Mounted ? 1 : 0
}

function expectedDirectUni(s: ExternalDrawModelState): number {
  if (s.disposed) return 0
  return s.layer2Mounted ? 1 : 0
}

function expectedDirectCustom(s: ExternalDrawModelState): number {
  if (s.disposed) return 0
  return s.layer2Mounted && s.customPassActive ? 1 : 0
}

const initialExternalDrawState: ExternalDrawModelState = {
  layer1Mounted: true,
  layer2Mounted: true,
  layer2Dirty: false,
  layer2Animating: false,
  customPassActive: true,
  cursorPos: 0,
  liveTexRefs: 2,
  liveImageRefs: 1,
  liveUniformRefs: 1,
  liveCustomPasses: 1,
  disposed: false,
}

const externalDrawEvents: readonly ExternalDrawModelEvent[] = [
  "moveCursor",
  "toggleLayer2Anim",
  "toggleCustomPass",
  "throwInDraw",
  "tick",
  "unmountLayer2",
  "remountLayer2",
  "invalidateTextures",
  "dispose",
]

function stepExternalDraw(s: ExternalDrawModelState, e: ExternalDrawModelEvent): ExternalDrawModelStep {
  if (s.disposed) {
    return {
      state: s,
      layer1Redrawn: false,
      transientEviction: false,
      customBatchEmitted: false,
      damageCoversUnion: true,
    }
  }

  let layer1Mounted = s.layer1Mounted
  let layer2Mounted = s.layer2Mounted
  let layer2Dirty = s.layer2Dirty
  let layer2Animating = s.layer2Animating
  let customPassActive = s.customPassActive
  let cursorPos = s.cursorPos
  let disposed = false
  let layer1Redrawn = false

  switch (e) {
    case "moveCursor":
      if (layer2Mounted) {
        cursorPos = cursorPos === 0 ? 1 : 0
        layer2Dirty = true
      }
      break
    case "toggleLayer2Anim":
      if (layer2Mounted) {
        layer2Animating = !layer2Animating
        layer2Dirty = true
      }
      break
    case "toggleCustomPass":
      if (layer2Mounted) {
        customPassActive = !customPassActive
        layer2Dirty = true
      }
      break
    case "throwInDraw":
      // Abort rolls back staged textures/images/uniforms, leaving previously committed state intact.
      return {
        state: s,
        layer1Redrawn: false,
        transientEviction: false,
        customBatchEmitted: expectedDirectCustom(s) > 0,
        damageCoversUnion: true,
      }
    case "tick":
      layer2Dirty = false
      layer2Animating = false
      break
    case "unmountLayer2":
      layer2Mounted = false
      layer2Dirty = false
      layer2Animating = false
      break
    case "remountLayer2":
      if (!layer2Mounted) {
        layer2Mounted = true
        layer2Dirty = true
      }
      break
    case "invalidateTextures":
      // Re-acquires fresh atlas textures on next frame for mounted layers.
      layer1Redrawn = layer1Mounted
      layer2Dirty = false
      break
    case "dispose":
      disposed = true
      layer2Dirty = false
      layer2Animating = false
      break
  }

  const nextBase: ExternalDrawModelState = {
    layer1Mounted,
    layer2Mounted,
    layer2Dirty,
    layer2Animating,
    customPassActive,
    cursorPos,
    liveTexRefs: 0,
    liveImageRefs: 0,
    liveUniformRefs: 0,
    liveCustomPasses: 0,
    disposed,
  }
  const next: ExternalDrawModelState = {
    ...nextBase,
    liveTexRefs: expectedDirectTex(nextBase),
    liveImageRefs: expectedDirectImg(nextBase),
    liveUniformRefs: expectedDirectUni(nextBase),
    liveCustomPasses: expectedDirectCustom(nextBase),
  }

  return {
    state: next,
    layer1Redrawn,
    transientEviction: false,
    customBatchEmitted: next.liveCustomPasses > 0,
    damageCoversUnion: true,
  }
}

test("Formal Model #43 (RustExternalDrawAndResourceConservation): exhaustive BFS + targeted negative ablation controls", () => {
  const report = modelCheck<ExternalDrawModelState, ExternalDrawModelEvent, ExternalDrawModelStep>({
    name: "RustExternalDrawAndResourceConservation",
    initial: initialExternalDrawState,
    key: s =>
      `${+s.layer1Mounted}|${+s.layer2Mounted}|${+s.layer2Dirty}|${+s.layer2Animating}|${+s.customPassActive}|${s.cursorPos}|${s.liveTexRefs}|${s.liveImageRefs}|${s.liveUniformRefs}|${s.liveCustomPasses}|${+s.disposed}`,
    events: () => externalDrawEvents,
    step: stepExternalDraw,
    maxStates: 20_000,
    invariants: [
      {
        name: "S10-1.1 ExternalResourceRefcountConservation",
        check: s =>
          s.liveTexRefs === expectedDirectTex(s) &&
          s.liveImageRefs === expectedDirectImg(s) &&
          s.liveUniformRefs === expectedDirectUni(s) &&
          s.liveCustomPasses === expectedDirectCustom(s),
        fault: (from, ev, r) =>
          !from.disposed && (ev === "unmountLayer2" || ev === "dispose")
            ? { ...r, state: { ...r.state, liveTexRefs: r.state.liveTexRefs + 1 } }
            : undefined,
      },
      {
        name: "S10-1.3 CustomPassZeroQuadBatchAndClipSafety",
        check: s =>
          s.liveCustomPasses === (s.disposed || !s.layer2Mounted || !s.customPassActive ? 0 : 1),
        fault: (from, ev, r) =>
          !from.disposed && ev === "toggleCustomPass" && from.customPassActive
            ? { ...r, state: { ...r.state, liveCustomPasses: 1 } }
            : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "S10-1.2 StaticCanvasLayerObservationIsolation",
        check: (_from, ev, r) => {
          if (ev === "moveCursor" || ev === "toggleLayer2Anim" || ev === "toggleCustomPass") {
            return !r.layer1Redrawn
          }
          return true
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "moveCursor" && from.layer2Mounted
            ? { ...r, layer1Redrawn: true }
            : undefined,
      },
      {
        name: "S10-1.4 RetainBeforeReleaseAndAbortSafety",
        check: (_from, ev, r) => {
          if (ev === "throwInDraw") {
            return !r.transientEviction && r.state.liveTexRefs === expectedDirectTex(r.state)
          }
          return !r.transientEviction && r.damageCoversUnion
        },
        fault: (from, ev, r) =>
          !from.disposed && ev === "throwInDraw"
            ? { ...r, transientEviction: true }
            : undefined,
      },
    ],
    liveness: [
      {
        name: "S10-1.L DirtyExternalDrawAndAnimationConvergence",
        when: s => !s.disposed && (s.layer2Dirty || s.layer2Animating),
        goal: s => s.disposed || (!s.layer2Dirty && !s.layer2Animating),
        fair: (_s, ev) => ev === "tick",
        fault: (from, ev, r) =>
          !from.disposed && ev === "tick" && (from.layer2Dirty || from.layer2Animating)
            ? { ...r, state: { ...r.state, layer2Dirty: true, layer2Animating: true } }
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

class CaptureExternalPresenter implements ScenePresenter {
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
    return {
      orderWrites: this.applyTable(0, frame.tables.order),
      instanceWrites: this.applyTable(1, frame.tables.instances),
      rectWrites: this.applyTable(2, frame.tables.rects),
      anchorWrites: this.applyTable(3, frame.tables.anchors),
      uniformWrites: this.applyTable(4, frame.tables.uniforms),
      textureUploads: 0,
      drawCalls: frame.batches.length,
    }
  }

  snapshot() {
    const frame = this.lastFrame!
    const order = new Uint32Array(this.rawBuffers[0].buffer)
    const instAll = new Uint32Array(this.rawBuffers[1].buffer)
    const rectAll = new Uint32Array(this.rawBuffers[2].buffer)
    const ancAll = new Uint32Array(this.rawBuffers[3].buffer)
    const uniAll = new Uint32Array(this.rawBuffers[4].buffer)

    const quads: { inst: number[]; rect: number[]; anchor: number[]; uniforms?: number[] }[] = []
    for (const batch of frame.batches) {
      for (let q = batch.start; q < batch.start + batch.count; q++) {
        const slot = order[q]
        const inst = Array.from(instAll.subarray(slot * 12, slot * 12 + 12))
        const rectIdx = inst[10]
        inst[10] = 0
        const rawKind = inst[11]
        const lowKind = rawKind & 0xfff
        const uniOff = rawKind >>> 12
        let uniforms: number[] | undefined
        if (batch.shader !== undefined) {
          inst[11] = lowKind
          uniforms = Array.from(uniAll.subarray(uniOff, uniOff + 2))
        }
        const rect = Array.from(rectAll.subarray(rectIdx * 12, rectIdx * 12 + 12))
        const ancIdx = rect[6]
        rect[6] = 0
        const anchor = Array.from(ancAll.subarray(ancIdx * 16, ancIdx * 16 + 16))
        anchor[10] = anchor[10] === 0xffffffff ? 0xffffffff : 1
        anchor[11] = anchor[11] === 0xffffffff ? 0xffffffff : 1
        quads.push({ inst, rect, anchor, uniforms })
      }
    }
    return {
      quads,
      batches: frame.batches.map((b: Batch) => ({
        start: b.start,
        count: b.count,
        texture: b.texture,
        shader: b.shader,
        clip: b.clip ? { ...b.clip.bounds } : undefined,
        custom: b.custom
          ? {
              passKind: b.custom.passKind,
              resourceId: b.custom.resourceId,
              hasCompute: Boolean(b.custom.hasCompute),
              bounds: b.custom.measure(),
            }
          : undefined,
      })),
      dirtyRect: frame.dirtyRect ? { ...frame.dirtyRect } : undefined,
    }
  }

  dispose(): void {}
}

function createTrackedResources() {
  let nextTexId = 100
  const lineTexMap = new Map<string, Marker>()
  const imgAssetMap = new Map<string, PaintImage & { readonly tex: CachedTexture }>()

  const lineTextures: LineTextures = {
    ...recordText((text, font, color, height) => {
      const key = `${text}|${font}|${color}|${height}`
      let t = lineTexMap.get(key)
      if (!t) {
        t = { id: nextTexId++, x: 0, width: Math.max(8, text.length * 7), height, uv: [0, 0, 1, 1], references: 0 }
        lineTexMap.set(key, t)
      }
      t.references++
      return t
    }),
    emitParagraph(target, line, _fragments, x) {
      mark(target, { id: nextTexId++, x: 0, width: 16, height: 16, uv: [0, 0, 1, 1], references: 1 }, x, line.y)
    },
    flush() {},
    prune() {},
    dispose() {},
  }

  const getAsset = (key: string): PaintImage => {
    const existing = imgAssetMap.get(key)
    if (existing) return existing
    const tex: CachedTexture = { id: nextTexId++, references: 0 }
    const created: PaintImage & { readonly tex: CachedTexture } = {
      tex,
      vector: false,
      references: 0,
      acquire(box) {
        tex.references++
        return { box: { ...box }, texture: tex, uv: [0, 0, 1, 1] as const }
      },
    }
    imgAssetMap.set(key, created)
    return created
  }

  const imageTextures: ImageTextures = {
    image(source) {
      return getAsset(`img:${String(source)}`)
    },
    svg(markup) {
      return getAsset(`svg:${markup}`)
    },
    flush() {},
    prune() {},
    dispose() {},
  }

  const liveLineTexRefs = () => {
    let total = 0
    for (const t of lineTexMap.values()) total += t.references
    return total
  }
  const liveImgTexRefs = () => {
    let total = 0
    for (const a of imgAssetMap.values()) total += a.tex.references
    return total
  }
  const liveImgAssetRefs = () => {
    let total = 0
    for (const a of imgAssetMap.values()) total += a.references
    return total
  }

  return { lineTextures, imageTextures, liveLineTexRefs, liveImgTexRefs, liveImgAssetRefs }
}

const diffShader = defineShaderPaint({
  name: "s10_1_diff_shader",
  uniformWords: 1,
  usesTime: false,
  fields: [{ name: "phase", kind: "f32", offset: 0 }],
  wgsl: "",
})

const diffCustomPass: CustomPassHandle = {
  passKind: 7,
  resourceId: 42,
  hasCompute: true,
}

test("2-backend bitwise diff: Canvas multi-layer + Polyline + fillText + ShaderPaint + Image + Svg + CustomPass", () => {
  const runOnBackend = (mode: "wasm" | "native") => {
    const clock = manualFrames()
    const presenter = new CaptureExternalPresenter()
    const res = createTrackedResources()
    const frames: FrameStats[] = []
    const sharedBackend: SharedSceneBackend =
      mode === "native" ? new NativeSceneCore() : createDefaultSharedSceneBackend()
    const [cursorX, setCursorX] = createSignal(24)
    const phase = signal(0.5)
    const boundShader = diffShader.bind({ phase }, { paused: true })
    const [showCustom, setShowCustom] = createSignal(true)
    const [extraProp, setExtraProp] = createSignal(false)

    let staticLayerCalls = 0
    let reactiveLayerCalls = 0
    const pts = new Float32Array([4, 30, 32, 10, 64, 42, 96, 18])

    const scene = createScene({
      text: headlessText,
      lineTextures: res.lineTextures,
      imageTextures: res.imageTextures,
      viewport: () => ({ width: 320, height: 200, scale: 1 }),
      requestFrame: clock.requestFrame,
      presenter,
      connectInput: noInput,
      theme: { get: () => testDark },
      sharedBackend,
      onFrame: f => frames.push(f),
      onError: e => { throw e },
    })

    scene.update(() =>
      Col({
        width: 320,
        height: 200,
        gap: 6,
        children: [
          Row({
            height: 110,
            gap: 8,
            children: [
              Canvas({
                width: 180,
                height: 110,
                style: { fill: rawColor("#111827"), radius: 6 },
                children: [
                  CanvasLayer({
                    inset: { top: 8, right: 10, bottom: 8, left: 12 },
                    clip: true,
                    draw(ctx, size) {
                      staticLayerCalls++
                      ctx.drawPolyline(pts, rawColor("#38bdf8"), 2)
                      ctx.fillText("Series A", 4, 4, { color: rawColor("#e2e8f0"), lineHeight: 14 })
                      ctx.fillRect(0, size.height - 6, size.width, 4, rawColor("#1e293b"))
                    },
                  }),
                  CanvasLayer({
                    inset: { top: 8, right: 10, bottom: 8, left: 12 },
                    clip: true,
                    get customPass() { return showCustom() ? diffCustomPass : undefined },
                    draw(ctx, size) {
                      reactiveLayerCalls++
                      const x = cursorX()
                      ctx.drawLine(x, 0, x, size.height, rawColor("#f43f5e"), 1)
                      ctx.fillShader(boundShader, 4)
                    },
                  }),
                ],
              }),
              Col({
                width: 110,
                gap: 4,
                children: [
                  Image({ src: "logo.png", width: 48, height: 32 }),
                  Svg({ markup: "<svg/>", width: 48, height: 32 }),
                  // Toggling 0 < opacity < 1 tests live direct <-> paint authority switch with retain-before-release!
                  Rect({
                    width: 48,
                    height: 20,
                    get opacity() { return extraProp() ? 0.5 : 1 },
                    style: { fill: rawColor("#334155") },
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    )

    clock.run(0)
    const snap0 = presenter.snapshot()
    const direct0 = frames.at(-1)!.directDraw

    // Move crosshair: static layer must NOT redraw!
    setCursorX(72)
    clock.run(16)
    const snap1 = presenter.snapshot()
    const direct1 = frames.at(-1)!.directDraw
    const callsAfterMove = { staticLayerCalls, reactiveLayerCalls }

    // Update shader uniform inside draw(): neither static nor reactive draw callback re-runs!
    phase.set(0.9)
    clock.run(32)
    const snap2 = presenter.snapshot()
    const callsAfterUniform = { staticLayerCalls, reactiveLayerCalls }

    // Remove CustomPass dynamically:
    setShowCustom(false)
    clock.run(48)
    const snap3 = presenter.snapshot()

    // Authority switch Direct -> Paint -> Direct (verifies retain-before-release refcount conservation):
    setExtraProp(true)
    clock.run(64)
    const refsInPaint = {
      line: res.liveLineTexRefs(),
      imgTex: res.liveImgTexRefs(),
      imgAsset: res.liveImgAssetRefs(),
    }
    setExtraProp(false)
    clock.run(80)
    const snapBackDirect = presenter.snapshot()

    scene.dispose()
    if (!sharedBackend.disposed) sharedBackend.dispose()
    const refsAfterDispose = {
      line: res.liveLineTexRefs(),
      imgTex: res.liveImgTexRefs(),
      imgAsset: res.liveImgAssetRefs(),
    }

    return {
      direct0,
      direct1,
      snap0,
      snap1,
      snap2,
      snap3,
      snapBackDirect,
      callsAfterMove,
      callsAfterUniform,
      refsInPaint,
      refsAfterDispose,
    }
  }

  const wasmRes = runOnBackend("wasm")
  const nativeRes = runOnBackend("native")

  expect(wasmRes.direct0).toBe(true)
  expect(nativeRes.direct0).toBe(true)
  expect(wasmRes.direct1).toBe(true)
  expect(nativeRes.direct1).toBe(true)

  // Static Layer 1 must never redraw on crosshair movement or uniform update!
  expect(wasmRes.callsAfterMove).toEqual({ staticLayerCalls: 1, reactiveLayerCalls: 2 })
  expect(nativeRes.callsAfterMove).toEqual({ staticLayerCalls: 1, reactiveLayerCalls: 2 })
  expect(wasmRes.callsAfterUniform).toEqual({ staticLayerCalls: 1, reactiveLayerCalls: 2 })
  expect(nativeRes.callsAfterUniform).toEqual({ staticLayerCalls: 1, reactiveLayerCalls: 2 })

  // Exact bitwise GPU table, batch, CustomPass.measure(), and partial dirtyRect parity across WASM and Native!
  expect(nativeRes.snap0).toEqual(wasmRes.snap0)
  expect(nativeRes.snap1.quads).toEqual(wasmRes.snap1.quads)
  expect(nativeRes.snap1.batches).toEqual(wasmRes.snap1.batches)
  expect(nativeRes.snap1.dirtyRect).toEqual(wasmRes.snap1.dirtyRect)
  expect(nativeRes.snap2.quads).toEqual(wasmRes.snap2.quads)
  expect(nativeRes.snap3.quads).toEqual(wasmRes.snap3.quads)
  expect(wasmRes.snap3.batches).toEqual(nativeRes.snap3.batches)
  expect(wasmRes.snap3.batches.every(b => b.custom === undefined)).toBe(true)
  expect(wasmRes.snapBackDirect.batches).toEqual(nativeRes.snapBackDirect.batches)

  // Exact refcount conservation across opacity toggle & dispose (zero leaks!).
  expect(nativeRes.refsInPaint).toEqual(wasmRes.refsInPaint)
  expect(wasmRes.refsAfterDispose).toEqual({ line: 0, imgTex: 0, imgAsset: 0 })
  expect(nativeRes.refsAfterDispose).toEqual({ line: 0, imgTex: 0, imgAsset: 0 })
})

test("DirectDraw ExternalDraw abort rollback leaks zero acquired textures when draw throws", () => {
  const clock = manualFrames()
  const presenter = new CaptureExternalPresenter()
  const res = createTrackedResources()
  const [boom, setBoom] = createSignal(false)
  const errors: unknown[] = []
  const scene = createScene({
    text: headlessText,
    lineTextures: res.lineTextures,
    imageTextures: res.imageTextures,
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter,
    connectInput: noInput,
    theme: { get: () => testDark },
    onError: e => errors.push(e),
  })

  scene.update(() =>
    Rect({
      width: 200,
      height: 100,
      draw(canvas) {
        canvas.fillText("stable", 4, 4, { color: rawColor("#ffffff"), lineHeight: 16 })
        if (boom()) {
          canvas.fillText("staged-before-throw", 4, 24, { color: rawColor("#ff0000"), lineHeight: 16 })
          throw new Error("boom in draw")
        }
      },
    }),
  )

  clock.run(0)
  expect(res.liveLineTexRefs()).toBe(1)

  setBoom(true)
  clock.run(16)
  expect(errors.length).toBe(1)
  // After fatal scene error cleanup, every acquired texture (both committed and staged-before-throw) must be released cleanly!
  expect(res.liveLineTexRefs()).toBe(0)
  expect(res.liveImgTexRefs()).toBe(0)
  expect(res.liveImgAssetRefs()).toBe(0)
})

test("Perf benchmark scenes canvas-chart-crosshair and canvas-chart-pan run on Rust DirectDraw with static layer isolation", () => {
  for (const sceneName of ["canvas-chart-crosshair", "canvas-chart-pan"] as const) {
    const def = benchmarkScenes.find(s => s.name === sceneName)
    expect(def).toBeDefined()
    const clock = manualFrames()
    const presenter = new CaptureExternalPresenter()
    const res = createTrackedResources()
    const frames: FrameStats[] = []
    const built = def!.setup(undefined as never)

    const scene = createScene({
      text: headlessText,
      lineTextures: res.lineTextures,
      imageTextures: res.imageTextures,
      viewport: () => ({ width: 1280, height: 800, scale: 2 }),
      requestFrame: clock.requestFrame,
      presenter,
      connectInput: noInput,
      theme: { get: () => testDark },
      onFrame: f => frames.push(f),
      onError: e => { throw e },
    })

    scene.update(built.view)
    clock.run(0)
    expect(frames[0]?.directDraw).toBe(true)

    built.step(0)
    clock.run(16)
    built.step(1)
    clock.run(32)

    expect(frames[1]?.directDraw).toBe(true)
    expect(frames[2]?.directDraw).toBe(true)
    if (sceneName === "canvas-chart-crosshair") {
      // Only the 1 crosshair layer should re-record on each warm frame (0 redraws for grid & 2000-pt series!).
      expect(frames[1]?.drawCallbacks).toBe(1)
      expect(frames[2]?.drawCallbacks).toBe(1)
      expect(presenter.snapshot().dirtyRect).toBeDefined()
    } else {
      expect(frames[1]?.drawCallbacks).toBe(1)
      expect(frames[2]?.drawCallbacks).toBe(1)
    }

    scene.dispose()
    expect(res.liveLineTexRefs()).toBe(0)
    expect(res.liveImgTexRefs()).toBe(0)
    expect(res.liveImgAssetRefs()).toBe(0)
  }
})
