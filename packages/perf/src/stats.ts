/** Summaries that stay meaningful with noisy frame times: medians and tails, never means alone. */

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((a, b) => a - b)
  const at = (sorted.length - 1) * q
  const low = Math.floor(at)
  const high = Math.ceil(at)
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low)
}

export const median = (values: readonly number[]) => quantile(values, 0.5)

/** One metric across all rounds of a scene. */
export interface MetricSummary {
  /** Median of the per-round medians. */
  median: number
  /** Median of the per-round 90th percentiles. */
  p90: number
  /** Lowest and highest per-round median: the run's own noise band. */
  spread: [number, number]
  roundMedians: number[]
  roundP90s: number[]
}

export function summarize(rounds: readonly (readonly number[])[]): MetricSummary | undefined {
  const used = rounds.filter(round => round.length > 0)
  if (used.length === 0) return undefined
  return fromRounds(used.map(median), used.map(round => quantile(round, 0.9)))
}

function fromRounds(roundMedians: number[], roundP90s: number[]): MetricSummary {
  return {
    median: median(roundMedians), p90: median(roundP90s),
    spread: [Math.min(...roundMedians), Math.max(...roundMedians)], roundMedians, roundP90s,
  }
}

/** Combine the rounds of repeated runs of one scene. */
export function pool(summaries: readonly (MetricSummary | undefined)[]): MetricSummary | undefined {
  const present = summaries.filter((summary): summary is MetricSummary => summary !== undefined)
  if (present.length === 0) return undefined
  return fromRounds(present.flatMap(summary => summary.roundMedians), present.flatMap(summary => summary.roundP90s))
}
