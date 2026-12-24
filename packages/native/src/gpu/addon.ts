import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Bounds } from "@sunglint/ui"
import type {
  AccessibilityAction, AccessibilityNode, GestureStreamPhase, GlyphMetrics, KeyInputEvent, ClusterPaint,
  LiveRegionPoliteness, OverlaySurfaceState, PointerCursor, PointerState, PointerType, TextInputCommand,
} from "@sunglint/ui/host"
import type { TessellateContours } from "@sunglint/ui/host/vector-mesh"
import type { DesktopEvent, FileDialogRequest, MenuSnapshot, WindowTitleBarMetrics } from "../platform/desktop"
import type { NativeAudioPlayer } from "../audio"
import type { NativeAudioInput } from "../media/audio-recording"
import type { NativeVideoPlayer } from "../video"
import { loadNodeAddon } from "../platform/load-addon"
import { packagePaths } from "../platform/package-paths"

export interface WindowMetrics {
  width: number
  height: number
  scale: number
  visible: boolean
  dark: boolean
  focused: boolean
  minimized?: boolean
  maximized?: boolean
  fullscreen?: boolean
  /** The window host requests a snapshot when first queried for accessibility. */
  accessibilityOnDemand?: true
  /** Monotonic per-window surface geometry generation (increments on size/scale/visibility/drawable changes). */
  geometryGeneration?: number
  titleBar?: WindowTitleBarMetrics
}

export interface WindowCaptionState {
  hovered?: "minimize" | "maximize" | "close"
  maximized: boolean
  /** The buttons this desktop offers, from left to right. All three when absent. */
  buttons?: readonly ("minimize" | "maximize" | "close")[]
}

export interface WindowPointerEvent extends Partial<PointerState> {
  type: "pointerdown" | "pointermove" | "pointerup" | "pointerleave" | "pointercancel"
  x: number
  y: number
  button: number
  pointerId?: number
  pointerType?: PointerType
  timestamp?: number
  pressure?: number
  tiltX?: number
  tiltY?: number
  /** Earlier positions in a coalesced move, as consecutive [x, y] pairs (legacy) or [x, y, timestampMs] triples. */
  coalescedPositions?: Float64Array
  coalescedSamples?: Float64Array
  textInputId?: number
  textInputRevision?: number
}

export type WindowKeyEvent = Omit<KeyInputEvent, "defaultPrevented" | "preventDefault" | "stopPropagation" | "isComposing"> & {
  textInputId?: number
  textInputRevision?: number
} & ({ type: "keydown" } | { type: "keyup" })

export interface WindowTextSnapshot {
  id: number
  revision: number
  stream?: boolean
  text: string
  selectionStart: number
  selectionEnd: number
  controlBounds?: Bounds
  selectionBounds?: Bounds
  characterBoundsStart: number
  characterBounds: readonly Bounds[]
}

export type WindowTextEvent = {
  type: "textedit"
  id: number
  revision: number
  phase: "marked" | "commit" | "unmark" | "cancel"
  text: string
  selectionStart: number
  selectionEnd: number
  updateRangeStart: number
  inserted: string
} | {
  type: "textcommand"
  id?: number
  revision?: number
  command: TextInputCommand | "copy" | "cut" | "paste"
  text?: string
} | { type: "textbounds"; id: number; start: number; end: number } | {
  type: "textinput"
} & (
  { phase: "start" | "cancel"; composition: number } |
  { phase: "marked"; composition: number; text: string; cursor: number } |
  { phase: "commit"; composition?: number; text: string }
)

export interface WindowWheelEvent extends Partial<PointerState> {
  type: "wheel"
  x: number
  y: number
  deltaX?: number
  deltaY: number
  timestamp?: number
  precise?: boolean
  inverted?: boolean
  phase?: GestureStreamPhase
  momentumPhase?: GestureStreamPhase
}

export interface WindowWheelBatchEvent extends PointerState {
  type: "wheelbatch"
  /** Consecutive [x, y, deltaX, deltaY] (stride 4) or [x, y, deltaX, deltaY, timestamp] (stride 5) samples. */
  samples: Float64Array
  sampleStride?: 4 | 5
  precise?: boolean
  inverted?: boolean
  phase?: GestureStreamPhase
  momentumPhase?: GestureStreamPhase
}

export interface WindowTrackpadGestureEvent extends Partial<PointerState> {
  type: "gesture"
  kind: "pinch" | "rotate" | "smartMagnify"
  x: number
  y: number
  delta: number
  phase: GestureStreamPhase
  timestamp?: number
}

export type WindowFileDragEvent =
  | (Partial<PointerState> & { type: "filedrag"; x: number; y: number; paths: readonly string[] })
  | (Partial<PointerState> & { type: "filedragleave" })
  | (Partial<PointerState> & { type: "filedrop"; x: number; y: number; paths: readonly string[] })

export type WindowInputEvent = WindowPointerEvent | WindowKeyEvent | WindowTextEvent |
  WindowWheelEvent | WindowWheelBatchEvent | WindowTrackpadGestureEvent | WindowFileDragEvent

export type WindowEvent = WindowInputEvent | DesktopEvent | ({ type: "resize"; repaint?: boolean } & WindowMetrics) |
  ({ type: "accessibility" } & AccessibilityAction) |
  ({ type: "caption" } & WindowCaptionState) |
  { type: "accessibilityrequest" } |
  { type: "frame"; now: number; metrics?: WindowMetrics; startup?: true } | { type: "focus"; focused: boolean } |
  { type: "error"; message: string }

export type ApplicationEvent =
  | { type: "quitrequested"; reason?: "user" | "system" }
  | { type: "reopen"; hasVisibleWindows: boolean; argv?: readonly string[] }
  | { type: "openfiles"; paths: readonly string[] }
  | { type: "openurls"; urls: readonly string[] }
  | { type: "appactive"; active: boolean }
  | { type: "stopped" }
  | ({ type: "notificationresult"; requestId: number } & ({ accepted: boolean } | { message: string }))
  | { type: "appmenuselect"; revision: number; command: number; windowId?: number }
  | ({ windowId: number } & (
    WindowEvent | ({ type: "opened"; sidebarMaterial?: true } & WindowMetrics) |
    { type: "openfailed"; message: string } | { type: "closerequested" } | { type: "closing" } | { type: "closed" }
  ))

export type WindowVisibility = "show" | "hide" | "focus"
export type WindowStateCommand = "minimize" | "unminimize" | "maximize" | "unmaximize" | "fullscreen" | "exitfullscreen"

export interface NativeTextureRegions {
  createTexture(width: number, height: number, layers?: number): number
  /** Grow a texture array created by `createTexture` to `layers` slices via GPU-to-GPU copy. */
  growTextureArray?(id: number, layers: number): void
  /** Disjoint [x,y,width,height] records followed by their tightly packed RGBA8 bytes in the same order. */
  writeTextureRegions?(id: number, layer: number, rectangles: Uint32Array, pixels: Uint8Array): void
  /** Update a region of a texture made by `createTexture` with tightly packed, premultiplied RGBA8 pixels. */
  writeTexture(id: number, x: number, y: number, width: number, height: number, pixels: Uint8Array, layer?: number): void
  /**
   * Rasterize a vector mesh at width × height and copy the result into a texture made by `createTexture`. The copy
   * also repeats the outer texels in the one-pixel gutter around the region, so the region must leave one pixel
   * of margin on every side.
   */
  renderVectorRegion?(
    id: number, x: number, y: number, width: number, height: number, vertices: Float32Array, indices: Uint32Array, layer?: number,
  ): void
}

export interface NativeGpuBackend {
  createComputePipeline(wgsl: string, entryPoint: string): number
  releaseComputePipeline(id: number): void
  dispatchCompute(id: number, bindings: Uint32Array, x: number, y: number, z: number): bigint
  isComputeComplete(serial: bigint): boolean
  createStorageTexture(width: number, height: number, format: number): number
  releaseStorageTexture(id: number): void
  /** Zero bytes reads from offset to the end of the buffer. */
  beginBufferReadback(id: number, offset: number, bytes: number): number
  beginTextureReadback(id: number): number
  takeReadback(ticket: number): Uint8Array | undefined
  getGpuMemoryStats(): Float64Array
}

export interface NativeBackend extends Partial<NativeTextureRegions>, Partial<NativeGpuBackend> {
  readonly deviceName: string
  readonly partialRedraw?: true
  readonly maxDamageRects?: number
  readonly paintDamage?: true
  readonly maxTextureDimension2D: number
  readonly maxTextureArrayLayers?: number
  render(view: Float32Array, buffers: Uint32Array, ranges: Uint32Array, bytes: Uint8Array, draws: Uint32Array): boolean
  setOverlaySurface?(surface: unknown): void
  renderLayered?(
    contentDirty: boolean,
    view: Float32Array,
    buffers: Uint32Array,
    ranges: Uint32Array,
    bytes: Uint8Array,
    draws: Uint32Array,
    overlayDirty: boolean,
    overlayView: Float32Array,
    overlayBuffers: Uint32Array,
    overlayDraws: Uint32Array,
  ): boolean
  uploadTexture(width: number, height: number, pixels: Uint8Array): number
  renderVectorTexture(width: number, height: number, vertices: Float32Array, indices: Uint32Array): number
  releaseTexture(id: number): void
  createStorageBuffer?(byteLength: number): number
  writeStorageBuffer?(id: number, offset: number, data: Uint8Array): void
  releaseStorageBuffer?(id: number): void
  registerPaintShader?(id: number, wgsl: string): void
  registerBackdropShader?(id: number, wgsl: string): void
  loadShaderPack?(path: string): void
  registerCustomPassShader?(id: number, wgsl: string, topology: number): void
  createCustomPass?(config: Uint32Array): number
  updateCustomPass?(id: number, config: Uint32Array): void
  releaseCustomPass?(id: number): void
  readPixels(): Uint8Array
  readOverlayPixels?(): Uint8Array
  /** GPU milliseconds of each frame that finished since the last call, oldest first. Metal only. */
  takeGpuFrameTimes?(): Float64Array
  /** Display presentation timestamps in milliseconds (from Metal CAMetalDrawable.presentedTime * 1000). */
  takePresentedTimes?(): Float64Array
  dispose(): void
}

export interface NativeFontSpec {
  families: string[]
  size: number
  weight: number
  style: "normal" | "italic" | "oblique"
  stretch: number
  smallCaps: boolean
  locale: string
}

export interface NativeTextFont {
  readonly nativeFont: unique symbol
}

export interface NativePreparedTextHandle {
  readonly nativePreparedText: unique symbol
}

export interface NativePreparedTextResult {
  readonly handle: NativePreparedTextHandle
  readonly normalizedText?: string
  readonly idealWidth: number
  readonly uniformVertical: boolean
  readonly ascent: number
  readonly descent: number
}

export interface NativeNonUniformWrapResult {
  readonly ranges: Int32Array
  readonly metrics: Float64Array
  readonly height: number
}

export interface NativePreparedParagraphHandle {
  readonly nativePreparedParagraph: unique symbol
}

export interface NativePreparedParagraphResult {
  readonly handle: NativePreparedParagraphHandle
  readonly normalizedText?: string
  readonly hasBidi: boolean
  readonly idealWidth?: number
}

export interface NativeEditedParagraphResult extends NativePreparedParagraphResult {
  readonly reusedPrefixBlocks: number
  readonly middleBlocks: number
  readonly reusedSuffixBlocks: number
  readonly prevTotalBlocks: number
  readonly nextTotalBlocks: number
}

export interface NativeParagraphWrapResult {
  readonly height: number
  readonly fitWidth?: number
  readonly lineFloats: Float64Array
  readonly lineInts: Int32Array
  readonly fragInts: Int32Array
  readonly fragFloats: Float64Array
}

export interface NativeGlyphRun {
  /** Resolved face within this font's fallback list. */
  readonly face: number
  /** Repeated glyph ID, baseline x, baseline y (up), and UTF-16 source index. */
  readonly glyphs: Float64Array
}

/** Device-independent proof produced by the same shaper as native layout. */
export interface NativeWordPlan {
  readonly spaceFace: number
  readonly spaceId: number
  readonly afterSpace: number
  readonly advance: number
  readonly deltaR: number
  /** Face, glyph ID, baseline x and y in logical units. */
  readonly glyphs: Float64Array
}

export interface NativeGlyphPlan {
  readonly width: number
  readonly height: number
  readonly left: number
  readonly top: number
  readonly colored: boolean
}

export interface NativeGlyphBitmap extends NativeGlyphPlan {
  readonly pixels: Uint8Array
}

export interface NativeGlyphAddon {
  /** Reserve exact geometry now. The plan owns its resolved face until the layer is flushed. */
  prepareGlyph?(font: NativeTextFont, face: number, glyph: number, scale: number, phase: number, limit: number): NativeGlyphPlan | null | undefined
  /** One face per batch. Each physical key is glyphId * 4 + horizontal phase. */
  prepareGlyphs?(font: NativeTextFont, face: number, keys: Uint32Array, scale: number, limit: number): readonly (NativeGlyphPlan | null | undefined)[]
  rasterizeGlyphBatch?(plans: readonly NativeGlyphPlan[], rectangles: Uint32Array): Uint8Array
  /** A rejected font returns undefined. Null rejects one word in request order. */
  prepareGlyphWords?(font: NativeTextFont, words: readonly string[]): readonly (NativeWordPlan | null)[] | undefined
  shapeTextGlyphs(font: NativeTextFont, text: string, rtl: boolean): readonly NativeGlyphRun[] | undefined
  /** Null denotes a glyph without ink. Undefined means the glyph could not be resolved. */
  rasterizeGlyph(font: NativeTextFont, face: number, glyph: number, scale: number, phase: number, limit: number): NativeGlyphBitmap | null | undefined
  /** Batch-register GPU atlas glyph placement metrics in Rust `AtlasGlyphRegistry` (zero JS callbacks). */
  registerAtlasGlyphs?(
    font: NativeTextFont,
    scale: number,
    revision: number,
    intFields: Uint32Array,
    floatFields: Float32Array,
    count: number,
    owner: object,
  ): void
  /** Evict all glyph entries referencing an evicted GPU atlas page ID from Rust `AtlasGlyphRegistry`. */
  unregisterAtlasPage?(pageId: number, owner: object): number
  /** Release only this renderer's mirror. Shaping is independent of residency. */
  clearAtlasGlyphs?(owner: object): void
  /** Emit GPU-ready 12-word glyph quads for `[startLine, endLine)` directly from a prepared text handle into `outWords`. */
  emitPreparedTextLines?(
    handle: NativePreparedTextHandle,
    ranges: Int32Array,
    params: Float64Array,
    outWords: Uint32Array,
    outLineMeta: Float64Array,
    outPageRuns: Uint32Array,
    outMissing: Uint32Array,
    outStatus: Int32Array,
    owner: object,
  ): number
}

export interface NativeSceneCoreTickResult {
  readonly laidOutNodes: number
  readonly changedBounds: number
  readonly needTextMeasures: number
  readonly events: Uint32Array
}

export interface NativeSceneCoreAddon {
  createSceneCore?(): number
  destroySceneCore?(sceneId: number): void
  sceneCoreChunkBuffer?(sceneId: number, chunkId: number): ArrayBuffer
  sceneCoreStats?(sceneId: number): { readonly nodeCount: number; readonly chunkCount: number }
  sceneCoreAllocNode?(sceneId: number, kind: number): number
  sceneCoreFreeNode?(sceneId: number, handle: number): boolean
  sceneCoreIsAlive?(sceneId: number, handle: number): boolean
  sceneCoreAppendChild?(sceneId: number, parent: number, child: number): boolean
  sceneCoreInsertBefore?(sceneId: number, parent: number, child: number, before: number): boolean
  sceneCoreRemoveChild?(sceneId: number, parent: number, child: number): boolean
  sceneCoreMarkDirty?(sceneId: number, handle: number, mask: number): void
  sceneCoreTickFrame?(
    sceneId: number,
    root: number,
    viewportWidth: number,
    viewportHeight: number,
    forceLayout: boolean,
  ): NativeSceneCoreTickResult
  sceneCoreEmitDrawTables?(sceneId: number, root: number, outSummary: Uint32Array): number
  sceneCoreDrawTableBuffer?(sceneId: number, tableId: number): ArrayBuffer
  sceneCoreSetIslandMetrics?(
    sceneId: number,
    handle: number,
    idealWidth: number,
    measuredWidth: number,
    measuredHeight: number,
    fitMinWidth: number,
    fitHeight: number,
  ): boolean
  sceneCoreInvalidateIslandMetrics?(sceneId: number, handle: number): boolean
  sceneCoreAllocNodesBatch?(sceneId: number, kinds: Uint8Array, count: number, outHandles: Uint32Array): number
  sceneCoreRegisterTemplate?(sceneId: number, payload: Uint32Array, wordLen: number): number
  sceneCoreInstantiateTemplate?(sceneId: number, templateId: number, outExposed: Uint32Array): number
  sceneCoreFreeSubtree?(sceneId: number, handle: number): number
  sceneCoreCommitCommands?(sceneId: number, cmdWords: Uint32Array, wordLen: number, outStats: Uint32Array): number
  sceneCoreCommitAndTick?(
    sceneId: number,
    cmdWords: Uint32Array,
    wordLen: number,
    root: number,
    viewportWidth: number,
    viewportHeight: number,
    forceLayout: boolean,
    outSummary: Uint32Array,
  ): number
  sceneCoreLayoutOverlay?(
    sceneId: number,
    cmdWords: Uint32Array,
    wordLen: number,
    root: number,
    params: Float32Array,
    outOverlay: Float32Array,
    outSummary: Uint32Array,
  ): number
  sceneCoreLayoutSubtree?(
    sceneId: number,
    cmdWords: Uint32Array,
    wordLen: number,
    root: number,
    params: Float32Array,
    outSubtree: Float32Array,
    outSummary: Uint32Array,
  ): number
  sceneCoreEventsBuffer?(sceneId: number): ArrayBuffer
  sceneCoreHitTest?(sceneId: number, x: number, y: number, filterMask: number, outHandles: Uint32Array): number
  sceneCoreLocatePoint?(sceneId: number, handle: number, x: number, y: number, outLocal: Float32Array): boolean
  sceneCoreNodeWorldBounds?(sceneId: number, handle: number, outBox: Float32Array): boolean
  sceneCoreOverlayPaintedBounds?(sceneId: number, outBox: Float32Array): boolean
  sceneCoreCompositionState?(sceneId: number, compId: number, outState: Float32Array): boolean
  sceneCoreNodeSpatial?(sceneId: number, handle: number, outSpatial: Float64Array): boolean
  sceneCoreComputeNodeSpatial?(sceneId: number, handle: number, originX: number, originY: number, outSpatial: Float64Array): boolean
  sceneCoreRelativeMatrix?(sceneId: number, node: number, refNode: number, outMatrix: Float64Array): boolean
  sceneCoreDragRegions?(sceneId: number, outRects: Float32Array): number
  sceneCoreDamageRects?(sceneId: number, maxRects: number, outRects: Float32Array): number
  sceneCoreInspectHeap?(sceneId: number, outWords: Uint32Array): number
}

export interface NativeTextAddon extends Partial<NativeGlyphAddon>, NativeSceneCoreAddon {
  createTextFont(spec: NativeFontSpec): NativeTextFont
  measureText(font: NativeTextFont, text: string, rtl: boolean, kerning: boolean): GlyphMetrics
  measureTextWidth(font: NativeTextFont, text: string, rtl: boolean, kerning: boolean): number
  /** Independent single-line advances, in input order, with the scalar call's shaping semantics. */
  measureTextWidths?(font: NativeTextFont, texts: readonly string[], rtl: boolean, kerning: boolean): Float64Array
  /** Seven doubles per independent line, in GlyphMetrics field order. */
  measureTextMetrics?(font: NativeTextFont, texts: readonly string[], rtl: boolean, kerning: boolean): Float64Array
  /** Logical advances indexed by UTF-16 boundary in one shaped line, including both endpoints. */
  measureTextCarets?(font: NativeTextFont, text: string, rtl: boolean): Float64Array
  /** Evict every shaped line held in the native thread-local line budget; returns evicted count. */
  clearTextCaches?(): number
  /** Shrink the native thread-local shaped line budget (1 = 50%, 2 = 25%); returns evicted count. */
  shrinkTextCaches?(level: 0 | 1 | 2): number
  /** Prepare width-independent native text via `sunglint-text-core` (mode: 0 = normal, 1 = pre-wrap). */
  prepareNativeText(font: NativeTextFont, text: string, mode: 0 | 1): NativePreparedTextResult
  /**
   * Zero-handle single-line metrics probe: writes `[idealWidth, ascent, descent, 1]` into `outMeta`
   * and returns `undefined` on hit. Flags: bit 0 = preWrap, bit 1 = tabularNums, bit 2 = probeOnly
   * (returns `null` on miss instead of allocating a wrapped handle).
   */
  prepareNativeTextInto?(
    font: NativeTextFont,
    text: string,
    flags: number,
    outMeta: Float64Array,
  ): NativePreparedTextResult | null | undefined
  /** Zero-allocation line count for offscreen/deferred uniform-vertical native text. */
  countNativeTextLines(handle: NativePreparedTextHandle, maxWidth: number, maxLines: number): number
  /** Wrap prepared native text into packed UTF-16 line ranges (and per-line box metrics when non-uniform). */
  wrapNativeText(
    handle: NativePreparedTextHandle,
    maxWidth: number,
    lineHeight: number,
    maxLines: number,
  ): Int32Array | NativeNonUniformWrapResult
  /** Zero-allocation scratch-buffer uniform wrap: writes `[lineCount, start0, end0, flags0, ...]` into `outRanges`. */
  wrapNativeTextInto?(
    handle: NativePreparedTextHandle,
    maxWidth: number,
    lineHeight: number,
    maxLines: number,
    outRanges: Int32Array,
  ): number
  /** Wrap editor paragraph (`pre-wrap`) into packed `[utf16End, hyphenFlag]` pairs. */
  wrapNativeEditorText(font: NativeTextFont, text: string, maxWidth: number): Int32Array
  /** Prepare multi-run, Bidi-aware paragraph via `sunglint-text-core`. */
  prepareNativeParagraph(
    fonts: readonly NativeTextFont[],
    texts: readonly string[],
    fontSlots: Int32Array,
    letterSpacings: Float64Array,
    whiteSpace: 0 | 1,
    direction: 0 | 1 | 2,
    tabularNums: boolean,
  ): NativePreparedParagraphResult
  /** Incrementally prepare a PreWrap paragraph reusing prefix/suffix blocks from `prevHandle`. */
  prepareNativeParagraphFromEdit?(
    prevHandle: NativePreparedParagraphHandle,
    prefixCut: number,
    prevSuffixCut: number,
    fonts: readonly NativeTextFont[],
    middleText: string,
    fontSlots: Int32Array,
    docStarts: Int32Array,
    docEnds: Int32Array,
    letterSpacings: Float64Array,
    whiteSpace: 0 | 1,
    direction: 0 | 1 | 2,
    tabularNums: boolean,
  ): NativeEditedParagraphResult
  /** Exact `min(idealWidth, limit)` for a prepared native paragraph (lazy early-stop on `pre-wrap`). */
  paragraphWidthAtMost(handle: NativePreparedParagraphHandle, limit: number): number
  /** Wrap prepared native paragraph into compact TypedArray buffers (zero JS string/object N-API calls). */
  wrapNativeParagraph(
    handle: NativePreparedParagraphHandle,
    maxWidth: number,
    lineHeight: number,
    maxLines: number,
    overflow: 0 | 1,
  ): NativeParagraphWrapResult
  /** Zero-allocation scratch-buffer paragraph wrap; returns `undefined` on hit, or fallback result if scratch was small. */
  wrapNativeParagraphInto?(
    handle: NativePreparedParagraphHandle,
    maxWidth: number,
    lineHeight: number,
    maxLines: number,
    overflow: 0 | 1,
    outLineFloats: Float64Array,
    outLineInts: Int32Array,
    outFragInts: Int32Array,
    outFragFloats: Float64Array,
    outMeta: Float64Array,
  ): NativeParagraphWrapResult | undefined
  /** Wrap only `[startBlock..endBlock)` of a prepared native paragraph for incremental edit splicing. */
  wrapNativeParagraphRange?(
    handle: NativePreparedParagraphHandle,
    startBlock: number,
    endBlock: number,
    startY: number,
    maxWidth: number,
    lineHeight: number,
  ): NativeParagraphWrapResult
  rasterizeCluster?(paint: Omit<ClusterPaint, "font"> & { font: NativeTextFont }): Uint8Array
}

export interface WindowCommands {
  requestWindowFrame(): void
  setWindowCursor(cursor: PointerCursor): void
  openWindowURL(href: string): void
  writeWindowClipboard(text: string): boolean | void
  setWindowTextInput(snapshot: WindowTextSnapshot | null): void
  setWindowMenu(snapshot: MenuSnapshot | null): void
  showFileDialog(id: number, request: FileDialogRequest): void
}

export interface WindowAddon extends NativeTextAddon {
  createAudioPlayer(source: string): NativeAudioPlayer
  createAudioPlayerFromWave(bytes: Uint8Array): NativeAudioPlayer
  createAudioInput(): NativeAudioInput
  createVideoPlayer?(source: string): NativeVideoPlayer
  decodeBitmap(bytes: Uint8Array, maxDimension: number): { width: number; height: number; pixels: Uint8Array }
  /** Linux also takes the application's desktop entry id, and the path of its icon or "". */
  initApp(name: string, id?: string, icon?: string): void
  runApp(): void
  stopApp(): void
  subscribeApp(callback: (event: ApplicationEvent) => void): void
  unsubscribeApp(): void
  showNotification(requestId: number, title: string, body: string, silent: boolean, appId: string, appName: string): void
  createWindow(windowId: number, title: string, width: number, height: number): void
  createFramelessWindow(windowId: number, title: string, width: number, height: number): void
  createSidebarMaterialWindow?(windowId: number, title: string, width: number, height: number, frameless: boolean): void
  disableSidebarMaterial?(windowId: number): void
  createTrayWindow(windowId: number, title: string, width: number, height: number, tooltip: string): void
  closeWindow(windowId: number): void
  finishWindowClose(windowId: number): void
  setWindowVisibility(windowId: number, visibility: WindowVisibility): void
  setWindowState?(windowId: number, state: WindowStateCommand): void
  requestWindowFrame(windowId: number): void
  setWindowCursor(windowId: number, cursor: PointerCursor): void
  openWindowURL(windowId: number, href: string): void
  writeWindowClipboard(windowId: number, text: string): boolean | void
  readClipboardText?(): string
  writeClipboardText?(text: string): boolean
  readClipboardImage?(): { bytes: Uint8Array; mimeType: string; width?: number; height?: number } | null
  writeClipboardImage?(bytes: Uint8Array, mimeType: string): boolean
  setWindowTextInput(windowId: number, snapshot: WindowTextSnapshot | null): void
  setWindowAccessibility?(windowId: number, nodes: readonly AccessibilityNode[]): void
  announceWindowAccessibility?(windowId: number, message: string, politeness: LiveRegionPoliteness): void
  setWindowDragRegions(windowId: number, width: number, height: number, scale: number, regions: readonly Bounds[]): void
  setWindowDarkMode?(windowId: number, dark: boolean): void
  /** Move the macOS traffic lights to an explicit point or vertical center, or restore the system position with null. */
  setWindowControlsPosition?(
    windowId: number,
    position: Readonly<{ x: number; y: number }> | Readonly<{ centerY: number }> | null,
  ): void
  /**
   * Make the caption buttons of a frameless window on Windows and Linux fill a title bar of this height, or restore
   * the system height with null. They never get lower than that.
   */
  setWindowTitleBarHeight?(windowId: number, height: number | null): void
  /** Show or hide the native window controls (traffic lights / caption buttons) on a frameless window. */
  setWindowControlsVisible?(windowId: number, visible: boolean): void
  setWindowMenu(windowId: number, snapshot: MenuSnapshot | null): void
  setAppMenu?(snapshot: MenuSnapshot): void
  showFileDialog(windowId: number, requestId: number, request: FileDialogRequest): void
  getOverlayMetalSurface?(windowId: number | undefined): MetalSurface
  getOverlayWindowHandle?(windowId: number | undefined): bigint
  /** Throws if the compositor cannot place it. */
  getOverlayWaylandSurface?(windowId: number): WaylandSurface
  getWindowOverlayBounds?(windowId: number): Bounds | undefined
  setWindowOverlaySurface?(windowId: number, state: OverlaySurfaceState | null): void
}

interface MetalSurface {
  readonly metalSurface: unique symbol
}

interface WaylandSurface {
  readonly waylandSurface: unique symbol
}

interface WindowAddons {
  macos: WindowAddon & {
    getMetalSurface(windowId: number | undefined): MetalSurface
  }
  windows: WindowAddon & {
    getWindowHandle(windowId: number | undefined): bigint
  }
  linux: WindowAddon & {
    getWaylandSurface(windowId: number | undefined): WaylandSurface
  }
}

interface GraphicsAddon {
  createOffscreen(): NativeBackend
  tessellateContours: TessellateContours
}

interface MetalAddon extends GraphicsAddon {
  createOnscreen(surface: MetalSurface): NativeBackend
}

interface D3D12Addon extends GraphicsAddon {
  createOnscreen(hwnd: bigint): NativeBackend
  createSidebarMaterialOnscreen?(hwnd: bigint): NativeBackend
  createCompositionOnscreen?(hwnd: bigint): NativeBackend
}

export type LinuxWindowHandle =
  | { readonly kind: "wayland"; readonly display: bigint; readonly surface: bigint }
  | { readonly kind: "xlib"; readonly display: bigint; readonly window: bigint }
  | { readonly kind: "xcb"; readonly connection: bigint; readonly window: number }

interface VulkanAddon extends GraphicsAddon {
  createOnscreen(surface: MetalSurface | WaylandSurface | bigint | LinuxWindowHandle): NativeBackend
}

export type NativePlatform = keyof WindowAddons

const nativePlatforms: Partial<Record<string, NativePlatform>> = { darwin: "macos", win32: "windows", linux: "linux" }

/** The platform whose window addon this machine runs, if there is one. */
export function nativePlatform(platform: string = process.platform): NativePlatform | undefined {
  return nativePlatforms[platform]
}

declare const __SUNGLINT_PACKAGED__: boolean

let developmentAddonDirectory: string | undefined

export function setDevelopmentAddonDirectory(directory: string): void {
  developmentAddonDirectory = directory
}

export function getDevelopmentAddonDirectory(): string | undefined {
  return developmentAddonDirectory
}

const macOSBuildMessage =
  "Install @sunglint/native-darwin-<arch> or build the macOS addons with bun --filter @sunglint/native build:metal."

const prebuiltPackageMap: Readonly<Record<string, string>> = {
  "darwin-arm64": "@sunglint/native-darwin-arm64",
  "darwin-x64": "@sunglint/native-darwin-x64",
  "win32-x64": "@sunglint/native-win32-x64",
  "win32-arm64": "@sunglint/native-win32-arm64",
}

export function prebuiltPackageName(platform: string = process.platform, arch: string = process.arch): string | undefined {
  return prebuiltPackageMap[`${platform}-${arch}`]
}

export interface ResolveAddonOptions {
  platform?: string
  arch?: string
  envDir?: string
  developmentDir?: string
  packaged?: boolean
  resolvePackage?: (specifier: string) => string
  localDistDir?: string
}

export function resolveAddonPath(file: string, options: ResolveAddonOptions = {}): string {
  // The constant comes first, so that a packaged build leaves out everything below.
  if (typeof __SUNGLINT_PACKAGED__ !== "undefined" && __SUNGLINT_PACKAGED__ || options.packaged) {
    return join(packagePaths(process.execPath).native, file)
  }

  const devDir = options.developmentDir ?? developmentAddonDirectory
  if (devDir) return join(devDir, file)

  const envDir = options.envDir ?? process.env.SUNGLINT_NATIVE_DIR
  if (envDir) return join(envDir, file)

  const moduleDir = dirname(fileURLToPath(import.meta.url))
  const packageRoot = basename(moduleDir) === "gpu" ? dirname(dirname(moduleDir)) : dirname(moduleDir)
  const localDist = options.localDistDir ?? join(packageRoot, "dist")
  const localPath = join(localDist, file)
  if (existsSync(localPath)) return localPath

  const pkg = prebuiltPackageName(options.platform, options.arch)
  if (pkg) {
    const resolvePkg = options.resolvePackage ?? createRequire(import.meta.url).resolve
    try {
      const pkgManifest = resolvePkg(`${pkg}/package.json`)
      const prebuiltPath = join(dirname(pkgManifest), file)
      if (existsSync(prebuiltPath)) return prebuiltPath
    } catch {
      // Optional prebuilt platform package is not installed; fall through.
    }
  }

  return localPath
}

const windowAddonMessages: Record<NativePlatform, string> = {
  macos: macOSBuildMessage,
  windows: "Install @sunglint/native-win32-<arch> or cross-build the Windows addons with sunglint build --target windows.",
  linux: "Build the Linux window addon with bun --filter @sunglint/native build:linux.",
}

export function loadWindowAddon<P extends NativePlatform>(platform: P): WindowAddons[P] {
  return loadAddon<WindowAddons[P]>(`${platform}.node`, windowAddonMessages[platform])
}

/** The addon that runs the scene engine: the platform's window addon, or the headless `scene.node`. */
export function sceneCoreAddonFile(
  platform: string = process.platform, installed: (file: string) => boolean = file => existsSync(resolveAddonPath(file)),
): string {
  const host = nativePlatform(platform)
  return host && installed(`${host}.node`) ? `${host}.node` : "scene.node"
}

export function loadSceneCoreAddon(): NativeSceneCoreAddon {
  return loadAddon<NativeSceneCoreAddon>(
    sceneCoreAddonFile(),
    "Build the scene engine for this platform with bun --filter @sunglint/native build:scene. It needs Rust and no GPU SDK.",
  )
}

export function loadMetalAddon(): MetalAddon {
  return loadAddon<MetalAddon>("metal.node", macOSBuildMessage)
}

export function loadD3D12Addon(): D3D12Addon {
  return loadAddon<D3D12Addon>(
    "d3d12.node",
    "Install @sunglint/native-win32-<arch> or cross-build the Windows HAL addon with sunglint build --target windows.",
  )
}

export function loadVulkanAddon(): VulkanAddon {
  return loadAddon<VulkanAddon>(
    "vulkan.node",
    "Install @sunglint/native-win32-<arch> or build the Vulkan HAL addon with sh packages/native/scripts/build-hal.sh --vulkan.",
  )
}

function loadAddon<T>(file: string, message: string): T {
  try {
    return loadNodeAddon<T>(resolveAddonPath(file))
  } catch (cause) {
    throw new Error(message, { cause })
  }
}
