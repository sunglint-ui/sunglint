import type { MarkdownInline } from "@sunglint/components/markdown/parser"

const AUTOLINK_RE = /(^|[\s(*_~[])((?:https?:\/\/|www\.)[^\s<>]+)/gi
const TRAILING_PUNCT_RE = /[?!.,:*_~'"]+$/

function trimAutolinkUrl(raw: string): string {
  let url = raw
  while (url.length > 0) {
    const before = url
    url = url.replace(TRAILING_PUNCT_RE, "")
    // Trim unbalanced trailing `)` or `]`.
    if (url.endsWith(")")) {
      let open = 0
      let close = 0
      for (let i = 0; i < url.length; i++) {
        if (url[i] === "(") open++
        else if (url[i] === ")") close++
      }
      if (close > open) url = url.slice(0, -1)
    }
    if (url.endsWith("]")) {
      let open = 0
      let close = 0
      for (let i = 0; i < url.length; i++) {
        if (url[i] === "[") open++
        else if (url[i] === "]") close++
      }
      if (close > open) url = url.slice(0, -1)
    }
    if (url === before) break
  }
  return url
}

export function splitAutolinksInText(text: string): MarkdownInline[] | null {
  if (!text.includes("http") && !text.includes("www.") && !text.includes("HTTP") && !text.includes("WWW.")) {
    return null
  }
  AUTOLINK_RE.lastIndex = 0
  let match = AUTOLINK_RE.exec(text)
  if (!match) return null

  const out: MarkdownInline[] = []
  let cursor = 0

  while (match) {
    const prefix = match[1]
    const rawCandidate = match[2]
    const urlStart = match.index + prefix.length
    const clean = trimAutolinkUrl(rawCandidate)

    // Validate minimum domain structure (must contain a dot after protocol / www.).
    const isValid = clean.length >= 6 && (
      /^https?:\/\/[^/\s.]+\.[^/\s]+/i.test(clean) ||
      /^www\.[^/\s.]+\.[^/\s]+/i.test(clean)
    )

    if (isValid) {
      if (urlStart > cursor) {
        out.push({ type: "text", value: text.slice(cursor, urlStart) } as MarkdownInline)
      }
      const href = /^www\./i.test(clean) ? `https://${clean}` : clean
      out.push({
        type: "link",
        url: href,
        children: [{ type: "text", value: clean } as MarkdownInline],
      } as MarkdownInline)
      cursor = urlStart + clean.length
      AUTOLINK_RE.lastIndex = cursor
    }

    match = AUTOLINK_RE.exec(text)
  }

  if (out.length === 0) return null
  if (cursor < text.length) {
    out.push({ type: "text", value: text.slice(cursor) } as MarkdownInline)
  }
  return out
}
