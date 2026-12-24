/** Project a consumed boundary out of a CRLF pair, including pairs split across styled items. */
export function completeBreak(text: string, end: number): number {
  return text.charCodeAt(end - 1) === 13 && text.charCodeAt(end) === 10 ? end + 1 : end
}

export function sourceAfter(text: string, offset: number, end: number, grapheme: string, collapseSpaces: boolean): number {
  let at = offset
  while (at < end && text[at] === "\u00ad") at++
  if (grapheme === " " && collapseSpaces) {
    let next = at
    while (next < end && /[ \t\r\n\f]/.test(text[next])) next++
    if (next > at) return next
  }
  // Prefer a literal hyphen to a suppressed discretionary one. Only a break can paint the latter.
  if (at + grapheme.length <= end && text.startsWith(grapheme, at)) return at + grapheme.length
  if (grapheme === "-" && at !== offset) return at
  const index = text.slice(offset, end).indexOf(grapheme)
  return index < 0 ? offset : offset + index + grapheme.length
}
