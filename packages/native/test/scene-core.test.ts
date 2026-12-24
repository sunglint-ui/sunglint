import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  readSharedGeometry, SCENE_EVENT_BOUNDS_CHANGED, SCENE_EVENT_NEED_ISLAND_MEASURE, SCENE_EVENT_STRIDE_WORDS,
  SOA_CHUNK_BYTE_LENGTH, SOA_GEO_STRIDE, SOA_LAYOUT_STRIDE, SOA_TOPO_STRIDE, soaHandleChunk, soaHandleGen,
  soaHandleSlot, writeSharedHotLayout, type SharedSceneBackend,
} from "@sunglint/ui/host"
import { WasmSceneCore } from "../../web/src/scene-wasm"
import { NativeSceneCore } from "../src/platform/scene-core"

const wasmPath = resolve(import.meta.dir, "../../ui/wasm/sunglint-scene-core.wasm")

function runScenario(backend: SharedSceneBackend) {
  const root = backend.allocNode("col")
  const row = backend.allocNode("row")
  const rect = backend.allocNode("rect")
  const text = backend.allocNode("text")
  const footer = backend.allocNode("rect")

  writeSharedHotLayout(backend, root, { width: 204, padTop: 12, padRight: 12, padBottom: 12, padLeft: 12, gapMain: 8 })
  writeSharedHotLayout(backend, row, { gapMain: 4 })
  writeSharedHotLayout(backend, rect, { width: 24, height: 24 })
  writeSharedHotLayout(backend, footer, { height: 10 })

  expect(backend.appendChild(root, row)).toBe(true)
  expect(backend.appendChild(row, rect)).toBe(true)
  expect(backend.appendChild(row, text)).toBe(true)
  expect(backend.appendChild(root, footer)).toBe(true)

  // Tick 1 (cold text): Rust must NOT callback JS; it reports EVENT_NEED_ISLAND_MEASURE.
  const tick1 = backend.tickFrame(root, 400, 0, true)
  expect(tick1.needTextMeasures).toBe(1)
  let sawNeedMeasure = false
  for (let i = 0; i < tick1.events.length; i += SCENE_EVENT_STRIDE_WORDS) {
    if (tick1.events[i] === SCENE_EVENT_NEED_ISLAND_MEASURE && tick1.events[i + 1] === text) sawNeedMeasure = true
  }
  expect(sawNeedMeasure).toBe(true)

  // Commit a one-line host measurement (valid for any width >= 152) and tick again.
  expect(backend.setIslandMetrics(text, 152, 152, 16, 152, 16)).toBe(true)
  const tick2 = backend.tickFrame(root, 400, 0, false)
  expect(tick2.needTextMeasures).toBe(0)

  const snap1 = {
    root: readSharedGeometry(backend, root),
    row: readSharedGeometry(backend, row),
    rect: readSharedGeometry(backend, rect),
    text: readSharedGeometry(backend, text),
    footer: readSharedGeometry(backend, footer),
  }

  // Dynamic reflow: width 76 breaks the one-line proof, so Rust asks again and the host answers with 2 lines.
  writeSharedHotLayout(backend, text, { width: 76 })
  expect(backend.tickFrame(root, 400, 0, false).needTextMeasures).toBe(1)
  expect(backend.setIslandMetrics(text, 152, 76, 32, Number.NaN, Number.NaN)).toBe(true)
  const tick3 = backend.tickFrame(root, 400, 0, false)
  expect(tick3.needTextMeasures).toBe(0)
  let sawBoundsChanged = false
  for (let i = 0; i < tick3.events.length; i += SCENE_EVENT_STRIDE_WORDS) {
    if (tick3.events[i] === SCENE_EVENT_BOUNDS_CHANGED && tick3.events[i + 1] === text) sawBoundsChanged = true
  }
  expect(sawBoundsChanged).toBe(true)

  const snap2 = {
    root: readSharedGeometry(backend, root),
    row: readSharedGeometry(backend, row),
    rect: readSharedGeometry(backend, rect),
    text: readSharedGeometry(backend, text),
    footer: readSharedGeometry(backend, footer),
  }

  // Raw Block A/B/C words for root and text
  const rViews = backend.chunkViews(soaHandleChunk(root))
  const rSlot = soaHandleSlot(root)
  const tSlot = soaHandleSlot(text)
  const raw = {
    rootTopo: Array.from(rViews.topo.subarray(rSlot * SOA_TOPO_STRIDE, (rSlot + 1) * SOA_TOPO_STRIDE)),
    rootLayout: Array.from(rViews.layoutF32.subarray(rSlot * SOA_LAYOUT_STRIDE, (rSlot + 1) * SOA_LAYOUT_STRIDE)),
    rootGeo: Array.from(rViews.geoF32.subarray(rSlot * SOA_GEO_STRIDE, (rSlot + 1) * SOA_GEO_STRIDE)),
    textGeo: Array.from(rViews.geoF32.subarray(tSlot * SOA_GEO_STRIDE, (tSlot + 1) * SOA_GEO_STRIDE)),
  }

  return { tick1, tick2, tick3, snap1, snap2, raw }
}

test("Native ExternalArrayBuffer (sunglint-macos) and Web single-threaded WASM produce bitwise-identical SoA geometry and events", async () => {
  const native = new NativeSceneCore()
  const wasm = await WasmSceneCore.instantiate(readFileSync(wasmPath))
  try {
    const nRes = runScenario(native)
    const wRes = runScenario(wasm)

    expect(nRes.snap1).toEqual(wRes.snap1)
    expect(nRes.snap2).toEqual(wRes.snap2)
    expect(nRes.raw).toEqual(wRes.raw)
    expect(nRes.snap1.text.x).toBe(12 + 24 + 4)
    expect(nRes.snap1.text.width).toBe(152)
    expect(nRes.snap1.text.height).toBe(16)
    expect(nRes.snap2.text.height).toBe(32)
    expect(nRes.snap2.text.contentWidth).toBe(76)
    expect(nRes.snap2.footer.y).toBe(12 + 32 + 8)
    expect(Array.from(nRes.tick3.events)).toEqual(Array.from(wRes.tick3.events))
  } finally {
    native.dispose()
    wasm.dispose()
  }
})

test("NativeSceneCore ExternalArrayBuffer supports multi-chunk allocation, generation wrap, and safe post-dispose GC retention", () => {
  const native = new NativeSceneCore()
  const handles: number[] = []
  for (let i = 0; i < 600; i++) {
    handles.push(native.allocNode(i % 2 === 0 ? "rect" : "text"))
  }
  expect(native.nodeCount).toBe(600)
  expect(native.chunkCount).toBe(3)

  // Verify ExternalArrayBuffer is exact 48 KiB canonical ABI size and stays zero-copy across JS<->Rust
  const snap = native.inspectHeapSnapshot()
  expect(snap.liveNodes).toBe(600)
  expect(snap.chunkCount).toBe(3)
  expect(snap.freeSlots).toBe(0)
  const c0 = native.chunkViews(0)
  expect(c0.buffer.byteLength).toBe(SOA_CHUNK_BYTE_LENGTH)
  const c2 = native.chunkViews(2)
  expect(c2.buffer.byteLength).toBe(SOA_CHUNK_BYTE_LENGTH)
  expect(c0.buffer).not.toBe(c2.buffer)

  // 260 free/alloc cycles on slot 0 verify 255 -> 1 non-zero generation wrap
  let h0 = handles[0]
  for (let cycle = 0; cycle < 260; cycle++) {
    const prev = soaHandleGen(h0)
    expect(native.freeNode(h0)).toBe(true)
    expect(native.isAlive(h0)).toBe(false)
    const next = native.allocNode("rect")
    expect(soaHandleGen(next)).toBe(prev === 255 ? 1 : prev + 1)
    h0 = next
  }

  // Retain JS reference to ExternalArrayBuffer after dispose — Arc<ChunkBacking> keeps memory valid until GC!
  const retainedBuf = c0.geoF32
  native.dispose()
  expect(native.disposed).toBe(true)
  expect(native.nodeCount).toBe(0)
  expect(retainedBuf.length).toBe(256 * SOA_GEO_STRIDE)
  expect(Number.isFinite(retainedBuf[0])).toBe(true)
})

test("FineTree SharedSceneBackend cutover on NativeSceneCore matches JS createLayout bit-for-bit", async () => {
  const { createLayout, FineTree, isBuiltInRustContainer, runSharedBackendLayout } = await import("@sunglint/ui/host")
  const { createHost, setHostProp } = await import("@sunglint/ui/compiler-runtime")
  const { append } = await import("@sunglint/ui/compiler-runtime")
  const { headlessText } = await import("../../testing/src/text")

  const native = new NativeSceneCore()
  const treeN = new FineTree()
  const treeJ = new FineTree()
  treeN.attachSharedBackend(native)

  let nCol!: ReturnType<typeof createHost>
  let jCol!: ReturnType<typeof createHost>
  treeN.mount(() => {
    nCol = createHost("col", { width: 300, padding: 10, gap: 6 })
    const row = createHost("row", { gap: 8, align: "center" })
    append(row, createHost("rect", { width: 32, height: 20 }), createHost("rect", { grow: 1, height: 14 }))
    append(nCol, row, createHost("rect", { height: 12 }))
    return nCol
  })
  treeJ.mount(() => {
    jCol = createHost("col", { width: 300, padding: 10, gap: 6 })
    const row = createHost("row", { gap: 8, align: "center" })
    append(row, createHost("rect", { width: 32, height: 20 }), createHost("rect", { grow: 1, height: 14 }))
    append(jCol, row, createHost("rect", { height: 12 }))
    return jCol
  })

  expect(isBuiltInRustContainer(treeN.root)).toBe(true)
  const checkStep = (rev: number) => {
    const nRes = runSharedBackendLayout(treeN.root, 400, 300, native, treeN.dirtyPaint, treeN.sharedCutover!)
    expect(nRes).toBeDefined()
    const jPass = createLayout(rev, treeJ.dirtyPaint, headlessText, treeJ.layoutValues, treeJ.layoutCache)
    const jSize = jPass.measureRoot(treeJ.root, 400)
    jPass.placeRoot(treeJ.root, 300)
    expect(nRes!.measured).toEqual(jSize)
    expect(nCol.bounds).toEqual(jCol.bounds)
    expect(nCol.children[0].children[1].bounds).toEqual(jCol.children[0].children[1].bounds)
    expect(nCol.children[1].bounds).toEqual(jCol.children[1].bounds)
  }
  checkStep(1)
  setHostProp(nCol, "width", 360, treeN)
  setHostProp(jCol, "width", 360, treeJ)
  checkStep(2)

  treeN.dispose()
  treeJ.dispose()
  expect(native.nodeCount).toBe(0)
  native.dispose()
})
