export interface Match {
  readonly start: number
  readonly end: number
}

/** More matches than this are of no use to a person, and each one costs time to draw. */
export const maxMatches = 5000

/** Every place where `query` occurs. Capital letters count only if the query has some. */
export function findMatches(text: string, query: string): readonly Match[] {
  if (!query) return []
  const source = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const matches: Match[] = []
  for (const { index, 0: found } of text.matchAll(new RegExp(source, query === query.toLowerCase() ? "giu" : "gu"))) {
    matches.push({ start: index, end: index + found.length })
    if (matches.length === maxMatches) break
  }
  return matches
}
