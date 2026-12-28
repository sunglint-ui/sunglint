/**
 * Pure TypeScript in-document search and split-pane bidirectional scroll sync helpers
 * for `examples/markdown`.
 *
 * State-machine guarded against feedback oscillation (`editor -> preview -> editor`),
 * O(N) single-pass search with safe match cap for 5 MB+ files, and O(log B) anchor lookup.
 */

import type { MarkdownBlockAnchor } from "@sunglint/components"

export interface DocumentSearchMatch {
  /** 0-based UTF-16 start offset in source text. */
  readonly start: number
  /** 0-based UTF-16 end offset in source text. */
  readonly end: number
  /** 1-based logical line number containing `start`. */
  readonly line: number
}

export interface DocumentSearchResult {
  readonly matches: readonly DocumentSearchMatch[]
  readonly truncated: boolean
}

/**
 * Find case-insensitive occurrences of `query` in `source` in a single linear pass,
 * tracking 1-based line numbers incrementally without allocating split line arrays.
 */
export function findDocumentMatches(
  source: string,
  query: string,
  maxMatches = 2000,
): DocumentSearchResult {
  const needle = query.trim().toLowerCase()
  if (!needle || !source) return { matches: [], truncated: false }

  const haystack = source.toLowerCase()
  const needleLen = needle.length
  const matches: DocumentSearchMatch[] = []
  let line = 1
  let scanFrom = 0
  let pos = 0

  while (pos <= haystack.length - needleLen) {
    const idx = haystack.indexOf(needle, pos)
    if (idx === -1) break
    // Count newlines between `scanFrom` and `idx` to keep line tracking O(N) total.
    for (let i = scanFrom; i < idx; i++) {
      if (haystack.charCodeAt(i) === 10) line++
    }
    scanFrom = idx
    if (matches.length >= maxMatches) {
      return { matches, truncated: true }
    }
    matches.push({ start: idx, end: idx + needleLen, line })
    pos = idx + needleLen
  }

  return { matches, truncated: false }
}

/**
 * Resolve the nearest source line for a preview scroll position given the document's
 * ordered block anchors and the preview ScrollController's current ratio `[0, 1]`.
 */
export function lineForPreviewScrollRatio(
  anchors: readonly MarkdownBlockAnchor[],
  ratio: number,
): number {
  if (anchors.length === 0) return 1
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0
  const idx = Math.min(anchors.length - 1, Math.round(clamped * (anchors.length - 1)))
  return Math.max(1, anchors[idx].startLine)
}

export type SyncSource = "idle" | "editor" | "preview"

export interface ScrollSyncGuard {
  /**
   * Attempt to begin a sync initiated by `origin`.
   * Returns `true` when allowed (not currently suppressed by the opposite pane),
   * and arms suppression against reverse feedback for `cooldownMs`.
   */
  tryAcquire(origin: "editor" | "preview", nowMs?: number): boolean
  /** Current active lock owner for diagnostics/testing. */
  owner(nowMs?: number): SyncSource
  /** Clear any active cooldown immediately (e.g. on document switch). */
  reset(): void
}

/**
 * Hysteresis state machine preventing scroll ping-pong between synchronized editor
 * and preview panes.
 */
export function createScrollSyncGuard(cooldownMs = 160): ScrollSyncGuard {
  let activeOwner: SyncSource = "idle"
  let expiresAt = 0

  const resolveNow = (nowMs?: number) => nowMs ?? Date.now()

  const owner = (nowMs?: number): SyncSource => {
    const now = resolveNow(nowMs)
    if (activeOwner !== "idle" && now >= expiresAt) {
      activeOwner = "idle"
    }
    return activeOwner
  }

  return {
    tryAcquire(origin, nowMs) {
      const now = resolveNow(nowMs)
      const current = owner(now)
      if (current !== "idle" && current !== origin) {
        return false
      }
      activeOwner = origin
      expiresAt = now + cooldownMs
      return true
    },
    owner,
    reset() {
      activeOwner = "idle"
      expiresAt = 0
    },
  }
}
