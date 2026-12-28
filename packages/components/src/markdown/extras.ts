import type { MarkdownBlock, MarkdownInline } from "./parser"

// ---------------------------------------------------------------------------
// 1. Heading Slugification (GitHub-compatible, Unicode/CJK safe, deduplicated)
// ---------------------------------------------------------------------------
export function slugifyHeading(text: string): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
  return base || "section"
}

export function createHeadingSlugger(): (text: string) => string {
  const used = new Map<string, number>()
  return (text: string): string => {
    const base = slugifyHeading(text)
    let slug = base, count = used.get(base) ?? 0
    // A later heading may spell out a number that was already given to an earlier one.
    while (used.has(slug)) slug = `${base}-${++count}`
    used.set(base, count)
    if (slug !== base) used.set(slug, 0)
    return slug
  }
}

// ---------------------------------------------------------------------------
// 2. Code Fence Meta Parser (`title="app.ts" {2,4-6} showLineNumbers`)
// ---------------------------------------------------------------------------
export interface ParsedCodeMeta {
  readonly filename?: string
  readonly highlightLines?: ReadonlySet<number>
  readonly lineNumbers: boolean
}

export function parseCodeBlockMeta(meta?: string | null): ParsedCodeMeta {
  if (!meta || !meta.trim()) return { lineNumbers: false }

  let filename: string | undefined
  const titleMatch = /(?:^|\s)(?:title|filename|file)=(?:"([^"]+)"|'([^']+)'|([^\s{}]+))/i.exec(meta)
  if (titleMatch) {
    filename = (titleMatch[1] ?? titleMatch[2] ?? titleMatch[3])?.trim() || undefined
  }

  let highlightLines: Set<number> | undefined
  const hlMatch = /\{([0-9,\s-]+)\}/.exec(meta)
  if (hlMatch) {
    const set = new Set<number>()
    for (const part of hlMatch[1].split(",")) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const dash = trimmed.indexOf("-")
      if (dash > 0) {
        const start = Number.parseInt(trimmed.slice(0, dash), 10)
        const end = Number.parseInt(trimmed.slice(dash + 1), 10)
        if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && end >= start) {
          const cappedEnd = Math.min(end, start + 500)
          for (let n = start; n <= cappedEnd; n++) set.add(n)
        }
      } else {
        const line = Number.parseInt(trimmed, 10)
        if (Number.isSafeInteger(line) && line >= 1) set.add(line)
      }
    }
    if (set.size > 0) highlightLines = set
  }

  const lineNumbers = /(?:^|\s)(?:showLineNumbers|lineNumbers|linenos|numberLines)(?=\s|$)/i.test(meta)

  return { filename, highlightLines, lineNumbers }
}

// ---------------------------------------------------------------------------
// 3. YAML Frontmatter Key-Value Parser (zero dependencies)
// ---------------------------------------------------------------------------
export interface FrontmatterEntry {
  readonly key: string
  readonly value: string | readonly string[]
}

function unquoteYaml(raw: string): string {
  const s = raw.trim()
  if ((s.startsWith("\"") && s.endsWith("\"") && s.length >= 2) || (s.startsWith("'") && s.endsWith("'") && s.length >= 2)) {
    return s.slice(1, -1)
  }
  return s
}

export function parseFrontmatter(raw: string): readonly FrontmatterEntry[] {
  const entries: FrontmatterEntry[] = []
  const lines = raw.replace(/\r\n?/g, "\n").split("\n")
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) {
      i++
      continue
    }
    const colon = line.indexOf(":")
    if (colon <= 0) {
      i++
      continue
    }
    const key = line.slice(0, colon).trim()
    const rest = line.slice(colon + 1).trim()
    if (!key) {
      i++
      continue
    }

    // Inline flow array: `tags: [gpu, markdown, latex]`
    if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim()
      const items = inner ? inner.split(",").map(unquoteYaml).filter(Boolean) : []
      entries.push({ key, value: items })
      i++
      continue
    }

    // Multi-line block list:
    // tags:
    //   - gpu
    //   - markdown
    if (!rest) {
      const items: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const sub = lines[j]
        const itemMatch = /^[ \t]+-[ \t]+(.+)$/.exec(sub)
        if (itemMatch) {
          items.push(unquoteYaml(itemMatch[1]))
          j++
          continue
        }
        if (sub.trim() === "") {
          j++
          continue
        }
        break
      }
      if (items.length > 0) {
        entries.push({ key, value: items })
        i = j
        continue
      }
      i++
      continue
    }

    entries.push({ key, value: unquoteYaml(rest) })
    i++
  }

  return entries
}

// ---------------------------------------------------------------------------
// 4. GFM Autolink Literals (§6.9)
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// 5. Safe `<details><summary>` Block Grouping
// ---------------------------------------------------------------------------
export interface DetailsBlockGroup {
  readonly kind: "details"
  readonly summary: string
  readonly defaultOpen: boolean
  readonly blocks: readonly MarkdownBlock[]
  readonly rawBody?: string
  readonly position?: MarkdownBlock["position"]
}

export type DisplayBlockEntry =
  | { readonly kind: "block"; readonly block: MarkdownBlock }
  | DetailsBlockGroup

const DETAILS_OPEN_RE = /^<details(\s+open(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)?\s*>/i
const DETAILS_CLOSE_RE = /^<\/details>\s*$/i
const SUMMARY_RE = /<summary>\s*([\s\S]*?)\s*<\/summary>/i

function stripInlineTags(text: string): string {
  return text.replace(/<[^>]+>/g, "").trim()
}

/**
 * Group safe `<details><summary>...</summary> ... </details>` HTML structures into interactive disclosure cards
 * while leaving all other HTML blocks untouched.
 */
export function groupDisplayBlocks(
  blocks: readonly MarkdownBlock[],
  parseInnerMarkdown: (md: string) => readonly MarkdownBlock[],
): readonly DisplayBlockEntry[] {
  const out: DisplayBlockEntry[] = []
  let i = 0

  while (i < blocks.length) {
    const block = blocks[i]
    if (block.type === "html") {
      const trimmed = block.value.trim()
      const openMatch = DETAILS_OPEN_RE.exec(trimmed)
      if (openMatch) {
        const defaultOpen = Boolean(openMatch[1])
        const afterOpen = trimmed.slice(openMatch[0].length)

        // Case A: self-contained single HTML block `<details><summary>...</summary>body</details>`.
        const closeIdx = afterOpen.search(/<\/details>\s*$/i)
        if (closeIdx !== -1) {
          const inner = afterOpen.slice(0, closeIdx).trim()
          const sumMatch = SUMMARY_RE.exec(inner)
          const summary = sumMatch ? stripInlineTags(sumMatch[1]) || "Details" : "Details"
          const bodyMd = sumMatch
            ? (inner.slice(0, sumMatch.index) + inner.slice(sumMatch.index + sumMatch[0].length)).trim()
            : inner
          out.push({
            kind: "details",
            summary,
            defaultOpen,
            blocks: bodyMd ? parseInnerMarkdown(bodyMd) : [],
            rawBody: bodyMd,
            position: block.position,
          })
          i++
          continue
        }

        // Case B: multi-block `<details><summary>Title</summary>` ... Markdown blocks ... `</details>`.
        let closeBlockIdx = -1
        for (let j = i + 1; j < blocks.length; j++) {
          const cand = blocks[j]
          if (cand.type === "html" && DETAILS_CLOSE_RE.test(cand.value.trim())) {
            closeBlockIdx = j
            break
          }
        }
        if (closeBlockIdx !== -1) {
          const sumMatch = SUMMARY_RE.exec(afterOpen)
          let summary = sumMatch ? stripInlineTags(sumMatch[1]) || "Details" : "Details"
          const innerBlocks: MarkdownBlock[] = []
          const remainderAfterSum = sumMatch
            ? (afterOpen.slice(0, sumMatch.index) + afterOpen.slice(sumMatch.index + sumMatch[0].length)).trim()
            : afterOpen.trim()
          if (remainderAfterSum) {
            innerBlocks.push(...parseInnerMarkdown(remainderAfterSum))
          }
          for (let j = i + 1; j < closeBlockIdx; j++) {
            const child = blocks[j]
            if (j === i + 1 && !sumMatch && child.type === "html") {
              const sm = SUMMARY_RE.exec(child.value.trim())
              if (sm) {
                summary = stripInlineTags(sm[1]) || "Details"
                const rest = child.value.trim().slice(sm.index + sm[0].length).trim()
                if (rest) innerBlocks.push(...parseInnerMarkdown(rest))
                continue
              }
            }
            innerBlocks.push(child)
          }
          out.push({
            kind: "details",
            summary,
            defaultOpen,
            blocks: innerBlocks,
            position: block.position,
          })
          i = closeBlockIdx + 1
          continue
        }
      }
    }

    out.push({ kind: "block", block })
    i++
  }

  return out
}

// ---------------------------------------------------------------------------
// 6. Safe Whitelisted Inline HTML Tag Recognition (`<br>`, `<kbd>`, `<sub>`, `<sup>`, `<mark>`)
// ---------------------------------------------------------------------------
export type SafeInlineHtmlTag = "kbd" | "sub" | "sup" | "mark"

export const SAFE_SUPER_MAP: Readonly<Record<string, string>> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", n: "ⁿ", i: "ⁱ",
}

export const SAFE_SUB_MAP: Readonly<Record<string, string>> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
  "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎",
  a: "ₐ", e: "ₑ", h: "ₕ", i: "ᵢ", j: "ⱼ", k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ", o: "ₒ", p: "ₚ", r: "ᵣ", s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ", x: "ₓ",
}

const BR_TAG_RE = /^<br\s*\/?>$/i
const OPEN_SAFE_TAG_RE = /^<(kbd|sub|sup|mark)>$/i
const CLOSE_SAFE_TAG_RE = /^<\/(kbd|sub|sup|mark)>$/i

export function isInlineBreakHtml(raw: string): boolean {
  return BR_TAG_RE.test(raw.trim())
}

export function matchSafeInlineHtmlOpen(raw: string): SafeInlineHtmlTag | undefined {
  const m = OPEN_SAFE_TAG_RE.exec(raw.trim())
  return m ? (m[1].toLowerCase() as SafeInlineHtmlTag) : undefined
}

export function matchSafeInlineHtmlClose(raw: string): SafeInlineHtmlTag | undefined {
  const m = CLOSE_SAFE_TAG_RE.exec(raw.trim())
  return m ? (m[1].toLowerCase() as SafeInlineHtmlTag) : undefined
}

export function mapUnicodeScript(text: string, kind: "sup" | "sub"): string | undefined {
  const table = kind === "sup" ? SAFE_SUPER_MAP : SAFE_SUB_MAP
  let out = ""
  for (const ch of text) {
    const mapped = table[ch]
    if (!mapped) return undefined
    out += mapped
  }
  return out
}

// ---------------------------------------------------------------------------
// GitHub-style Alert detection (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`)
// ---------------------------------------------------------------------------
const ALERT_TAG_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*(?:\r\n|\r|\n)([\s\S]*)|[ \t]*)$/i

export type MarkdownAlertKind = "note" | "tip" | "important" | "warning" | "caution"

export interface MarkdownAlert {
  readonly kind: MarkdownAlertKind
  readonly children: readonly MarkdownBlock[]
}

/**
 * Detect whether a Markdown blockquote uses GitHub Alert syntax (`> [!NOTE]`, etc.).
 * Returns the normalized alert kind and body blocks with the tag line stripped, or `undefined`.
 */
export function detectBlockquoteAlert(
  block: Extract<MarkdownBlock, { type: "blockquote" }>,
): MarkdownAlert | undefined {
  if (block.children.length === 0) return undefined
  const first = block.children[0]
  if (first.type !== "paragraph" || first.children.length === 0) return undefined
  const head = first.children[0]
  if (head.type !== "text") return undefined

  const match = ALERT_TAG_RE.exec(head.value)
  if (!match) return undefined

  const kind = match[1].toLowerCase() as MarkdownAlertKind
  const trailingText = match[2]

  let restInlines: MarkdownInline[]
  if (trailingText !== undefined) {
    restInlines = trailingText.length > 0
      ? [{ ...head, value: trailingText }, ...first.children.slice(1)]
      : first.children.slice(1)
  } else {
    // Marker was the whole first text node; skip an immediate hard break if present.
    const tail = first.children.slice(1)
    if (tail.length === 0) {
      restInlines = []
    } else if (tail[0].type === "break") {
      restInlines = tail.slice(1)
    } else {
      // Something else followed on the same line without a newline (e.g. `> [!NOTE] **inline**`): not a GitHub alert header line.
      return undefined
    }
  }

  const bodyBlocks: MarkdownBlock[] = []
  if (restInlines.length > 0) {
    bodyBlocks.push({ ...first, children: restInlines as typeof first.children })
  }
  for (let i = 1; i < block.children.length; i++) {
    bodyBlocks.push(block.children[i])
  }
  return { kind, children: bodyBlocks }
}
