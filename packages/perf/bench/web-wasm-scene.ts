/**
 * Web single-threaded `WasmSceneCore` vs pure-TS `createLayout` benchmark.
 *
 * Benchmarks two representative workloads:
 * 1. `cards-600-reflow`: 600 flex-growing rects (20x30) resizing container width every frame.
 * 2. `nested-2000-reflow`: 2,000-node nested Col/Row/Layers tree (forces multi-chunk `wasm.memory.grow()`).
 *
 * Usage:
 *   bun packages/perf/bench/web-wasm-scene.ts
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { append, createHost, setHostProp } from "@sunglint/ui/compiler-runtime"
import {
  createScene, FineTree, createLayout, isSharedDirectDrawEligible,
  runSharedBackendLayout, SceneFocus, writeSharedHotLayout,
  type HostNode, type ImageTextures, type LineTextures, type SceneInput, type ScenePresenter,
  type TextLayoutEngine,
} from "@sunglint/ui/host"
import { WasmSceneCore } from "../../web/src/scene-wasm"

const wasmBytes = readFileSync(resolve(import.meta.dir, "../../ui/wasm/sunglint-scene-core.wasm"))

function median(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

function p95(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0
}

function createWordWrapTextEngine(): TextLayoutEngine {
  const charWidth = 7.4
  const spaceWidth = 4.2
  return {
    measureText(_font: string, text: string) {
      return text.length * charWidth
    },
    clearCache() {},
    wrapEditorText() {
      return []
    },
    prepareText(previous, { text, font = "13px sans-serif" }, revision) {
      if (previous?.text === text && previous.font === font && previous.revision === revision) return previous
      const words = text.split(" ")
      const wordWidths = new Float32Array(words.length)
      let ideal = 0
      for (let i = 0; i < words.length; i++) {
        const ww = words[i]!.length * charWidth
        wordWidths[i] = ww
        ideal += ww + (i > 0 ? spaceWidth : 0)
      }
      let wrappedWidth: number | undefined
      let wrappedMaxLines: number | undefined
      return {
        text,
        font,
        revision,
        idealWidth: ideal,
        wrap(width, lineHeight, maxLines = Infinity) {
          if (wrappedWidth === width && this.lineHeight === lineHeight && wrappedMaxLines === maxLines) return false
          wrappedWidth = width
          this.lineHeight = lineHeight
          wrappedMaxLines = maxLines
          let lines = 1
          let lineW = 0
          for (let i = 0; i < wordWidths.length; i++) {
            const ww = wordWidths[i]!
            if (lineW === 0) lineW = ww
            else if (lineW + spaceWidth + ww <= width) lineW += spaceWidth + ww
            else {
              lines++
              lineW = ww
            }
          }
          if (lines > maxLines) lines = maxLines
          this.wrapped = { height: lines * lineHeight, lines: [] }
          return true
        },
      }
    },
    prepareParagraph() {
      throw new Error("unused")
    },
  } as unknown as TextLayoutEngine
}

async function benchTreeReflow(
  name: string,
  buildRoot: () => HostNode,
  warmupFrames: number,
  sampleFrames: number,
) {
  const text = createWordWrapTextEngine()

  // 1) Pure JS createLayout
  const jsTree = new FineTree()
  let jsOuter!: HostNode
  jsTree.mount(() => {
    jsOuter = buildRoot()
    return jsOuter
  })
  const jsSamples: number[] = []
  for (let i = 0; i < warmupFrames + sampleFrames; i++) {
    const nextW = 1000 + ((i * 37) % 420)
    const t0 = performance.now()
    setHostProp(jsOuter, "width", nextW, jsTree)
    const layout = createLayout(0, jsTree.dirtyPaint, text, jsTree.layoutValues, jsTree.layoutCache)
    layout.measureRoot(jsTree.root, 1440)
    layout.placeRoot(jsTree.root, 900)
    const dt = performance.now() - t0
    if (i >= warmupFrames) jsSamples.push(dt)
  }
  const jsFinalW = jsOuter.bounds.width
  const jsFinalH = jsOuter.bounds.height
  jsTree.dispose()

  // 2) Single-threaded WasmSceneCore via FineTree cutover
  const core = await WasmSceneCore.instantiate(wasmBytes)
  const wasmTree = new FineTree()
  wasmTree.attachSharedBackend(core)
  let wasmOuter!: HostNode
  wasmTree.mount(() => {
    wasmOuter = buildRoot()
    return wasmOuter
  })
  const wasmSamples: number[] = []
  for (let i = 0; i < warmupFrames + sampleFrames; i++) {
    const nextW = 1000 + ((i * 37) % 420)
    const t0 = performance.now()
    setHostProp(wasmOuter, "width", nextW, wasmTree)
    runSharedBackendLayout(wasmTree.root, 1440, 900, core, wasmTree.dirtyPaint, wasmTree.sharedCutover)
    const dt = performance.now() - t0
    if (i >= warmupFrames) wasmSamples.push(dt)
  }

  // 3) Pure WASM SoA tick without JS syncNodeRecursive / mirrorGeometryRecursive bounce
  const rootHandle = wasmTree.root.sharedHandle!
  const outerHandle = wasmOuter.sharedHandle!
  const directSamples: number[] = []
  for (let i = 0; i < warmupFrames + sampleFrames; i++) {
    const nextW = 1000 + ((i * 37) % 420)
    const t0 = performance.now()
    writeSharedHotLayout(core, outerHandle, { width: nextW })
    core.tickFrame(rootHandle, 1440, 900, false)
    const dt = performance.now() - t0
    if (i >= warmupFrames) directSamples.push(dt)
  }

  const wasmFinalW = wasmOuter.bounds.width
  const wasmFinalH = wasmOuter.bounds.height
  const chunks = core.chunkCount
  const nodes = core.nodeCount
  wasmTree.dispose()
  core.dispose()

  if (Math.abs(jsFinalW - wasmFinalW) > 1e-3 || Math.abs(jsFinalH - wasmFinalH) > 1e-3) {
    throw new Error(`${name}: parity mismatch JS(${jsFinalW}x${jsFinalH}) vs WASM(${wasmFinalW}x${wasmFinalH})`)
  }

  const jsMed = median(jsSamples)
  const wasmMed = median(wasmSamples)
  const directMed = median(directSamples)
  return {
    name,
    nodes,
    chunks,
    jsMedianMs: Number(jsMed.toFixed(4)),
    jsP95Ms: Number(p95(jsSamples).toFixed(4)),
    wasmBridgeMedianMs: Number(wasmMed.toFixed(4)),
    wasmBridgeP95Ms: Number(p95(wasmSamples).toFixed(4)),
    wasmDirectMedianMs: Number(directMed.toFixed(4)),
    wasmDirectP95Ms: Number(p95(directSamples).toFixed(4)),
    bridgeSpeedup: Number((jsMed / Math.max(wasmMed, 1e-6)).toFixed(2)),
    directSpeedup: Number((jsMed / Math.max(directMed, 1e-6)).toFixed(2)),
  }
}

async function benchDirectDrawEndToEnd(warmupFrames: number, sampleFrames: number) {
  const unused = (): never => { throw new Error("unused") }
  const emptyTex = { flush() {}, prune() {}, dispose() {} }
  const emptyLines: LineTextures = { ...emptyTex, emitText: unused, emitTextLine: unused, emitParagraph: unused }
  const makePresenter = (): ScenePresenter => ({
    partialRedraw: true,
    render(frame) {
      const orderWrites = frame.tables.order.flush(() => {}, false)
      const instanceWrites = frame.tables.instances.flush(() => {}, false)
      const rectWrites = frame.tables.rects.flush(() => {}, false)
      const anchorWrites = frame.tables.anchors.flush(() => {}, false)
      return { orderWrites, instanceWrites, rectWrites, anchorWrites, textureUploads: 0, drawCalls: frame.batches.length }
    },
    dispose() {},
  })

  const runSide = (backend?: WasmSceneCore) => {
    const presenter = makePresenter()
    const tree = new FineTree()
    if (backend) tree.attachSharedBackend(backend)
    let pending: ((now: number) => void) | undefined
    let now = 0
    let outer!: HostNode
    const scene = createScene({
      viewTree: tree,
      presenter,
      text: createWordWrapTextEngine(),
      lineTextures: emptyLines,
      imageTextures: emptyTex as unknown as ImageTextures,
      viewport: () => ({ width: 1440, height: 900, scale: 2 }),
      requestFrame: cb => { pending = cb; return () => { if (pending === cb) pending = undefined } },
      connectInput: (interaction): SceneInput => ({
        focus: new SceneFocus({ isFocused: () => true, focus() {}, blur() {}, wrapTab: true }, interaction),
        pointer: { reconcile() {}, dispose() {} },
        viewHost() { throw new Error("unused") },
        openLink() { throw new Error("unused") },
      }),
      onError: err => { throw err },
    })
    scene.update(() => {
      outer = createHost("col", { width: 1400, padding: 12, gap: 6, style: { fill: "#f4f4f4" } })
      for (let r = 0; r < 20; r++) {
        const row = createHost("row", { gap: 4 })
        for (let c = 0; c < 30; c++) {
          append(row, createHost("rect", {
            grow: 1, height: 28, style: { fill: (r + c) % 2 ? "#cbd5e1" : "#94a3b8", radius: 4 },
          }))
        }
        append(outer, row)
      }
      return outer
    })
    if (backend && !isSharedDirectDrawEligible(tree.root, tree.sharedCutover)) {
      throw new Error("cards-600-direct-draw: expected direct-draw eligibility")
    }
    const tick = () => { const cb = pending!; pending = undefined; now += 16.667; cb(now) }
    tick()
    const samples: number[] = []
    for (let i = 0; i < warmupFrames + sampleFrames; i++) {
      const nextW = 1000 + ((i * 37) % 420)
      const t0 = performance.now()
      setHostProp(outer, "width", nextW, tree)
      tick()
      const dt = performance.now() - t0
      if (i >= warmupFrames) samples.push(dt)
    }
    scene.dispose()
    return samples
  }

  const jsSamples = runSide(undefined)
  const core = await WasmSceneCore.instantiate(wasmBytes)
  const wasmSamples = runSide(core)
  core.dispose()
  const jsMed = median(jsSamples)
  const wasmMed = median(wasmSamples)
  return {
    name: "cards-600-full-frame-direct-draw",
    nodes: 622,
    quads: 601,
    jsMedianMs: Number(jsMed.toFixed(4)),
    jsP95Ms: Number(p95(jsSamples).toFixed(4)),
    wasmDirectDrawMedianMs: Number(wasmMed.toFixed(4)),
    wasmDirectDrawP95Ms: Number(p95(wasmSamples).toFixed(4)),
    speedup: Number((jsMed / Math.max(wasmMed, 1e-6)).toFixed(2)),
  }
}

async function main() {
  const results = [
    await benchTreeReflow(
      "cards-600-reflow",
      () => {
        const outer = createHost("col", { width: 1400, padding: 12, gap: 6 })
        for (let r = 0; r < 20; r++) {
          const row = createHost("row", { gap: 4 })
          for (let c = 0; c < 30; c++) {
            append(row, createHost("rect", { grow: 1, height: 28 }))
          }
          append(outer, row)
        }
        return outer
      },
      120,
      400,
    ),
    await benchTreeReflow(
      "nested-2000-reflow",
      () => {
        const outer = createHost("col", { width: 1400, padding: 8, gap: 4 })
        for (let r = 0; r < 50; r++) {
          const row = createHost("row", { gap: 2 })
          for (let c = 0; c < 19; c++) {
            const layers = createHost("layers", { grow: 1, height: 20 })
            append(layers, createHost("rect", { width: 14, height: 14 }))
            append(row, layers)
          }
          append(outer, row)
        }
        return outer
      },
      80,
      250,
    ),
    await benchDirectDrawEndToEnd(120, 400),
  ]

  console.log("=== SUNGLINT WEB WASM SCENE CORE BENCHMARK ===")
  console.log(JSON.stringify({
    wasmBytes: wasmBytes.byteLength,
    results,
  }, null, 2))
}

await main()
