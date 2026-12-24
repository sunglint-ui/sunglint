import { createPureWebText, type WebTextEngine } from "../../web/src/text/web-text-engine"
import type { CanvasMeasureContext, FontRequest, MeasurementBatches } from "../../web/src/text/metrics"

export type { CanvasMeasureContext, FontRequest, MeasurementBatches, WebTextEngine as WasmWebTextEngine }

export function createTestWasmWebText(
  createMeasureContext: () => CanvasMeasureContext | null,
  requestFont?: FontRequest,
  getLocale?: () => string,
  batches?: MeasurementBatches,
): WebTextEngine {
  return createPureWebText(createMeasureContext, requestFont, getLocale, batches)
}
