// Offline parser, symbolicator, layer classifier, and A/B differ for Chrome `.cpuprofile`
// and Chrome Trace / DevTools Performance `.json` recordings. Zero third-party dependencies.

export type SunglintLayer =
  | "wasm-scene-core"
  | "text-layout"
  | "glyphs-paint"
  | "reactive-tree"
  | "gpu-presenter"
  | "gc-runtime"
  | "other"

export const SUNGLINT_LAYERS: readonly SunglintLayer[] = [
  "wasm-scene-core",
  "text-layout",
  "glyphs-paint",
  "reactive-tree",
  "gpu-presenter",
  "gc-runtime",
  "other",
]

export interface CpuProfileCallFrame {
  readonly functionName: string
  readonly scriptId: string
  readonly url: string
  readonly lineNumber: number
  readonly columnNumber: number
}

export interface CpuProfileNode {
  readonly id: number
  readonly callFrame: CpuProfileCallFrame
  readonly hitCount?: number
  readonly children?: readonly number[]
}

export interface SunglintProfileMeta {
  readonly scene: string
  readonly backend: string
  readonly frames: number
  readonly avgMsPerFrame?: number
  readonly commit?: string
  readonly phasesMs?: Readonly<Record<string, number>>
  readonly sourceMapPath?: string
}

export interface ChromeCpuProfile {
  readonly nodes: readonly CpuProfileNode[]
  readonly startTime: number
  readonly endTime: number
  readonly samples?: readonly number[]
  readonly timeDeltas?: readonly number[]
  readonly sunglintMeta?: SunglintProfileMeta
}

export interface CallerShare {
  readonly caller: string
  readonly selfUs: number
  readonly selfMs: number
  readonly pctOfCallee: number
}

export interface FunctionProfileRow {
  readonly key: string
  readonly name: string
  readonly location: string
  readonly layer: SunglintLayer
  readonly selfUs: number
  readonly totalUs: number
  readonly selfMs: number
  readonly totalMs: number
  readonly selfPct: number
  readonly totalPct: number
  readonly selfMsPerFrame?: number
  readonly totalMsPerFrame?: number
  readonly callers: readonly CallerShare[]
}

export interface LayerSummary {
  readonly layer: SunglintLayer
  readonly selfUs: number
  readonly selfMs: number
  readonly selfPct: number
  readonly selfMsPerFrame?: number
}

export interface CpuProfileAnalysis {
  readonly totalUs: number
  readonly totalMs: number
  readonly sampleCount: number
  readonly frames?: number
  readonly avgMsPerFrame?: number
  readonly meta?: SunglintProfileMeta
  readonly functions: readonly FunctionProfileRow[]
  readonly layers: readonly LayerSummary[]
}

export interface FunctionDiffRow {
  readonly key: string
  readonly name: string
  readonly location: string
  readonly layer: SunglintLayer
  readonly baseMs: number
  readonly headMs: number
  readonly deltaMs: number
  readonly basePct: number
  readonly headPct: number
  readonly deltaPct: number
}

export interface LayerDiffRow {
  readonly layer: SunglintLayer
  readonly baseMs: number
  readonly headMs: number
  readonly deltaMs: number
}

export interface ProfileDiffReport {
  readonly unit: "ms/frame" | "ms"
  readonly baseTotalMs: number
  readonly headTotalMs: number
  readonly deltaTotalMs: number
  readonly layers: readonly LayerDiffRow[]
  readonly regressions: readonly FunctionDiffRow[]
  readonly improvements: readonly FunctionDiffRow[]
}

export interface ChromeTraceEvent {
  readonly name?: string
  readonly cat?: string
  readonly ph?: string
  readonly ts?: number
  readonly dur?: number
  readonly pid?: number
  readonly tid?: number
  readonly args?: Record<string, unknown>
}

export interface GcSummary {
  readonly minorCount: number
  readonly minorMs: number
  readonly majorCount: number
  readonly majorMs: number
  readonly otherCount: number
  readonly otherMs: number
  readonly totalCount: number
  readonly totalMs: number
  readonly maxPauseMs: number
  readonly pctOfTrace: number
}

export interface FrameSpike {
  readonly index: number
  readonly durationMs: number
  readonly gcMs: number
  readonly gcEvents: number
}

export interface TraceTimingSummary {
  readonly name: string
  readonly count: number
  readonly medianMs: number
  readonly p90Ms: number
  readonly p99Ms: number
  readonly maxMs: number
  readonly spikes: readonly FrameSpike[]
}

export interface ChromeTraceAnalysis {
  readonly eventCount: number
  readonly traceDurationMs: number
  readonly gc: GcSummary
  readonly measures: readonly TraceTimingSummary[]
  readonly embeddedCpuProfile?: ChromeCpuProfile
}

// ---------------------------------------------------------------------------
// VLQ SourceMap v3 decoder (zero dependencies)
// ---------------------------------------------------------------------------

interface SourceMapSegment {
  readonly genCol: number
  readonly srcIdx: number
  readonly origLine: number
  readonly origCol: number
  readonly nameIdx: number
}

export interface ResolvedSourceLocation {
  readonly source: string
  readonly line: number // 1-based
  readonly column: number // 1-based
  readonly name?: string
}

const VLQ_TABLE = new Int8Array(128).fill(-1)
{
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  for (let i = 0; i < chars.length; i++) VLQ_TABLE[chars.charCodeAt(i)] = i
}

export function decodeVlq(input: string, start: number): readonly [value: number, next: number] {
  let result = 0
  let shift = 0
  let idx = start
  while (idx < input.length) {
    const code = input.charCodeAt(idx++)
    const digit = code < 128 ? VLQ_TABLE[code]! : -1
    if (digit < 0) throw new Error(`Invalid Base64 VLQ character at index ${idx - 1}`)
    const continuation = (digit & 32) !== 0
    result += (digit & 31) << shift
    shift += 5
    if (!continuation) break
  }
  const negative = (result & 1) === 1
  const magnitude = result >>> 1
  return [negative ? -magnitude : magnitude, idx]
}

export function normalizeSourcePath(raw: string): string {
  const cleaned = raw.replace(/^file:\/\//, "").replace(/\\/g, "/")
  const pkgIdx = cleaned.indexOf("packages/")
  if (pkgIdx >= 0) return cleaned.slice(pkgIdx)
  const exIdx = cleaned.indexOf("examples/")
  if (exIdx >= 0) return cleaned.slice(exIdx)
  return cleaned.replace(/^(\.\.\/)+/, "")
}

export class SourceMapResolver {
  private readonly sources: readonly string[]
  private readonly names: readonly string[]
  private readonly lines: readonly (readonly SourceMapSegment[])[]

  constructor(raw: { readonly sources?: readonly string[]; readonly names?: readonly string[]; readonly mappings?: string }) {
    this.sources = (raw.sources ?? []).map(normalizeSourcePath)
    this.names = raw.names ?? []
    const mappings = raw.mappings ?? ""
    const lines: SourceMapSegment[][] = []
    let currentLine: SourceMapSegment[] = []
    let genCol = 0
    let srcIdx = 0
    let origLine = 0
    let origCol = 0
    let nameIdx = 0
    let i = 0
    const len = mappings.length

    while (i < len) {
      const ch = mappings.charCodeAt(i)
      if (ch === 59) { // ';'
        lines.push(currentLine)
        currentLine = []
        genCol = 0
        i++
        continue
      }
      if (ch === 44) { // ','
        i++
        continue
      }
      let d: number
      ;[d, i] = decodeVlq(mappings, i)
      genCol += d
      if (i < len && mappings.charCodeAt(i) !== 44 && mappings.charCodeAt(i) !== 59) {
        ;[d, i] = decodeVlq(mappings, i)
        srcIdx += d
        ;[d, i] = decodeVlq(mappings, i)
        origLine += d
        ;[d, i] = decodeVlq(mappings, i)
        origCol += d
        let segName = -1
        if (i < len && mappings.charCodeAt(i) !== 44 && mappings.charCodeAt(i) !== 59) {
          ;[d, i] = decodeVlq(mappings, i)
          nameIdx += d
          segName = nameIdx
        }
        currentLine.push({ genCol, srcIdx, origLine, origCol, nameIdx: segName })
      }
    }
    lines.push(currentLine)
    this.lines = lines
  }

  /** Resolve 0-based `(line, column)` from V8 CallFrame to 1-based original location. */
  resolve(line0: number, column0: number): ResolvedSourceLocation | undefined {
    if (line0 < 0 || line0 >= this.lines.length) return undefined
    const segs = this.lines[line0]!
    if (segs.length === 0) return undefined
    let lo = 0
    let hi = segs.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      if (segs[mid]!.genCol <= column0) {
        found = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    if (found < 0) found = 0
    const seg = segs[found]!
    const source = this.sources[seg.srcIdx]
    if (!source) return undefined
    return {
      source,
      line: seg.origLine + 1,
      column: seg.origCol + 1,
      name: seg.nameIdx >= 0 ? this.names[seg.nameIdx] : undefined,
    }
  }
}

// ---------------------------------------------------------------------------
// Rust legacy symbol demangler (WASM / Native)
// ---------------------------------------------------------------------------

const RUST_ESCAPES: readonly (readonly [string, string])[] = [
  ["$LT$", "<"],
  ["$GT$", ">"],
  ["$u20$", " "],
  ["$u7b$", "{"],
  ["$u7d$", "}"],
  ["$u27$", "'"],
  ["$u22$", "\""],
  ["$u5b$", "["],
  ["$u5d$", "]"],
  ["$u3b$", ";"],
  ["$u2b$", "+"],
  ["$u3d$", "="],
  ["$C$", ","],
  ["$RF$", "&"],
  ["$BP$", "*"],
  ["$SP$", "@"],
  ["$LP$", "("],
  ["$RP$", ")"],
]

export function demangleRustSymbol(symbol: string): string {
  if (!symbol.startsWith("_ZN") || !symbol.endsWith("E")) return symbol
  let i = 3
  const end = symbol.length - 1
  const parts: string[] = []
  while (i < end) {
    let n = 0
    const numStart = i
    while (i < end) {
      const c = symbol.charCodeAt(i)
      if (c >= 48 && c <= 57) {
        n = n * 10 + (c - 48)
        i++
      } else {
        break
      }
    }
    if (i === numStart || i + n > end) return symbol
    let part = symbol.slice(i, i + n)
    i += n
    if (part.startsWith("_$")) part = part.slice(1)
    for (const [esc, rep] of RUST_ESCAPES) {
      if (part.includes(esc)) part = part.replaceAll(esc, rep)
    }
    if (part.includes("..")) part = part.replaceAll("..", "::")
    parts.push(part)
  }
  if (parts.length > 1 && /^h[0-9a-f]{16}$/i.test(parts[parts.length - 1]!)) {
    parts.pop()
  }
  return parts.length > 0 ? parts.join("::") : symbol
}

// ---------------------------------------------------------------------------
// Layer classification
// ---------------------------------------------------------------------------

export function classifyLayer(fnName: string, location: string): SunglintLayer {
  const loc = location.toLowerCase()
  const fn = fnName.toLowerCase()
  if (
    fn === "(garbage collector)" || fn === "(program)" || fn === "(idle)" ||
    fn === "(root)" || (fn.includes("gc") && loc.startsWith("native"))
  ) {
    return "gc-runtime"
  }
  if (loc.includes(".wasm") || fn.includes("sunglint_scene_core") || fn === "memcmp" || fn === "memcpy" || fn === "memset") {
    return "wasm-scene-core"
  }
  if (
    fn === "writebuffer" || fn === "drawindexed" || fn === "submit" || fn === "setpipeline" ||
    loc.includes("web/src/render/") || loc.includes("native/src/gpu/") ||
    loc.includes("presenter") || loc.includes("webgl2")
  ) {
    return "gpu-presenter"
  }
  if (
    loc.includes("cluster-renderer") || loc.includes("glyph-renderer") || loc.includes("glyph-atlas") ||
    loc.includes("direct-paint-sync") || loc.includes("shared-cutover-state") ||
    loc.includes("shared-scene-bridge") || loc.includes("render/resources") ||
    fn === "commitglyphs" || fn === "releaseglyphruns" || fn === "setnodeglyphs" ||
    fn === "appendcached" || fn === "emittext" || fn === "emittextline" || fn === "emitparagraph" ||
    fn === "syncdirecttextnode" || fn === "syncdirectparagraphnode" || fn === "syncdirectglyphhost" ||
    fn === "paintnode" || fn === "paintchanges"
  ) {
    return "glyphs-paint"
  }
  if (
    loc.includes("web/src/text/") || loc.includes("ui/src/text/") ||
    loc.includes("ui/src/layout/") || loc.includes("shared-layout-sync") ||
    loc.includes("shared-layout-cutover") ||
    fn === "preparetext" || fn === "prepareparagraph" || fn === "synctextisland" ||
    fn === "planandsynclayoutgraph" || fn === "mirrorlayoutpassresult" || fn === "mirrorsinglenode" ||
    fn === "computeidealwidth" || fn === "idealwidth" || fn === "stepchildconstraint" ||
    fn === "resolvenodeincomingconstraint" || fn === "prepareisland" || fn === "prepareone"
  ) {
    return "text-layout"
  }
  if (
    loc.includes("reactive") || loc.includes("fine-tree") || loc.includes("host-props") ||
    loc.includes("tree-nodes") || loc.includes("scene-wasm") ||
    fn === "marktextdirty" || fn === "marksharednodeorenclosingisland" || fn === "settextprop" ||
    fn === "sethostprop" || fn === "setslot" || fn === "invalidate" || fn === "batch"
  ) {
    return "reactive-tree"
  }
  if (loc.startsWith("native")) return "gc-runtime"
  return "other"
}

// ---------------------------------------------------------------------------
// Chrome `.cpuprofile` analyzer
// ---------------------------------------------------------------------------

export interface AnalyzeCpuProfileOptions {
  readonly sourceMap?: SourceMapResolver
  readonly frames?: number
  readonly maxCallersPerFn?: number
}

function formatCallFrame(
  cf: CpuProfileCallFrame,
  sourceMap?: SourceMapResolver,
): { readonly key: string; readonly name: string; readonly location: string } {
  const rawName = cf.functionName || "(anon)"
  const url = cf.url || ""
  const shortUrl = url ? url.split("/").pop() || url : "native"
  const isWasm = shortUrl.endsWith(".wasm") || url.startsWith("wasm://")

  if (!isWasm && sourceMap && url && !url.startsWith("node:") && cf.lineNumber >= 0 && cf.columnNumber >= 0) {
    const resolved = sourceMap.resolve(cf.lineNumber, cf.columnNumber)
    if (resolved) {
      const name = rawName === "(anon)" && resolved.name ? resolved.name : rawName
      const location = `${resolved.source}:${resolved.line}`
      return { key: `${name}@${location}`, name, location }
    }
  }

  const name = isWasm ? demangleRustSymbol(rawName) : rawName
  const line = cf.lineNumber >= 0 ? cf.lineNumber + 1 : 0
  const location = url ? (isWasm ? `${shortUrl}` : `${shortUrl}:${line}`) : "native"
  return { key: `${name}@${location}`, name, location }
}

export function analyzeCpuProfile(
  profile: ChromeCpuProfile,
  options: AnalyzeCpuProfileOptions = {},
): CpuProfileAnalysis {
  const nodeMap = new Map<number, CpuProfileNode>()
  const parentMap = new Map<number, number>()
  const frameInfo = new Map<number, { readonly key: string; readonly name: string; readonly location: string; readonly layer: SunglintLayer }>()

  for (const node of profile.nodes) {
    nodeMap.set(node.id, node)
    const formatted = formatCallFrame(node.callFrame, options.sourceMap)
    frameInfo.set(node.id, { ...formatted, layer: classifyLayer(formatted.name, formatted.location) })
    if (node.children) {
      for (const childId of node.children) {
        parentMap.set(childId, node.id)
      }
    }
  }

  const samples = profile.samples ?? []
  const deltas = profile.timeDeltas ?? []
  const agg = new Map<string, {
    name: string
    location: string
    layer: SunglintLayer
    selfUs: number
    totalUs: number
    callers: Map<string, number>
  }>()

  const ensureAgg = (info: { readonly key: string; readonly name: string; readonly location: string; readonly layer: SunglintLayer }) => {
    let entry = agg.get(info.key)
    if (!entry) {
      entry = { name: info.name, location: info.location, layer: info.layer, selfUs: 0, totalUs: 0, callers: new Map() }
      agg.set(info.key, entry)
    }
    return entry
  }

  let totalUs = 0
  const seenKeys = new Set<string>()

  if (samples.length > 0) {
    for (let i = 0; i < samples.length; i++) {
      const dt = Math.max(0, deltas[i] ?? 0)
      totalUs += dt
      const leafId = samples[i]!
      const leafInfo = frameInfo.get(leafId)
      if (!leafInfo) continue

      const leafEntry = ensureAgg(leafInfo)
      leafEntry.selfUs += dt

      // Record immediate caller for bottom-up attribution
      const parentId = parentMap.get(leafId)
      if (parentId !== undefined) {
        const parentInfo = frameInfo.get(parentId)
        if (parentInfo && parentInfo.name !== "(root)") {
          leafEntry.callers.set(parentInfo.key, (leafEntry.callers.get(parentInfo.key) ?? 0) + dt)
        }
      }

      // Walk stack upward with per-sample deduplication so recursion never double-counts totalUs
      seenKeys.clear()
      let cur: number | undefined = leafId
      let guard = 0
      while (cur !== undefined && guard++ < 4096) {
        const info = frameInfo.get(cur)
        if (info && !seenKeys.has(info.key)) {
          seenKeys.add(info.key)
          ensureAgg(info).totalUs += dt
        }
        cur = parentMap.get(cur)
      }
    }
  } else {
    // Fallback for profiles with only hitCount (no samples/timeDeltas)
    const spanUs = Math.max(1, (profile.endTime ?? 0) - (profile.startTime ?? 0))
    let totalHits = 0
    for (const node of profile.nodes) totalHits += node.hitCount ?? 0
    const usPerHit = totalHits > 0 ? spanUs / totalHits : 0
    for (const node of profile.nodes) {
      const hits = node.hitCount ?? 0
      if (hits <= 0) continue
      const dt = hits * usPerHit
      totalUs += dt
      const info = frameInfo.get(node.id)!
      const entry = ensureAgg(info)
      entry.selfUs += dt
      seenKeys.clear()
      let cur: number | undefined = node.id
      let guard = 0
      while (cur !== undefined && guard++ < 4096) {
        const curInfo = frameInfo.get(cur)
        if (curInfo && !seenKeys.has(curInfo.key)) {
          seenKeys.add(curInfo.key)
          ensureAgg(curInfo).totalUs += dt
        }
        cur = parentMap.get(cur)
      }
    }
  }

  const frames = options.frames ?? profile.sunglintMeta?.frames
  const maxCallers = options.maxCallersPerFn ?? 3
  const denom = totalUs > 0 ? totalUs : 1
  const layerUs = new Map<SunglintLayer, number>()
  for (const layer of SUNGLINT_LAYERS) layerUs.set(layer, 0)

  const functions: FunctionProfileRow[] = []
  for (const [key, entry] of agg) {
    if (entry.name === "(root)") continue
    layerUs.set(entry.layer, (layerUs.get(entry.layer) ?? 0) + entry.selfUs)
    const callers: CallerShare[] = [...entry.callers.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, maxCallers)
      .map(([caller, us]) => ({
        caller,
        selfUs: us,
        selfMs: us / 1000,
        pctOfCallee: entry.selfUs > 0 ? (us / entry.selfUs) * 100 : 0,
      }))
    const selfMs = entry.selfUs / 1000
    const totalMs = entry.totalUs / 1000
    functions.push({
      key,
      name: entry.name,
      location: entry.location,
      layer: entry.layer,
      selfUs: entry.selfUs,
      totalUs: entry.totalUs,
      selfMs,
      totalMs,
      selfPct: (entry.selfUs / denom) * 100,
      totalPct: (entry.totalUs / denom) * 100,
      selfMsPerFrame: frames && frames > 0 ? selfMs / frames : undefined,
      totalMsPerFrame: frames && frames > 0 ? totalMs / frames : undefined,
      callers,
    })
  }
  functions.sort((a, b) => b.selfUs - a.selfUs || b.totalUs - a.totalUs)

  const layers: LayerSummary[] = SUNGLINT_LAYERS.map(layer => {
    const us = layerUs.get(layer) ?? 0
    const ms = us / 1000
    return {
      layer,
      selfUs: us,
      selfMs: ms,
      selfPct: (us / denom) * 100,
      selfMsPerFrame: frames && frames > 0 ? ms / frames : undefined,
    }
  }).sort((a, b) => b.selfUs - a.selfUs)

  return {
    totalUs,
    totalMs: totalUs / 1000,
    sampleCount: samples.length,
    frames,
    avgMsPerFrame: profile.sunglintMeta?.avgMsPerFrame ?? (frames && frames > 0 ? (totalUs / 1000) / frames : undefined),
    meta: profile.sunglintMeta,
    functions,
    layers,
  }
}

// ---------------------------------------------------------------------------
// A/B Profile Differ
// ---------------------------------------------------------------------------

export function diffCpuProfiles(base: CpuProfileAnalysis, head: CpuProfileAnalysis, top = 20): ProfileDiffReport {
  const perFrame = Boolean(base.frames && base.frames > 0 && head.frames && head.frames > 0)
  const unit: "ms/frame" | "ms" = perFrame ? "ms/frame" : "ms"
  const normBase = (ms: number) => perFrame ? ms / base.frames! : ms
  const normHead = (ms: number) => perFrame ? ms / head.frames! : ms

  // Aggregate by function name + normalized location (or name alone if locations shifted)
  const byKey = new Map<string, { name: string; location: string; layer: SunglintLayer; baseMs: number; headMs: number; basePct: number; headPct: number }>()
  for (const row of base.functions) {
    const k = `${row.name} [${row.layer}]`
    const cur = byKey.get(k) ?? { name: row.name, location: row.location, layer: row.layer, baseMs: 0, headMs: 0, basePct: 0, headPct: 0 }
    cur.baseMs += normBase(row.selfMs)
    cur.basePct += row.selfPct
    byKey.set(k, cur)
  }
  for (const row of head.functions) {
    const k = `${row.name} [${row.layer}]`
    const cur = byKey.get(k) ?? { name: row.name, location: row.location, layer: row.layer, baseMs: 0, headMs: 0, basePct: 0, headPct: 0 }
    cur.headMs += normHead(row.selfMs)
    cur.headPct += row.selfPct
    if (cur.location !== row.location) cur.location = row.location
    byKey.set(k, cur)
  }

  const allDiffs: FunctionDiffRow[] = [...byKey.entries()].map(([key, v]) => ({
    key,
    name: v.name,
    location: v.location,
    layer: v.layer,
    baseMs: v.baseMs,
    headMs: v.headMs,
    deltaMs: v.headMs - v.baseMs,
    basePct: v.basePct,
    headPct: v.headPct,
    deltaPct: v.headPct - v.basePct,
  }))

  const regressions = allDiffs.filter(d => d.deltaMs > 0).sort((a, b) => b.deltaMs - a.deltaMs).slice(0, top)
  const improvements = allDiffs.filter(d => d.deltaMs < 0).sort((a, b) => a.deltaMs - b.deltaMs).slice(0, top)

  const baseLayerMap = new Map(base.layers.map(l => [l.layer, normBase(l.selfMs)]))
  const headLayerMap = new Map(head.layers.map(l => [l.layer, normHead(l.selfMs)]))
  const layers: LayerDiffRow[] = SUNGLINT_LAYERS.map(layer => {
    const b = baseLayerMap.get(layer) ?? 0
    const h = headLayerMap.get(layer) ?? 0
    return { layer, baseMs: b, headMs: h, deltaMs: h - b }
  }).sort((a, b) => Math.abs(b.deltaMs) - Math.abs(a.deltaMs))

  const baseTotalMs = normBase(base.totalMs)
  const headTotalMs = normHead(head.totalMs)
  return {
    unit,
    baseTotalMs,
    headTotalMs,
    deltaTotalMs: headTotalMs - baseTotalMs,
    layers,
    regressions,
    improvements,
  }
}

// ---------------------------------------------------------------------------
// Chrome Trace `.json` & DevTools Performance export analyzer
// ---------------------------------------------------------------------------

function percentileSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))
  return sorted[idx]!
}

function isMinorGcName(name: string): boolean {
  return name.includes("Minor") || name.includes("Scavenge") || name.includes("Young")
}

function isMajorGcName(name: string): boolean {
  return name.includes("Major") || name.includes("MarkCompact") || name.includes("MarkSweep") || name.includes("FullGC")
}

function isGcEvent(ev: ChromeTraceEvent): boolean {
  const cat = ev.cat ?? ""
  const name = ev.name ?? ""
  return (
    cat.includes("v8.gc") ||
    name === "MinorGC" || name === "MajorGC" ||
    name.startsWith("V8.GC") || name.startsWith("CppGC.") ||
    name.includes("GarbageCollection")
  )
}

/** Reconstruct a V8 `ChromeCpuProfile` embedded inside a DevTools Performance `.json` trace export. */
export function extractEmbeddedCpuProfile(events: readonly ChromeTraceEvent[]): ChromeCpuProfile | undefined {
  let startTime = 0
  const nodes: CpuProfileNode[] = []
  const samples: number[] = []
  const timeDeltas: number[] = []
  let found = false

  for (const ev of events) {
    if (ev.name === "Profile" && ev.args?.data && typeof ev.args.data === "object") {
      const data = ev.args.data as { startTime?: number }
      if (typeof data.startTime === "number") startTime = data.startTime
      found = true
    } else if (ev.name === "ProfileChunk" && ev.args?.data && typeof ev.args.data === "object") {
      const data = ev.args.data as {
        cpuProfile?: { nodes?: CpuProfileNode[]; samples?: number[] }
        timeDeltas?: number[]
      }
      if (data.cpuProfile?.nodes) nodes.push(...data.cpuProfile.nodes)
      if (data.cpuProfile?.samples) samples.push(...data.cpuProfile.samples)
      if (data.timeDeltas) timeDeltas.push(...data.timeDeltas)
      found = true
    }
  }

  if (!found || nodes.length === 0) return undefined
  let totalDelta = 0
  for (let i = 0; i < timeDeltas.length; i++) totalDelta += Math.max(0, timeDeltas[i] ?? 0)
  return { nodes, startTime, endTime: startTime + totalDelta, samples, timeDeltas }
}

function isTopLevelGcEvent(ev: ChromeTraceEvent): boolean {
  const name = ev.name ?? ""
  if (name === "MinorGC" || name === "MajorGC" || name === "V8.GCScavenger" || name === "V8.GCCompactor") {
    return true
  }
  const cat = ev.cat ?? ""
  return (cat.includes("v8.gc") && (name === "V8.GC_SCAVENGE" || name === "V8.GC_MARK_COMPACTOR" || name === "V8.GC_MC_COMPLETE_SWEEPING"))
}

interface TraceInterval {
  readonly startUs: number
  readonly endUs: number
  readonly durUs: number
  readonly name: string
  readonly tid: number
}

/** Merge overlapping intervals into disjoint wall-clock spans so nested sub-phases never double-count. */
function mergeIntervals(list: readonly TraceInterval[]): TraceInterval[] {
  if (list.length <= 1) return [...list]
  const sorted = [...list].sort((a, b) => a.startUs - b.startUs || b.endUs - a.endUs)
  const out: TraceInterval[] = []
  let cur = sorted[0]!
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!
    if (next.startUs <= cur.endUs) {
      if (next.endUs > cur.endUs) {
        cur = {
          startUs: cur.startUs,
          endUs: next.endUs,
          durUs: next.endUs - cur.startUs,
          name: isMajorGcName(next.name) ? next.name : cur.name,
          tid: cur.tid,
        }
      }
    } else {
      out.push(cur)
      cur = next
    }
  }
  out.push(cur)
  return out
}

export function analyzeChromeTrace(raw: unknown): ChromeTraceAnalysis {
  const events: readonly ChromeTraceEvent[] = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === "object" && Array.isArray((raw as { traceEvents?: unknown }).traceEvents))
      ? (raw as { traceEvents: ChromeTraceEvent[] }).traceEvents
      : []

  let minTs = Infinity
  let maxTs = -Infinity

  const rawGcTop: TraceInterval[] = []
  const rawGcAny: TraceInterval[] = []
  const gcBeginStack = new Map<string, number[]>()
  const measuresByName = new Map<string, TraceInterval[]>()
  const openMeasureStack = new Map<string, number[]>()

  for (const ev of events) {
    const ts = typeof ev.ts === "number" ? ev.ts : undefined
    const dur = typeof ev.dur === "number" ? ev.dur : 0
    if (ts !== undefined && ts > 0) {
      if (ts < minTs) minTs = ts
      if (ts + dur > maxTs) maxTs = ts + dur
    }

    const name = ev.name ?? ""
    const ph = ev.ph ?? ""
    const tid = ev.tid ?? 0
    const key = `${ev.pid ?? 0}:${tid}:${name}`

    if (isGcEvent(ev) && ts !== undefined) {
      const target = isTopLevelGcEvent(ev) ? rawGcTop : rawGcAny
      if (ph === "X" && dur > 0) {
        target.push({ startUs: ts, endUs: ts + dur, durUs: dur, name, tid })
      } else if (ph === "B") {
        let stack = gcBeginStack.get(key)
        if (!stack) { stack = []; gcBeginStack.set(key, stack) }
        stack.push(ts)
      } else if (ph === "E") {
        const start = gcBeginStack.get(key)?.pop()
        if (start !== undefined && ts >= start) {
          target.push({ startUs: start, endUs: ts, durUs: ts - start, name, tid })
        }
      }
    }

    const cat = ev.cat ?? ""
    if ((cat.includes("blink.user_timing") || name.startsWith("sunglint:")) && ts !== undefined) {
      if (ph === "X" && dur > 0) {
        let arr = measuresByName.get(name)
        if (!arr) { arr = []; measuresByName.set(name, arr) }
        arr.push({ startUs: ts, endUs: ts + dur, durUs: dur, name, tid })
      } else if (ph === "b" || ph === "B") {
        let stack = openMeasureStack.get(key)
        if (!stack) { stack = []; openMeasureStack.set(key, stack) }
        stack.push(ts)
      } else if (ph === "e" || ph === "E") {
        const start = openMeasureStack.get(key)?.pop()
        if (start !== undefined && ts >= start) {
          let arr = measuresByName.get(name)
          if (!arr) { arr = []; measuresByName.set(name, arr) }
          arr.push({ startUs: start, endUs: ts, durUs: ts - start, name, tid })
        }
      }
    }
  }

  // Prefer top-level GC pauses (MinorGC/MajorGC); fall back to merged union of all GC spans if none present.
  const gcIntervals = mergeIntervals(rawGcTop.length > 0 ? rawGcTop : rawGcAny)
  const traceDurationMs = maxTs > minTs ? (maxTs - minTs) / 1000 : 0
  let minorCount = 0, minorUs = 0
  let majorCount = 0, majorUs = 0
  let otherCount = 0, otherUs = 0
  let maxPauseUs = 0

  for (const g of gcIntervals) {
    if (g.durUs > maxPauseUs) maxPauseUs = g.durUs
    if (isMajorGcName(g.name)) { majorCount++; majorUs += g.durUs }
    else if (isMinorGcName(g.name)) { minorCount++; minorUs += g.durUs }
    else { otherCount++; otherUs += g.durUs }
  }
  const totalGcUs = minorUs + majorUs + otherUs

  const measures: TraceTimingSummary[] = []
  for (const [name, list] of measuresByName) {
    const dursMs = list.map(iv => iv.durUs / 1000).sort((a, b) => a - b)
    const spikes: FrameSpike[] = list
      .map((iv, index) => {
        let gcOverlapUs = 0
        let gcCount = 0
        for (const g of gcIntervals) {
          const ovStart = Math.max(iv.startUs, g.startUs)
          const ovEnd = Math.min(iv.endUs, g.endUs)
          if (ovEnd > ovStart) {
            gcOverlapUs += ovEnd - ovStart
            gcCount++
          }
        }
        return { index, durationMs: iv.durUs / 1000, gcMs: gcOverlapUs / 1000, gcEvents: gcCount }
      })
      .sort((a, b) => b.durationMs - a.durationMs)
      .slice(0, 5)
    measures.push({
      name,
      count: list.length,
      medianMs: percentileSorted(dursMs, 0.5),
      p90Ms: percentileSorted(dursMs, 0.9),
      p99Ms: percentileSorted(dursMs, 0.99),
      maxMs: dursMs[dursMs.length - 1] ?? 0,
      spikes,
    })
  }
  measures.sort((a, b) => b.count - a.count || b.medianMs - a.medianMs)

  return {
    eventCount: events.length,
    traceDurationMs,
    gc: {
      minorCount,
      minorMs: minorUs / 1000,
      majorCount,
      majorMs: majorUs / 1000,
      otherCount,
      otherMs: otherUs / 1000,
      totalCount: gcIntervals.length,
      totalMs: totalGcUs / 1000,
      maxPauseMs: maxPauseUs / 1000,
      pctOfTrace: traceDurationMs > 0 ? ((totalGcUs / 1000) / traceDurationMs) * 100 : 0,
    },
    measures,
    embeddedCpuProfile: extractEmbeddedCpuProfile(events),
  }
}

export function isCpuProfilePayload(raw: unknown): raw is ChromeCpuProfile {
  return Boolean(raw && typeof raw === "object" && Array.isArray((raw as { nodes?: unknown }).nodes))
}

// ---------------------------------------------------------------------------
// Terminal report formatters
// ---------------------------------------------------------------------------

export function formatCpuProfileReport(analysis: CpuProfileAnalysis, top = 25): string {
  const lines: string[] = []
  const meta = analysis.meta
  if (meta) {
    lines.push(
      `Scene: ${meta.scene} [${meta.backend}]  frames=${meta.frames}  ` +
      `avg=${meta.avgMsPerFrame !== undefined ? `${meta.avgMsPerFrame.toFixed(3)}ms/f` : "—"}  ` +
      `profiled=${analysis.totalMs.toFixed(1)}ms (${analysis.sampleCount} samples)`
    )
    if (meta.phasesMs && Object.keys(meta.phasesMs).length > 0) {
      lines.push("\nFrame phases (ms/frame):")
      for (const [k, v] of Object.entries(meta.phasesMs)) {
        lines.push(`  ${k.padEnd(22)} ${v.toFixed(3).padStart(7)} ms`)
      }
    }
  } else {
    lines.push(
      `Profiled: ${analysis.totalMs.toFixed(1)}ms (${analysis.sampleCount} samples` +
      `${analysis.frames ? `, ${analysis.frames} frames, ${(analysis.totalMs / analysis.frames).toFixed(3)}ms/f` : ""})`
    )
  }

  lines.push("\nLayers (self time):")
  for (const l of analysis.layers) {
    if (l.selfUs <= 0) continue
    const perFrame = l.selfMsPerFrame !== undefined ? `  ${l.selfMsPerFrame.toFixed(3).padStart(7)}ms/f` : ""
    lines.push(`  ${l.layer.padEnd(18)} ${l.selfPct.toFixed(1).padStart(5)}%  ${l.selfMs.toFixed(1).padStart(7)}ms${perFrame}`)
  }

  const hasPerFrame = Boolean(analysis.frames && analysis.frames > 0)
  lines.push(`\nTop ${Math.min(top, analysis.functions.length)} functions (by self time):`)
  lines.push(
    `  ${"self%".padStart(6)} ${"tot%".padStart(6)} ` +
    `${(hasPerFrame ? "self/f" : "self").padStart(9)} ${(hasPerFrame ? "tot/f" : "total").padStart(9)}  ${"layer".padEnd(16)} function`
  )
  for (const row of analysis.functions.slice(0, top)) {
    const sVal = hasPerFrame ? `${row.selfMsPerFrame!.toFixed(4)}ms` : `${row.selfMs.toFixed(1)}ms`
    const tVal = hasPerFrame ? `${row.totalMsPerFrame!.toFixed(4)}ms` : `${row.totalMs.toFixed(1)}ms`
    lines.push(
      `  ${row.selfPct.toFixed(1).padStart(5)}% ${row.totalPct.toFixed(1).padStart(5)}% ` +
      `${sVal.padStart(9)} ${tVal.padStart(9)}  ${row.layer.padEnd(16)} ${row.name}  (${row.location})`
    )
    if (row.callers.length > 0 && row.selfPct >= 2.0) {
      const callerStr = row.callers.map(c => `${c.caller.split("@")[0]} ${c.pctOfCallee.toFixed(0)}%`).join(", ")
      lines.push(`    <- callers: ${callerStr}`)
    }
  }
  return lines.join("\n")
}

export function formatProfileDiffReport(diff: ProfileDiffReport): string {
  const lines: string[] = []
  const u = diff.unit
  const sign = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(4)}`
  const pctTotal = diff.baseTotalMs > 0 ? ((diff.deltaTotalMs / diff.baseTotalMs) * 100).toFixed(1) : "0.0"
  lines.push(`Total (${u}): ${diff.baseTotalMs.toFixed(4)} -> ${diff.headTotalMs.toFixed(4)}  (${sign(diff.deltaTotalMs)}, ${Number(pctTotal) >= 0 ? "+" : ""}${pctTotal}%)`)

  lines.push(`\nLayer deltas (${u}):`)
  for (const l of diff.layers) {
    if (l.baseMs === 0 && l.headMs === 0) continue
    lines.push(`  ${l.layer.padEnd(18)} ${l.baseMs.toFixed(4).padStart(9)} -> ${l.headMs.toFixed(4).padStart(9)}  (${sign(l.deltaMs)})`)
  }

  if (diff.improvements.length > 0) {
    lines.push(`\nTop improvements (${u}):`)
    for (const r of diff.improvements) {
      lines.push(`  ${sign(r.deltaMs).padStart(9)}  ${r.baseMs.toFixed(4)} -> ${r.headMs.toFixed(4)}  [${r.layer}] ${r.name}`)
    }
  }
  if (diff.regressions.length > 0) {
    lines.push(`\nTop regressions (${u}):`)
    for (const r of diff.regressions) {
      lines.push(`  ${sign(r.deltaMs).padStart(9)}  ${r.baseMs.toFixed(4)} -> ${r.headMs.toFixed(4)}  [${r.layer}] ${r.name}`)
    }
  }
  return lines.join("\n")
}

export function formatTraceReport(trace: ChromeTraceAnalysis): string {
  const lines: string[] = []
  const { gc } = trace
  lines.push(`Trace: ${trace.eventCount} events, span=${trace.traceDurationMs.toFixed(1)}ms`)
  lines.push(
    `GC: total=${gc.totalCount} (${gc.totalMs.toFixed(2)}ms, ${gc.pctOfTrace.toFixed(1)}%, max pause=${gc.maxPauseMs.toFixed(2)}ms)  ` +
    `minor=${gc.minorCount} (${gc.minorMs.toFixed(2)}ms)  major=${gc.majorCount} (${gc.majorMs.toFixed(2)}ms)`
  )
  if (trace.measures.length > 0) {
    lines.push("\nUser timing measures:")
    for (const m of trace.measures) {
      lines.push(
        `  ${m.name.padEnd(22)} n=${String(m.count).padStart(4)}  ` +
        `p50=${m.medianMs.toFixed(3)}ms  p90=${m.p90Ms.toFixed(3)}ms  p99=${m.p99Ms.toFixed(3)}ms  max=${m.maxMs.toFixed(3)}ms`
      )
      const gcSpikes = m.spikes.filter(s => s.gcEvents > 0)
      if (gcSpikes.length > 0) {
        const sStr = gcSpikes.slice(0, 3).map(s => `#${s.index} ${s.durationMs.toFixed(2)}ms (gc ${s.gcMs.toFixed(2)}ms)`).join(", ")
        lines.push(`    spikes w/ GC: ${sStr}`)
      }
    }
  }
  return lines.join("\n")
}
