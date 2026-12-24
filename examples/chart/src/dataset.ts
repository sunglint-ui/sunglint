import type { ChartDomain } from "@sunglint/components"

export const SAMPLE_COUNT = 100_000
/** Float64 Unix ms timestamps to exercise origin-shifted GPU X storage. */
export const EPOCH_START = 1_732_900_000_000
/** 100 Hz telemetry (1,000 seconds total). */
export const STEP_MS = 10
export const MAX_BINS = 1024
export const Y_DOMAIN: ChartDomain = [-1.35, 1.45]
export const LOAD_DOMAIN: ChartDomain = [0, 100]
export const SPIKE_INDEX = 50_000
export const GAP_START_INDEX = 72_000
export const GAP_END_INDEX = 72_400

export interface TelemetryDataset {
  readonly x: Float64Array
  readonly primary: Float32Array
  readonly secondary: Float32Array
  readonly bandLo: Float32Array
  readonly bandHi: Float32Array
  readonly load: Float32Array
  readonly fullDomain: ChartDomain
}

export function buildTelemetryDataset(): TelemetryDataset {
  const x = new Float64Array(SAMPLE_COUNT)
  const primary = new Float32Array(SAMPLE_COUNT)
  const secondary = new Float32Array(SAMPLE_COUNT)
  const bandLo = new Float32Array(SAMPLE_COUNT)
  const bandHi = new Float32Array(SAMPLE_COUNT)
  const load = new Float32Array(SAMPLE_COUNT)

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    x[i] = EPOCH_START + i * STEP_MS
    const t = i / SAMPLE_COUNT
    const carrier = Math.sin(i * 0.00065) * 0.45 + Math.cos(i * 0.0041) * 0.22
    const ripple = Math.sin(i * 0.037) * 0.11 + Math.sin(i * 0.19) * 0.04
    const p = carrier + ripple
    const spread = 0.14 + 0.08 * Math.abs(Math.sin(t * Math.PI * 6))
    primary[i] = p
    secondary[i] = -Math.sin(i * 0.00095) * 0.36 + Math.cos(i * 0.023) * 0.14 - 0.1
    bandLo[i] = p - spread
    bandHi[i] = p + spread

    const spikeProximity = Math.exp(-Math.pow((i - SPIKE_INDEX) / 1400, 2))
    const baseLoad = 36 + 22 * Math.sin(i * 0.00042 + 0.5) + 9 * Math.cos(i * 0.0033) + 4 * Math.sin(i * 0.05)
    load[i] = Math.max(4, Math.min(98, baseLoad + spikeProximity * 44))
  }

  // Single-sample vertical spike at exact midpoint to demonstrate M4 GPU compute spike preservation.
  primary[SPIKE_INDEX] = 1.32
  bandHi[SPIKE_INDEX] = 1.38
  load[SPIKE_INDEX] = 96

  // Intentional NaN telemetry dropout to demonstrate clean gap breaks.
  for (let i = GAP_START_INDEX; i < GAP_END_INDEX; i++) {
    primary[i] = Number.NaN
    bandLo[i] = Number.NaN
    bandHi[i] = Number.NaN
    load[i] = Number.NaN
  }

  return {
    x,
    primary,
    secondary,
    bandLo,
    bandHi,
    load,
    fullDomain: [x[0]!, x[SAMPLE_COUNT - 1]!],
  }
}

let cachedDataset: TelemetryDataset | undefined

export function getTelemetryDataset(): TelemetryDataset {
  return (cachedDataset ??= buildTelemetryDataset())
}

export function formatElapsedSeconds(ms: number): string {
  const sec = (ms - EPOCH_START) / 1000
  return sec >= 100 ? `${sec.toFixed(0)}s` : `${sec.toFixed(2)}s`
}
