/**
 * Starlight opens every table of contents with its own "Overview" entry for the page title (`_top`). Pages that also
 * write an `## Overview` heading would list the word twice, so the generated entry gives way to the written one.
 */
export interface TocEntry {
  readonly slug: string
  readonly text: string
  readonly children: readonly TocEntry[]
}

export function dedupeTitleEntry<T extends TocEntry>(items: readonly T[]): T[] {
  const [title, ...rest] = items
  if (title === undefined || title.slug !== "_top") return [...items]
  const wording = title.text.trim().toLowerCase()
  if (!rest.some(item => item.text.trim().toLowerCase() === wording)) return [...items]
  // Sub-headings written before the first section hang off the title entry; keep them.
  return [...(title.children as readonly T[]), ...rest]
}
