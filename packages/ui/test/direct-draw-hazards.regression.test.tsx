import { recordText, mark, type Marker } from "./glyph-fixture"
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  Col, Overlay, Rect, Row, ScrollView, Show, Text, createGeometry, createOverlayAnchor,
  defineShaderPaint, rawColor, registerEffect, signal,
  type Accessor, type FrameStats, type LineTextures, type ImageTextures,
  type RenderFrame, type SceneInteraction, type ScenePresenter, type UploadStats, type ViewGeometry,
} from "../src/index"
import { createScene, type SceneInput } from "../src/runtime/scene"
import { SceneFocus } from "../src/input/focus"
import { PointerSession, type PointerSample } from "../src/input/pointer-session"
import { headlessText } from "../../testing/src/text"
import { createDefaultSharedSceneBackend, WasmSceneCore } from "../src/runtime/scene-wasm"
import {
  compileSubtreeTemplate, HL_LAYOUT_FLAGS, SOA_KIND_PARAGRAPH, SOA_KIND_TEXT,
  SOA_LAYOUT_STRIDE, SOA_TOPO_STRIDE, TOPO_KIND_FLAGS, soaHandleChunk, soaHandleSlot,
} from "../src/runtime/soa-store"
import { FineTree, append, createHost, currentTree, setHostProp, withTreeContext } from "../src/runtime/fine-tree"
import { instantiateTemplate } from "../src/runtime/host-props"
import { PRES_CH_TRANSITION, SharedCutoverState } from "../src/runtime/shared-layout-cutover"
import { HIT_FILTER_ANY, type SharedSceneBackend } from "../src/runtime/shared-scene-bridge"
import { NativeSceneCore } from "../../native/src/platform/scene-core"

const LAYOUT_FLAG_ISLAND = 1 << 8
const wasmBytes = readFileSync(resolve(import.meta.dir, "../wasm/sunglint-scene-core.wasm"))
const wasmModule = new WebAssembly.Module(wasmBytes)

const animatedHazardShader = defineShaderPaint({
  name: "test:hazard-animated-stripe",
  uniformWords: 4,
  usesTime: true,
  fields: [{ name: "color", kind: "vec4f", offset: 0 }] as const,
  wgsl: /* wgsl */ `
fn preparePaint(_offset: u32, _size: vec2f, _scale: f32) {}
fn shadePaint(_uv: vec2f) -> vec4f { return vec4f(1.0); }
`,
})

registerEffect("hazard-animated-stripe", {
  stage: "paint",
  shader: animatedHazardShader,
  defaults: { color: rawColor("#ef4444ff") },
})

function ptr(x: number, y: number, buttons = 0): PointerSample {
  return {
    pointerId: 1,
    point: { x, y },
    state: { buttons, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false },
  }
}

function createTrackedLineTextures() {
  let nextId = 1
  let pruneCalls = 0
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
      const tex: Marker = {
        id: nextId++,
        x: 0,
        width: Math.max(1, line.width),
        height: Math.max(1, line.height),
        references: 1,
      }
      acquired.push({ text: "<paragraph>", tex })
      mark(target, tex, x, line.y)
    },
    flush() {},
    prune() {
      pruneCalls++
    },
    dispose() {},
  }
  return {
    lineTextures,
    acquired,
    pruneCalls: () => pruneCalls,
    liveRefs: () => acquired.reduce((sum, e) => sum + e.tex.references, 0),
    liveTexts: () => acquired.filter(e => e.tex.references > 0).map(e => e.text),
    clearRegistry() {
      byKey.clear()
    },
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

function createHarness(options: {
  width?: number
  height?: number
  layered?: boolean
  partialRedraw?: boolean
  sharedBackend?: SharedSceneBackend
  onFrame?: (stats: FrameStats) => void
}) {
  const width = options.width ?? 400
  const height = options.height ?? 300
  let pending: ((now: number) => void) | undefined
  let now = 0
  let lastStats: FrameStats | undefined
  let lastFrame: RenderFrame | undefined
  let renderCount = 0
  let interaction!: SceneInteraction
  let pointer!: PointerSession
  const textures = createTrackedLineTextures()
  const rawBuffers = [
    new Uint8Array(0),
    new Uint8Array(0),
    new Uint8Array(0),
    new Uint8Array(0),
    new Uint8Array(0),
  ]

  function applyTable(idx: number, table: RenderFrame["tables"]["order"] | undefined): number {
    if (!table) return 0
    const needFull = rawBuffers[idx].byteLength !== table.byteLength
    if (needFull) rawBuffers[idx] = new Uint8Array(table.byteLength)
    return table.flush((data, offset, length) => {
      rawBuffers[idx].set(new Uint8Array(data, offset, length), offset)
    }, needFull)
  }

  const presenter: ScenePresenter = {
    partialRedraw: options.partialRedraw ?? true,
    layered: options.layered ?? false,
    render(frame): UploadStats {
      lastFrame = frame
      renderCount++
      return {
        orderWrites: applyTable(0, frame.tables.order),
        instanceWrites: applyTable(1, frame.tables.instances),
        rectWrites: applyTable(2, frame.tables.rects),
        anchorWrites: applyTable(3, frame.tables.anchors),
        uniformWrites: applyTable(4, frame.tables.uniforms),
        textureUploads: 0,
        drawCalls: frame.batches.length + (frame.overlay?.batches.length ?? 0),
      }
    },
    dispose() {},
  }

  const backend = options.sharedBackend ?? WasmSceneCore.instantiateSync(wasmModule)
  const scene = createScene({
    presenter,
    text: headlessText,
    lineTextures: textures.lineTextures,
    imageTextures: createEmptyImageTextures(),
    sharedBackend: backend,
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput(i): SceneInput {
      interaction = i
      pointer = new PointerSession(i, { contains: () => true })
      return {
        focus: new SceneFocus({ isFocused: () => true, focus() {}, blur() {} }, i),
        pointer,
        viewHost: () => ({} as ReturnType<SceneInput["viewHost"]>),
        openLink() {},
      }
    },
    onFrame(stats) {
      lastStats = stats
      options.onFrame?.(stats)
    },
    onError(err) {
      throw err
    },
  })

  function step(dt = 16): boolean {
    if (!pending) return false
    const cb = pending
    pending = undefined
    now += dt
    cb(now)
    return true
  }

  function drain(maxSteps = 8): number {
    let n = 0
    while (n < maxSteps && step()) n++
    return n
  }

  function click(x: number, y: number): void {
    pointer.down(ptr(x, y, 1), 0)
    pointer.up(ptr(x, y, 0), 0)
  }

  function decodeQuads() {
    const frame = lastFrame
    if (!frame) return []
    const order = new Uint32Array(rawBuffers[0].buffer)
    const instAll = new Uint32Array(rawBuffers[1].buffer)
    const rectAll = new Uint32Array(rawBuffers[2].buffer)
    const out: { x: number; y: number; w: number; h: number; tex: number; kind: number }[] = []
    for (const batch of frame.batches) {
      for (let q = batch.start; q < batch.start + batch.count; q++) {
        const slot = order[q]
        const inst = instAll.subarray(slot * 12, slot * 12 + 12)
        const rectIdx = inst[10]
        const rect = rectAll.subarray(rectIdx * 12, rectIdx * 12 + 12)
        const fRect = new Float32Array(rect.buffer, rect.byteOffset, 12)
        const fInst = new Float32Array(inst.buffer, inst.byteOffset, 12)
        out.push({
          x: fRect[0] + fInst[0],
          y: fRect[1] + fInst[1],
          w: fInst[2],
          h: fInst[3],
          tex: batch.texture?.id ?? 0,
          kind: inst[11] & 0xfff,
        })
      }
    }
    return out
  }

  return {
    scene,
    textures,
    backend,
    step,
    drain,
    click,
    hasPending: () => pending !== undefined,
    get lastStats() { return lastStats },
    get lastFrame() { return lastFrame },
    get renderCount() { return renderCount },
    get interaction() { return interaction },
    get pointer() { return pointer },
    decodeQuads,
    dispose() {
      scene.dispose()
      if (!options.sharedBackend) backend.dispose()
    },
  }
}

describe("DirectDraw & UI latent hazard regressions (H1-H15)", () => {
  test("H1: applyBranchTransition clones COW template props before writing props.transition", () => {
    const template = compileSubtreeTemplate(
      [{ kind: "rect", parentIndex: -1, props: { width: 40, height: 20, style: { fill: rawColor("#3b82f6ff") } } }],
      [0],
    )
    const tree = new FineTree(() => {})
    const showA = signal(true)
    const showB = signal(true)
    let nodeA!: ReturnType<typeof instantiateTemplate>[0]
    let nodeB!: ReturnType<typeof instantiateTemplate>[0]

    tree.mount(() => (
      <Col width={200} height={200}>
        {Show({
          get when() { return showA.get() },
          transition: { enter: { opacity: 0 }, durationMs: 120 },
          children: () => {
            nodeA = instantiateTemplate(template)[0]
            return nodeA
          },
        })}
        {Show({
          get when() { return showB.get() },
          children: () => {
            nodeB = instantiateTemplate(template)[0]
            return nodeB
          },
        })}
      </Col>
    ))

    expect((nodeA.spec.props as { transition?: unknown }).transition).toBeDefined()
    expect((nodeB.spec.props as { transition?: unknown }).transition).toBeUndefined()
    expect((template.staticProps[0] as { transition?: unknown } | undefined)?.transition).toBeUndefined()
    tree.dispose()
  })

  test("H2: FineTree.hasWork includes DirectDraw-only dirtyPaintNodes mutated during running onFrame", () => {
    let targetRect!: ReturnType<typeof createHost>
    let sceneTree!: FineTree
    let injected = false
    const h = createHarness({
      onFrame() {
        if (!injected) {
          injected = true
          // Mutate a DirectDraw-only paint prop (`transform`) while FrameScheduler is `running`.
          setHostProp(targetRect, "transform", { translateX: 25 }, sceneTree)
        }
      },
    })
    h.scene.update(() => {
      sceneTree = currentTree()
      targetRect = createHost("rect", {
        width: 40,
        height: 40,
        transform: { translateX: 0 },
        style: { fill: rawColor("#22c55eff") },
      })
      return (
        <Col width={200} height={100}>
          {targetRect}
        </Col>
      )
    })

    expect(h.step()).toBe(true)
    expect(h.lastStats?.directDraw).toBe(true)
    // Because `transform` was mutated inside `onFrame` while scheduler was `running`,
    // `FineTree.hasWork` must schedule a follow-up frame automatically.
    expect(h.hasPending()).toBe(true)
    const beforeCount = h.renderCount
    expect(h.step()).toBe(true)
    expect(h.renderCount).toBeGreaterThan(beforeCount)
    h.dispose()
  })

  test("H3: Pass-2 pointer-reconcile DirectDraw preserves Pass-1 partial damage union", () => {
    let sceneTree!: FineTree
    let colA!: ReturnType<typeof createHost>
    let colB!: ReturnType<typeof createHost>
    const h = createHarness({ width: 320, height: 120, partialRedraw: true })
    h.scene.update(() => {
      sceneTree = currentTree()
      colA = createHost("col", { width: 60, height: 120, paddingTop: 0 })
      append(colA, createHost("rect", { width: 50, height: 30, style: { fill: rawColor("#3b82f6ff") } }))
      colB = createHost("col", { width: 260, height: 120, paddingLeft: 160 })
      append(colB, createHost("rect", {
        width: 60,
        height: 40,
        style: {
          fill: rawColor("#64748bff"),
          hover: { fill: rawColor("#f97316ff") },
        },
      }))
      return (
        <Row width={320} height={120}>
          {colA}
          {colB}
        </Row>
      )
    })

    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    // Position pointer at x=120, y=15 (initially empty space) via PointerSession so reconcile() tracks it.
    h.pointer.move(ptr(120, 15))
    h.drain()

    // In the same frame: move Card A down (Pass-1 damage on x in [0..50])
    // AND move Card B under the pointer at x=120 (triggering Pass-2 hover repaint on x in [100..160]).
    setHostProp(colA, "paddingTop", 40, sceneTree)
    setHostProp(colB, "paddingLeft", 40, sceneTree)
    h.step()

    expect(h.lastStats?.directDraw).toBe(true)
    const dmg = h.lastFrame?.dirtyRect
    if (dmg) {
      expect(dmg.x).toBeLessThanOrEqual(0)
      expect(dmg.x + dmg.width).toBeGreaterThanOrEqual(160)
      expect(dmg.y).toBeLessThanOrEqual(0)
      expect(dmg.y + dmg.height).toBeGreaterThanOrEqual(70)
    }
    h.dispose()
  })

  test("H4: single-authority DirectDraw stays active when handlers are attached dynamically", () => {
    let sceneTree!: FineTree
    let scrollNode!: ReturnType<typeof createHost>
    const h = createHarness({ width: 200, height: 120 })
    h.scene.update(() => {
      sceneTree = currentTree()
      scrollNode = createHost("scroll", { width: 200, height: 120 })
      append(scrollNode, createHost("rect", { width: 200, height: 400, style: { fill: rawColor("#3b82f6ff") } }))
      return scrollNode
    })
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)

    // Dynamically attaching onPointerDown stays on single-authority DirectDraw.
    setHostProp(scrollNode, "onPointerDown", () => {}, sceneTree)
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    h.dispose()
  })

  test("H5: modal overlay open/close preserves uncontrolled scroll offset and pairs pointer enter/leave", () => {
    const showModal = signal(false)
    const events: string[] = []
    const h = createHarness({ width: 240, height: 120 })
    h.scene.update(() => (
      <Col width={240} height={120}>
        <ScrollView width={240} height={120}>
          <Col width={240}>
            <Rect
              width={240}
              height={120}
              style={{ fill: rawColor("#3b82f6ff") }}
              onPointerEnter={() => events.push("enter-top")}
              onPointerLeave={() => events.push("leave-top")}
            />
            <Rect
              width={240}
              height={240}
              style={{ fill: rawColor("#10b981ff") }}
              onPointerEnter={() => events.push("enter-bottom")}
              onPointerLeave={() => events.push("leave-bottom")}
            />
          </Col>
        </ScrollView>
        {Show({
          get when() { return showModal.get() },
          children: () => (
            <Overlay open={true} modal placement={{ kind: "center" }}>
              <Rect width={80} height={40} {...({ onPointerDown: () => {} } as Record<string, unknown>)} style={{ fill: rawColor("#ffffffff") }} />
            </Overlay>
          ),
        })}
      </Col>
    ))
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)

    // Scroll down 120px via wheel so bottom green rect moves into y=[0..120].
    expect(h.interaction.scroll({ x: 40, y: 40 }, 120, "pixel")).toBe(true)
    h.drain()
    // Hover over y=40 via PointerSession -> must hit bottom green rect (scrolled up by 120px).
    h.pointer.move(ptr(40, 40))
    expect(events).toEqual(["enter-bottom"])

    // Open modal overlay; DirectDraw stays active and pairs enter-bottom with leave-bottom.
    showModal.set(true)
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    expect(events).toEqual(["enter-bottom", "leave-bottom"])

    // Close modal; DirectScroll still holds the ~120px uncontrolled scroll offset.
    showModal.set(false)
    h.drain()
    h.pointer.move(ptr(40, 40))
    expect(events[events.length - 1]).toBe("enter-bottom")
    h.dispose()
  })

  test("H6: 0-layout dirtyPlacements does not set LAYOUT_FLAG_ISLAND on plain <Rect> nodes", () => {
    let sceneTree!: FineTree
    let box!: ReturnType<typeof createHost>
    const h = createHarness({ width: 200, height: 100 })
    h.scene.update(() => {
      sceneTree = currentTree()
      box = createHost("rect", { width: 60, height: 30, style: { fill: rawColor("#3b82f6ff") } })
      return (
        <Col width={200} height={100}>
          {box}
        </Col>
      )
    })
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)

    // Trigger local leaf resize (reflow -> dirtyPlacements, layoutPasses === 0).
    setHostProp(box, "width", 110, sceneTree)
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)

    const bh = box.sharedHandle!
    expect(bh).toBeGreaterThan(0)
    const views = h.backend.chunkViews(soaHandleChunk(bh))
    const lFlags = views.layoutU32[soaHandleSlot(bh) * SOA_LAYOUT_STRIDE + HL_LAYOUT_FLAGS]
    expect(lFlags & LAYOUT_FLAG_ISLAND).toBe(0)
    h.dispose()
  })

  test("H7: DirectDraw <Paragraph> re-rasterizes when align, underline, or strikethrough changes with identical runs", () => {
    const stableRuns = [{ text: "Hi" }] as const
    let sceneTree!: FineTree
    let paraNode!: ReturnType<typeof createHost>
    const h = createHarness({ width: 200, height: 60 })
    h.scene.update(() => {
      sceneTree = currentTree()
      paraNode = createHost("paragraph", {
        width: 200,
        selectable: false,
        runs: stableRuns,
        align: "start",
        underline: false,
      })
      return (
        <Col width={200} height={60}>
          {paraNode}
        </Col>
      )
    })
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    const qStart = h.decodeQuads()
    expect(qStart.length).toBeGreaterThan(0)
    const xStart = qStart[0].x

    // Switch align to "end" while keeping identical `stableRuns` reference.
    setHostProp(paraNode, "align", "end", sceneTree)
    h.drain()
    const qEnd = h.decodeQuads()
    expect(qEnd[0].x).toBeGreaterThan(xStart)

    // Enable underline while keeping identical `stableRuns` reference -> adds decoration quad.
    setHostProp(paraNode, "underline", true, sceneTree)
    h.drain()
    const qUnder = h.decodeQuads()
    expect(qUnder.length).toBeGreaterThan(qEnd.length)
    h.dispose()
  })

  test("H8 & H9: invalidateTextures clears overlay glyphs, triggers prune, and Overlay/Nested ScrollView glyphs cull accurately", () => {
    const showText = signal(true)
    const h = createHarness({ width: 300, height: 200 })
    h.scene.update(() => (
      <Col width={300} height={200}>
        {/* Nested ScrollViews: outer 200px tall, inner 200px tall scrolled down 500px */}
        <ScrollView width={300} height={200}>
          <ScrollView width={300} height={200} offset={500}>
            <Col width={300}>
              <Rect width={300} height={520} style={{ fill: rawColor("#111827ff") }} />
              <Text>NestedVisible</Text>
            </Col>
          </ScrollView>
        </ScrollView>
        <Overlay open={true} placement={{ kind: "absolute", x: 10, y: 10 }}>
          <ScrollView width={120} height={60}>
            <Col width={120}>
              {Show({
                get when() { return showText.get() },
                children: () => <Text>OvTop</Text>,
              })}
              <Rect width={120} height={140} style={{ fill: rawColor("#1f2937ff") }} />
              <Text>OvBottom</Text>
            </Col>
          </ScrollView>
        </Overlay>
      </Col>
    ))
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    // H9 nested ScrollView: NestedVisible (y=520 inside inner scrolled to 500) MUST NOT be culled!
    expect(h.textures.liveTexts()).toContain("NestedVisible")
    // H9 overlay ScrollView: OvTop visible, OvBottom initially offscreen (culled).
    expect(h.textures.liveTexts()).toContain("OvTop")
    expect(h.textures.liveTexts()).not.toContain("OvBottom")

    // Scroll Overlay ScrollView down so OvBottom scrolls in and OvTop scrolls out.
    expect(h.interaction.scroll({ x: 30, y: 30 }, 150, "pixel")).toBe(true)
    h.drain()
    expect(h.textures.liveTexts()).toContain("OvBottom")
    expect(h.textures.liveTexts()).not.toContain("OvTop")

    // H8: invalidateTextures() must invalidate overlay cutover glyphs, clear Rust refs, and prune.
    const prunesBefore = h.textures.pruneCalls()
    h.textures.clearRegistry()
    showText.set(false)
    h.scene.invalidateTextures()
    h.drain()
    expect(h.textures.pruneCalls()).toBeGreaterThan(prunesBefore)
    h.dispose()
  })

  test("H10: DirectDraw uniformDamage uses world coordinates under scroll and marks ShaderPaint-only overlays dirty", () => {
    const h = createHarness({ width: 240, height: 160, layered: true, partialRedraw: true })
    h.scene.update(() => (
      <Col width={240} height={160}>
        <ScrollView width={240} height={160} offset={100}>
          <Col width={240}>
            <Rect width={240} height={100} style={{ fill: rawColor("#111827ff") }} />
            <Rect
              width={80}
              height={40}
              style={{ paintEffect: { name: "hazard-animated-stripe" } }}
            />
            <Rect width={240} height={200} style={{ fill: rawColor("#111827ff") }} />
          </Col>
        </ScrollView>
        <Overlay open={true} placement={{ kind: "absolute", x: 140, y: 20 }}>
          <Rect
            width={60}
            height={40}
            style={{ paintEffect: { name: "hazard-animated-stripe" } }}
          />
        </Overlay>
      </Col>
    ))
    // Initial frame settles layout and mounts animated ShaderPaint uniforms.
    expect(h.step(16)).toBe(true)
    expect(h.lastStats?.directDraw).toBe(true)

    // Advance one animation tick for time-based ShaderPaint.
    expect(h.step(16)).toBe(true)
    expect(h.lastStats?.directDraw).toBe(true)
    // Layered overlay with ShaderPaint-only (no backdropEffect) MUST be marked dirty!
    expect(h.lastFrame?.overlay?.dirty).toBe(true)
    // Content ShaderPaint sits at layout y=100, scrolled by 100 -> world y=0..40 (NOT layout y=100..140).
    const dmg = h.lastFrame?.dirtyRect
    if (dmg) {
      expect(dmg.y).toBeLessThanOrEqual(0)
      expect(dmg.y + dmg.height).toBeLessThanOrEqual(45)
    }
    h.dispose()
  })

  test("H11: non-interactive overlay passes clicks through and hitTest supports >64 stacked nodes", () => {
    let clicked = 0
    const h = createHarness({ width: 200, height: 120 })
    h.scene.update(() => (
      <Col width={200} height={120}>
        <Rect
          width={120}
          height={60}
          style={{ fill: rawColor("#3b82f6ff") }}
          onClick={() => { clicked++ }}
        />
        <Overlay open={true} interactive={false} placement={{ kind: "absolute", x: 0, y: 0 }}>
          <Rect width={120} height={60} style={{ fill: rawColor("#00000022") }} />
        </Overlay>
      </Col>
    ))
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    h.click(30, 30)
    expect(clicked).toBe(1)
    h.dispose()

    // >64 overlapping nodes hit test on both WasmSceneCore and NativeSceneCore.
    const backends: SharedSceneBackend[] = [
      WasmSceneCore.instantiateSync(wasmModule),
      new NativeSceneCore(),
    ]
    for (const backend of backends) {
      const hDeep = createHarness({ width: 100, height: 100, sharedBackend: backend })
      const layers = Array.from({ length: 72 }, (_, i) => i)
      hDeep.scene.update(() => (
        <Col width={100} height={100}>
          {layers.map(i => (
            <Rect
              key={i}
              id={`layer-${i}`}
              width={80}
              height={80}
              transform={{ translateY: -i * 80 }}
              onClick={() => {}}
              style={{ fill: rawColor("#3b82f6ff") }}
            />
          ))}
        </Col>
      ))
      hDeep.drain()
      expect(hDeep.lastStats?.directDraw).toBe(true)
      const out = new Uint32Array(128)
      const count = backend.hitTest!(20, 20, HIT_FILTER_ANY, out)
      expect(count).toBeGreaterThanOrEqual(72)
      const path = hDeep.interaction.hitPath({ x: 20, y: 20 })
      expect(path.length).toBeGreaterThanOrEqual(1)
      hDeep.dispose()
      backend.dispose()
    }
  })

  test("H12: reparented node with unchanged bounds updates layoutParent for DirectInteraction bubbling", () => {
    const clicks: string[] = []
    let parentA!: ReturnType<typeof createHost>
    let parentB!: ReturnType<typeof createHost>
    let childBtn!: ReturnType<typeof createHost>
    const moveToB = signal(false)
    const h = createHarness({ width: 200, height: 100 })
    h.scene.update(() => {
      const sharedChild = createHost("rect", {
        width: 80,
        height: 40,
        style: { fill: rawColor("#22c55eff") },
      })
      childBtn = sharedChild
      parentA = createHost("col", {
        width: 100,
        height: 60,
        onClick: () => clicks.push("A"),
      })
      parentB = createHost("col", {
        width: 100,
        height: 60,
        onClick: () => clicks.push("B"),
      })
      return (
        <Col width={200} height={100}>
          {() => {
            if (!moveToB.get()) {
              append(parentA, sharedChild)
              return parentA
            }
            append(parentB, sharedChild)
            return parentB
          }}
        </Col>
      )
    })
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    h.click(20, 20)
    expect(clicks).toEqual(["A"])

    // Move sharedChild into parentB at the exact same bounds (0, 0, 80, 40).
    moveToB.set(true)
    h.drain()
    expect(childBtn.layoutParent).toBe(parentB)
    h.click(20, 20)
    expect(clicks).toEqual(["A", "B"])
    h.dispose()
  })

  test("H13: in-place <Text> <-> <Paragraph> projection keeps cutover island counts and Rust TOPO_KIND_FLAGS synced", () => {
    const backend = WasmSceneCore.instantiateSync(wasmModule)
    const h = createHarness({ width: 160, height: 60, sharedBackend: backend })
    let sceneTree!: FineTree
    let liveText!: ReturnType<typeof createHost>
    h.scene.update(() => {
      sceneTree = currentTree()
      liveText = createHost("text", { children: "Hello" })
      return (
        <Col width={160} height={60}>
          {liveText}
        </Col>
      )
    })
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    const handle = liveText.sharedHandle!
    expect(handle).toBeGreaterThan(0)
    const kindBefore = backend.chunkViews(soaHandleChunk(handle)).topo[soaHandleSlot(handle) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] & 0xff
    expect(kindBefore).toBe(SOA_KIND_TEXT)

    // Flip to paragraph in-place by adding `align`.
    withTreeContext(sceneTree, undefined, () => setHostProp(liveText, "align", "center", sceneTree))
    expect(liveText.spec.kind).toBe("paragraph")
    h.drain()
    const kindPara = backend.chunkViews(soaHandleChunk(handle)).topo[soaHandleSlot(handle) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] & 0xff
    expect(kindPara).toBe(SOA_KIND_PARAGRAPH)
    expect(sceneTree.sharedCutover?.main.paragraphCount).toBe(1)

    // Flip back to text in-place by clearing `align`.
    withTreeContext(sceneTree, undefined, () => setHostProp(liveText, "align", undefined, sceneTree))
    expect(liveText.spec.kind).toBe("text")
    h.drain()
    const kindBack = backend.chunkViews(soaHandleChunk(handle)).topo[soaHandleSlot(handle) * SOA_TOPO_STRIDE + TOPO_KIND_FLAGS] & 0xff
    expect(kindBack).toBe(SOA_KIND_TEXT)
    expect(sceneTree.sharedCutover?.main.paragraphCount).toBe(0)

    h.dispose()
    backend.dispose()
  })

  test("H14: layered DirectDraw isolates overlay open/close and overlay damage from Content dirtyRect", () => {
    const showOverlay = signal(false)
    let sceneTree!: FineTree
    let leftRect!: ReturnType<typeof createHost>
    let ovRect!: ReturnType<typeof createHost>
    const h = createHarness({ width: 400, height: 200, layered: true, partialRedraw: true })
    h.scene.update(() => {
      sceneTree = currentTree()
      leftRect = createHost("rect", { width: 50, height: 50, style: { fill: rawColor("#3b82f6ff") } })
      return (
        <Col width={400} height={200}>
          {leftRect}
          {Overlay({
            get open() { return showOverlay.get() },
            placement: { kind: "absolute", x: 300, y: 120 },
            children: () => {
              ovRect = createHost("rect", { width: 60, height: 60, style: { fill: rawColor("#ef4444ff") } })
              return ovRect
            },
          })}
        </Col>
      )
    })
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)

    // 1) Opening overlay in layered mode must NOT dirty Content!
    showOverlay.set(true)
    h.drain()
    expect(h.lastStats?.directDraw).toBe(true)
    expect(h.lastFrame?.overlay?.active).toBe(true)
    expect(h.lastFrame?.overlay?.dirty).toBe(true)
    expect(h.lastFrame?.contentDirty).toBe(false)

    // 2) Simultaneous edit of Content left (x=0..50) and Overlay right (x=300..360):
    // Content's dirtyRect must stay bounded to x=[0..50] and NOT expand to Overlay's x=360!
    setHostProp(leftRect, "style", { fill: rawColor("#10b981ff") }, sceneTree)
    setHostProp(ovRect, "style", { fill: rawColor("#f59e0bff") }, sceneTree)
    h.drain()
    expect(h.lastFrame?.contentDirty).toBe(true)
    expect(h.lastFrame?.overlay?.dirty).toBe(true)
    const dmg = h.lastFrame?.dirtyRect
    expect(dmg).toBeDefined()
    expect(dmg!.x + dmg!.width).toBeLessThanOrEqual(60)
    expect(dmg!.y + dmg!.height).toBeLessThanOrEqual(60)

    // 3) Closing overlay in layered mode must NOT dirty Content!
    showOverlay.set(false)
    h.drain()
    expect(h.lastFrame?.overlay?.active).toBe(false)
    expect(h.lastFrame?.contentDirty).toBe(false)
    h.dispose()
  })

  test("H15: R1 single global SharedCutoverState preserves cold-sync isolation, surface masks, pre-constructed overlay ownership, and zero-leak cleanup (R1-I1..R1-I4)", () => {
    const showOverlay = signal(true)
    const ovAnchor = createOverlayAnchor()
    let sceneTree!: FineTree
    let mainBox!: ReturnType<typeof createHost>
    let ovChild!: ReturnType<typeof createHost>
    const backend = WasmSceneCore.instantiateSync(wasmModule)
    const h = createHarness({ width: 400, height: 240, layered: true, partialRedraw: true, sharedBackend: backend })
    h.scene.update(() => {
      sceneTree = currentTree()
      mainBox = createHost("rect", { width: 80, height: 40, style: { fill: rawColor("#3b82f6ff") } })
      // Pre-constructed child passed directly to Overlay({ children }) verifies attachHost subtree overlay propagation.
      ovChild = createHost("rect", {
        width: 70, height: 30, anchorRef: ovAnchor,
        layoutId: "r1-shared-card",
        style: { fill: rawColor("#ef4444ff") },
      })
      return (
        <Col width={400} height={240}>
          {mainBox}
          {Overlay({
            get open() { return showOverlay.get() },
            placement: { kind: "absolute", x: 200, y: 80 },
            children: Col({ width: 90, children: ovChild }),
          })}
        </Col>
      )
    })
    h.drain()
    const cut = sceneTree.sharedCutover!
    const ov = [...sceneTree.overlays][0]
    expect(ov).toBeDefined()
    expect(cut.overlayScopes.size).toBe(1)

    // R1-I4 / attachHost invariant: pre-constructed nested overlay child receives ov ownership.
    expect(ovChild.overlay).toBe(ov)
    const mainH = mainBox.sharedHandle!
    const ovH = ovChild.sharedHandle!
    expect(cut.handleToNode.get(mainH)).toBe(mainBox)
    expect(cut.handleToNode.get(ovH)).toBe(ovChild)
    expect(cut.directAnchors.get(ovAnchor)).toBe(ovChild)
    const baseNodeCountWithOverlay = backend.nodeCount

    // R1-I1: Cold-sync on overlay does NOT clear main handles or allocate duplicate handles.
    cut.markTopologyDirty(ov)
    sceneTree.markOverlaysDirty()
    h.drain()
    expect(cut.handleToNode.get(mainH)).toBe(mainBox)
    expect(cut.handleToNode.get(ovH)).toBe(ovChild)
    expect(cut.overlayScope(ov).duplicateHandles.length).toBe(0)
    expect(cut.main.duplicateHandles.length).toBe(0)

    // R1-I1 (reverse): Cold-sync on main does NOT clear overlay handles or allocate duplicate handles.
    cut.markTopologyDirty()
    sceneTree.invalidateLayout()
    h.drain()
    expect(cut.handleToNode.get(mainH)).toBe(mainBox)
    expect(cut.handleToNode.get(ovH)).toBe(ovChild)
    expect(cut.main.duplicateHandles.length).toBe(0)
    expect(cut.overlayScope(ov).duplicateHandles.length).toBe(0)

    // R1-I2: Main vs overlay presentation masks stay strictly isolated.
    cut.clearPresChannels()
    cut.markPresChannel(ovChild, PRES_CH_TRANSITION)
    expect(cut.hasOverlayTransitionChange).toBe(true)
    expect(cut.hasMainTransitionChange).toBe(false)
    cut.clearPresChannels()
    cut.markPresChannel(mainBox, PRES_CH_TRANSITION)
    expect(cut.hasMainTransitionChange).toBe(true)
    expect(cut.hasOverlayTransitionChange).toBe(false)
    cut.clearPresChannels()

    // R1-I3: Closing overlay disposes its scope, frees all overlay handles, and clears its anchors without leaking.
    showOverlay.set(false)
    h.drain()
    expect(cut.overlayScopes.size).toBe(0)
    expect(cut.handleToNode.get(ovH)).toBeUndefined()
    expect(cut.directAnchors.get(ovAnchor)).toBeUndefined()
    expect(cut.handleToNode.get(mainH)).toBe(mainBox)
    expect(backend.nodeCount).toBeLessThan(baseNodeCountWithOverlay)

    h.dispose()
    backend.dispose()
  })

  test("H16: R2 compact LocalGeoState bitmask preserves per-field overrides, expires on tickRevision advance, and snapshots unoverridden fields on unbind (R2-I4)", () => {
    const backend = WasmSceneCore.instantiateSync(wasmModule)
    const h = createHarness({ width: 320, height: 200, sharedBackend: backend })
    let sceneTree!: FineTree
    let box!: ReturnType<typeof createHost>
    h.scene.update(() => {
      sceneTree = currentTree()
      box = createHost("rect", { width: 100, height: 40, style: { fill: rawColor("#3b82f6ff") } })
      return <Col width={320} height={200}>{box}</Col>
    })
    h.drain()
    const rev0 = backend.tickRevision ?? 0
    expect(box.bounds).toEqual({ x: 0, y: 0, width: 100, height: 40 })
    expect(box.measuredWidth).toBe(100)
    expect(box.measuredHeight).toBe(40)
    expect(box.hasLocalBoundsOverride?.(rev0)).toBe(false)

    // Override ONLY measuredWidth in rev0 -> measuredHeight stays live from Rust Block C, bounds override remains false.
    box.measuredWidth = 77
    expect(box.measuredWidth).toBe(77)
    expect(box.measuredHeight).toBe(40)
    expect(box.hasLocalBoundsOverride?.(rev0)).toBe(false)

    // Also override bounds in rev0 -> both bits coexist independently in same epoch.
    box.bounds = { x: 5, y: 6, width: 70, height: 30 }
    expect(box.hasLocalBoundsOverride?.(rev0)).toBe(true)
    expect(box.bounds).toEqual({ x: 5, y: 6, width: 70, height: 30 })
    expect(box.measuredWidth).toBe(77)

    // Advance tickRevision via layout update -> ALL local overrides expire back to Rust Block C authority.
    setHostProp(box, "width", 120, sceneTree)
    h.drain()
    const rev1 = backend.tickRevision ?? 0
    expect(rev1).toBeGreaterThan(rev0)
    expect(box.hasLocalBoundsOverride?.(rev1)).toBe(false)
    expect(box.bounds).toEqual({ x: 0, y: 0, width: 120, height: 40 })
    expect(box.measuredWidth).toBe(120)
    expect(box.measuredHeight).toBe(40)

    // Override ONLY paintHeight in rev1, then snapshot-unbind -> paintHeight keeps local value, bounds/measured snapshot from Rust.
    box.paintHeight = 99
    box.unbindShared?.(true)
    expect(box.paintHeight).toBe(99)
    expect(box.bounds).toEqual({ x: 0, y: 0, width: 120, height: 40 })
    expect(box.measuredWidth).toBe(120)

    h.dispose()
    backend.dispose()
  })

  test("H17: R3 Rust single spatial authority preserves f64 precision, Frame-0 overlay anchors, singular LCA relative matrices, and pinned multi-scene spatial views", () => {
    // Use the shared default WASM instance so sibling scene creation forces SCENES Vec reallocation.
    const backend = createDefaultSharedSceneBackend()
    const h = createHarness({ width: 320, height: 240, sharedBackend: backend })
    const anchor = createOverlayAnchor()
    const refAnchor = createOverlayAnchor()
    const ovPanelAnchor = createOverlayAnchor()
    const tx = signal(16 + 1e-9)
    const parentScale = signal(1)
    let worldGeo!: Accessor<ViewGeometry | undefined>
    let relGeo!: Accessor<ViewGeometry | undefined>
    let ovGeo!: Accessor<ViewGeometry | undefined>

    h.scene.update(() => {
      worldGeo = createGeometry(anchor)
      relGeo = createGeometry(anchor, { relativeTo: refAnchor })
      ovGeo = createGeometry(ovPanelAnchor)
      return (
        <Col width={320} height={240}>
          <Col transform={() => ({ scale: parentScale.get() })} padding={10} gap={8}>
            <Rect anchorRef={refAnchor} width={40} height={20} style={{ fill: rawColor("#1e293bff") }} />
            <Rect
              anchorRef={anchor}
              width={60}
              height={24}
              transform={() => ({ translateX: tx.get() })}
              style={{ fill: rawColor("#3b82f6ff") }}
            />
          </Col>
          <Overlay
            open
            placement={{
              kind: "anchor",
              anchor,
              side: "bottom",
              align: "start",
              gap: 4,
            }}
          >
            <Rect anchorRef={ovPanelAnchor} width={80} height={30} style={{ fill: rawColor("#ef4444ff") }} />
          </Overlay>
        </Col>
      )
    })

    // Frame 0: overlay anchor resolves immediately via Rust live computeNodeSpatial, and f64 precision holds.
    h.drain()
    const panelBounds = ovGeo()?.frame
    expect(panelBounds).toBeDefined()
    expect(panelBounds!.x).toBeCloseTo(26, 6)
    expect(panelBounds!.y).toBeCloseTo(66, 6)
    expect(worldGeo()?.frame.x).toBe(26 + 1e-9)

    // In-place f64 subpixel delta (same f32 bits!) still updates Rust SpatialRecord accurately.
    tx.set(16 + 2e-9)
    h.drain()
    expect(worldGeo()?.frame.x).toBe(26 + 2e-9)

    // Force SCENES Vec reallocation inside the shared WASM instance — cached Float64Array view must NOT read NaN!
    const siblings = Array.from({ length: 12 }, () => createDefaultSharedSceneBackend())
    try {
      const afterRealloc = worldGeo()
      expect(afterRealloc).toBeDefined()
      expect(Number.isFinite(afterRealloc!.frame.x)).toBe(true)
      expect(afterRealloc!.frame.x).toBe(26 + 2e-9)
    } finally {
      for (const s of siblings) s.dispose()
    }

    // Singular common ancestor (scale = 0): pure-Rust LCA queryRelativeMatrix still resolves exact relative offset!
    parentScale.set(0)
    h.drain()
    const rel = relGeo()
    expect(rel).toBeDefined()
    expect(rel!.frame.x).toBe(16 + 2e-9)
    expect(rel!.frame.y).toBe(28)

    h.dispose()
    backend.dispose()
  })

  test("a sticky header moved inside an overlay is redrawn at both positions when another overlay node also changes", () => {
    const inset = signal(30)
    const fill = signal(rawColor("#3b82f6ff"))
    const h = createHarness({ width: 200, height: 300 })
    h.scene.update(() => (
      <Col width={200} height={300}>
        <Overlay open={true} interactive={false} placement={{ kind: "absolute", x: 0, y: 0 }}>
          <ScrollView width={100} height={200}>
            <Col width={100}>
              <Rect width={100} height={20} />
              <Rect width={100} height={10} sticky="top" stickyOffset={inset.get()} style={{ fill: rawColor("#ffffffff") }} />
              <Rect width={100} height={100} />
              <Rect width={100} height={10} style={{ fill: fill.get() }} />
              <Rect width={100} height={300} />
            </Col>
          </ScrollView>
        </Overlay>
      </Col>
    ))
    h.drain()
    inset.set(60)
    fill.set(rawColor("#ef4444ff"))
    h.step()
    // No dirtyRect means a full redraw, which would hide a missing region.
    const dmg = h.lastFrame?.dirtyRect
    expect(dmg).toBeDefined()
    // The pinned header moves from y=30 to y=60; the recolored rect is at y=130.
    expect(dmg!.y).toBeLessThanOrEqual(30)
    expect(dmg!.y + dmg!.height).toBeGreaterThanOrEqual(140)
    h.dispose()
  })
})
