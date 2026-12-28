import type { HostKind } from "./views"
import { SOA_CHUNK_BYTE_LENGTH } from "./soa-store"
import {
  COMP_STATE_OUT_WORDS, createChunkViews, decodeHeapSnapshot, DirectDrawTableSet, DRAW_SUMMARY_WORDS,
  HEAP_SNAPSHOT_WORDS, hostKindCode, LOCATE_OUT_WORDS, OVERLAY_OUT_WORDS, OVERLAY_PARAMS_WORDS,
  SCENE_EVENT_STRIDE_WORDS, SPATIAL_OUT_WORDS, SUBTREE_OUT_WORDS,
  SUBTREE_PARAMS_WORDS, TICK_SUMMARY_WORDS, WORLD_BOUNDS_OUT_WORDS, type CommandCommitResult,
  type SceneChunkViews, type SceneDirectDrawResult, type SceneHeapSnapshot, type SceneTickResult,
  type SharedSceneBackend,
} from "./shared-scene-bridge"
import { packagedSceneWasmUrl } from "../scene-wasm-url"

export interface WasmMemory {
  readonly buffer: ArrayBuffer
}

export interface WasmModule {
  readonly [Symbol.toStringTag]?: string
}

export interface WasmInstance {
  readonly exports: Record<string, unknown>
}

interface WasmRuntime {
  readonly Module: new (bytes: BufferSource) => WasmModule
  readonly Instance: new (module: WasmModule, imports?: Record<string, unknown>) => WasmInstance
  compile(bytes: BufferSource): Promise<WasmModule>
  compileStreaming?(source: unknown): Promise<WasmModule>
  instantiate(bytes: BufferSource, imports?: Record<string, unknown>): Promise<{ readonly instance: WasmInstance } | WasmInstance>
  instantiate(module: WasmModule, imports?: Record<string, unknown>): Promise<WasmInstance>
}

interface UrlLike {
  readonly href: string
}

interface FetchResponseLike {
  readonly ok: boolean
  readonly status: number
  clone(): FetchResponseLike
  arrayBuffer(): Promise<ArrayBuffer>
}

type BufferSource = ArrayBuffer | ArrayBufferView

function wasmRuntime(): WasmRuntime {
  const rt = (globalThis as unknown as { WebAssembly?: WasmRuntime }).WebAssembly
  if (!rt) throw new Error("WebAssembly is unavailable in this runtime.")
  return rt
}

export interface WasmSceneExports {
  readonly memory: WasmMemory
  sunglint_scene_chunk_byte_length(): number
  sunglint_scene_create(): number
  sunglint_scene_destroy(sceneId: number): void
  sunglint_scene_chunk_count(sceneId: number): number
  sunglint_scene_node_count(sceneId: number): number
  sunglint_scene_chunk_ptr(sceneId: number, chunkId: number): number
  sunglint_scene_alloc_node(sceneId: number, kind: number): number
  sunglint_scene_free_node(sceneId: number, handle: number): number
  sunglint_scene_free_subtree?(sceneId: number, handle: number): number
  sunglint_scene_register_template?(sceneId: number, wordLen: number): number
  sunglint_scene_instantiate_template?(sceneId: number, templateId: number, outCap: number): number
  sunglint_scene_is_alive(sceneId: number, handle: number): number
  sunglint_scene_append_child(sceneId: number, parent: number, child: number): number
  sunglint_scene_insert_before(sceneId: number, parent: number, child: number, before: number): number
  sunglint_scene_remove_child(sceneId: number, parent: number, child: number): number
  sunglint_scene_mark_dirty(sceneId: number, handle: number, mask: number): void
  sunglint_scene_tick_frame(sceneId: number, root: number, viewportWidth: number, viewportHeight: number, forceLayout: number): number
  sunglint_scene_last_summary_ptr(sceneId: number): number
  sunglint_scene_events_ptr(sceneId: number): number
  sunglint_scene_events_len(sceneId: number): number
  sunglint_scene_emit_draw_tables?(sceneId: number, root: number): number
  sunglint_scene_draw_summary_ptr?(sceneId: number): number
  sunglint_scene_draw_table_ptr?(sceneId: number, tableId: number): number
  sunglint_scene_draw_table_byte_len?(sceneId: number, tableId: number): number
  sunglint_scene_set_island_metrics?(sceneId: number, handle: number, idealWidth: number, measuredWidth: number, measuredHeight: number, fitMinWidth: number, fitHeight: number): number
  sunglint_scene_invalidate_island_metrics?(sceneId: number, handle: number): number
  sunglint_scene_cmd_buf_ptr?(sceneId: number, minWords: number): number
  sunglint_scene_commit_commands?(sceneId: number, cmdWordLen: number): number
  sunglint_scene_commit_and_tick?(sceneId: number, cmdWordLen: number, root: number, viewportWidth: number, viewportHeight: number, forceLayout: number): number
  sunglint_scene_alloc_kinds_ptr?(sceneId: number, minLen: number): number
  sunglint_scene_alloc_out_ptr?(sceneId: number, minLen: number): number
  sunglint_scene_alloc_nodes_batch?(sceneId: number, count: number): number
  sunglint_scene_overlay_params_ptr?(sceneId: number): number
  sunglint_scene_overlay_out_ptr?(sceneId: number): number
  sunglint_scene_layout_overlay?(sceneId: number, cmdWordLen: number, root: number): number
  sunglint_scene_subtree_params_ptr?(sceneId: number): number
  sunglint_scene_subtree_out_ptr?(sceneId: number): number
  sunglint_scene_layout_subtree?(sceneId: number, cmdWordLen: number, root: number): number
  sunglint_scene_hit_out_ptr?(sceneId: number, minLen: number): number
  sunglint_scene_hit_test?(sceneId: number, x: number, y: number, filterMask: number, maxOut: number): number
  sunglint_scene_locate_out_ptr?(sceneId: number): number
  sunglint_scene_locate_point?(sceneId: number, handle: number, x: number, y: number): number
  sunglint_scene_world_bounds_out_ptr?(sceneId: number): number
  sunglint_scene_node_world_bounds?(sceneId: number, handle: number): number
  sunglint_scene_overlay_painted_bounds?(sceneId: number): number
  sunglint_scene_comp_state_out_ptr?(sceneId: number): number
  sunglint_scene_composition_state?(sceneId: number, compId: number): number
  sunglint_scene_spatial_out_ptr?(sceneId: number): number
  sunglint_scene_node_spatial?(sceneId: number, handle: number): number
  sunglint_scene_compute_node_spatial?(sceneId: number, handle: number, originX: number, originY: number): number
  sunglint_scene_relative_matrix?(sceneId: number, node: number, refNode: number): number
  sunglint_scene_drag_out_ptr?(sceneId: number, minFloats: number): number
  sunglint_scene_drag_regions?(sceneId: number, maxRegions: number): number
  sunglint_scene_damage_out_ptr?(sceneId: number): number
  sunglint_scene_damage_rects?(sceneId: number, maxRects: number): number
  sunglint_scene_heap_snapshot_ptr?(sceneId: number): number
  sunglint_scene_inspect_heap?(sceneId: number): number
}

export type SceneWasmSource = string | UrlLike | WasmModule | ArrayBuffer | ArrayBufferView

const compiledModuleCache = new Map<string, Promise<WasmModule>>()

async function fetchAndCompileWasm(url: string): Promise<WasmModule> {
  const fetchFn = (globalThis as unknown as { fetch?: (input: string) => Promise<FetchResponseLike> }).fetch
  if (typeof fetchFn !== "function") {
    throw new Error("Global fetch() is unavailable in this runtime.")
  }
  const response = await fetchFn(url)
  if (!response.ok) {
    throw new Error(`Failed to fetch sunglint-scene-core.wasm from ${url} (HTTP ${response.status}).`)
  }
  const wasm = wasmRuntime()
  if (typeof wasm.compileStreaming === "function") {
    try {
      return await wasm.compileStreaming(response.clone())
    } catch {
      // Fall back to ArrayBuffer compilation when the server omits `application/wasm` MIME type.
    }
  }
  const bytes = await response.arrayBuffer()
  return wasm.compile(bytes)
}

/**
 * Single-threaded WebAssembly shared-memory scene backend over Rust `sunglint-scene-core`.
 *
 * - Uses standard `wasm.memory.buffer` TypedArray views (NO `SharedArrayBuffer`, NO COOP/COEP).
 * - Guards every view access against `wasm.memory.grow()` buffer detachment via `syncBuffer()`.
 * - Strictly zero reentrant JS callbacks during `tickFrame()`, `layoutOverlay()`, or `layoutSubtree()`.
 */
export class WasmSceneCore implements SharedSceneBackend {
  private readonly instance: WasmInstance
  private readonly exports: WasmSceneExports
  private readonly id: number
  private cachedBuffer: ArrayBuffer
  private readonly cachedChunks: (SceneChunkViews | undefined)[] = []
  private readonly drawTables = new DirectDrawTableSet()
  private readonly resolveLiveBuffer = (): ArrayBuffer => this.syncBuffer()
  private cachedSpatialOut: Float64Array | undefined
  private viewGen = 1
  private isDisposed = false

  constructor(instance: WasmInstance) {
    const exports = instance.exports as unknown as WasmSceneExports
    if (!exports.memory || typeof exports.sunglint_scene_create !== "function") {
      throw new Error("Invalid sunglint-scene-core WASM module exports.")
    }
    const abiBytes = exports.sunglint_scene_chunk_byte_length()
    if (abiBytes !== SOA_CHUNK_BYTE_LENGTH) {
      throw new Error(`WASM SoA chunk ABI mismatch: expected ${SOA_CHUNK_BYTE_LENGTH}B, got ${abiBytes}B.`)
    }
    this.instance = instance
    this.exports = exports
    this.cachedBuffer = exports.memory.buffer
    this.id = exports.sunglint_scene_create()
  }

  static async instantiate(bytes: ArrayBuffer | ArrayBufferView): Promise<WasmSceneCore> {
    const instantiated = await wasmRuntime().instantiate(bytes, {})
    const instance = (instantiated && typeof instantiated === "object" && "instance" in instantiated
      ? instantiated.instance
      : instantiated) as WasmInstance
    return new WasmSceneCore(instance)
  }

  static async instantiateFromModule(module: WasmModule): Promise<WasmSceneCore> {
    const instance = await wasmRuntime().instantiate(module, {})
    return new WasmSceneCore(instance)
  }

  /**
   * Synchronously instantiate from a pre-compiled `WebAssembly.Module` (or raw bytes).
   * Ideal for headless tests & Node/Bun environments where compilation happens once per process (~0.1 ms/instance).
   */
  static instantiateSync(source: WasmModule | ArrayBuffer | ArrayBufferView): WasmSceneCore {
    const wasm = wasmRuntime()
    const mod = source instanceof ArrayBuffer || ArrayBuffer.isView(source)
      ? new wasm.Module(source)
      : source
    const instance = new wasm.Instance(mod, {})
    return new WasmSceneCore(instance)
  }

  /** Fetch & compile `sunglint-scene-core.wasm` once per URL (cached across scenes on the page). */
  static compileFromUrl(url: string | UrlLike): Promise<WasmModule> {
    const key = typeof url === "string" ? url : url.href
    let pending = compiledModuleCache.get(key)
    if (!pending) {
      pending = fetchAndCompileWasm(key).catch(err => {
        compiledModuleCache.delete(key)
        throw err
      })
      compiledModuleCache.set(key, pending)
    }
    return pending
  }

  static async instantiateFromUrl(url: string | UrlLike): Promise<WasmSceneCore> {
    const mod = await WasmSceneCore.compileFromUrl(url)
    return WasmSceneCore.instantiateFromModule(mod)
  }

  static async fromSource(source: SceneWasmSource): Promise<WasmSceneCore> {
    if (typeof source === "string") {
      return WasmSceneCore.instantiateFromUrl(source)
    }
    if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
      return WasmSceneCore.instantiate(source)
    }
    if (typeof source === "object" && source !== null && "href" in source && typeof (source as UrlLike).href === "string") {
      return WasmSceneCore.instantiateFromUrl(source as UrlLike)
    }
    return WasmSceneCore.instantiateFromModule(source as WasmModule)
  }

  private _tickRevision = 0

  get disposed(): boolean { return this.isDisposed }
  get tickRevision(): number { return this._tickRevision }
  get viewGeneration(): number { this.syncBuffer(); return this.viewGen }
  get nodeCount(): number { return this.isDisposed ? 0 : this.exports.sunglint_scene_node_count(this.id) }
  get chunkCount(): number { return this.isDisposed ? 0 : this.exports.sunglint_scene_chunk_count(this.id) }

  /** Detect `wasm.memory.grow()` detachment and invalidate all cached chunk TypedArray views atomically. */
  private syncBuffer(): ArrayBuffer {
    const current = this.exports.memory.buffer
    if (current !== this.cachedBuffer) {
      this.cachedBuffer = current
      this.cachedChunks.length = 0
      this.cachedSpatialOut = undefined
      this.viewGen++
    }
    return current
  }

  private spatialView(): Float64Array {
    const buf = this.syncBuffer()
    let view = this.cachedSpatialOut
    if (!view) {
      const ptrFn = this.requireExport(this.exports.sunglint_scene_spatial_out_ptr, "sunglint_scene_node_spatial")
      view = new Float64Array(buf, ptrFn(this.id) >>> 0, SPATIAL_OUT_WORDS)
      this.cachedSpatialOut = view
    }
    return view
  }

  private assertLive(): void { if (this.isDisposed) throw new Error("WasmSceneCore is disposed.") }

  private requireExport<T>(fn: T | undefined, name: string): T {
    if (!fn) throw new Error(`WASM module does not export ${name}. Rebuild sunglint-scene-core.wasm.`)
    return fn
  }

  private writeCmdWords(cmdWords: Uint32Array, wordLen: number, ptrFn: (id: number, n: number) => number): number {
    const len = Math.min(wordLen >>> 0, cmdWords.length)
    if (len > 0) {
      const ptr = ptrFn(this.id, len) >>> 0
      new Uint32Array(this.syncBuffer(), ptr, len).set(cmdWords.subarray(0, len))
    }
    return len
  }

  private readTickSummary(buf: ArrayBuffer, includeCmdStats: boolean, copyEvents: boolean): SceneTickResult {
    const sum = new Uint32Array(buf, this.exports.sunglint_scene_last_summary_ptr(this.id) >>> 0, TICK_SUMMARY_WORDS)
    const evPtr = this.exports.sunglint_scene_events_ptr(this.id) >>> 0
    const evLen = copyEvents ? (this.exports.sunglint_scene_events_len(this.id) >>> 0) : sum[3]
    const events = evLen > 0
      ? (copyEvents ? new Uint32Array(buf, evPtr, evLen).slice() : new Uint32Array(buf, evPtr, evLen))
      : new Uint32Array(0)
    return includeCmdStats
      ? { laidOutNodes: sum[0], changedBounds: sum[1], needTextMeasures: sum[2], events, commandsExecuted: sum[5], commandsSkipped: sum[6] }
      : { laidOutNodes: sum[0], changedBounds: sum[1], needTextMeasures: sum[2], events }
  }

  private runParamLayout(
    name: string,
    paramsPtrFn: ((id: number) => number) | undefined,
    outPtrFn: ((id: number) => number) | undefined,
    layoutFn: ((id: number, cmdWordLen: number, root: number) => number) | undefined,
    paramsWords: number,
    outWords: number,
    cmdWords: Uint32Array,
    wordLen: number,
    root: number,
    params: Float32Array,
    out: Float32Array,
  ): SceneTickResult {
    this.assertLive()
    const ptrFn = this.requireExport(this.exports.sunglint_scene_cmd_buf_ptr, name)
    const pFn = this.requireExport(paramsPtrFn, name)
    const oFn = this.requireExport(outPtrFn, name)
    const lFn = this.requireExport(layoutFn, name)
    const len = this.writeCmdWords(cmdWords, wordLen, ptrFn)
    const paramsPtr = pFn(this.id) >>> 0
    new Float32Array(this.syncBuffer(), paramsPtr, paramsWords).set(params.subarray(0, paramsWords))
    lFn(this.id, len, root >>> 0)
    this._tickRevision++
    const buf = this.syncBuffer()
    out.set(new Float32Array(buf, oFn(this.id) >>> 0, outWords))
    return this.readTickSummary(buf, true, false)
  }

  private queryFixedF32(
    name: string,
    ptrFn: ((id: number) => number) | undefined,
    out: Float32Array,
    outWords: number,
    outName: string,
    run: () => boolean,
    alwaysCopy = false,
  ): boolean {
    this.assertLive()
    const pFn = this.requireExport(ptrFn, name)
    if (out.length < outWords) throw new Error(`${outName} must have length >= ${outWords}.`)
    const ok = run()
    if (ok || alwaysCopy) out.set(new Float32Array(this.syncBuffer(), pFn(this.id) >>> 0, outWords), 0)
    return ok
  }

  allocNode(kind: HostKind): number {
    this.assertLive()
    const h = this.exports.sunglint_scene_alloc_node(this.id, hostKindCode(kind)) >>> 0
    this.syncBuffer()
    return h
  }
  freeNode(handle: number): boolean { return !this.isDisposed && this.exports.sunglint_scene_free_node(this.id, handle >>> 0) !== 0 }
  isAlive(handle: number): boolean { return !this.isDisposed && this.exports.sunglint_scene_is_alive(this.id, handle >>> 0) !== 0 }
  appendChild(parent: number, child: number): boolean { this.assertLive(); return this.exports.sunglint_scene_append_child(this.id, parent >>> 0, child >>> 0) !== 0 }
  insertBefore(parent: number, child: number, before: number): boolean { this.assertLive(); return this.exports.sunglint_scene_insert_before(this.id, parent >>> 0, child >>> 0, before >>> 0) !== 0 }
  removeChild(parent: number, child: number): boolean { this.assertLive(); return this.exports.sunglint_scene_remove_child(this.id, parent >>> 0, child >>> 0) !== 0 }
  markDirty(handle: number, mask: number): void { this.assertLive(); this.exports.sunglint_scene_mark_dirty(this.id, handle >>> 0, mask >>> 0) }

  setIslandMetrics(handle: number, idealWidth: number, measuredWidth: number, measuredHeight: number, fitMinWidth: number, fitHeight: number): boolean {
    this.assertLive()
    const fn = this.exports.sunglint_scene_set_island_metrics
    return Boolean(fn && fn(this.id, handle >>> 0, idealWidth, measuredWidth, measuredHeight, fitMinWidth, fitHeight) !== 0)
  }

  invalidateIslandMetrics(handle: number): boolean {
    this.assertLive()
    const fn = this.exports.sunglint_scene_invalidate_island_metrics
    return Boolean(fn && fn(this.id, handle >>> 0) !== 0)
  }

  chunkViews(chunkId: number): SceneChunkViews {
    if (this.isDisposed) throw new Error("WasmSceneCore is disposed.")
    const cached = this.cachedChunks[chunkId]
    if (cached !== undefined && cached.buffer.byteLength !== 0) return cached
    const buf = this.syncBuffer()
    let views = this.cachedChunks[chunkId]
    if (!views || views.buffer !== buf) {
      const ptr = this.exports.sunglint_scene_chunk_ptr(this.id, chunkId >>> 0) >>> 0
      if (ptr === 0) throw new Error(`WASM chunk ${chunkId} does not exist.`)
      views = createChunkViews(buf, ptr)
      this.cachedChunks[chunkId] = views
    }
    return views
  }

  tickFrame(root: number, viewportWidth: number, viewportHeight: number, forceLayout = false): SceneTickResult {
    this.assertLive()
    this.exports.sunglint_scene_tick_frame(this.id, root >>> 0, viewportWidth, viewportHeight, forceLayout ? 1 : 0)
    this._tickRevision++
    return this.readTickSummary(this.syncBuffer(), false, true)
  }

  allocNodesBatch(kinds: Uint8Array, count: number, outHandles: Uint32Array): number {
    this.assertLive()
    const n = Math.min(count, kinds.length, outHandles.length)
    if (n <= 0) return 0
    const { sunglint_scene_alloc_kinds_ptr: kindsPtrFn, sunglint_scene_alloc_out_ptr: outPtrFn, sunglint_scene_alloc_nodes_batch: batchFn } = this.exports
    if (!kindsPtrFn || !outPtrFn || !batchFn) {
      for (let i = 0; i < n; i++) outHandles[i] = this.exports.sunglint_scene_alloc_node(this.id, kinds[i]) >>> 0
      this.syncBuffer()
      return n
    }
    const kPtr = kindsPtrFn(this.id, n) >>> 0
    outPtrFn(this.id, n)
    new Uint8Array(this.syncBuffer(), kPtr, n).set(kinds.subarray(0, n))
    const allocated = batchFn(this.id, n) >>> 0
    const buf2 = this.syncBuffer()
    outHandles.set(new Uint32Array(buf2, outPtrFn(this.id, n) >>> 0, allocated))
    return allocated
  }

  registerTemplate(payload: Uint32Array, wordLen: number): number {
    this.assertLive()
    const ptrFn = this.exports.sunglint_scene_cmd_buf_ptr, regFn = this.exports.sunglint_scene_register_template
    if (!ptrFn || !regFn) return 0
    const len = this.writeCmdWords(payload, wordLen, ptrFn)
    return len === 0 ? 0 : (regFn(this.id, len) >>> 0)
  }

  instantiateTemplate(templateId: number, outExposed: Uint32Array): number {
    this.assertLive()
    const instFn = this.exports.sunglint_scene_instantiate_template, outPtrFn = this.exports.sunglint_scene_alloc_out_ptr
    if (!instFn || !outPtrFn || outExposed.length === 0) return 0
    const written = instFn(this.id, templateId >>> 0, outExposed.length >>> 0) >>> 0
    if (written === 0) return 0
    outExposed.set(new Uint32Array(this.syncBuffer(), outPtrFn(this.id, written) >>> 0, written))
    return written
  }

  freeSubtree(handle: number): number {
    this.assertLive()
    const fn = this.exports.sunglint_scene_free_subtree
    return fn ? (fn(this.id, handle >>> 0) >>> 0) : (this.freeNode(handle) ? 1 : 0)
  }

  commitCommands(cmdWords: Uint32Array, wordLen: number): CommandCommitResult {
    this.assertLive()
    const ptrFn = this.requireExport(this.exports.sunglint_scene_cmd_buf_ptr, "sunglint_scene_commit_commands")
    const commitFn = this.requireExport(this.exports.sunglint_scene_commit_commands, "sunglint_scene_commit_commands")
    const len = this.writeCmdWords(cmdWords, wordLen, ptrFn)
    if (len === 0) return { executed: 0, skipped: 0 }
    commitFn(this.id, len)
    const sum = new Uint32Array(this.syncBuffer(), this.exports.sunglint_scene_last_summary_ptr(this.id) >>> 0, TICK_SUMMARY_WORDS)
    return { executed: sum[5], skipped: sum[6] }
  }

  commitAndTick(
    cmdWords: Uint32Array, wordLen: number, root: number, viewportWidth: number, viewportHeight: number, forceLayout = false,
  ): SceneTickResult {
    this.assertLive()
    const ptrFn = this.requireExport(this.exports.sunglint_scene_cmd_buf_ptr, "sunglint_scene_commit_and_tick")
    const commitTickFn = this.requireExport(this.exports.sunglint_scene_commit_and_tick, "sunglint_scene_commit_and_tick")
    const len = this.writeCmdWords(cmdWords, wordLen, ptrFn)
    commitTickFn(this.id, len, root >>> 0, viewportWidth, viewportHeight, forceLayout ? 1 : 0)
    this._tickRevision++
    return this.readTickSummary(this.syncBuffer(), true, false)
  }

  layoutOverlay(cmdWords: Uint32Array, wordLen: number, root: number, params: Float32Array, outOverlay: Float32Array): SceneTickResult {
    return this.runParamLayout(
      "sunglint_scene_layout_overlay", this.exports.sunglint_scene_overlay_params_ptr, this.exports.sunglint_scene_overlay_out_ptr,
      this.exports.sunglint_scene_layout_overlay, OVERLAY_PARAMS_WORDS, OVERLAY_OUT_WORDS, cmdWords, wordLen, root, params, outOverlay,
    )
  }

  layoutSubtree(cmdWords: Uint32Array, wordLen: number, root: number, params: Float32Array, outSubtree: Float32Array): SceneTickResult {
    return this.runParamLayout(
      "sunglint_scene_layout_subtree", this.exports.sunglint_scene_subtree_params_ptr, this.exports.sunglint_scene_subtree_out_ptr,
      this.exports.sunglint_scene_layout_subtree, SUBTREE_PARAMS_WORDS, SUBTREE_OUT_WORDS, cmdWords, wordLen, root, params, outSubtree,
    )
  }

  emitDrawTables(root: number): SceneDirectDrawResult {
    this.assertLive()
    const emit = this.requireExport(this.exports.sunglint_scene_emit_draw_tables, "sunglint_scene_emit_draw_tables")
    const sumPtrFn = this.requireExport(this.exports.sunglint_scene_draw_summary_ptr, "sunglint_scene_emit_draw_tables")
    const tblPtrFn = this.requireExport(this.exports.sunglint_scene_draw_table_ptr, "sunglint_scene_emit_draw_tables")
    const tblLenFn = this.requireExport(this.exports.sunglint_scene_draw_table_byte_len, "sunglint_scene_emit_draw_tables")
    emit(this.id, root >>> 0)
    const memBuf = this.syncBuffer()
    const summary = this.drawTables.summaryU32
    summary.set(new Uint32Array(memBuf, sumPtrFn(this.id) >>> 0, DRAW_SUMMARY_WORDS))
    return this.drawTables.applySummary(summary, (tableId, table, gen, activeCount, dirtyStart, dirtyEnd) => {
      table.setSlice(memBuf, tblPtrFn(this.id, tableId) >>> 0, tblLenFn(this.id, tableId) >>> 0, gen, this.resolveLiveBuffer)
      table.setRange(activeCount, dirtyStart, dirtyEnd)
    })
  }

  markDirectDrawFullUpload(): void { this.drawTables.markFullUpload() }

  hitTest(x: number, y: number, filterMask: number, outHandles: Uint32Array): number {
    this.assertLive()
    const ptrFn = this.requireExport(this.exports.sunglint_scene_hit_out_ptr, "sunglint_scene_hit_test")
    const hitFn = this.requireExport(this.exports.sunglint_scene_hit_test, "sunglint_scene_hit_test")
    if (outHandles.length === 0) return 0
    const count = hitFn(this.id, x, y, filterMask >>> 0, outHandles.length) >>> 0
    if (count > 0) outHandles.set(new Uint32Array(this.syncBuffer(), ptrFn(this.id, count) >>> 0, count), 0)
    return count
  }

  locateNodePoint(handle: number, x: number, y: number, outLocal: Float32Array): boolean {
    const fn = this.requireExport(this.exports.sunglint_scene_locate_point, "sunglint_scene_locate_point")
    return this.queryFixedF32("sunglint_scene_locate_point", this.exports.sunglint_scene_locate_out_ptr, outLocal, LOCATE_OUT_WORDS, "outLocal",
      () => fn(this.id, handle >>> 0, x, y) !== 0)
  }

  queryNodeWorldBounds(handle: number, outBox: Float32Array): boolean {
    const fn = this.requireExport(this.exports.sunglint_scene_node_world_bounds, "sunglint_scene_node_world_bounds")
    return this.queryFixedF32("sunglint_scene_node_world_bounds", this.exports.sunglint_scene_world_bounds_out_ptr, outBox, WORLD_BOUNDS_OUT_WORDS, "outBox",
      () => fn(this.id, handle >>> 0) !== 0)
  }

  queryOverlayPaintedBounds(outBox: Float32Array): boolean {
    const fn = this.requireExport(this.exports.sunglint_scene_overlay_painted_bounds, "sunglint_scene_overlay_painted_bounds")
    return this.queryFixedF32("sunglint_scene_overlay_painted_bounds", this.exports.sunglint_scene_world_bounds_out_ptr, outBox, WORLD_BOUNDS_OUT_WORDS, "outBox",
      () => fn(this.id) !== 0)
  }

  queryCompositionState(compId: number, outState: Float32Array): boolean {
    const fn = this.requireExport(this.exports.sunglint_scene_composition_state, "sunglint_scene_composition_state")
    return this.queryFixedF32("sunglint_scene_composition_state", this.exports.sunglint_scene_comp_state_out_ptr, outState, COMP_STATE_OUT_WORDS, "outState",
      () => fn(this.id, compId >>> 0) !== 0, true)
  }

  queryNodeSpatial(handle: number, outSpatial: Float64Array): boolean {
    this.assertLive()
    const fn = this.requireExport(this.exports.sunglint_scene_node_spatial, "sunglint_scene_node_spatial")
    if (outSpatial.length < SPATIAL_OUT_WORDS) throw new Error(`outSpatial must have length >= ${SPATIAL_OUT_WORDS}.`)
    if (fn(this.id, handle >>> 0) === 0) return false
    const v = this.spatialView()
    for (let i = 0; i < SPATIAL_OUT_WORDS; i++) outSpatial[i] = v[i]
    return true
  }

  computeNodeSpatial(handle: number, originX: number, originY: number, outSpatial: Float64Array): boolean {
    this.assertLive()
    const fn = this.requireExport(this.exports.sunglint_scene_compute_node_spatial, "sunglint_scene_compute_node_spatial")
    if (outSpatial.length < SPATIAL_OUT_WORDS) throw new Error(`outSpatial must have length >= ${SPATIAL_OUT_WORDS}.`)
    if (fn(this.id, handle >>> 0, originX, originY) === 0) return false
    const v = this.spatialView()
    for (let i = 0; i < SPATIAL_OUT_WORDS; i++) outSpatial[i] = v[i]
    return true
  }

  queryRelativeMatrix(nodeHandle: number, refHandle: number, outMatrix: Float64Array): boolean {
    this.assertLive()
    const fn = this.requireExport(this.exports.sunglint_scene_relative_matrix, "sunglint_scene_relative_matrix")
    if (outMatrix.length < 6) throw new Error("outMatrix must have length >= 6.")
    if (fn(this.id, nodeHandle >>> 0, refHandle >>> 0) === 0) return false
    const v = this.spatialView()
    for (let i = 0; i < 6; i++) outMatrix[i] = v[i]
    return true
  }

  queryDragRegions(outRects: Float32Array): number {
    this.assertLive()
    const ptrFn = this.requireExport(this.exports.sunglint_scene_drag_out_ptr, "sunglint_scene_drag_regions")
    const dragFn = this.requireExport(this.exports.sunglint_scene_drag_regions, "sunglint_scene_drag_regions")
    const maxRegions = Math.floor(outRects.length / 4)
    if (maxRegions <= 0) return 0
    const count = dragFn(this.id, maxRegions >>> 0) >>> 0
    if (count > 0) outRects.set(new Float32Array(this.syncBuffer(), ptrFn(this.id, (count * 4) >>> 0) >>> 0, count * 4), 0)
    return count
  }

  queryDamageRects(maxRects: number, outRects: Float32Array): number {
    this.assertLive()
    const ptrFn = this.requireExport(this.exports.sunglint_scene_damage_out_ptr, "sunglint_scene_damage_rects")
    const dmgFn = this.requireExport(this.exports.sunglint_scene_damage_rects, "sunglint_scene_damage_rects")
    const ovFlag = (maxRects >>> 0) & 0x8000_0000
    const cap = Math.min(32, Math.floor(outRects.length / 4), Math.max(1, (maxRects >>> 0) & 0x7fff_ffff))
    if (cap <= 0) return 0
    const count = dmgFn(this.id, (cap | ovFlag) >>> 0) >>> 0
    if (count > 0) outRects.set(new Float32Array(this.syncBuffer(), ptrFn(this.id) >>> 0, count * 4), 0)
    return count
  }

  inspectHeapSnapshot(): SceneHeapSnapshot {
    this.assertLive()
    const ptrFn = this.requireExport(this.exports.sunglint_scene_heap_snapshot_ptr, "sunglint_scene_inspect_heap")
    const inspectFn = this.requireExport(this.exports.sunglint_scene_inspect_heap, "sunglint_scene_inspect_heap")
    inspectFn(this.id)
    return decodeHeapSnapshot(new Uint32Array(this.syncBuffer(), ptrFn(this.id) >>> 0, HEAP_SNAPSHOT_WORDS))
  }

  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    this.cachedChunks.length = 0
    this.exports.sunglint_scene_destroy(this.id)
  }
}

let cachedDefaultWasmModule: WasmModule | undefined
let cachedDefaultWasmInstance: WasmInstance | undefined

/** Default URL to the single canonical `sunglint-scene-core.wasm` asset shipped by `@sunglint/ui`. */
export function defaultSceneWasmUrl(): UrlLike | undefined {
  return packagedSceneWasmUrl()
}

/** Register a pre-compiled `sunglint-scene-core.wasm` module as the synchronous default backend source. */
export function setDefaultWasmSceneModule(mod: WasmModule): void {
  cachedDefaultWasmModule = mod
  cachedDefaultWasmInstance = undefined
}

/**
 * Synchronously load and compile `sunglint-scene-core.wasm` once per process on Node/Bun runtimes
 * without any static Node imports (100% browser-bundler safe).
 */
export function loadDefaultWasmSceneModule(): WasmModule {
  if (cachedDefaultWasmModule) return cachedDefaultWasmModule
  const proc = (globalThis as { process?: { getBuiltinModule?(id: string): unknown } }).process
  const fs = proc?.getBuiltinModule?.("node:fs") as { readFileSync(path: UrlLike): Uint8Array } | undefined
  const url = defaultSceneWasmUrl()
  if (!fs || !url) {
    throw new Error(
      "No SharedSceneBackend provided and synchronous WASM loading is unavailable in this environment. " +
      "Pass `sharedBackend` (e.g. `WasmSceneCore.fromSource(...)`) or call `setDefaultWasmSceneModule(...)`.",
    )
  }
  let bytes: Uint8Array
  try {
    bytes = fs.readFileSync(url)
  } catch (error) {
    throw new Error(`Unable to locate sunglint-scene-core.wasm: ${String(error)}`)
  }
  cachedDefaultWasmModule = new (wasmRuntime().Module)(bytes)
  return cachedDefaultWasmModule
}

/**
 * Synchronously create a fresh isolated `WasmSceneCore` slot inside the shared default
 * `WebAssembly.Instance` (~2 µs per scene, zero per-scene WASM linear memory overhead).
 */
export function createDefaultSharedSceneBackend(): WasmSceneCore {
  if (!cachedDefaultWasmInstance) {
    const wasm = wasmRuntime()
    cachedDefaultWasmInstance = new wasm.Instance(loadDefaultWasmSceneModule(), {})
  }
  return new WasmSceneCore(cachedDefaultWasmInstance)
}
