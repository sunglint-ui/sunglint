import { expect, spyOn, test } from "bun:test"
import { Rect, defineShaderPaint } from "@sunglint/ui"
import { Composition, publishBatches, type Batch, type RecordTable, type RenderFrame } from "@sunglint/ui/host"
import { mount } from "../src/host/mount"
import { Presenter, WebGPUUnavailableError } from "../src/render/gpu"
import { verifyLayerRollback } from "./layer-rollback"
import { WebGL2Presenter, type WebGL2Shaders } from "../src/render/webgl2"

interface TexSub2DCall {
  x: number
  y: number
  w: number
  h: number
  srcOffset: number
}

interface MockGL {
  readonly gl: WebGL2RenderingContext
  lost: boolean
  nextError: number
  drawingBufferWidth: number
  drawingBufferHeight: number
  readonly linkedPrograms: number
  readonly deletedTextures: Set<object>
  readonly deletedPrograms: Set<object>
  readonly deletedBuffers: Set<object>
  readonly deletedFramebuffers: Set<object>
  readonly texSub2D: TexSub2DCall[]
  readonly texStorage2DCalls: [number, number, number][]
  readonly copyTexSub3DCalls: number[]
  readonly scissorCalls: [number, number, number, number][]
  readonly firstInstances: number[]
  readonly instancedDraws: number[]
  readonly elementDraws: number[]
  readonly blits: { read: object | null; draw: object | null; args: number[] }[]
  readonly boundTextures: Map<string, object | null>
  readonly texture2DBindHistory: { unit: number; texture: object | null }[]
  readonly texture2DArrayBindCount: number
}

function createMockGL(maxTextureSize = 256): MockGL {
  let idCounter = 1
  let activeUnit = 0
  let readFbo: object | null = null
  let drawFbo: object | null = null
  let linkedPrograms = 0
  let texture2DArrayBindCount = 0
  const boundTextures = new Map<string, object | null>()
  const texture2DBindHistory: { unit: number; texture: object | null }[] = []
  const deletedTextures = new Set<object>()
  const deletedPrograms = new Set<object>()
  const deletedBuffers = new Set<object>()
  const deletedFramebuffers = new Set<object>()
  const texSub2D: TexSub2DCall[] = []
  const texStorage2DCalls: [number, number, number][] = []
  const copyTexSub3DCalls: number[] = []
  const scissorCalls: [number, number, number, number][] = []
  const firstInstances: number[] = []
  const instancedDraws: number[] = []
  const elementDraws: number[] = []
  const blits: { read: object | null; draw: object | null; args: number[] }[] = []

  const state: {
    lost: boolean
    nextError: number
    drawingBufferWidth: number
    drawingBufferHeight: number
  } = {
    lost: false,
    nextError: 0,
    drawingBufferWidth: 200,
    drawingBufferHeight: 100,
  }

  const GL = {
    NO_ERROR: 0,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ACTIVE_UNIFORM_BLOCKS: 0x8a36,
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_ARRAY_TEXTURE_LAYERS: 0x88ff,
    MAX_VIEWPORT_DIMS: 0x0d3a,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    UNIFORM_BUFFER: 0x8a11,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    BLEND: 0x0be2,
    SCISSOR_TEST: 0x0c11,
    COLOR_BUFFER_BIT: 0x4000,
    TRIANGLES: 0x0004,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_2D_ARRAY: 0x8c1a,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    CLAMP_TO_EDGE: 0x812f,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    RED_INTEGER: 0x8d94,
    RGBA_INTEGER: 0x8d99,
    R32UI: 0x8236,
    RGBA32UI: 0x8d70,
    FRAMEBUFFER: 0x8d40,
    READ_FRAMEBUFFER: 0x8ca8,
    DRAW_FRAMEBUFFER: 0x8ca9,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_SKIP_PIXELS: 0x0cf4,
    UNPACK_SKIP_ROWS: 0x0cf3,

    get drawingBufferWidth() { return state.drawingBufferWidth },
    get drawingBufferHeight() { return state.drawingBufferHeight },
    isContextLost: () => state.lost,
    getError() { const err = state.nextError; state.nextError = 0; return err },
    getParameter(param: number) {
      if (state.lost) return null
      if (param === GL.MAX_TEXTURE_SIZE) return maxTextureSize
      if (param === GL.MAX_ARRAY_TEXTURE_LAYERS) return 16
      if (param === GL.MAX_VIEWPORT_DIMS) return new Int32Array([maxTextureSize, maxTextureSize])
      return 0
    },
    createProgram: () => state.lost ? null : { kind: "program", id: idCounter++ },
    createShader: () => state.lost ? null : { kind: "shader", id: idCounter++ },
    createBuffer: () => state.lost ? null : { kind: "buffer", id: idCounter++ },
    createTexture: () => state.lost ? null : { kind: "texture", id: idCounter++ },
    createFramebuffer: () => state.lost ? null : { kind: "fbo", id: idCounter++ },
    deleteProgram(handle: object | null) { if (handle) deletedPrograms.add(handle) },
    deleteShader() {},
    deleteBuffer(handle: object | null) { if (handle) deletedBuffers.add(handle) },
    deleteTexture(handle: object | null) { if (handle) deletedTextures.add(handle) },
    deleteFramebuffer(handle: object | null) { if (handle) deletedFramebuffers.add(handle) },
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => "",
    attachShader() {},
    linkProgram() { linkedPrograms++ },
    getProgramParameter(_program: object, param: number) {
      if (param === GL.LINK_STATUS) return true
      if (param === GL.ACTIVE_UNIFORM_BLOCKS) return 1
      return 0
    },
    getProgramInfoLog: () => "",
    useProgram() {},
    getUniformLocation: (_program: object, name: string) => ({ name }),
    uniform1i() {},
    uniform1ui(_loc: object | null, value: number) { firstInstances.push(value) },
    uniformBlockBinding() {},
    bindBuffer() {},
    bufferData() {},
    bufferSubData() {},
    bindBufferBase() {},
    blendFunc() {},
    enable() {},
    disable() {},
    viewport() {},
    clearColor() {},
    clear() {},
    scissor(x: number, y: number, w: number, h: number) { scissorCalls.push([x, y, w, h]) },
    activeTexture(unit: number) { activeUnit = unit - GL.TEXTURE0 },
    bindTexture(target: number, texture: object | null) {
      boundTextures.set(`${activeUnit}:${target}`, texture)
      if (target === GL.TEXTURE_2D) texture2DBindHistory.push({ unit: activeUnit, texture })
      if (target === GL.TEXTURE_2D_ARRAY) texture2DArrayBindCount++
    },
    texParameteri() {},
    texStorage2D(_target: number, _levels: number, internalFormat: number, width: number, height: number) {
      texStorage2DCalls.push([internalFormat, width, height])
    },
    texStorage3D() {},
    texSubImage2D(
      _target: number, _level: number, x: number, y: number, w: number, h: number,
      _format: number, _type: number, _data: Uint32Array, srcOffset: number,
    ) {
      texSub2D.push({ x, y, w, h, srcOffset })
    },
    texSubImage3D() {},
    copyTexSubImage3D(_target: number, _level: number, _x: number, _y: number, z: number) {
      copyTexSub3DCalls.push(z)
    },
    generateMipmap() {},
    pixelStorei() {},
    bindFramebuffer(target: number, fbo: object | null) {
      if (target === GL.FRAMEBUFFER) { readFbo = fbo; drawFbo = fbo }
      else if (target === GL.READ_FRAMEBUFFER) readFbo = fbo
      else if (target === GL.DRAW_FRAMEBUFFER) drawFbo = fbo
    },
    framebufferTexture2D() {},
    framebufferTextureLayer() {},
    checkFramebufferStatus: () => GL.FRAMEBUFFER_COMPLETE,
    blitFramebuffer(...args: number[]) { blits.push({ read: readFbo, draw: drawFbo, args }) },
    drawElements(_mode: number, count: number) { elementDraws.push(count) },
    drawElementsInstanced(_mode: number, _count: number, _type: number, _offset: number, instances: number) {
      instancedDraws.push(instances)
    },
  }

  return {
    gl: GL as unknown as WebGL2RenderingContext,
    get lost() { return state.lost },
    set lost(v: boolean) { state.lost = v },
    get nextError() { return state.nextError },
    set nextError(v: number) { state.nextError = v },
    get drawingBufferWidth() { return state.drawingBufferWidth },
    set drawingBufferWidth(v: number) { state.drawingBufferWidth = v },
    get drawingBufferHeight() { return state.drawingBufferHeight },
    set drawingBufferHeight(v: number) { state.drawingBufferHeight = v },
    get linkedPrograms() { return linkedPrograms },
    deletedTextures,
    deletedPrograms,
    deletedBuffers,
    deletedFramebuffers,
    texSub2D,
    texStorage2DCalls,
    copyTexSub3DCalls,
    scissorCalls,
    firstInstances,
    instancedDraws,
    elementDraws,
    blits,
    boundTextures,
    texture2DBindHistory,
    get texture2DArrayBindCount() { return texture2DArrayBindCount },
  }
}

const dummyProgram = { vertex: "#version 300 es", fragment: "#version 300 es", textures: {}, firstInstance: "naga_vs_first_instance" }

function makeShaders(paints: Record<number, typeof dummyProgram> = {}): WebGL2Shaders {
  return {
    quad: dummyProgram,
    composite: dummyProgram,
    backdrop: dummyProgram,
    backdropHorizontal: dummyProgram,
    paints,
  }
}

function fakeCanvas(mock: MockGL | null) {
  return {
    width: 0,
    height: 0,
    getContext: (type: string) => type === "webgl2" ? (mock?.gl ?? null) : null,
  } as unknown as HTMLCanvasElement
}

function makeTable(words: number, count: number): RecordTable {
  const capacity = Math.max(16, count)
  const data = new Uint32Array(capacity * words)
  for (let i = 0; i < count * words; i++) data[i] = i
  let dirty = count > 0
  return {
    get byteLength() { return data.byteLength },
    flush(write, full) {
      if ((full || dirty) && count > 0) write(data.buffer, 0, count * words * 4)
      dirty = false
      return count
    },
  }
}

function emptyTables(orderCount = 0) {
  return {
    order: makeTable(1, orderCount),
    instances: makeTable(12, Math.max(16, orderCount)),
    rects: makeTable(8, 16),
    anchors: makeTable(12, 16),
  }
}

test("WebGL2Presenter rejects unavailable or already-lost contexts and validates registered paint shaders", () => {
  expect(() => WebGL2Presenter.create(fakeCanvas(null), makeShaders())).toThrow("WebGL2 canvas context unavailable.")

  const lostMock = createMockGL()
  lostMock.lost = true
  expect(() => WebGL2Presenter.create(fakeCanvas(lostMock), makeShaders())).toThrow("WebGL2 canvas context unavailable.")

  const paintA = defineShaderPaint({ name: "paintA", wgsl: "fn shade(uv: vec2f) -> vec4f { return vec4f(1.0); }", uniformWords: 0, usesTime: false, fields: [] })
  const paintB = defineShaderPaint({ name: "paintB", wgsl: "fn shade(uv: vec2f) -> vec4f { return vec4f(0.5); }", uniformWords: 0, usesTime: false, fields: [] })
  const unused = defineShaderPaint({ name: "unused", wgsl: "fn shade(uv: vec2f) -> vec4f { return vec4f(0.0); }", uniformWords: 0, usesTime: false, fields: [] })

  // Missing generated WebGL2 program fails eagerly on create.
  const mockMissing = createMockGL()
  expect(() => WebGL2Presenter.create(fakeCanvas(mockMissing), makeShaders({ [paintA.id]: dummyProgram }), [paintA, paintB]))
    .toThrow('Missing generated WebGL2 program for paint shader "paintB".')

  // Duplicate paint shader fails eagerly on create.
  const mockDup = createMockGL()
  expect(() => WebGL2Presenter.create(fakeCanvas(mockDup), makeShaders({ [paintA.id]: dummyProgram }), [paintA, paintA]))
    .toThrow('Duplicate paint shader "paintA".')

  // Only built-in (4) + registered paints (1) are linked; unused generated paints are skipped.
  const mockOk = createMockGL()
  const presenter = WebGL2Presenter.create(
    fakeCanvas(mockOk),
    makeShaders({ [paintA.id]: dummyProgram, [unused.id]: dummyProgram }),
    [paintA],
  )
  try {
    expect(mockOk.linkedPrograms).toBe(5)
  } finally {
    presenter.dispose()
  }
})

test("WebGL2Presenter uploads multi-row tables, deduplicates pass state, unbinds FBO textures, and restores cleanly", () => {
  const mock = createMockGL(256)
  const presenter = WebGL2Presenter.create(fakeCanvas(mock), makeShaders())
  try {
    // Grow texture array copies existing layers cleanly.
    const texId = presenter.createTexture(64, 64, 2)
    presenter.growTextureArray(texId, 4)
    expect(mock.copyTexSub3DCalls).toEqual([0, 1])

    // 300 order words > width 256 -> must split into row 0 (256) + row 1 (44).
    const tables = emptyTables(300)
    const scope = new Composition(() => ({ x: 10, y: 10, width: 40, height: 40 }))
    scope.configure(undefined, 0.5)
    const clip = { bounds: { x: 0, y: 0, width: 100, height: 50 } }
    const batches: Batch[] = [
      { start: 0, count: 5, texture: texId, clip },
      { start: 6, count: 7, texture: texId, clip },
      { start: 13, count: 2, composition: scope },
      { start: 15, count: 1, backdrop: { sigma: 4, measure: () => ({ x: 0, y: 0, width: 60, height: 40 }) } },
    ]
    const frame: RenderFrame = {
      size: { width: 200, height: 100 },
      scale: 1,
      tables,
      batches,
      clearColor: [0, 0, 0, 1],
    }

    const beforeArrayBinds = mock.texture2DArrayBindCount
    const stats = presenter.render(frame)
    expect(stats).toBeDefined()
    expect(stats!.drawCalls).toBe(6) // 2 root quads + 1 child quad + 1 composite + 2 backdrop
    expect(stats!.compositionRenders).toBe(1)

    // Verify multi-row upload of the 300-entry order table (width 256 -> 256 + 44).
    expect(mock.texSub2D.slice(0, 2)).toEqual([
      { x: 0, y: 0, w: 256, h: 1, srcOffset: 0 },
      { x: 0, y: 1, w: 44, h: 1, srcOffset: 256 },
    ])

    // Adjacent batches with the same texture and scissor only bind once and set scissor once.
    expect(mock.texture2DArrayBindCount - beforeArrayBinds).toBe(2) // 1 for texId (2 adjacent root batches) + 1 for child blank
    expect(mock.firstInstances).toEqual([13, 0, 6, 15])
    expect(mock.instancedDraws).toEqual([2, 5, 7, 1])

    // Backdrop blit explicitly binds non-null READ_FRAMEBUFFER and final blit flips Y to default FBO (null).
    expect(mock.blits.length).toBe(2)
    expect(mock.blits[0]!.read).not.toBeNull()
    expect(mock.blits[0]!.draw).not.toBeNull()
    expect(mock.blits[1]!.draw).toBeNull()
    expect(mock.blits[1]!.args).toEqual([0, 0, 200, 100, 0, 100, 200, 0, mock.gl.COLOR_BUFFER_BIT, mock.gl.NEAREST])

    // Both composite (unit 5) and backdrop (units 5 & 6) unbind TEXTURE_2D FBO attachments after drawing.
    expect(mock.boundTextures.get(`5:${mock.gl.TEXTURE_2D}`)).toBeNull()
    expect(mock.boundTextures.get(`6:${mock.gl.TEXTURE_2D}`)).toBeNull()

    // Custom GPU passes throw explicitly on WebGL2.
    expect(() => presenter.render({
      ...frame,
      batches: [{
        start: 0, count: 1,
        custom: { passKind: 1, resourceId: 1, measure: () => ({ x: 0, y: 0, width: 20, height: 20 }) },
      }],
    })).toThrow("Custom GPU passes require WebGPU.")

    // Context loss suspends rendering; restore rebuilds resources with monotonic texture IDs.
    mock.lost = true
    expect(presenter.render(frame)).toBeUndefined()

    mock.lost = false
    presenter.restore()
    // Releasing an old pre-loss texture ID must not delete newly allocated handles.
    const deletedBefore = mock.deletedTextures.size
    presenter.releaseTexture(texId)
    expect(mock.deletedTextures.size).toBe(deletedBefore)

    // After restore, the next frame recaptures compositions and succeeds with fresh textures.
    const newTex = presenter.createTexture(32, 32, 1)
    expect(newTex).toBeGreaterThan(texId)
    const restoredStats = presenter.render({
      ...frame,
      batches: [{ start: 0, count: 5, texture: newTex }, { start: 12, count: 2, composition: scope }],
    })
    expect(restoredStats?.compositionRenders).toBe(1)
  } finally {
    presenter.dispose()
  }
  expect(mock.deletedPrograms.size).toBe(4)
  expect(mock.deletedBuffers.size).toBeGreaterThanOrEqual(2)
})

test("WebGL2 keeps the content alpha channel exactly when the mount is transparent", () => {
  const original = globalThis.OffscreenCanvas
  for (const layered of [false, true]) for (const transparent of [false, true]) {
    const mock = createMockGL()
    const requested: { target: string; type: string; alpha?: boolean }[] = []
    const surface = (target: string) => Object.assign(new EventTarget(), {
      width: 1, height: 1,
      getContext(type: string, options?: { alpha?: boolean }) {
        requested.push({ target, type, alpha: options?.alpha })
        return type === "webgl2" ? mock.gl : {}
      },
    })
    globalThis.OffscreenCanvas = function () { return surface("offscreen") } as unknown as typeof OffscreenCanvas
    try {
      WebGL2Presenter.create(surface("content") as unknown as HTMLCanvasElement, makeShaders(), [],
        layered ? surface("overlay") as unknown as HTMLCanvasElement : undefined, { transparent }).dispose()
    } finally {
      globalThis.OffscreenCanvas = original
    }
    expect(requested.find(request => request.target === "content")?.alpha).toBe(transparent)
    if (layered) expect(requested.find(request => request.target === "offscreen")?.alpha).toBe(true)
  }
})

test("WebGL2 presents content and out-painted overlays independently in one context", () => {
  const mock = createMockGL()
  const original = globalThis.OffscreenCanvas
  globalThis.OffscreenCanvas = class extends EventTarget {
    get width() { return mock.drawingBufferWidth }
    set width(value) { mock.drawingBufferWidth = value }
    get height() { return mock.drawingBufferHeight }
    set height(value) { mock.drawingBufferHeight = value }
    getContext(type: string) { return type === "webgl2" ? mock.gl : null }
    transferToImageBitmap() { return { width: this.width, height: this.height, close() {} } }
  } as unknown as typeof OffscreenCanvas

  function output() {
    const transfers: number[][] = []
    const canvas = {
      width: 0, height: 0,
      getContext: (type: string) => type === "bitmaprenderer" ? {
        canvas,
        transferFromImageBitmap(bitmap: ImageBitmap) {
          if (fail && transfers === popup.transfers) {
            fail = false
            throw new Error("overlay submission")
          }
          transfers.push([bitmap.width, bitmap.height])
        },
      } : null,
    }
    return { canvas: canvas as unknown as HTMLCanvasElement, transfers }
  }

  let fail = false
  const content = output()
  const popup = output()
  let presenter: WebGL2Presenter | undefined
  try {
    presenter = WebGL2Presenter.create(content.canvas, makeShaders(), [], popup.canvas)
    const texture = presenter.createTexture(1, 1)
    const frame: RenderFrame = {
      size: { width: 100, height: 50 }, scale: 2, clearColor: [0, 0, 0, 1],
      tables: emptyTables(2), batches: [{ start: 0, count: 1, texture }],
    }
    const overlay = {
      active: true, dirty: true, modal: false, dismissOnOutside: true, hitRegions: [],
      clearColor: [0, 0, 0, 0] as const, bounds: { x: -12, y: 25, width: 110, height: 40 },
      batches: [{ start: 1, count: 1, texture, clip: { bounds: { x: -16, y: 30, width: 32, height: 20 } } }],
    }
    expect(presenter.layered).toBe(true)
    presenter.render(frame)
    expect(presenter.render({ ...frame, contentDirty: false, overlay })?.drawCalls).toBe(1)
    expect(content.transfers).toEqual([[200, 100]])
    expect(popup.transfers).toEqual([[220, 80]])
    expect(mock.firstInstances).toEqual([0, 1])
    expect(mock.scissorCalls.at(-1)).toEqual([0, 10, 56, 40])

    presenter.render({ ...frame, contentDirty: true, overlay: { ...overlay, dirty: false } })
    expect(content.transfers).toEqual([[200, 100], [200, 100]])
    expect(popup.transfers).toEqual([[220, 80]])
    expect(mock.linkedPrograms).toBe(4)

    presenter.render({ ...frame, contentDirty: false, overlay: { ...overlay, active: false } })
    expect(popup.canvas.width).toBe(1)
    expect(mock.deletedFramebuffers.size).toBe(1)
    expect(content.transfers).toHaveLength(2)

    const blurred = { ...overlay, batches: [{
      ...overlay.batches[0], backdrop: { sigma: 4, measure: () => ({ x: 2, y: 30, width: 14, height: 10 }) },
    }] }
    expect(presenter.render({ ...frame, contentDirty: false, overlay: blurred })?.drawCalls).toBe(4)
    expect(presenter.render({ ...frame, contentDirty: true, overlay: { ...blurred, dirty: false } })?.drawCalls).toBe(5)
    expect(popup.transfers).toHaveLength(3)
    verifyLayerRollback(presenter, () => { fail = true })
  } finally {
    presenter?.dispose()
    globalThis.OffscreenCanvas = original
  }
})

test("mount falls back to WebGL2 only on WebGPUUnavailableError and recovers from context loss", async () => {
  const mock = createMockGL(256)
  const listeners = new Map<string, Set<(event: Event) => void>>()
  const rafQueue: FrameRequestCallback[] = []
  let nextRafId = 1

  const oldRaf = globalThis.requestAnimationFrame
  const oldCancelRaf = globalThis.cancelAnimationFrame
  const oldResizeObserver = globalThis.ResizeObserver
  const oldMatchMedia = globalThis.matchMedia
  const oldOffscreenCanvas = globalThis.OffscreenCanvas
  const oldWindow = globalThis.window
  const oldDocument = globalThis.document

  class FakeOffscreenCanvas {
    constructor(public width: number, public height: number) {}
    getContext() {
      return {
        clearRect() {}, drawImage() {}, setTransform() {}, fillText() {}, fillRect() {},
        measureText: (t: string) => ({ width: t.length * 8 }),
      }
    }
  }
  class FakeElement extends EventTarget {
    style: Record<string, unknown> = {
      touchAction: "",
      cursor: "",
      getPropertyPriority: () => "",
      setProperty() {},
    }
    dataset: Record<string, string> = {}
    children: FakeElement[] = []
    tabIndex = 0
    width = 200
    height = 100
    clientWidth = 200
    clientHeight = 100
    id = "webgl2-test"
    private readonly attrs = new Map<string, string>()
    ownerDocument!: FakeDoc
    hasAttribute = (k: string) => this.attrs.has(k)
    getAttribute = (k: string) => this.attrs.get(k) ?? null
    setAttribute = (k: string, v: string) => { this.attrs.set(k, v) }
    removeAttribute = (k: string) => { this.attrs.delete(k) }
    matches = () => false
    focus() {}
    blur() {}
    after() {}
    remove() {}
    append(...nodes: FakeElement[]) { this.children.push(...nodes) }
    appendChild(child: FakeElement) { this.children.push(child); return child }
    replaceChildren(...children: FakeElement[]) { this.children = children }
    getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 })
    getContext = (type: string) => type === "webgl2" ? mock.gl : null
    override addEventListener(type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) {
      super.addEventListener(type, fn, opts)
      let set = listeners.get(type)
      if (!set) listeners.set(type, set = new Set())
      if (typeof fn === "function") set.add(fn as (event: Event) => void)
    }
  }
  class FakeDoc extends EventTarget {
    fonts = Object.assign(new EventTarget(), { ready: Promise.resolve() })
    location = { pathname: "/" }
    baseURI = "http://localhost/"
    defaultView: unknown
    documentElement = new FakeElement()
    body = new FakeElement()
    createElement = () => {
      const el = new FakeElement()
      el.ownerDocument = this
      return el
    }
  }

  const doc = new FakeDoc()
  const win = Object.assign(new EventTarget(), {
    devicePixelRatio: 1,
    navigator: { language: "en-US", platform: "MacIntel" },
    getComputedStyle: () => ({ getPropertyValue: () => "0px" }),
  })
  doc.defaultView = win
  const canvas = new FakeElement()
  canvas.ownerDocument = doc

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafQueue.push(cb)
    return nextRafId++
  }) as typeof requestAnimationFrame
  globalThis.cancelAnimationFrame = () => { rafQueue.length = 0 }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} } as unknown as typeof ResizeObserver
  globalThis.matchMedia = (() => ({ addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia
  globalThis.OffscreenCanvas = FakeOffscreenCanvas as unknown as typeof OffscreenCanvas
  globalThis.window = win as unknown as Window & typeof globalThis
  globalThis.document = doc as unknown as Document

  const createSpy = spyOn(Presenter, "create")
  let mounted: Awaited<ReturnType<typeof mount>> | undefined
  try {
    // 1. Non-availability error must NOT fall back to WebGL2.
    createSpy.mockRejectedValueOnce(new Error("WGSL compile failed"))
    await expect(mount(canvas as unknown as HTMLCanvasElement, () => Rect({ width: 50, height: 50 }), {
      backend: "auto", webgl2: makeShaders(),
    })).rejects.toThrow("WGSL compile failed")

    // 2. Explicit webgl2 without shaders throws clearly.
    await expect(mount(canvas as unknown as HTMLCanvasElement, () => Rect({ width: 50, height: 50 }), {
      backend: "webgl2",
    })).rejects.toThrow("WebGL2 requires generated shader programs.")

    // 3. WebGPUUnavailableError falls back to WebGL2, and context loss/restore suspends & resumes frames.
    createSpy.mockRejectedValueOnce(new WebGPUUnavailableError("WebGPU adapter unavailable."))
    let loaderCalls = 0
    mounted = await mount(canvas as unknown as HTMLCanvasElement, () => Rect({ width: 50, height: 50, fill: "accent" }), {
      backend: "auto",
      webgl2: async () => { loaderCalls++; return makeShaders() },
    })
    expect(mounted.backend).toBe("webgl2")
    expect(mounted.adapter).toBeUndefined()
    expect(loaderCalls).toBe(1)

    // Initial frame renders.
    expect(rafQueue.length).toBeGreaterThan(0)
    rafQueue.shift()!(16)
    expect(mock.blits.length).toBe(1)

    // Context lost prevents default and suspends rendering.
    mock.lost = true
    const lostEvent = new Event("webglcontextlost", { cancelable: true })
    canvas.dispatchEvent(lostEvent)
    expect(lostEvent.defaultPrevented).toBe(true)

    // Context restored rebuilds GL resources and schedules a fresh frame.
    mock.lost = false
    const programsBeforeRestore = mock.linkedPrograms
    canvas.dispatchEvent(new Event("webglcontextrestored"))
    expect(mock.linkedPrograms).toBe(programsBeforeRestore + 4)
    expect(rafQueue.length).toBeGreaterThan(0)
    rafQueue.shift()!(32)
    expect(mock.blits.length).toBe(2)
  } finally {
    mounted?.dispose()
    createSpy.mockRestore()
    globalThis.requestAnimationFrame = oldRaf
    globalThis.cancelAnimationFrame = oldCancelRaf
    globalThis.ResizeObserver = oldResizeObserver
    globalThis.matchMedia = oldMatchMedia
    globalThis.OffscreenCanvas = oldOffscreenCanvas
    globalThis.window = oldWindow
    globalThis.document = oldDocument
  }
})

test("WebGL2 visits one live clip per run and restores painter order after failed capture", () => {
  const mock = createMockGL()
  const presenter = WebGL2Presenter.create(fakeCanvas(mock), makeShaders())
  const scope = new Composition()
  scope.opacity = 0.5
  let reads = 0
  const bounds = { x: 0, y: 0, width: 100, height: 50 }
  const clip = { get bounds() { reads++; return bounds } }
  const frame: RenderFrame = {
    size: { width: 200, height: 100 }, scale: 1, tables: emptyTables(32), clearColor: [0, 0, 0, 1],
    batches: publishBatches([
      { start: 0, count: 1, clip }, { start: 3, count: 1, clip }, { start: 6, count: 1, composition: scope },
      { start: 8, count: 1, clip }, { start: 10, count: 1, clip },
    ]),
  }
  try {
    expect(presenter.render(frame)?.compositionRenders).toBe(1)
    expect(mock.firstInstances).toEqual([6, 0, 3, 8, 10])
    expect(reads).toBe(2)
    bounds.width = 0
    mock.firstInstances.length = 0
    expect(presenter.render(frame)?.compositionRenders).toBe(0)
    expect(mock.firstInstances).toEqual([])
    bounds.width = 40
    mock.drawingBufferWidth = 100
    expect(() => presenter.render({ ...frame, batches: [...frame.batches, { start: 13, count: 1, texture: 999 }] })).toThrow()
    mock.drawingBufferWidth = 200
    mock.firstInstances.length = 0
    expect(presenter.render(frame)?.compositionRenders).toBe(1)
    expect(mock.firstInstances).toEqual([6, 0, 3, 8, 10])
  } finally { presenter.dispose() }
})
