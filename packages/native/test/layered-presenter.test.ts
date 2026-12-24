import { expect, test } from "bun:test"
import { Col, Overlay, Rect, createSignal, type Bounds } from "@sunglint/ui"
import { createScene, publishBatches, type Batch, type LineTextures, type OverlaySurfaceState, type RecordTable, type RenderFrame } from "@sunglint/ui/host"
import { random } from "../../ui/test/harness"
import type { NativeBackend, WindowAddon } from "../src/gpu/addon"
import { createApplication } from "../src/platform/application"
import { Application, Window } from "../src/platform/declarations"
import { NativeDrawStream } from "../src/gpu/draw-stream"
import { NativePresenter } from "../src/gpu/native-presenter"

const unsupported = (): never => { throw new Error("unexpected call") }
const stubText = {
  clearCache() {},
  measureText: unsupported,
  wrapEditorText: unsupported,
  prepareText: unsupported,
  prepareParagraph: unsupported,
}
const stubLines: LineTextures = {
  acquire: unsupported,
  emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported,
  prune() {},
  dispose() {},
}
const stubImages = {
  image: unsupported,
  svg: unsupported,
  prune() {},
  dispose() {},
}
const stubTessellate = () => ({ vertices: new Float32Array(0), indices: new Uint32Array(0) })

interface LayeredCall {
  contentDirty: boolean
  view: number[]
  buffers: number[]
  ranges: number[]
  bytes: number[]
  draws: number[]
  overlayDirty: boolean
  overlayView: number[]
  overlayBuffers: number[]
  overlayDraws: number[]
}

function createMockBackend() {
  const calls: LayeredCall[] = []
  const surfaces: unknown[] = []
  let nextResult: boolean | Error = true
  const overlayPixels = new Uint8Array([1, 2, 3, 4])

  const backend: NativeBackend = {
    deviceName: "mock-hal",
    partialRedraw: true,
    maxTextureDimension2D: 8192,
    render() {
      throw new Error("expected renderLayered to be used when layered mode is enabled")
    },
    setOverlaySurface(surface) {
      surfaces.push(surface)
    },
    renderLayered(
      contentDirty,
      view,
      buffers,
      ranges,
      bytes,
      draws,
      overlayDirty,
      overlayView,
      overlayBuffers,
      overlayDraws,
    ) {
      calls.push({
        contentDirty,
        view: Array.from(view),
        buffers: Array.from(buffers),
        ranges: Array.from(ranges),
        bytes: Array.from(bytes),
        draws: Array.from(draws),
        overlayDirty,
        overlayView: Array.from(overlayView),
        overlayBuffers: Array.from(overlayBuffers),
        overlayDraws: Array.from(overlayDraws),
      })
      if (nextResult instanceof Error) throw nextResult
      return nextResult
    },
    uploadTexture: () => 1,
    renderVectorTexture: () => 1,
    releaseTexture() {},
    readPixels: () => new Uint8Array(4),
    readOverlayPixels: () => overlayPixels,
    dispose() {},
  }
  return {
    backend,
    calls,
    surfaces,
    setNextResult(ok: boolean | Error) { nextResult = ok },
  }
}

const emptyTable = { byteLength: 4, flush: () => 0 }
const packetFrame = {
  size: { width: 64, height: 48 }, scale: 1, clearColor: [0, 0, 0, 1], batches: [],
  tables: { order: emptyTable, instances: emptyTable, rects: emptyTable, anchors: emptyTable, uniforms: emptyTable },
  overlay: { bounds: { x: 0, y: 0, width: 32, height: 24 }, active: true, dirty: true, batches: [],
    hitRegions: [], modal: false, dismissOnOutside: false, clearColor: [0, 0, 0, 0] },
} satisfies RenderFrame

test.each(["throw", "reject", "replace"] as const)("only the current native attempt can publish both targets after %s", fault => {
  const mock = createMockBackend()
  let interrupt = false
  const presenter = new NativePresenter({
    ...mock.backend,
    renderLayered(...args) {
      const accepted = mock.backend.renderLayered!(...args)
      if (interrupt) presenter.setOverlaySurface({ replacement: true })
      return accepted
    },
  }, stubTessellate, { layered: true })
  const send = (contentDirty: boolean, dirty: boolean) => presenter.render({
    ...packetFrame, contentDirty, dirtyRect: { x: 4, y: 2, width: 3, height: 2 },
    overlay: { ...packetFrame.overlay, dirty },
  })
  try {
    expect(send(true, true)).toBeDefined()
    for (const [content, overlay] of [[true, false], [false, true], [true, true]]) {
      interrupt = fault === "replace"
      mock.setNextResult(fault === "throw" ? new Error("lost queue") : fault !== "reject")
      if (fault === "throw") expect(() => send(content, overlay)).toThrow("lost queue")
      else expect(send(content, overlay)).toBeUndefined()
      interrupt = false
      mock.setNextResult(true)
      expect(send(false, false)).toBeDefined()
      const retry = mock.calls.at(-1)!
      expect([retry.contentDirty, retry.overlayDirty]).toEqual([content, overlay || fault === "replace"])
      if (content) expect(retry.buffers.slice(7)).toEqual([1, 0, 0, 0, 0])
      expect(send(true, false)).toBeDefined()
      expect(mock.calls.at(-1)!.buffers.slice(7)).toEqual([1, 2, 0, 7, 6])
    }
  } finally { presenter.dispose() }
})

test.each(["dispose", "replace"] as const)("native staging stops before issuing stale draws on %s", fault => {
  const mock = createMockBackend()
  const presenter = new NativePresenter(mock.backend, stubTessellate, { layered: true })
  let interrupt = false
  const order = {
    byteLength: 4,
    flush() {
      if (interrupt) {
        if (fault === "dispose") presenter.dispose()
        else presenter.setOverlaySurface({})
      }
      return 0
    },
  }
  const frame = { ...packetFrame, tables: { ...packetFrame.tables, order } }
  try {
    expect(presenter.render(frame)).toBeDefined()
    interrupt = true
    expect(presenter.render(frame)).toBeUndefined()
    expect(mock.calls).toHaveLength(1)
    if (fault === "dispose") return
    interrupt = false
    expect(presenter.render({ ...frame, contentDirty: false, overlay: { ...frame.overlay, dirty: false } })).toBeDefined()
    expect(mock.calls[1]).toMatchObject({ contentDirty: true, overlayDirty: true })
  } finally { presenter.dispose() }
})

test("native presentation never lends writable staging storage to a nested attempt", () => {
  const mock = createMockBackend()
  let nested = false
  const presenter = new NativePresenter({
    ...mock.backend,
    renderLayered(...args) {
      if (!nested) {
        nested = true
        expect(presenter.render({ ...packetFrame, scale: 3 })).toBeUndefined()
      }
      return mock.backend.renderLayered!(...args)
    },
  }, stubTessellate, { layered: true })
  try {
    expect(presenter.render(packetFrame)).toBeDefined()
    expect(mock.calls).toHaveLength(1)
    expect(mock.calls[0].buffers.slice(0, 2)).toEqual([64, 48])
  } finally { presenter.dispose() }
})

test("a clean hint cannot authorize a different content or overlay projection", () => {
  const mock = createMockBackend()
  const presenter = new NativePresenter(mock.backend, stubTessellate, { layered: true })
  try {
    for (const [width, x, content, overlay] of [
      [64, 0, true, true], [64, 0, false, false], [65, 0, true, false],
      [65, -1, false, true], [65, -1, false, false],
    ] as const) {
      presenter.render({
        ...packetFrame, size: { ...packetFrame.size, width }, contentDirty: false,
        overlay: { ...packetFrame.overlay, dirty: false, bounds: { ...packetFrame.overlay.bounds, x } },
      })
      const sent = mock.calls.at(-1)!
      expect([sent.contentDirty, sent.overlayDirty]).toEqual([content, overlay])
    }
  } finally { presenter.dispose() }
})

test.each([1, 8])("damage packets honor a %i-region backend, physical padding, retries and full overrides", limit => {
  const mock = createMockBackend()
  const backend = limit === 1 ? mock.backend : { ...mock.backend, maxDamageRects: limit, paintDamage: true as const }
  const presenter = new NativePresenter(backend, unsupported, { layered: true })
  const input = { ...packetFrame, scale: 1.25, dirtyRect: { x: 0, y: 0, width: 64, height: 48 },
    dirtyRects: [{ x: 0, y: 0, width: 8, height: 8 }, { x: 55.5, y: 40, width: 8.5, height: 8 }] }
  const full = [1, 0, 0, 0, 0]
  const partial = limit === 1 ? full : [2, 0, 0, 12, 12, 67, 48, 13, 12]
  const send = (frame: RenderFrame = input) => {
    presenter.render(frame)
    return mock.calls.at(-1)!.buffers.slice(7)
  }
  try {
    expect(send()).toEqual(full)
    expect(send()).toEqual(partial)
    expect(send({ ...input, dirtyRect: undefined })).toEqual(full)
    expect(send({ ...input, dirtyRect: input.dirtyRects[0], dirtyRects: undefined })).toEqual([1, 0, 0, 12, 12])
    mock.setNextResult(false)
    expect(send()).toEqual(partial)
    mock.setNextResult(true)
    expect(send()).toEqual(full)
    expect(send()).toEqual(partial)
    expect(send({ ...input, clearColor: [1, 0, 0, 1] })).toEqual(full)
    expect(send({ ...input, scale: 2 })).toEqual(full)
    expect(mock.calls).toHaveLength(9)
  } finally { presenter.dispose() }
})

test.each([false, true])("editing one batch array changes the next native command (published=%p)", published => {
  const { backend, calls } = createMockBackend()
  const presenter = new NativePresenter(backend, stubTessellate, { layered: true })
  const batches = [{ start: 0, count: 1 }]
  try {
    for (const start of [0, 1, 0]) {
      batches[0].start = start
      if (published) publishBatches(batches)
      presenter.render({ ...packetFrame, batches, overlay: { ...packetFrame.overlay, batches } })
      expect(calls.at(-1)!.draws[0]).toBe(start)
      expect(calls.at(-1)!.overlayDraws[0]).toBe(start)
    }
  } finally { presenter.dispose() }
})

test.each(["throw", "reject", "invalid overlay"])("a failed submission cannot publish overwritten native commands (%s)", failure => {
  const mock = createMockBackend()
  const presenter = new NativePresenter(mock.backend, stubTessellate, { layered: true })
  const a = publishBatches([{ start: 3, count: 1 }])
  const b = publishBatches([{ start: 7, count: 1 }])
  const render = (batches: readonly Batch[], overlayWidth = 32) => presenter.render({
    ...packetFrame, batches, overlay: { ...packetFrame.overlay, batches, bounds: { x: 0, y: 0, width: overlayWidth, height: 24 } },
  })
  try {
    render(a)
    if (failure === "invalid overlay") expect(() => render(b, -1)).toThrow("positive finite bounds")
    else {
      mock.setNextResult(failure === "throw" ? new Error("submit failed") : false)
      if (failure === "throw") expect(() => render(b)).toThrow("submit failed")
      else expect(render(b)).toBeUndefined()
    }
    mock.setNextResult(true)
    render(a)
    expect(mock.calls.at(-1)!.draws).toEqual(mock.calls[0].draws)
    expect(mock.calls.at(-1)!.overlayDraws).toEqual(mock.calls[0].overlayDraws)
  } finally { presenter.dispose() }
})

test.each([1, 32, 4096])("a warm packet reads each of %i distinct clips once while uploading changed order records", count => {
  let reads = 0
  const bounds = { x: 0, y: 0, width: 8, height: 8 }
  const clips = Array.from({ length: count }, () => ({ get bounds() { reads++; return bounds } }))
  const batches = publishBatches([...clips, ...clips].map((clip, i) => ({ start: i * 2, count: 1, clip })))
  const orderWords = Uint32Array.of(0)
  const order: RecordTable = {
    byteLength: orderWords.byteLength,
    flush(write) { write(orderWords.buffer, 0, orderWords.byteLength); return 1 },
  }
  const frame = { ...packetFrame, batches, tables: { ...packetFrame.tables, order } }
  const mock = createMockBackend()
  const presenter = new NativePresenter(mock.backend, stubTessellate, { layered: true })
  try {
    presenter.render(frame)
    reads = 0
    orderWords[0] = 1
    expect(presenter.render(frame)).toMatchObject({ orderWrites: 1, drawCalls: count * 2 })
    expect(mock.calls.at(-1)!.ranges).toEqual([0, 0, 4])
    expect(mock.calls.at(-1)!.bytes).toEqual([...new Uint8Array(orderWords.buffer)])
    expect(reads).toBe(count)
  } finally { presenter.dispose() }
})

test("published layered draw streams match fresh encoding through clip, publication and viewport changes", () => {
  const cached = createMockBackend()
  const fresh = createMockBackend()
  const target = new NativePresenter(cached.backend, stubTessellate, { layered: true })
  const reference = new NativePresenter(fresh.backend, stubTessellate, { layered: true })
  const clips = Array.from({ length: 5 }, () => ({ bounds: { x: 0, y: 0, width: 8, height: 8 } }))
  const batches = clips.concat(clips).map((clip, i) => ({ start: i * 2, count: 1, texture: 1, clip }))
  publishBatches(batches)
  const next = random(85221)
  let scale = 1, width = 64, height = 48, x = 0, y = 0
  const pick = (n: number) => Math.floor(next() * n)
  try {
    for (let step = 0; step < 400; step++) {
      const clip = clips[pick(clips.length)]
      const batch = batches[pick(batches.length)]
      switch (pick(9)) {
        case 0: clip.bounds.x = pick(120) - 50; break
        case 1: clip.bounds = { ...clip.bounds, width: pick(3) * 8, y: pick(24) - 8 }; break
        case 2: batch.texture = pick(4); batch.count = pick(2); publishBatches(batches); break
        case 3: batches.reverse(); publishBatches(batches); break
        case 4: scale = [0.5, 1, 2][pick(3)]; break
        case 5: width = 60 + pick(8) / 4; height = 48 + pick(4); break
        case 6: x = pick(31) - 15; y = pick(13) - 6; break
      }
      const bounds = { x, y, width: 32 + x / 8, height: 24 + y / 4 }
      const frame = { ...packetFrame, batches, scale, size: { width, height }, contentDirty: pick(5) !== 0,
        overlay: { ...packetFrame.overlay, batches, bounds, dirty: pick(5) !== 0 } }
      const stats = target.render(frame)
      const expected = reference.render({ ...frame, batches: batches.slice(), overlay: { ...frame.overlay, batches: batches.slice() } })
      expect(stats?.drawCalls, `frame ${step}`).toBe(expected?.drawCalls)
      expect(cached.calls.at(-1), `frame ${step}`).toEqual(fresh.calls.at(-1))
    }
  } finally { target.dispose(); reference.dispose() }
})

test("live backdrop state encodes one marker and one draw across projection changes and retries", () => {
  const stream = new NativeDrawStream()
  const backdrop = { sigma: 0, maxDisplacement: 0, needsBlur: false, measure: () => ({ x: 20, y: 24, width: 50, height: 10 }) }
  const batches = publishBatches([{ start: 4, count: 1, backdrop, shader: 42 }])
  for (const scale of [1, 1.25, 2]) for (const overlay of [true, false]) {
    const viewport = { width: 200, height: 100, pixelWidth: 200 * scale, pixelHeight: 100 * scale }
    for (const sigma of [0, 1.5, 2, 1e-60, 1e6]) for (const d of [0, 0.25, 40, 48, 60]) {
      for (const needsBlur of [true, false]) {
        Object.assign(backdrop, { sigma, maxDisplacement: d, needsBlur })
        const packet = stream.prepare(batches, viewport, overlay)
        const radius = needsBlur ? Math.fround(Math.min(65536, sigma * scale)) : 0
        const flags = Math.ceil(Math.min(48, d)) * 2 + Number(radius > 0)
        expect(packet.draws.length).toBe(16)
        expect([...packet.draws.slice(0, 2)]).toEqual([4, 0])
        expect(new Float32Array(packet.draws.buffer, packet.draws.byteOffset, 8)[7]).toBe(radius)
        expect([...packet.draws.slice(8, 12)]).toEqual([4, 1, flags, 42])
        expect(packet.samplesBackdrop).toBe(overlay)
        const expected = packet.draws.slice()
        const retry = stream.prepare(batches, viewport, overlay)
        expect(retry.draws).toEqual(expected)
        retry.commit()
      }
    }
  }
})

test("only a previously presented overlay in the same projection can update from content damage", () => {
  const mock = createMockBackend()
  const presenter = new NativePresenter({ ...mock.backend, paintDamage: true }, stubTessellate, { layered: true })
  const bounds = packetFrame.overlay.bounds
  const batches = [{ start: 0, count: 1, backdrop: { sigma: 2, measure: () => bounds } }]
  const render = (dirty: boolean, x = 0) => presenter.render({
    ...packetFrame, contentDirty: true, dirtyRect: { x: 3, y: 2, width: 2, height: 2 },
    overlay: { ...packetFrame.overlay, batches, dirty, bounds: { ...bounds, x } },
  })
  const extent = () => mock.calls.at(-1)!.overlayBuffers
  try {
    render(true)
    expect(extent()).toEqual([32, 24])
    render(false)
    expect(extent()).toEqual([32, 24, 1])
    render(false, -2.5)
    expect(extent()).toEqual([32, 24])
    mock.setNextResult(false)
    expect(render(false, -2.5)).toBeUndefined()
    mock.setNextResult(true)
    render(false, -2.5)
    expect(extent()).toEqual([32, 24])
    render(false, -2.5)
    expect(extent()).toEqual([32, 24, 1])
    render(true, -2.5)
    expect(extent()).toEqual([32, 24])
  } finally { presenter.dispose() }
})

test("NativePresenter packs layered frames with negative overlay origin and preserves dirty flags", () => {
  const mock = createMockBackend()
  const overlaySurfaceToken = { tag: "overlay-surface" }
  const presenter = new NativePresenter(mock.backend, stubTessellate, {
    layered: true,
    overlaySurface: overlaySurfaceToken,
  })
  expect(presenter.layered).toBe(true)
  expect(mock.surfaces).toEqual([overlaySurfaceToken])
  expect(presenter.readOverlayPixels()).toEqual(new Uint8Array([1, 2, 3, 4]))

  const [open, setOpen] = createSignal(false)
  const [contentFill, setContentFill] = createSignal<"#ff0000" | "#00ff00">("#ff0000")
  let scheduled: ((now: number) => void) | undefined
  let now = 0
  const overlayBounds: Bounds = { x: -40, y: -20, width: 240, height: 180 }

  const scene = createScene({
    viewport: () => ({ width: 120, height: 60, scale: 2 }),
    overlayViewport: () => overlayBounds,
    requestFrame(callback) {
      scheduled = callback
      return () => { if (scheduled === callback) scheduled = undefined }
    },
    presenter,
    text: stubText,
    lineTextures: stubLines,
    imageTextures: stubImages,
    connectInput: () => ({
      focus: { register: () => ({ focus() {}, blur() {}, focused: false }), hasTarget: () => false, remove() {}, reconcile() {}, dispose() {} },
      pointer: { reconcile() {}, dispose() {} },
      viewHost: unsupported,
      openLink: unsupported,
    }),
    onError(error) { throw error },
  })
  scene.update(() => Col({
    width: 120, height: 60,
    children: [
      Rect({ width: 40, height: 20, get style() { return { fill: contentFill() } }, anchorRef: "btn" }),
      Overlay({
        get open() { return open() },
        width: 100,
        placement: { kind: "point", x: -30, y: -10 },
        get children() { return Rect({ width: 100, height: 80, style: { fill: "#0000ff" } }) },
      }),
    ],
  }))

  const tick = () => {
    const fn = scheduled
    scheduled = undefined
    fn?.(now += 16)
  }

  try {
    // Frame 1: content renders; overlay clears its initial surface to transparent with 0 draws.
    tick()
    expect(mock.calls.length).toBe(1)
    expect(mock.calls[0].contentDirty).toBe(true)
    expect(mock.calls[0].draws.length).toBeGreaterThan(0)
    expect(mock.calls[0].overlayDirty).toBe(true)
    expect(mock.calls[0].overlayDraws).toEqual([])

    // Frame 2: open out-painted overlay -> contentDirty is false, overlayDirty is true with negative origin!
    setOpen(true)
    tick()
    expect(mock.calls.length).toBe(2)
    const f2 = mock.calls[1]
    expect(f2.contentDirty).toBe(false)
    expect(f2.draws).toEqual([])
    expect(f2.overlayDirty).toBe(true)
    expect(f2.overlayView).toEqual([-40, -20, 240, 180, 0, 0, 0, 0])
    expect(f2.overlayBuffers).toEqual([480, 360])
    expect(f2.overlayDraws.length).toBeGreaterThan(0)
    // Overlay scissor shifted by origin (-40, -20) at 2x scale:
    // overlay panel at (-30, -10) -> local (10, 10) -> pixel (20, 20), size (200, 160).
    expect(f2.overlayDraws.slice(4, 8)).toEqual([20, 20, 200, 160])

    // Frame 3: update content only -> contentDirty is true with partial dirtyRect, overlayDirty is false!
    setContentFill("#00ff00")
    tick()
    expect(mock.calls.length).toBe(3)
    const f3 = mock.calls[2]
    expect(f3.contentDirty).toBe(true)
    expect(f3.overlayDirty).toBe(false)
    expect(f3.overlayDraws).toEqual([])
    // Partial redraw flag set and dirty rect present in buffers[7..12]
    expect(f3.buffers[7]).toBe(1)
    expect(f3.buffers[10]).toBeGreaterThan(0)
    expect(f3.buffers[11]).toBeGreaterThan(0)
  } finally {
    scene.dispose()
  }
})

test("NativePresenter skips overlay GPU pass when fitOverlaySurface collapses an inactive overlay to zero bounds", () => {
  const mock = createMockBackend()
  const presenter = new NativePresenter(mock.backend, stubTessellate, { layered: true })
  const [open, setOpen] = createSignal(true)
  let scheduled: ((now: number) => void) | undefined
  let now = 0

  const scene = createScene({
    viewport: () => ({ width: 100, height: 60, scale: 1 }),
    overlayViewport: () => ({ x: -100, y: -100, width: 400, height: 400 }),
    fitOverlaySurface: true,
    requestFrame(callback) {
      scheduled = callback
      return () => { if (scheduled === callback) scheduled = undefined }
    },
    presenter,
    text: stubText,
    lineTextures: stubLines,
    imageTextures: stubImages,
    connectInput: () => ({
      focus: { register: () => ({ focus() {}, blur() {}, focused: false }), hasTarget: () => false, remove() {}, reconcile() {}, dispose() {} },
      pointer: { reconcile() {}, dispose() {} },
      viewHost: unsupported,
      openLink: unsupported,
    }),
    onError(error) { throw error },
  })
  scene.update(() => Col({
    width: 100, height: 60,
    children: [
      Rect({ width: 40, height: 20, style: { fill: "#ff0000" } }),
      Overlay({
        get open() { return open() },
        width: 80,
        placement: { kind: "point", x: -20, y: 10 },
        get children() { return Rect({ width: 80, height: 50, style: { fill: "#0000ff" } }) },
      }),
    ],
  }))

  const tick = () => {
    const fn = scheduled
    scheduled = undefined
    fn?.(now += 16)
  }

  try {
    tick()
    expect(mock.calls[0].overlayDirty).toBe(true)
    expect(mock.calls[0].overlayView.slice(0, 4)).toEqual([-20, 10, 80, 50])
    expect(mock.calls[0].overlayBuffers).toEqual([80, 50])

    // Closing overlay collapses fitted bounds to 0x0; NativePresenter must skip the GPU overlay pass instead of throwing.
    setOpen(false)
    tick()
    expect(mock.calls[1].overlayDirty).toBe(false)
    expect(mock.calls[1].overlayDraws).toEqual([])
  } finally {
    scene.dispose()
  }
})

test("native Window overlayOutpaint attaches Win32 overlay HWND, fits surface bounds, and clears on close", async () => {
  const mock = createMockBackend()
  const overlayHwnd = 0x1234_5678n
  const overlayStates: (OverlaySurfaceState | null)[] = []
  const presenterRequests: { id: number; sidebarMaterial: boolean; overlayOutpaint?: boolean }[] = []
  let frameRequested = false

  const addon: WindowAddon = {
    initApp: unsupported,
    runApp: unsupported,
    stopApp() {},
    subscribeApp: unsupported,
    unsubscribeApp: unsupported,
    showNotification: unsupported,
    createWindow() {},
    createFramelessWindow() {},
    createTrayWindow() {},
    closeWindow() {},
    finishWindowClose() {},
    setWindowVisibility() {},
    requestWindowFrame() { frameRequested = true },
    setWindowCursor() {},
    openWindowURL: unsupported,
    writeWindowClipboard: unsupported,
    setWindowTextInput() {},
    setWindowDragRegions() {},
    setWindowMenu() {},
    showFileDialog: unsupported,
    createTextFont: unsupported,
    measureText: unsupported,
    measureTextWidth: unsupported,
    decodeBitmap: unsupported,
    createAudioPlayer: unsupported,
    createAudioPlayerFromWave: unsupported,
    createAudioInput: unsupported,
    getOverlayWindowHandle(id) {
      expect(id).toBe(1)
      return overlayHwnd
    },
    getWindowOverlayBounds(id) {
      expect(id).toBe(1)
      return { x: -300, y: -200, width: 1920, height: 1040 }
    },
    setWindowOverlaySurface(_id, state) {
      overlayStates.push(state ? { ...state, bounds: { ...state.bounds }, hitRegions: [...state.hitRegions] } : null)
    },
  }

  const session = createApplication(
    addon,
    { name: "Win32OverlayTest", quitOnLastWindowClosed: false },
    (window, sidebarMaterial, overlayOutpaint) => {
      presenterRequests.push({ id: window.id, sidebarMaterial, overlayOutpaint })
      return new NativePresenter(mock.backend, stubTessellate)
    },
  )

  const [open, setOpen] = createSignal(false)
  const mounted = session.mount(() => Application({
    mainWindow: "main",
    get children() {
      return Window({
        id: "main",
        title: "Main",
        size: { width: 200, height: 100 },
        overlayOutpaint: true,
        get children() {
          return Col({
            width: 200,
            height: 100,
            children: [
              Rect({ width: 80, height: 30, style: { fill: "#ff0000" } }),
              Overlay({
                get open() { return open() },
                width: 140,
                placement: { kind: "point", x: -40, y: 60 },
                get children() { return Rect({ width: 140, height: 110, style: { fill: "#0000ff" } }) },
              }),
            ],
          })
        },
      })
    },
  }))

  const sendFrame = (now: number) => {
    if (!frameRequested) return
    frameRequested = false
    session.receive({ windowId: 1, type: "frame", now })
  }

  try {
    session.receive({
      windowId: 1,
      type: "opened",
      width: 200,
      height: 100,
      scale: 2,
      visible: true,
      dark: false,
      focused: true,
    })
    await mounted
    expect(presenterRequests).toEqual([{ id: 1, sidebarMaterial: false, overlayOutpaint: true }])
    expect(mock.surfaces).toEqual([overlayHwnd])

    sendFrame(16)
    expect(overlayStates.at(-1)?.active).toBe(false)
    expect(overlayStates.at(-1)?.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })

    // Open out-painted overlay: extends past negative left (-40) and below content bottom (170 > 100).
    setOpen(true)
    sendFrame(32)
    const activeState = overlayStates.at(-1)!
    expect(activeState.active).toBe(true)
    expect(activeState.bounds).toEqual({ x: -40, y: 60, width: 140, height: 110 })
    expect(activeState.hitRegions).toEqual([{ x: -40, y: 60, width: 140, height: 110 }])
    const lastGpu = mock.calls.at(-1)!
    expect(lastGpu.overlayDirty).toBe(true)
    expect(lastGpu.overlayView.slice(0, 4)).toEqual([-40, 60, 140, 110])
    expect(lastGpu.overlayBuffers).toEqual([280, 220])

    // Close overlay: collapses and hides native overlay HWND.
    setOpen(false)
    sendFrame(48)
    expect(overlayStates.at(-1)?.active).toBe(false)
    expect(overlayStates.at(-1)?.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  } finally {
    const quitting = session.app.quit()
    session.receive({ windowId: 1, type: "closing" })
    session.receive({ windowId: 1, type: "closed" })
    session.receive({ type: "stopped" })
    await quitting
  }
  expect(overlayStates.at(-1)).toBeNull()
})

test("shader membership follows publications, including same-array replacements and untracked edits", () => {
  const mock = createMockBackend()
  const presenter = new NativePresenter({ ...mock.backend, registerPaintShader() {} }, stubTessellate, { layered: true })
  let reads = 0
  const batches = Array.from({ length: 256 }, (_, start) => ({
    start, count: 1, get shader() { reads++; return 0 },
  }))
  const render = () => presenter.render({ ...packetFrame, batches })
  try {
    render()
    reads = 0
    render()
    expect(reads).toBeGreaterThanOrEqual(batches.length)
    for (let i = 0; i < 3; i++) {
      publishBatches(batches)
      reads = 0
      render()
      expect(reads).toBeGreaterThanOrEqual(batches.length)
      reads = 0
      render()
      expect(reads).toBe(0)
    }
  } finally { presenter.dispose() }
})
