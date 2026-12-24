import type { Bounds, Size } from "../runtime/views"
import { Surface } from "../runtime/invalidation"
import { samplesContentBackdrop } from "./compositor"
import type { PaintTables, RenderFrame, UploadStats } from "./presenter"

/** The projection of one physical target, including its logical origin and clear color. */
export interface SurfaceSignature {
  readonly pixelWidth: number
  readonly pixelHeight: number
  readonly logicalWidth: number
  readonly logicalHeight: number
  readonly originX?: number
  readonly originY?: number
  readonly clearR: number
  readonly clearG: number
  readonly clearB: number
  readonly clearA: number
}

/** Committed facts survive rejection. Replay obligations describe storage that may have been overwritten. */
export type SubmissionState =
  | {
      readonly kind: "active"
      readonly uploadAll: boolean
      readonly repaint: number
      readonly backdropContentAvailable: boolean
      readonly committedSurface?: SurfaceSignature
      readonly committedOverlay?: SurfaceSignature
      readonly generation: number
    }
  | { readonly kind: "disposed" }

export const initialSubmissionState: SubmissionState = {
  kind: "active", uploadAll: true, repaint: 0, backdropContentAvailable: false, generation: 0,
}

export const disposedSubmissionState: SubmissionState = { kind: "disposed" }

export function sameSurfaceSignature(a: SurfaceSignature | undefined, b: SurfaceSignature): boolean {
  return a !== undefined &&
    a.pixelWidth === b.pixelWidth && a.pixelHeight === b.pixelHeight &&
    a.logicalWidth === b.logicalWidth && a.logicalHeight === b.logicalHeight &&
    (a.originX ?? 0) === (b.originX ?? 0) && (a.originY ?? 0) === (b.originY ?? 0) &&
    a.clearR === b.clearR && a.clearG === b.clearG && a.clearB === b.clearB && a.clearA === b.clearA
}

export interface SubmissionPlanInput {
  readonly useLayered: boolean
  readonly contentDirty: boolean
  readonly overlayDirty?: boolean
  readonly overlayUsesBackdrop: boolean
  readonly tablesChanged: boolean
  readonly surface: SurfaceSignature
  readonly overlaySurface?: SurfaceSignature
}

export interface SubmissionPlan {
  readonly input: SubmissionPlanInput
  readonly uploadAll: boolean
  readonly renderContent: boolean
  readonly renderOverlay: boolean
  readonly sameCommittedSurface: boolean
  readonly reuseOverlay: boolean
  /** Install before destructive uploads. This is also the fallback if the attempt is interrupted. */
  readonly pendingState: SubmissionState
}

export function planSubmission(state: SubmissionState, input: SubmissionPlanInput): SubmissionPlan {
  if (state.kind === "disposed") {
    return { input, uploadAll: true, renderContent: false, renderOverlay: false,
      sameCommittedSurface: false, reuseOverlay: false, pendingState: state }
  }
  const uploadAll = state.uploadAll || input.tablesChanged
  const validContent = !(state.repaint & Surface.Content) && !input.tablesChanged &&
    sameSurfaceSignature(state.committedSurface, input.surface)
  const validOverlay = !(state.repaint & Surface.Overlay) && !input.tablesChanged &&
    input.overlaySurface !== undefined && sameSurfaceSignature(state.committedOverlay, input.overlaySurface)
  const renderContent = !input.useLayered || input.contentDirty || !validContent ||
    (input.overlayUsesBackdrop && !state.backdropContentAvailable)
  const renderOverlay = input.useLayered && (input.overlayDirty === true ||
    (input.overlaySurface ? !validOverlay : state.committedOverlay !== undefined) ||
    (input.overlayUsesBackdrop && renderContent) || Boolean(state.repaint & Surface.Overlay))
  return {
    input, uploadAll, renderContent, renderOverlay,
    sameCommittedSurface: !uploadAll && validContent,
    reuseOverlay: input.overlayUsesBackdrop && renderContent && !uploadAll && validContent && validOverlay &&
      !input.overlayDirty && state.backdropContentAvailable,
    pendingState: {
      ...state, uploadAll: true,
      repaint: state.repaint | (renderContent ? Surface.Content : 0) | (renderOverlay ? Surface.Overlay : 0),
    },
  }
}

export type SubmissionOutcome =
  | { readonly kind: "rejected" }
  | {
      readonly kind: "committed"
      readonly renderContent: boolean
      readonly surface: SurfaceSignature
      readonly overlaySurface?: SurfaceSignature
      readonly overlayUsesBackdrop: boolean
      readonly overlaySamplesBackdrop: boolean
      /** Some backends always keep a readable content framebuffer. */
      readonly retainsContent?: boolean
    }

export function completeSubmission(state: SubmissionState, outcome: SubmissionOutcome): SubmissionState {
  if (state.kind === "disposed") return state
  if (outcome.kind === "rejected") return state.uploadAll ? state : { ...state, uploadAll: true }
  return {
    kind: "active", uploadAll: false, repaint: 0,
    committedSurface: outcome.renderContent ? outcome.surface : state.committedSurface,
    committedOverlay: outcome.overlaySurface,
    backdropContentAvailable: outcome.retainsContent === true || (outcome.overlayUsesBackdrop &&
      (outcome.renderContent ? outcome.overlaySamplesBackdrop : state.backdropContentAvailable)),
    generation: state.generation + 1,
  }
}

type Invalidation = "layered-toggle" | "overlay-surface" | "context-restored" | "dispose"

export function invalidateSubmissionSurface(state: SubmissionState, event: Invalidation): SubmissionState {
  if (state.kind === "disposed") return state
  if (event === "dispose") return disposedSubmissionState
  return {
    ...state,
    uploadAll: state.uploadAll || event === "context-restored",
    repaint: state.repaint | Surface.Overlay | (event === "overlay-surface" ? 0 : Surface.Content),
    backdropContentAvailable: false,
  }
}

function projection(size: Readonly<Size>, scale: number, clear: RenderFrame["clearColor"],
  maxWidth: number, maxHeight: number, origin?: Readonly<Bounds>): SurfaceSignature {
  return {
    pixelWidth: Math.max(1, Math.min(maxWidth, Math.round(size.width * scale))),
    pixelHeight: Math.max(1, Math.min(maxHeight, Math.round(size.height * scale))),
    logicalWidth: size.width, logicalHeight: size.height, originX: origin?.x ?? 0, originY: origin?.y ?? 0,
    clearR: clear[0], clearG: clear[1], clearB: clear[2], clearA: clear[3],
  }
}

export interface SubmissionReceipt {
  readonly stats: UploadStats
  /** Internal cache publications. Neither operation may call host code or throw. */
  readonly content?: { commit(): void }
  readonly overlay?: { commit(): void }
  readonly overlaySamplesBackdrop?: boolean
  readonly retainsContent?: boolean
}

interface SubmissionCache {
  invalidate(): void
  /** Encoded commands can survive a change to sampled pixels. */
  invalidateCaptures?(): void
}

/** One exclusive attempt per presenter. Only its exact pending state can publish the receipt. */
export class FrameSubmission {
  private state = initialSubmissionState
  private tables?: PaintTables
  private busy = false

  constructor(
    private readonly issue: (frame: RenderFrame, plan: SubmissionPlan) => SubmissionReceipt | undefined,
    private readonly contentCache?: SubmissionCache,
    private readonly overlayCache?: SubmissionCache,
  ) {}

  get disposed(): boolean { return this.state.kind === "disposed" }

  /** A host callback may replace the target or dispose it during staging. */
  isCurrent(plan: SubmissionPlan): boolean {
    return this.busy && this.state === plan.pendingState
  }

  invalidate(event: Invalidation): void {
    if (this.disposed) return
    this.state = invalidateSubmissionSurface(this.state, event)
    if (event !== "overlay-surface") this.contentCache?.invalidate()
    this.overlayCache?.invalidate()
    if (this.disposed || event === "context-restored") this.tables = undefined
  }

  render(frame: RenderFrame, layered: boolean, maxWidth: number, maxHeight = maxWidth): UploadStats | undefined {
    if (this.disposed || this.busy) return
    this.busy = true
    try {
      const before = this.state
      const { size, scale, tables, clearColor } = frame
      const overlay = layered ? frame.overlay : undefined
      const surface = projection(size, scale, clearColor, maxWidth, maxHeight)
      const overlaySurface = overlay?.active
        ? projection(overlay.bounds, scale, overlay.clearColor, maxWidth, maxHeight, overlay.bounds)
        : undefined
      const overlayUsesBackdrop = Boolean(overlay?.active && samplesContentBackdrop(overlay.batches))
      const plan = planSubmission(before, {
        surface, overlaySurface, overlayUsesBackdrop, useLayered: Boolean(overlay),
        contentDirty: frame.contentDirty !== false, overlayDirty: overlay?.dirty, tablesChanged: this.tables !== tables,
      })
      if (this.state !== before) return
      this.state = plan.pendingState
      if (plan.input.tablesChanged) {
        this.contentCache?.invalidate()
        this.overlayCache?.invalidate()
      } else if (overlayUsesBackdrop && plan.renderContent && this.overlayCache) {
        if (this.overlayCache.invalidateCaptures) this.overlayCache.invalidateCaptures()
        else this.overlayCache.invalidate()
      }
      const receipt = this.issue(frame, plan)
      if (!receipt || !this.isCurrent(plan)) return
      receipt.content?.commit()
      receipt.overlay?.commit()
      this.tables = tables
      this.state = completeSubmission(this.state, {
        kind: "committed", renderContent: plan.renderContent, surface, overlaySurface, overlayUsesBackdrop,
        overlaySamplesBackdrop: receipt.overlaySamplesBackdrop ?? overlayUsesBackdrop, retainsContent: receipt.retainsContent,
      })
      return receipt.stats
    } finally {
      this.busy = false
    }
  }
}

/**
 * Pack clipped, padded physical damage rects into `target` starting at `offset` (4 u32s per rect).
 * Enforces BOTH per-rect positivity AND the **total summed area** budget across all damage rects.
 * Returns the number of packed rects, or `0` to fall back to a full-frame redraw.
 */
export function packPhysicalDamageRects(
  target: Uint32Array,
  offset: number,
  dirtyRect: Readonly<Bounds>,
  dirtyRects: readonly Readonly<Bounds>[] | undefined,
  maxDamageRects: number,
  pixelWidth: number,
  pixelHeight: number,
  logicalWidth: number,
  logicalHeight: number,
  paddingPx: number,
  maxAreaRatio = 0.65,
): number {
  const sx = pixelWidth / logicalWidth
  const sy = pixelHeight / logicalHeight
  const regions = dirtyRects && dirtyRects.length > 1 && dirtyRects.length <= maxDamageRects ? dirtyRects : undefined
  const count = regions?.length ?? 1
  const areaBudget = pixelWidth * pixelHeight * maxAreaRatio
  let totalArea = 0
  for (let i = 0; i < count; i++) {
    const rect = regions ? regions[i] : dirtyRect
    const x = Math.max(0, Math.floor(rect.x * sx) - paddingPx)
    const y = Math.max(0, Math.floor(rect.y * sy) - paddingPx)
    const w = Math.min(pixelWidth, Math.ceil((rect.x + rect.width) * sx) + paddingPx) - x
    const h = Math.min(pixelHeight, Math.ceil((rect.y + rect.height) * sy) + paddingPx) - y
    const area = w * h
    totalArea += area
    if (!(w > 0 && h > 0 && totalArea < areaBudget)) {
      return 0
    }
    const at = offset + i * 4
    target[at] = x
    target[at + 1] = y
    target[at + 2] = w
    target[at + 3] = h
  }
  return count
}
