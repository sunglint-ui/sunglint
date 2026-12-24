/**
 * Each source names the obligations it adds, so joining work loses only the
 * history of which producer requested it. No code may test for a source by
 * intersecting with its composite value. Query the consumers below instead.
 */
export const Surface = { Content: 1, Overlay: 2 } as const
const { Content: content, Overlay: overlay } = Surface
const activeOverlay = 1 << 2
const geometry = 1 << 3
const fullDamage = 1 << 4
const both = content | overlay

export const FrameWork = {
  None: 0,
  Scale: both | fullDamage,
  Viewport: content | activeOverlay,
  OverlayViewport: overlay | geometry,
  Background: content | fullDamage,
  ForcedPresent: both | fullDamage,
  Layout: content | geometry,
  SyncRoot: content | geometry,
  ContentAnchors: content | geometry,
  OverlayAnchors: overlay | geometry,
  ContentPlacements: content | geometry,
  OverlayPlacements: overlay | geometry,
  OverlaySync: overlay | geometry,
  ContentSelection: content | geometry | fullDamage,
  OverlaySelection: overlay | geometry,
  ContentPaint: content,
  OverlayPaint: overlay,
  ContentPresentation: content,
  OverlayPresentation: overlay,
  OverlaySurface: overlay,
} as const

export type FrameWork = number

export function joinWork(a: FrameWork, b: FrameWork): FrameWork {
  return a | b
}

export function needsGeometry(work: FrameWork): boolean {
  return (work & geometry) !== 0
}

/** Unconditional damage, independent of the layout guard or a particular paint footprint. */
export function needsFullDamage(work: FrameWork): boolean {
  return (work & fullDamage) !== 0
}

/** Resolve physical targets once. Rejection retains exactly the targets of the attempted submission. */
export function requiredSurfaces(work: FrameWork, overlayActive: boolean | "shared"): FrameWork {
  if (overlayActive === "shared") return work === FrameWork.None ? FrameWork.None : content
  return (work & both) | (overlayActive && (work & activeOverlay) ? overlay : 0)
}
