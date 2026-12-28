import { describe, expect, test } from "bun:test"
import {
  analyzeChromeTrace,
  analyzeCpuProfile,
  classifyLayer,
  decodeVlq,
  demangleRustSymbol,
  diffCpuProfiles,
  extractEmbeddedCpuProfile,
  formatCpuProfileReport,
  formatProfileDiffReport,
  formatTraceReport,
  SourceMapResolver,
  type ChromeCpuProfile,
  type ChromeTraceEvent,
  type CpuProfileNode,
} from "../src/chrome-profile"

function encodeVlq(value: number): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  let v = value < 0 ? ((-value) << 1) | 1 : value << 1
  let out = ""
  do {
    let digit = v & 31
    v >>>= 5
    if (v > 0) digit |= 32
    out += chars[digit]!
  } while (v > 0)
  return out
}

describe("VLQ & SourceMapResolver", () => {
  test("decodeVlq round-trips positive, negative, zero, and multi-byte integers", () => {
    const values = [0, 1, -1, 15, -15, 16, -16, 1234, -9876, 100_000, -100_000]
    for (const v of values) {
      const encoded = encodeVlq(v)
      const [decoded, next] = decodeVlq(encoded, 0)
      expect(decoded).toBe(v)
      expect(next).toBe(encoded.length)
    }
  })

  test("SourceMapResolver maps bundled (line0, col0) back to normalized repo source locations", () => {
    // Line 0: col 0 -> src 0 line 10 col 2 (name 0); col 20 -> src 1 line 42 col 4
    // Line 1: col 5 -> src 1 line 45 col 8 (name 1)
    const seg0 = encodeVlq(0) + encodeVlq(0) + encodeVlq(10) + encodeVlq(2) + encodeVlq(0)
    const seg1 = encodeVlq(20) + encodeVlq(1) + encodeVlq(32) + encodeVlq(2)
    const seg2 = encodeVlq(5) + encodeVlq(0) + encodeVlq(3) + encodeVlq(4) + encodeVlq(1)
    const resolver = new SourceMapResolver({
      sources: [
        "file:///Users/dev/repo/packages/ui/src/runtime/shared-cutover-state.ts",
        "../../packages/web/src/text/web-text-engine.ts",
      ],
      names: ["commitGlyphs", "prepareParagraph"],
      mappings: `${seg0},${seg1};${seg2}`,
    })

    expect(resolver.resolve(0, 0)).toEqual({
      source: "packages/ui/src/runtime/shared-cutover-state.ts",
      line: 11,
      column: 3,
      name: "commitGlyphs",
    })
    expect(resolver.resolve(0, 25)).toEqual({
      source: "packages/web/src/text/web-text-engine.ts",
      line: 43,
      column: 5,
      name: undefined,
    })
    expect(resolver.resolve(1, 12)).toEqual({
      source: "packages/web/src/text/web-text-engine.ts",
      line: 46,
      column: 9,
      name: "prepareParagraph",
    })
    expect(resolver.resolve(5, 0)).toBeUndefined()
  })
})

describe("demangleRustSymbol & classifyLayer", () => {
  test("demangles legacy Rust WASM symbols and strips trailing hash", () => {
    const raw = "_ZN19sunglint_scene_core4draw5paint58_$LT$impl$u20$sunglint_scene_core..store..SoASceneCore$GT$22emit_single_node_paint17hb36cbe0fd5505749E"
    expect(demangleRustSymbol(raw)).toBe(
      "sunglint_scene_core::draw::paint::<impl sunglint_scene_core::store::SoASceneCore>::emit_single_node_paint",
    )
    expect(demangleRustSymbol("commitGlyphs")).toBe("commitGlyphs")
    expect(demangleRustSymbol("_ZNinvalid")).toBe("_ZNinvalid")
  })

  test("classifies Sunglint architecture layers consistently", () => {
    expect(classifyLayer("memcmp", "sunglint-scene-core.wasm")).toBe("wasm-scene-core")
    expect(classifyLayer("commitGlyphs", "packages/ui/src/runtime/shared-cutover-state.ts:680")).toBe("glyphs-paint")
    expect(classifyLayer("prepareParagraph", "packages/web/src/text/web-text-engine.ts:315")).toBe("text-layout")
    expect(classifyLayer("markTextDirty", "packages/ui/src/runtime/fine-tree.ts:480")).toBe("reactive-tree")
    expect(classifyLayer("writeBuffer", "native")).toBe("gpu-presenter")
    expect(classifyLayer("(garbage collector)", "native")).toBe("gc-runtime")
  })
})

describe("analyzeCpuProfile invariants", () => {
  test("preserves self/total conservation and avoids double-counting recursive stacks", () => {
    // Call tree: (root:1) -> walk(2) -> walk(3) [recursive!] -> leaf(4)
    const profile: ChromeCpuProfile = {
      startTime: 0,
      endTime: 1000,
      nodes: [
        { id: 1, callFrame: { functionName: "(root)", scriptId: "0", url: "", lineNumber: -1, columnNumber: -1 }, children: [2] },
        { id: 2, callFrame: { functionName: "walk", scriptId: "1", url: "http://127.0.0.1/app.js", lineNumber: 10, columnNumber: 0 }, children: [3] },
        { id: 3, callFrame: { functionName: "walk", scriptId: "1", url: "http://127.0.0.1/app.js", lineNumber: 10, columnNumber: 0 }, children: [4] },
        { id: 4, callFrame: { functionName: "commitGlyphs", scriptId: "1", url: "http://127.0.0.1/app.js", lineNumber: 20, columnNumber: 0 } },
      ],
      samples: [2, 3, 4],
      timeDeltas: [100, 200, 700],
      sunglintMeta: { scene: "signal-storm", backend: "chrome", frames: 10, avgMsPerFrame: 0.1 },
    }

    const res = analyzeCpuProfile(profile)
    expect(res.totalUs).toBe(1000)
    const sumSelf = res.functions.reduce((acc, f) => acc + f.selfUs, 0)
    expect(sumSelf).toBe(res.totalUs)

    const walk = res.functions.find(f => f.name === "walk")!
    const commit = res.functions.find(f => f.name === "commitGlyphs")!
    // walk was active on all 3 samples (100+200+700 = 1000), never double-counted as 1700!
    expect(walk.selfUs).toBe(300)
    expect(walk.totalUs).toBe(1000)
    expect(commit.selfUs).toBe(700)
    expect(commit.totalUs).toBe(700)
    expect(commit.callers[0]?.caller).toContain("walk@")
    expect(commit.callers[0]?.pctOfCallee).toBeCloseTo(100, 6)

    const layerSum = res.layers.reduce((acc, l) => acc + l.selfUs, 0)
    expect(layerSum).toBe(res.totalUs)
    expect(formatCpuProfileReport(res)).toContain("commitGlyphs")
  })

  test("property check: randomized call trees with recursion preserve exact time conservation", () => {
    let seed = 0x517cc1b7
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }
    const fnNames = ["planAndSync", "emitText", "commitGlyphs", "memcmp", "writeBuffer", "(garbage collector)"]

    for (let trial = 0; trial < 25; trial++) {
      const nodeCount = 12
      const children: number[][] = Array.from({ length: nodeCount + 1 }, () => [])
      const nodes: CpuProfileNode[] = [
        { id: 1, callFrame: { functionName: "(root)", scriptId: "0", url: "", lineNumber: -1, columnNumber: -1 }, children: children[1] },
      ]
      for (let id = 2; id <= nodeCount; id++) {
        const parent = 1 + (nextRand() % (id - 1))
        children[parent]!.push(id)
        const fn = fnNames[nextRand() % fnNames.length]!
        const isWasm = fn === "memcmp"
        nodes.push({
          id,
          callFrame: {
            functionName: fn,
            scriptId: "1",
            url: isWasm ? "http://127.0.0.1/sunglint-scene-core.wasm" : "http://127.0.0.1/app.js",
            lineNumber: isWasm ? 0 : (nextRand() % 4),
            columnNumber: 0,
          },
          children: children[id],
        })
      }
      const samples: number[] = []
      const timeDeltas: number[] = []
      for (let s = 0; s < 80; s++) {
        samples.push(2 + (nextRand() % (nodeCount - 1)))
        timeDeltas.push(20 + (nextRand() % 200))
      }
      const analysis = analyzeCpuProfile({ nodes, startTime: 0, endTime: 10000, samples, timeDeltas })
      const sumSelf = analysis.functions.reduce((a, b) => a + b.selfUs, 0)
      const sumLayers = analysis.layers.reduce((a, b) => a + b.selfUs, 0)
      expect(sumSelf).toBe(analysis.totalUs)
      expect(sumLayers).toBe(analysis.totalUs)
      for (const f of analysis.functions) {
        expect(f.totalUs).toBeGreaterThanOrEqual(f.selfUs)
        expect(f.totalUs).toBeLessThanOrEqual(analysis.totalUs)
        const callerSum = f.callers.reduce((a, c) => a + c.selfUs, 0)
        expect(callerSum).toBeLessThanOrEqual(f.selfUs)
      }
    }
  })

  test("diffCpuProfiles conserves total delta across layers", () => {
    const make = (commitUs: number, wasmUs: number, frames: number): ChromeCpuProfile => ({
      startTime: 0,
      endTime: commitUs + wasmUs,
      nodes: [
        { id: 1, callFrame: { functionName: "(root)", scriptId: "0", url: "", lineNumber: -1, columnNumber: -1 }, children: [2, 3] },
        { id: 2, callFrame: { functionName: "commitGlyphs", scriptId: "1", url: "http://127.0.0.1/app.js", lineNumber: 5, columnNumber: 0 } },
        { id: 3, callFrame: { functionName: "memcmp", scriptId: "2", url: "http://127.0.0.1/sunglint-scene-core.wasm", lineNumber: 0, columnNumber: 0 } },
      ],
      samples: [2, 3],
      timeDeltas: [commitUs, wasmUs],
      sunglintMeta: { scene: "signal-storm", backend: "chrome", frames },
    })
    const base = analyzeCpuProfile(make(2000, 1000, 10))
    const head = analyzeCpuProfile(make(500, 1200, 10))
    const diff = diffCpuProfiles(base, head)

    expect(diff.unit).toBe("ms/frame")
    expect(diff.baseTotalMs).toBeCloseTo(0.3, 6)
    expect(diff.headTotalMs).toBeCloseTo(0.17, 6)
    expect(diff.deltaTotalMs).toBeCloseTo(-0.13, 6)
    const sumLayerDeltas = diff.layers.reduce((a, l) => a + l.deltaMs, 0)
    expect(sumLayerDeltas).toBeCloseTo(diff.deltaTotalMs, 6)
    expect(diff.improvements[0]?.name).toBe("commitGlyphs")
    expect(diff.regressions[0]?.name).toBe("memcmp")
    expect(formatProfileDiffReport(diff)).toContain("commitGlyphs")
  })
})

describe("analyzeChromeTrace & embedded DevTools CpuProfile extraction", () => {
  test("extracts GC stats, user-timing spikes with GC overlap, and embedded ProfileChunks", () => {
    const events: ChromeTraceEvent[] = [
      { name: "sunglint:frame", cat: "blink.user_timing", ph: "X", ts: 1000, dur: 1200, pid: 1, tid: 1 },
      { name: "sunglint:frame", cat: "blink.user_timing", ph: "X", ts: 3000, dur: 4500, pid: 1, tid: 1 },
      { name: "MinorGC", cat: "disabled-by-default-v8.gc", ph: "X", ts: 3500, dur: 1800, pid: 1, tid: 1 },
      // Nested V8 sub-phase and parallel worker span inside the same MinorGC must not double-count GC overlap
      { name: "V8.GC_SCAVENGE_SCAVENGE_ROOTS", cat: "disabled-by-default-v8.gc", ph: "X", ts: 3600, dur: 900, pid: 1, tid: 1 },
      { name: "V8.GC_SCAVENGE_SCAVENGE_PARALLEL", cat: "disabled-by-default-v8.gc", ph: "X", ts: 3700, dur: 1100, pid: 1, tid: 2 },
      { name: "MajorGC", cat: "disabled-by-default-v8.gc", ph: "B", ts: 8000, pid: 1, tid: 1 },
      { name: "MajorGC", cat: "disabled-by-default-v8.gc", ph: "E", ts: 10500, pid: 1, tid: 1 },
      { name: "Profile", cat: "disabled-by-default-v8.cpu_profiler", ph: "P", ts: 1000, args: { data: { startTime: 1000 } } },
      {
        name: "ProfileChunk",
        cat: "disabled-by-default-v8.cpu_profiler",
        ph: "P",
        ts: 2000,
        args: {
          data: {
            cpuProfile: {
              nodes: [
                { id: 1, callFrame: { functionName: "(root)", scriptId: "0", url: "", lineNumber: -1, columnNumber: -1 }, children: [2] },
                { id: 2, callFrame: { functionName: "prepareParagraph", scriptId: "1", url: "http://127.0.0.1/app.js", lineNumber: 1, columnNumber: 0 } },
              ],
              samples: [2, 2],
            },
            timeDeltas: [300, 400],
          },
        },
      },
    ]

    const trace = analyzeChromeTrace({ traceEvents: events })
    expect(trace.gc.minorCount).toBe(1)
    expect(trace.gc.minorMs).toBeCloseTo(1.8, 6)
    expect(trace.gc.majorCount).toBe(1)
    expect(trace.gc.majorMs).toBeCloseTo(2.5, 6)
    expect(trace.gc.totalCount).toBe(2)
    expect(trace.gc.maxPauseMs).toBeCloseTo(2.5, 6)

    const frameMeasure = trace.measures.find(m => m.name === "sunglint:frame")!
    expect(frameMeasure.count).toBe(2)
    expect(frameMeasure.maxMs).toBeCloseTo(4.5, 6)
    expect(frameMeasure.spikes[0]?.index).toBe(1)
    expect(frameMeasure.spikes[0]?.gcMs).toBeCloseTo(1.8, 6)
    expect(frameMeasure.spikes[0]?.gcEvents).toBe(1)

    expect(trace.embeddedCpuProfile).toBeDefined()
    const embedded = analyzeCpuProfile(extractEmbeddedCpuProfile(events)!)
    expect(embedded.totalUs).toBe(700)
    expect(embedded.functions[0]?.name).toBe("prepareParagraph")
    expect(formatTraceReport(trace)).toContain("GC: total=2")
  })
})
