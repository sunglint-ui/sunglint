import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  readSharedGeometry, SCENE_EVENT_NEED_ISLAND_MEASURE, SCENE_EVENT_STRIDE_WORDS, SOA_CHUNK_BYTE_LENGTH, SOA_CHUNK_SIZE, writeSharedHotLayout,
} from "@sunglint/ui/host"
import { WasmSceneCore } from "../src/scene-wasm"

const wasmPath = resolve(import.meta.dir, "../../ui/wasm/sunglint-scene-core.wasm")

test("sunglint-scene-core.wasm is single-threaded, zero-import, under 1 MiB, and needs no SharedArrayBuffer", async () => {
  const bytes = readFileSync(wasmPath)
  expect(bytes.byteLength).toBeLessThan(1024 * 1024)

  const mod = await WebAssembly.compile(bytes)
  // Zero JS callback imports and zero SharedArrayBuffer memory import!
  expect(WebAssembly.Module.imports(mod)).toEqual([])

  const core = await WasmSceneCore.instantiate(bytes)
  try {
    expect(core.chunkCount).toBe(0)
    expect(core.nodeCount).toBe(0)
    const root = core.allocNode("col")
    expect(core.chunkCount).toBe(1)
    expect(core.chunkViews(0).buffer instanceof ArrayBuffer).toBe(true)
    expect(core.chunkViews(0).topo.byteLength).toBe(SOA_CHUNK_SIZE * 8 * 4)
    expect(SOA_CHUNK_BYTE_LENGTH).toBe(49_152)
    expect(core.isAlive(root)).toBe(true)
  } finally {
    core.dispose()
  }
})

test("WasmSceneCore auto-refreshes SoAMemoryViews across forced wasm.memory.grow() without detached-buffer errors", async () => {
  const core = await WasmSceneCore.instantiate(readFileSync(wasmPath))
  try {
    const root = core.allocNode("col")
    writeSharedHotLayout(core, root, { width: 320, gapMain: 2 })
    const initialGen = core.viewGeneration
    const initialBuf = core.chunkViews(0).buffer

    // Allocate 2,500 nodes across 10 chunks (480 KiB+ of SoA chunks) to force multiple wasm.memory.grow() calls!
    const children: number[] = []
    for (let i = 0; i < 2500; i++) {
      const h = core.allocNode("rect")
      writeSharedHotLayout(core, h, { width: 100, height: 4 })
      core.appendChild(root, h)
      children.push(h)
    }
    expect(core.chunkCount).toBe(10)
    expect(core.viewGeneration).toBeGreaterThan(initialGen)
    expect(core.chunkViews(0).buffer).not.toBe(initialBuf)

    // Reading & ticking after multiple linear memory growths works cleanly without detached view errors
    const res = core.tickFrame(root, 320, 0, true)
    expect(res.laidOutNodes).toBe(2501)
    const lastGeo = readSharedGeometry(core, children[children.length - 1])
    expect(lastGeo.y).toBe(2499 * (4 + 2))
    expect(lastGeo.height).toBe(4)
  } finally {
    core.dispose()
  }
})

test("WasmSceneCore text converges in 2 passes cold and 1 pass on reflow while the host's fit proof holds", async () => {
  const core = await WasmSceneCore.instantiate(readFileSync(wasmPath))
  try {
    const root = core.allocNode("col")
    // No layout flags are written: text is always host-measured, never sized by Rust.
    const para = core.allocNode("paragraph")
    writeSharedHotLayout(core, root, { width: 220, padTop: 10, padRight: 10, padBottom: 10, padLeft: 10 })
    core.appendChild(root, para)

    const requests = (width: number) => {
      const tick = core.tickFrame(root, width, 0, false)
      const out: number[][] = []
      for (let i = 0; i < tick.events.length; i += SCENE_EVENT_STRIDE_WORDS) {
        if (tick.events[i] === SCENE_EVENT_NEED_ISLAND_MEASURE) out.push([tick.events[i + 1], new Float32Array(tick.events.slice(i + 2, i + 3).buffer)[0]])
      }
      expect(tick.needTextMeasures).toBe(out.length)
      return out
    }

    // Cold: Rust reports the exact width it needs; the host answers with 184px on one 18px line.
    expect(requests(220)).toEqual([[para, 0]])
    core.setIslandMetrics(para, 184, 184, 18, 184, 18)
    expect(requests(220)).toEqual([])
    expect(readSharedGeometry(core, para).height).toBe(18)

    // Wider reflow is covered by the fit proof: 1 pass, no host measurement.
    writeSharedHotLayout(core, root, { width: 300 })
    expect(requests(300)).toEqual([])
    expect(readSharedGeometry(core, para).height).toBe(18)

    // Narrower than the proof (inner 90): exactly one new request, then convergence.
    writeSharedHotLayout(core, root, { width: 110 })
    expect(requests(110)).toEqual([[para, 90]])
    core.setIslandMetrics(para, 184, 90, 36, Number.NaN, Number.NaN)
    expect(requests(110)).toEqual([])
    expect(readSharedGeometry(core, para).height).toBe(36)
  } finally {
    core.dispose()
  }
})

test("WasmSceneCore.fromSource instantiates independent stores from shared WebAssembly.Module and raw bytes", async () => {
  const bytes = readFileSync(wasmPath)
  const mod = await WebAssembly.compile(bytes)

  const [a, b, c] = await Promise.all([
    WasmSceneCore.fromSource(mod),
    WasmSceneCore.instantiateFromModule(mod),
    WasmSceneCore.fromSource(bytes),
  ])
  try {
    const rootA = a.allocNode("col")
    const rootB = b.allocNode("col")
    const rootC = c.allocNode("col")

    // Each instance owns an isolated linear memory store even when sharing one compiled Module.
    writeSharedHotLayout(a, rootA, { width: 200, height: 40 })
    writeSharedHotLayout(b, rootB, { width: 320, height: 80 })
    writeSharedHotLayout(c, rootC, { width: 120, height: 24 })

    a.tickFrame(rootA, 200, 40, true)
    b.tickFrame(rootB, 320, 80, true)
    c.tickFrame(rootC, 120, 24, true)

    expect(readSharedGeometry(a, rootA)).toMatchObject({ width: 200, height: 40 })
    expect(readSharedGeometry(b, rootB)).toMatchObject({ width: 320, height: 80 })
    expect(readSharedGeometry(c, rootC)).toMatchObject({ width: 120, height: 24 })
    expect(a.chunkViews(0).buffer).not.toBe(b.chunkViews(0).buffer)
  } finally {
    a.dispose()
    b.dispose()
    c.dispose()
  }
})
