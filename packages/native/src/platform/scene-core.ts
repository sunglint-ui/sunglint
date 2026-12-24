import type { HostKind } from "@sunglint/ui/internal/host-primitives"
import {
  createChunkViews, decodeHeapSnapshot, DirectDrawTableSet, HEAP_SNAPSHOT_WORDS, hostKindCode, TICK_SUMMARY_WORDS,
  type CommandCommitResult, type SceneChunkViews, type SceneDirectDrawResult, type SceneHeapSnapshot,
  type SceneTickResult, type SharedSceneBackend,
} from "@sunglint/ui/host"
import { loadSceneCoreAddon, type NativeSceneCoreAddon } from "../gpu/addon"

const emptyEventsU32 = new Uint32Array(0)

/**
 * Create a `NativeSceneCore` backend when the addon exports `sunglint-scene-core`.
 * Returns `undefined` only for minimal mock addons in unit tests (where `createScene` uses default `WasmSceneCore`).
 */
export function tryCreateNativeSceneCore(addon: NativeSceneCoreAddon = loadSceneCoreAddon()): NativeSceneCore | undefined {
  if (
    !addon.createSceneCore || !addon.destroySceneCore || !addon.sceneCoreChunkBuffer ||
    !addon.sceneCoreStats || !addon.sceneCoreAllocNode || !addon.sceneCoreFreeNode ||
    !addon.sceneCoreIsAlive || !addon.sceneCoreAppendChild || !addon.sceneCoreInsertBefore ||
    !addon.sceneCoreRemoveChild || !addon.sceneCoreMarkDirty ||
    !addon.sceneCoreTickFrame
  ) {
    return undefined
  }
  return new NativeSceneCore(addon)
}

/**
 * Native zero-copy shared-memory scene backend over Rust `sunglint-scene-core`.
 *
 * Each 48 KiB SoA chunk is exposed directly to JS via `napi_create_external_arraybuffer`
 * backed by an `Arc<ChunkBacking>` finalizer (zero buffer copies, zero reentrant JS callbacks).
 */
export class NativeSceneCore implements SharedSceneBackend {
  private readonly addon: Required<Pick<
    NativeSceneCoreAddon,
    | "createSceneCore" | "destroySceneCore" | "sceneCoreChunkBuffer" | "sceneCoreStats"
    | "sceneCoreAllocNode" | "sceneCoreFreeNode" | "sceneCoreIsAlive" | "sceneCoreAppendChild"
    | "sceneCoreInsertBefore" | "sceneCoreRemoveChild" | "sceneCoreMarkDirty"
    | "sceneCoreTickFrame"
  >> & Pick<
    NativeSceneCoreAddon,
    | "sceneCoreEmitDrawTables" | "sceneCoreDrawTableBuffer"
    | "sceneCoreSetIslandMetrics" | "sceneCoreInvalidateIslandMetrics"
    | "sceneCoreAllocNodesBatch" | "sceneCoreRegisterTemplate" | "sceneCoreInstantiateTemplate" | "sceneCoreFreeSubtree"
    | "sceneCoreCommitCommands"
    | "sceneCoreCommitAndTick" | "sceneCoreLayoutOverlay" | "sceneCoreLayoutSubtree" | "sceneCoreEventsBuffer"
    | "sceneCoreHitTest" | "sceneCoreLocatePoint" | "sceneCoreNodeWorldBounds" | "sceneCoreOverlayPaintedBounds" | "sceneCoreCompositionState"
    | "sceneCoreNodeSpatial" | "sceneCoreComputeNodeSpatial" | "sceneCoreRelativeMatrix" | "sceneCoreDragRegions" | "sceneCoreDamageRects" | "sceneCoreInspectHeap"
  >
  private readonly id: number
  private readonly cachedChunks: (SceneChunkViews | undefined)[] = []
  private readonly drawTables = new DirectDrawTableSet()
  private readonly tickSummaryU32 = new Uint32Array(TICK_SUMMARY_WORDS)
  private readonly commitStatsU32 = new Uint32Array(3)
  private cachedEventsU32: Uint32Array = new Uint32Array(0)
  private cachedEventsGen = 0
  private isDisposed = false
  private _tickRevision = 0

  constructor(addon: NativeSceneCoreAddon = loadSceneCoreAddon()) {
    if (
      !addon.createSceneCore || !addon.destroySceneCore || !addon.sceneCoreChunkBuffer ||
      !addon.sceneCoreStats || !addon.sceneCoreAllocNode || !addon.sceneCoreFreeNode ||
      !addon.sceneCoreIsAlive || !addon.sceneCoreAppendChild || !addon.sceneCoreInsertBefore ||
      !addon.sceneCoreRemoveChild || !addon.sceneCoreMarkDirty ||
      !addon.sceneCoreTickFrame
    ) {
      throw new Error("Native addon does not export sunglint-scene-core methods. Rebuild the native addon.")
    }
    this.addon = addon as typeof this.addon
    this.id = this.addon.createSceneCore()
  }

  get disposed(): boolean {
    return this.isDisposed
  }

  get tickRevision(): number {
    return this._tickRevision
  }

  get viewGeneration(): number {
    // External ArrayBuffers are pinned per-chunk on the Rust heap and never detach on chunk growth.
    return 1
  }

  get nodeCount(): number {
    return this.isDisposed ? 0 : this.addon.sceneCoreStats(this.id).nodeCount
  }

  get chunkCount(): number {
    return this.isDisposed ? 0 : this.addon.sceneCoreStats(this.id).chunkCount
  }

  private assertLive(): void {
    if (this.isDisposed) throw new Error("NativeSceneCore is disposed.")
  }

  allocNode(kind: HostKind): number {
    this.assertLive()
    return this.addon.sceneCoreAllocNode(this.id, hostKindCode(kind))
  }

  freeNode(handle: number): boolean {
    if (this.isDisposed) return false
    return this.addon.sceneCoreFreeNode(this.id, handle)
  }

  isAlive(handle: number): boolean {
    if (this.isDisposed) return false
    return this.addon.sceneCoreIsAlive(this.id, handle)
  }

  appendChild(parent: number, child: number): boolean {
    this.assertLive()
    return this.addon.sceneCoreAppendChild(this.id, parent, child)
  }

  insertBefore(parent: number, child: number, before: number): boolean {
    this.assertLive()
    return this.addon.sceneCoreInsertBefore(this.id, parent, child, before)
  }

  removeChild(parent: number, child: number): boolean {
    this.assertLive()
    return this.addon.sceneCoreRemoveChild(this.id, parent, child)
  }

  markDirty(handle: number, mask: number): void {
    this.assertLive()
    this.addon.sceneCoreMarkDirty(this.id, handle, mask >>> 0)
  }

  setIslandMetrics(
    handle: number,
    idealWidth: number,
    measuredWidth: number,
    measuredHeight: number,
    fitMinWidth: number,
    fitHeight: number,
  ): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreSetIslandMetrics
    if (!fn) return false
    return fn(this.id, handle, idealWidth, measuredWidth, measuredHeight, fitMinWidth, fitHeight)
  }

  invalidateIslandMetrics(handle: number): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreInvalidateIslandMetrics
    if (!fn) return false
    return fn(this.id, handle)
  }

  chunkViews(chunkId: number): SceneChunkViews {
    this.assertLive()
    let views = this.cachedChunks[chunkId]
    if (!views) {
      const buf = this.addon.sceneCoreChunkBuffer(this.id, chunkId)
      views = createChunkViews(buf, 0)
      this.cachedChunks[chunkId] = views
    }
    return views
  }

  tickFrame(root: number, viewportWidth: number, viewportHeight: number, forceLayout = false): SceneTickResult {
    this.assertLive()
    const res = this.addon.sceneCoreTickFrame(this.id, root, viewportWidth, viewportHeight, forceLayout)
    this._tickRevision++
    return res
  }

  allocNodesBatch(kinds: Uint8Array, count: number, outHandles: Uint32Array): number {
    this.assertLive()
    const fn = this.addon.sceneCoreAllocNodesBatch
    if (fn) {
      return fn(this.id, kinds, count >>> 0, outHandles)
    }
    const n = Math.min(count, kinds.length, outHandles.length)
    for (let i = 0; i < n; i++) {
      outHandles[i] = this.addon.sceneCoreAllocNode(this.id, kinds[i])
    }
    return n
  }

  registerTemplate(payload: Uint32Array, wordLen: number): number {
    this.assertLive()
    const fn = this.addon.sceneCoreRegisterTemplate
    return fn ? fn(this.id, payload, wordLen >>> 0) : 0
  }

  instantiateTemplate(templateId: number, outExposed: Uint32Array): number {
    this.assertLive()
    const fn = this.addon.sceneCoreInstantiateTemplate
    return fn ? fn(this.id, templateId >>> 0, outExposed) : 0
  }

  freeSubtree(handle: number): number {
    this.assertLive()
    const fn = this.addon.sceneCoreFreeSubtree
    if (fn) return fn(this.id, handle >>> 0)
    return this.freeNode(handle) ? 1 : 0
  }

  commitCommands(cmdWords: Uint32Array, wordLen: number): CommandCommitResult {
    this.assertLive()
    const fn = this.addon.sceneCoreCommitCommands
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreCommitCommands. Rebuild the native addon.")
    }
    if (wordLen <= 0) return { executed: 0, skipped: 0 }
    fn(this.id, cmdWords, wordLen >>> 0, this.commitStatsU32)
    return { executed: this.commitStatsU32[0], skipped: this.commitStatsU32[1] }
  }

  commitAndTick(
    cmdWords: Uint32Array,
    wordLen: number,
    root: number,
    viewportWidth: number,
    viewportHeight: number,
    forceLayout = false,
  ): SceneTickResult {
    this.assertLive()
    const fn = this.addon.sceneCoreCommitAndTick
    const getEvBuf = this.addon.sceneCoreEventsBuffer
    if (!fn || !getEvBuf) {
      throw new Error("Native addon does not export sceneCoreCommitAndTick. Rebuild the native addon.")
    }
    const sum = this.tickSummaryU32
    fn(this.id, cmdWords, wordLen >>> 0, root >>> 0, viewportWidth, viewportHeight, forceLayout, sum)
    this._tickRevision++
    const eventWords = sum[3]
    const evGen = sum[4]
    if (evGen !== this.cachedEventsGen || this.cachedEventsU32.length < eventWords) {
      this.cachedEventsU32 = new Uint32Array(getEvBuf(this.id))
      this.cachedEventsGen = evGen
    }
    return {
      laidOutNodes: sum[0],
      changedBounds: sum[1],
      needTextMeasures: sum[2],
      events: eventWords > 0 ? this.cachedEventsU32.subarray(0, eventWords) : emptyEventsU32,
      commandsExecuted: sum[5],
      commandsSkipped: sum[6],
    }
  }

  layoutOverlay(
    cmdWords: Uint32Array,
    wordLen: number,
    root: number,
    params: Float32Array,
    outOverlay: Float32Array,
  ): SceneTickResult {
    this.assertLive()
    const fn = this.addon.sceneCoreLayoutOverlay
    const getEvBuf = this.addon.sceneCoreEventsBuffer
    if (!fn || !getEvBuf) {
      throw new Error("Native addon does not export sceneCoreLayoutOverlay. Rebuild the native addon.")
    }
    const sum = this.tickSummaryU32
    fn(this.id, cmdWords, wordLen >>> 0, root >>> 0, params, outOverlay, sum)
    this._tickRevision++
    const eventWords = sum[3]
    const evGen = sum[4]
    if (evGen !== this.cachedEventsGen || this.cachedEventsU32.length < eventWords) {
      this.cachedEventsU32 = new Uint32Array(getEvBuf(this.id))
      this.cachedEventsGen = evGen
    }
    return {
      laidOutNodes: sum[0],
      changedBounds: sum[1],
      needTextMeasures: sum[2],
      events: eventWords > 0 ? this.cachedEventsU32.subarray(0, eventWords) : emptyEventsU32,
      commandsExecuted: sum[5],
      commandsSkipped: sum[6],
    }
  }

  layoutSubtree(
    cmdWords: Uint32Array,
    wordLen: number,
    root: number,
    params: Float32Array,
    outSubtree: Float32Array,
  ): SceneTickResult {
    this.assertLive()
    const fn = this.addon.sceneCoreLayoutSubtree
    const getEvBuf = this.addon.sceneCoreEventsBuffer
    if (!fn || !getEvBuf) {
      throw new Error("Native addon does not export sceneCoreLayoutSubtree. Rebuild the native addon.")
    }
    const sum = this.tickSummaryU32
    fn(this.id, cmdWords, wordLen >>> 0, root >>> 0, params, outSubtree, sum)
    this._tickRevision++
    const eventWords = sum[3]
    const evGen = sum[4]
    if (evGen !== this.cachedEventsGen || this.cachedEventsU32.length < eventWords) {
      this.cachedEventsU32 = new Uint32Array(getEvBuf(this.id))
      this.cachedEventsGen = evGen
    }
    return {
      laidOutNodes: sum[0],
      changedBounds: sum[1],
      needTextMeasures: sum[2],
      events: eventWords > 0 ? this.cachedEventsU32.subarray(0, eventWords) : emptyEventsU32,
      commandsExecuted: sum[5],
      commandsSkipped: sum[6],
    }
  }

  emitDrawTables(root: number): SceneDirectDrawResult {
    this.assertLive()
    const emit = this.addon.sceneCoreEmitDrawTables
    const getBuf = this.addon.sceneCoreDrawTableBuffer
    if (!emit || !getBuf) {
      throw new Error("Native addon does not export sceneCoreEmitDrawTables. Rebuild the native addon.")
    }
    const summary = this.drawTables.summaryU32
    emit(this.id, root >>> 0, summary)
    return this.drawTables.applySummary(summary, (tableId, table, gen, activeCount, dirtyStart, dirtyEnd) => {
      if (table.generation !== gen) {
        table.setBuffer(getBuf(this.id, tableId), gen)
      }
      table.setRange(activeCount, dirtyStart, dirtyEnd)
    })
  }

  markDirectDrawFullUpload(): void {
    this.drawTables.markFullUpload()
  }

  hitTest(x: number, y: number, filterMask: number, outHandles: Uint32Array): number {
    this.assertLive()
    const fn = this.addon.sceneCoreHitTest
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreHitTest. Rebuild the native addon.")
    }
    return fn(this.id, x, y, filterMask >>> 0, outHandles) >>> 0
  }

  locateNodePoint(handle: number, x: number, y: number, outLocal: Float32Array): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreLocatePoint
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreLocatePoint. Rebuild the native addon.")
    }
    return fn(this.id, handle >>> 0, x, y, outLocal)
  }

  queryNodeWorldBounds(handle: number, outBox: Float32Array): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreNodeWorldBounds
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreNodeWorldBounds. Rebuild the native addon.")
    }
    return fn(this.id, handle >>> 0, outBox)
  }

  queryOverlayPaintedBounds(outBox: Float32Array): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreOverlayPaintedBounds
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreOverlayPaintedBounds. Rebuild the native addon.")
    }
    return fn(this.id, outBox)
  }

  queryCompositionState(compId: number, outState: Float32Array): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreCompositionState
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreCompositionState. Rebuild the native addon.")
    }
    return fn(this.id, compId >>> 0, outState)
  }

  queryNodeSpatial(handle: number, outSpatial: Float64Array): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreNodeSpatial
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreNodeSpatial. Rebuild the native addon.")
    }
    return fn(this.id, handle >>> 0, outSpatial)
  }

  computeNodeSpatial(handle: number, originX: number, originY: number, outSpatial: Float64Array): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreComputeNodeSpatial
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreComputeNodeSpatial. Rebuild the native addon.")
    }
    return fn(this.id, handle >>> 0, originX, originY, outSpatial)
  }

  queryRelativeMatrix(nodeHandle: number, refHandle: number, outMatrix: Float64Array): boolean {
    this.assertLive()
    const fn = this.addon.sceneCoreRelativeMatrix
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreRelativeMatrix. Rebuild the native addon.")
    }
    return fn(this.id, nodeHandle >>> 0, refHandle >>> 0, outMatrix)
  }

  queryDragRegions(outRects: Float32Array): number {
    this.assertLive()
    const fn = this.addon.sceneCoreDragRegions
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreDragRegions. Rebuild the native addon.")
    }
    return fn(this.id, outRects) >>> 0
  }

  queryDamageRects(maxRects: number, outRects: Float32Array): number {
    this.assertLive()
    const fn = this.addon.sceneCoreDamageRects
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreDamageRects. Rebuild the native addon.")
    }
    return fn(this.id, maxRects >>> 0, outRects) >>> 0
  }

  inspectHeapSnapshot(): SceneHeapSnapshot {
    this.assertLive()
    const fn = this.addon.sceneCoreInspectHeap
    if (!fn) {
      throw new Error("Native addon does not export sceneCoreInspectHeap. Rebuild the native addon.")
    }
    const words = new Uint32Array(HEAP_SNAPSHOT_WORDS)
    fn(this.id, words)
    return decodeHeapSnapshot(words)
  }

  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    this.cachedChunks.length = 0
    this.addon.destroySceneCore(this.id)
  }
}
