import type { DecodedImage, ImageCache, ImageLoader } from "./render/image-cache"
import type { VectorDrawing } from "./render/vector/canvas"
export { layoutChildren, type HostNode, type OverlayNode } from "./runtime/tree-nodes"
export { FineTree, createComponent } from "./runtime/fine-tree"
export {
  compileSubtreeTemplate, encodeSoAHandle, NULL_HANDLE, soaHandleChunk, soaHandleGen, soaHandleSlot,
  SOA_CHANNEL_LAYOUT, SOA_CHANNEL_PAINT, SOA_CHANNEL_TOPOLOGY, SOA_CHANNEL_TRANSFORM, SOA_CHUNK_BYTE_LENGTH,
  SOA_CHUNK_SIZE, SOA_DIRTY_LAYOUT, SOA_DIRTY_PAINT, SOA_DIRTY_TEXT, SOA_DIRTY_TOPOLOGY, SOA_DIRTY_TRANSFORM,
  SOA_GEO_STRIDE, SOA_LAYOUT_STRIDE, SOA_PAINT_STRIDE, SOA_TOPO_STRIDE,
  type CompiledSubtreeTemplate, type SubtreeTemplateNodeSpec,
} from "./runtime/soa-store"
export {
  CMD_APPEND_CHILD, CMD_CLEAR_CHILDREN, CMD_FREE_NODE, CMD_INSERT_BEFORE, CMD_INVALIDATE_ISLAND_METRICS,
  CMD_MARK_DIRTY, CMD_REMOVE_CHILD, CMD_SET_FLEX_BASIS, CMD_SET_GRID_CELL_SPAN, CMD_SET_GRID_SPEC, CMD_SET_HEIGHT_FACTOR,
  CMD_SET_ISLAND_METRICS, CommandRingWriter, createChunkViews, decodeHeapSnapshot, DirectDrawTableSet,
  DirectRecordTable, DRAW_SUMMARY_WORDS, DRAW_TABLE_ANCHORS, DRAW_TABLE_INSTANCES, DRAW_TABLE_ORDER,
  DRAW_TABLE_RECTS, encodeCmdHeader, GRID_TRACK_AUTO, GRID_TRACK_FIXED, GRID_TRACK_FRACTION, HEAP_SNAPSHOT_WORDS,
  hostKindCode, readSharedGeometry,
  SCENE_EVENT_BOUNDS_CHANGED, SCENE_EVENT_NEED_ISLAND_MEASURE,
  SCENE_EVENT_STRIDE_WORDS, TICK_SUMMARY_WORDS, writeSharedHotLayout,
  OVERLAY_FLAG_FILL_HEIGHT, OVERLAY_FLAG_FILL_WIDTH, OVERLAY_FLAG_HAS_ANCHOR, OVERLAY_KIND_ABSOLUTE,
  OVERLAY_KIND_ANCHOR, OVERLAY_KIND_ANCHOR_CUSTOM_POS, OVERLAY_KIND_CENTER, OVERLAY_KIND_POINT,
  OVERLAY_KIND_VIEWPORT, OVERLAY_OUT_WORDS, OVERLAY_PARAMS_WORDS, OVERLAY_SIDE_BOTTOM, OVERLAY_SIDE_LEFT,
  OVERLAY_SIDE_RIGHT, OVERLAY_SIDE_TOP, OV_ANCHOR_H, OV_ANCHOR_W, OV_ANCHOR_X, OV_ANCHOR_Y, OV_FLAGS, OV_GAP,
  OV_KIND, OV_MARGIN, OV_MAX_HEIGHT, OV_OUT_AREA_H, OV_OUT_AREA_W, OV_OUT_AREA_X, OV_OUT_AREA_Y, OV_OUT_PANEL_H,
  OV_OUT_PANEL_W, OV_OUT_PANEL_X, OV_OUT_PANEL_Y, OV_P0, OV_P1, OV_TARGET_H, OV_TARGET_W, OV_TARGET_X, OV_TARGET_Y,
  ST_AXIS, ST_MODE, ST_OUT_NATURAL_H, ST_OUT_PAINT_H, ST_OUT_PRIMARY, ST_OUT_SECONDARY, ST_P0, ST_P1, ST_P2,
  SUBTREE_AXIS_HEIGHT, SUBTREE_AXIS_NONE, SUBTREE_AXIS_WIDTH, SUBTREE_MODE_IDEAL_WIDTH, SUBTREE_MODE_MEASURE,
  SUBTREE_MODE_PLACE, SUBTREE_OUT_WORDS, SUBTREE_PARAMS_WORDS,
  COMP_STATE_OUT_WORDS, HIT_FILTER_ANY, HIT_FILTER_CONTEXT_MENU, HIT_FILTER_DRAG_REGION, HIT_FILTER_POINTER,
  HIT_FILTER_SCROLL, LOCATE_OUT_WORDS, PRES_FLAG_BACKFACE_CULLED, PRES_FLAG_BOX_NONE, PRES_FLAG_CLIP,
  PRES_FLAG_COMPOSITION, PRES_FLAG_EXPLICIT_Z, PRES_FLAG_HIDDEN, PRES_FLAG_HIT_CONTEXT_MENU, PRES_FLAG_HIT_DRAG_REGION,
  PRES_FLAG_HIT_POINTER, PRES_FLAG_HIT_SCROLL, PRES_FLAG_HIT_SURFACE, PRES_FLAG_POINTER_NONE, PRES_FLAG_SCROLL,
  PRES_FLAG_SPATIAL_TRACK, PRES_FLAG_STICKY_BOTTOM, PRES_FLAG_STICKY_TOP, PRES_FLAG_TRANSFORM, PRES_FLAG_VISIBLE,
  PRES_FLAG_ZERO_OPACITY, SPATIAL_FLAG_HAS_VISIBLE, SPATIAL_FLAG_HIDDEN, SPATIAL_FLAG_HIT_BLOCKED,
  SPATIAL_FLAG_INVERTIBLE, SPATIAL_FLAG_PURE_TRANSLATE, SPATIAL_FLAG_SELF_BOX_NONE, SPATIAL_OUT_WORDS, WORLD_BOUNDS_OUT_WORDS,
  type CommandCommitResult, type ComputedNodeGeometry, type EncodableGridTrack, type HotLayoutSpecInput,
  type SceneChunkViews, type SceneDirectDrawResult, type SceneHeapSnapshot, type SceneTickResult,
  type SharedSceneBackend,
} from "./runtime/shared-scene-bridge"
export {
  WasmSceneCore, createDefaultSharedSceneBackend, defaultSceneWasmUrl, loadDefaultWasmSceneModule, setDefaultWasmSceneModule,
  type SceneWasmSource, type WasmSceneExports,
} from "./runtime/scene-wasm"
export {
  isBuiltInRustContainer, isOpaqueIslandNode, mirrorSharedGeometryToTree,
  releaseSharedHandles, runSharedBackendLayout, runSharedDirectDrawFrame, runSharedOverlayLayout,
  runSharedSubtreeIdealWidth, runSharedSubtreeMeasure, runSharedSubtreePlace, SharedCutoverState,
  type SharedDirectDrawFrameResult, type SharedLayoutRunResult, type SharedOverlayLayoutResult,
} from "./runtime/shared-layout-cutover"
export type { ContextScope } from "./runtime/context"
export { createHostBinding } from "./runtime/primitives"
export { Observation, captureContext, runWithContext, type ContextSnapshot } from "./runtime/reactive"
export { StateStorage, StorageContext, type StorageBackend } from "./runtime/storage"
export {
  ClipboardContext, ClipboardError, createMemoryClipboard, readImageDimensions, validateClipboardImageInput,
  type Clipboard, type ClipboardErrorCode, type ClipboardImage, type MemoryClipboard, type MemoryClipboardOptions,
} from "./runtime/clipboard"
export {
  LocaleContext, createLocale, detectSystemLocale, localeDirection, matchLocale, resolveLocaleInfo,
  type LocaleInfo,
} from "./runtime/locale"
export {
  SafeAreaContext, WindowControlsAlignmentContext, createSafeArea, emptySafeArea, emptyTitleBarInsets, reserveTitleBarHeight, sameSafeArea,
  type WindowControlsAlignmentHost,
} from "./runtime/safe-area"
export { CustomPassContext, ThemeContext, type CustomPassHost } from "./runtime/context"
export { createLayout } from "./layout/engine"
export { dimension, hasBoxPaint, isContainer, type HostSpec, type ParagraphSpecProps, type TextRun } from "./runtime/views"
export {
  readPointerState, type DragPayloadItem, type DropEffect, type DroppedFile, type GestureStreamPhase, type KeyInputEvent,
  type PointerButton, type PointerCoalescedSample, type PointerCursor, type PointerState, type PointerType,
  type ScrollUnit, type WheelSampleMeta,
} from "./input/events"
export type { TrackpadGestureSample } from "./input/trackpad-gesture-session"
export { SceneFocus, type FocusConnection, type FocusInteraction, type FocusTarget } from "./input/focus"
export { dispatchShortcuts, readShortcuts } from "./input/shortcuts"
export type { DragOverPayload, DropPayload, HitPathEntry, PointerTarget, SceneInteraction } from "./input/interaction"
export { PointerSession, type PointerSample } from "./input/pointer-session"
export {
  bindTextInputHost, textInputCaretBounds, textInputPaste, textInputTab, type TextEditorTarget, type TextInputCommand,
  type TextInputConnection, type TextInputHost, type TextInputPreedit, type TextInputStreamConnection,
  type TextInputStreamTarget, type TextInputTarget, type TextInputUpdate,
} from "./input/text-input"
export type { ViewConnection, ViewHost } from "./runtime/host"
export { colorChannels, packColorU32 } from "./render/color"
export { FrameDegradationController, type DegradationOptions, type QualityTier } from "./render/degradation"
export { AnimationSampler, sampleAnimation } from "./render/animation"
export {
  defaultFont, equalRunMetrics, prefixAdvances, type EditorLineBreak, type EditorTextServices,
  type LineBox, type ParagraphCache, type ParagraphFragment, type ParagraphLine, type PlainTextProps, type TextCache,
  type TextLayoutEngine, type TextLine,
} from "./text/layout"
export { hasNonWhitespace, hasTextInk, inkX, paragraphLineOffset, cellBox } from "./text/paragraph-geometry"
export {
  baseLevel, needsBidi, reorderRuns, resolveBidi, trailingStart,
  type BidiCache, type BidiLayout, type ResolvedDirection, type TextDirection,
} from "./text/bidi"
export { completeBreak, sourceAfter } from "./text/source-offsets"
export { graphemeEnds } from "./text/editor-layout"
export { ParagraphSelection } from "./text/paragraph-selection"
export { createScene, type FrameStats, type MountedScene, type SceneInput, type SceneOptions, type SceneTree } from "./runtime/scene"
export {
  AnnouncerContext,
  type AccessibilityAction, type AccessibilityNode, type Announcer, type LiveAnnouncement, type LiveRegionPoliteness,
} from "./runtime/accessibility"
export {
  batchScissor, emptyUniformTable, isCustomPassBackend, type Batch, type Clip, type CustomPass, type CustomPassBackend,
  type CustomPassHandle, type LayeredBatches, type OverlayLayerFrame, type OverlaySurfaceState, type PaintTables, type RecordTable,
  type FrameDamage, type RenderFrame, type ScenePresenter, type StorageBufferBackend, type UploadStats,
} from "./render/presenter"
export { gpuInteger, readbackRange, storageTextureFormatCode } from "./render/gpu-device"
export {
  customPassTopologyCode, packCustomPassConfig, type CustomPassDrawConfig, type CustomPassShader, type CustomPassTopology,
} from "./render/custom-pass"
export {
  MAX_BACKDROP_DISPLACEMENT_LOGICAL, hashShaderKey, lookupBackdropShader, lookupPaintShader,
  registeredBackdropShaders, registeredPaintShaders,
  type BackdropPaint, type BackdropShader, type PaintShader, type ShaderBinding, type ShaderPaint,
} from "./render/shader-paint"
export {
  builtinBlurShader, builtinGlassShader, lookupEffect, registerEffect, registeredEffects,
  resolveBackdropEffectBinding, resolvePaintEffectBinding,
  type EffectParamValue, type EffectSpec, type EffectStage, type RegisteredBackdropEffect,
  type RegisteredEffect, type RegisteredPaintEffect, type ResolvedBackdropEffect,
} from "./render/effects"
export {
  FrameSubmission, completeSubmission, disposedSubmissionState, initialSubmissionState, invalidateSubmissionSurface,
  packPhysicalDamageRects, planSubmission, sameSurfaceSignature,
  type SubmissionOutcome, type SubmissionPlan, type SubmissionPlanInput, type SubmissionReceipt, type SubmissionState, type SurfaceSignature,
} from "./render/submission-state"
export {
  Composition, Compositor, isComposite, isBackdrop, isCustomPass, compositeShader, passScissor, publishBatches, batchPublication, publishedBatchClips, samplesContentBackdrop,
  type CompositeCommand, type CompositeFrame, type CompositeSegment, type CompositePass, type CompositeViewport, type CustomPassCommand,
} from "./render/compositor"
export {
  PackedGlyphBuffer,
  type CachedTexture, type FragmentPaint, type ImagePlacement, type ImageSample, type ImageTextures, type LineTextures, type TextLineCommand, type PaintImage,
} from "./render/resources"
export { ImageCache, fitImage, type DecodedImage, type ImageLoader } from "./render/image-cache"
export {
  VideoContext, clampSeekSeconds, clampVolume, createMemoryVideoHost, createVideoEvents, sameVideoState, validatePlaybackRate,
  type MemoryVideoHost, type MemoryVideoPlayer, type VideoEventBus, type VideoEventSource, type VideoHost,
  type VideoPlaybackEvent, type VideoPlayer, type VideoPlayerEvents, type VideoPlayerOptions, type VideoSource,
  type VideoState, type VideoStatus,
} from "./runtime/video"
export { UrlResources } from "./runtime/url-resources"
export { ResourcePolicyContext, type ResourcePolicy } from "./runtime/resource-policy"
export function createVectorImages(
  cache: ImageCache,
  upload: (width: number, height: number, drawing: VectorDrawing) => ReturnType<DecodedImage["upload"]>,
) {
  const decoded = (drawing: VectorDrawing): DecodedImage => ({
    width: drawing.width,
    height: drawing.height,
    upload: (width, height) => upload(width, height, drawing),
  })
  return {
    decoded,
    vector(drawing: VectorDrawing) {
      return cache.get("vector:" + JSON.stringify(drawing), true, finish => finish(decoded(drawing)))
    },
    svg(markup: string, load: ImageLoader) {
      return cache.get("svg:" + markup, true, load)
    },
  }
}
export { multiplyAffine, type Affine, type PathCommand, type ResolvedGradient, type VectorDrawing } from "./render/vector/canvas"
export { pathBounds as vectorPathBounds } from "./render/vector/geometry"
export { vectorMeshShader, vectorVertexFloats } from "./render/vector/shader"
export type { VectorMesh } from "./render/vector/mesh"
export {
  default as quadShader, backdropHorizontalShader, backdropShader, quadBackdropShader, quadKindBits, quadLayerMask,
  quadPaintShader, quadRecordWords, webGl2BackdropShader, webGl2QuadShader,
} from "./render/quads"
export { maxCachedTextLength, PreparedEntries } from "./text/prepared-cache"
export { TextRunCache } from "./text/run-cache"
export { DecimalRuns, isShortDecimal, type DecimalSource, type ShapedGlyphRun } from "./text/decimal-runs"
export { isWordComposable, WordRun, WordRuns, type ShapedWordPlan, type WordSource } from "./text/word-runs"
export { LineExtents, type GlyphMetrics } from "./text/metrics"
export { GlyphRenderer } from "./render/text/glyph-renderer"
export { ClusterLayout } from "./text/cluster-layout"
export { ClusterRenderer, type ClusterPaint } from "./render/text/cluster-renderer"
export { TextureAtlas, type AtlasRegion } from "./render/texture-atlas"
