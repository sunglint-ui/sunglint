import type { Bounds } from "@sunglint/ui"

export type TextureUploadSource = OffscreenCanvas | HTMLVideoElement

export interface TexturePresenter {
  readonly maxTextureDimension2D: number
  readonly maxTextureArrayLayers: number
  createTexture(width: number, height: number, layers?: number): number
  growTextureArray(id: number, layers: number): void
  writeTexture(id: number, source: TextureUploadSource, bounds?: Bounds, layer?: number, sourceOrigin?: { x: number; y: number }): void
  uploadTexture(source: OffscreenCanvas): number
  releaseTexture(id: number): void
}
