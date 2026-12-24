import { createFontRequester } from "./fonts"
import { createPureWebText, type WebTextEngine } from "./web-text-engine"

export { createPureWebText, type WebTextEngine } from "./web-text-engine"
export { TwoGenLineCache, type TwoGenBucket, type TwoGenCacheOptions } from "./two-gen-cache"
export { MeasurementCache } from "./measurement-cache"
export type { CanvasMeasureContext, FontRequest, MeasurementBatches, MetricRequest, ParagraphMeasure } from "./metrics"

export function createWebText(fonts: FontFaceSet): WebTextEngine {
  return createPureWebText(
    () => new OffscreenCanvas(1, 1).getContext("2d"),
    createFontRequester(fonts),
  )
}
