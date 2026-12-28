/** @jsxImportSource @sunglint/ui */
import {
  Col, Grid, GridCell, Index, Layers, LazyList, Match, Paragraph, Rect, Row, ScrollView, Show, Spacer, Switch, Text, ThemeContext,
  batch, createMemo, createRenderEffect, createScrollController, createSignal, fr, useContext,
  type Accessor, type Child, type ClassList, type ClassValue, type ContainerProps, type PaintColor,
  type ScrollViewProps, type StyleVars, type TextAlignment, type TextRun, type Track,
} from "@sunglint/ui"
import { cva, defaultFontFamily, defaultMonoFamily, type DesignTheme } from "@sunglint/tailwind"
import {
  ChevronDown, ChevronRight, FileText, Info, Lightbulb, MessageSquareWarning, OctagonAlert, TriangleAlert,
} from "lucide"
import { Code } from "../code"
import { resolveCodeLanguage } from "../code-tokens"
import { Icon, type LucideIconNode } from "../icon"
import { PrimitiveButton } from "../primitive/button"
import { VerticalScrollbar } from "../scrollbar"
import {
  createHeadingSlugger,
  groupDisplayBlocks,
  isInlineBreakHtml,
  mapUnicodeScript,
  matchSafeInlineHtmlClose,
  matchSafeInlineHtmlOpen,
  parseCodeBlockMeta,
  parseFrontmatter,
  type DetailsBlockGroup,
  type DisplayBlockEntry,
  detectBlockquoteAlert,
  type MarkdownAlertKind,
} from "./extras"
import type { MarkdownPlugin } from "./plugin"
import {
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownDocument,
  type MarkdownInline,
} from "./parser"

export interface MarkdownImage {
  readonly src: string
  readonly alt: string
  readonly title?: string
}

export interface MarkdownCodeBlock {
  readonly code: string
  readonly lang?: string
  readonly meta?: string
}

export interface MarkdownHeading {
  /** Stable LazyMarkdown item key usable with `ScrollController.scrollTo(heading.key)`. */
  readonly key: string
  /** GitHub-compatible heading anchor slug (e.g. `"getting-started"`, deduplicated with `-1`, `-2`). */
  readonly slug: string
  readonly depth: 1 | 2 | 3 | 4 | 5 | 6
  readonly text: string
}

export interface MarkdownViewProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "gap" | "padding" | "style"> {
  document: MarkdownDocument
  fontFamily?: string
  fontSize?: number
  codeFontFamily?: string
  color?: PaintColor
  selectable?: boolean
  /** Defaults to false so long code lines can scroll horizontally. */
  wrapCode?: boolean
  /** Show a copy button on fenced code blocks. Defaults to `true`. */
  copyableCode?: boolean
  /** Render leading YAML frontmatter as a collapsible metadata card. Defaults to `true`. */
  showFrontmatter?: boolean
  /** What else to draw, like `mathPlugin` and `mermaidPlugin`. Without a plugin such content shows its source. */
  plugins?: readonly MarkdownPlugin[]
  /** Compile-time Tailwind classes overriding the markdown document container. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  onLink?(href: string): void
  /** Render a standalone or inline image. Other images display their alt text. */
  renderImage?(image: MarkdownImage): Child
  /** Render a fenced code block (e.g. live interactive Sunglint). Return undefined to fall back to the plugins and the plain code block. */
  renderCode?(block: MarkdownCodeBlock): Child | undefined
}

/** Reusable `<MarkdownView>` container variants compiled via `cva`. */
export const markdownViewVariants = cva("items-stretch")

export interface LazyMarkdownViewProps extends MarkdownViewProps, Pick<ScrollViewProps, "anchor" | "controller" | "offset" | "onScroll"> {
  overscan?: number
}

type Block = MarkdownBlock
type Inline = MarkdownInline
type Definition = Extract<Block, { type: "definition" }>
type FootnoteDefinition = Extract<Block, { type: "footnoteDefinition" }>
type Table = Extract<Block, { type: "table" }>
type TableRow = Table["children"][number]

const noPlugins: readonly MarkdownPlugin[] = []
const WIDE_TABLE_COL_THRESHOLD = 4
const WIDE_TABLE_MIN_COL_WIDTH = 156

const alertCardVariants = cva("rounded-lg border p-3 gap-2", {
  variants: {
    kind: {
      note: "bg-accent/8 border-accent/35",
      tip: "bg-success/8 border-success/35",
      important: "bg-purple-500/8 border-purple-500/35",
      warning: "bg-warning/8 border-warning/35",
      caution: "bg-danger/8 border-danger/35",
    },
  },
})

const ALERT_META: Readonly<Record<MarkdownAlertKind, {
  readonly label: string
  readonly color: PaintColor
  readonly icon: LucideIconNode
}>> = {
  note: { label: "Note", color: "accent", icon: Info },
  tip: { label: "Tip", color: "success", icon: Lightbulb },
  important: { label: "Important", color: "purple-500", icon: MessageSquareWarning },
  warning: { label: "Warning", color: "warning", icon: TriangleAlert },
  caution: { label: "Caution", color: "danger", icon: OctagonAlert },
}

function blockKey(block: Pick<Block, "type" | "position">, index: number): string {
  const offset = block.position?.start.offset
  // Parsing another chunk keeps the source position of existing blocks.
  return offset === undefined ? block.type + ":index:" + index : block.type + ":" + offset
}

function inlinePlainText(nodes: readonly Inline[]): string {
  let out = ""
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "inlineCode":
      case "inlineMath":
        out += node.value
        break
      case "html":
        if (isInlineBreakHtml(node.value)) out += " "
        else if (!matchSafeInlineHtmlOpen(node.value) && !matchSafeInlineHtmlClose(node.value)) out += node.value
        break
      case "footnoteReference":
        out += `[${node.label ?? node.identifier}]`
        break
      case "break":
        out += " "
        break
      case "strong":
      case "emphasis":
      case "delete":
      case "link":
      case "linkReference":
        out += inlinePlainText(node.children as readonly Inline[])
        break
      case "image":
      case "imageReference":
        out += node.alt ?? ""
        break
    }
  }
  return out
}

/** Extract top-level headings with their stable `LazyMarkdown` item keys and anchor slugs for outline navigation. */
export function extractMarkdownHeadings(document: MarkdownDocument): readonly MarkdownHeading[] {
  const headings: MarkdownHeading[] = []
  const slugger = createHeadingSlugger()
  document.children.forEach((block, index) => {
    if (block.type !== "heading") return
    const text = inlinePlainText(block.children as readonly Inline[]).trim()
    if (!text) return
    headings.push({
      key: blockKey(block, index),
      slug: slugger(text),
      depth: block.depth,
      text,
    })
  })
  return headings
}

export interface MarkdownBlockAnchor {
  /** Row key matching `LazyMarkdownView`'s internal `LazyList` item key. */
  readonly key: string
  /** 1-based starting line in the Markdown source. */
  readonly startLine: number
  /** 1-based ending line in the Markdown source. */
  readonly endLine: number
  /** 0-based UTF-16 start offset, when available. */
  readonly startOffset?: number
  /** 0-based UTF-16 end offset, when available. */
  readonly endOffset?: number
}

/**
 * Extract ordered source-line anchors matching `LazyMarkdownView`'s exact `LazyList` keys,
 * enabling O(log B) split-pane scroll sync and virtualized in-document search jumps.
 */
export function extractMarkdownBlockAnchors(document: MarkdownDocument): readonly MarkdownBlockAnchor[] {
  const anchors: MarkdownBlockAnchor[] = []
  const items = documentItems(document, collectFootnotes(document))
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const pos =
      "block" in item ? item.block.position
      : "row" in item ? item.row.position
      : "details" in item ? item.details.position
      : item.footnote.block.position
    if (!pos) continue
    anchors.push({
      key: item.key,
      startLine: pos.start.line,
      endLine: pos.end.line,
      startOffset: pos.start.offset,
      endOffset: pos.end.offset,
    })
  }
  return anchors
}

/**
 * Find the block anchor covering or immediately preceding 1-based `line` in O(log B).
 * Returns `undefined` when `anchors` is empty.
 */
export function findBlockAnchorForLine(
  anchors: readonly MarkdownBlockAnchor[],
  line: number,
): MarkdownBlockAnchor | undefined {
  const n = anchors.length
  if (n === 0) return undefined
  if (line <= anchors[0].startLine) return anchors[0]
  if (line >= anchors[n - 1].startLine) return anchors[n - 1]
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (anchors[mid].startLine <= line) lo = mid
    else hi = mid - 1
  }
  return anchors[lo]
}

/** Structural equality, so a re-parsed block that did not change keeps its mounted view. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  for (const key of keys) {
    if (!(key in right) || !sameValue(left[key], right[key])) return false
  }
  return true
}

interface FootnoteEntry {
  readonly id: string
  readonly number: number
  readonly block: FootnoteDefinition
}

interface FootnoteIndex {
  readonly numberById: ReadonlyMap<string, number>
  readonly entries: readonly FootnoteEntry[]
  readonly firstRefKeyById: ReadonlyMap<string, string>
}

function collectFootnotes(document: MarkdownDocument): FootnoteIndex {
  const defs = new Map<string, FootnoteDefinition>()
  const refOrder: string[] = []
  const refSeen = new Set<string>()
  const firstRefKeyById = new Map<string, string>()

  function scanInlines(nodes: readonly Inline[], currentKey: string): void {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      if (node.type === "footnoteReference") {
        const id = node.identifier.toLowerCase()
        if (!refSeen.has(id)) {
          refSeen.add(id)
          refOrder.push(id)
          firstRefKeyById.set(id, currentKey)
        }
      } else if ("children" in node && Array.isArray(node.children)) {
        scanInlines(node.children as readonly Inline[], currentKey)
      }
    }
  }

  function scanBlocks(blocks: readonly Block[], topKey?: string): void {
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]
      const key = topKey ?? blockKey(block, i)
      if (block.type === "footnoteDefinition") {
        const id = block.identifier.toLowerCase()
        if (!defs.has(id)) defs.set(id, block)
      } else if (block.type === "paragraph" || block.type === "heading") {
        scanInlines(block.children as readonly Inline[], key)
      } else if (block.type === "blockquote" || block.type === "list" || block.type === "listItem") {
        scanBlocks(block.children as readonly Block[], key)
      } else if (block.type === "table") {
        for (let r = 0; r < block.children.length; r++) {
          const row = block.children[r]
          const rowKey = topKey ?? (key + "/" + blockKey(row, r))
          for (let c = 0; c < row.children.length; c++) {
            scanInlines(row.children[c].children as readonly Inline[], rowKey)
          }
        }
      }
    }
  }

  scanBlocks(document.children)

  const numberById = new Map<string, number>()
  const entries: FootnoteEntry[] = []
  let num = 1
  for (const id of refOrder) {
    const def = defs.get(id)
    if (!def) continue
    numberById.set(id, num)
    entries.push({ id, number: num, block: def })
    num++
  }
  for (const [id, def] of defs.entries()) {
    if (numberById.has(id)) continue
    numberById.set(id, num)
    entries.push({ id, number: num, block: def })
    num++
  }
  return { numberById, entries, firstRefKeyById }
}

interface Appearance {
  fontFamily: string
  fontSize: number
  codeFontFamily: string
  color: PaintColor
  selectable: boolean
  wrapCode: boolean
  copyableCode: boolean
  showFrontmatter: boolean
  plugins: readonly MarkdownPlugin[]
  definitions: ReadonlyMap<string, Definition>
  footnotes: FootnoteIndex
  onLink: MarkdownViewProps["onLink"]
  renderImage: MarkdownViewProps["renderImage"]
  renderCode: MarkdownViewProps["renderCode"]
}

interface InlineStyle {
  bold?: boolean
  italic?: boolean
  strikethrough?: boolean
  href?: string
  kbd?: boolean
  mark?: boolean
  script?: "sup" | "sub"
}

const defaultFontSize = 14
const headingScale = [1.75, 1.45, 1.25, 1.12, 1.04, 1]
const linkSchemes = new Set(["http:", "https:", "mailto:", "tel:"])

function definitionsIn(document: MarkdownDocument): ReadonlyMap<string, Definition> {
  const definitions = new Map<string, Definition>()
  function visit(blocks: readonly Block[]): void {
    for (const block of blocks) {
      if (block.type === "definition") {
        if (!definitions.has(block.identifier)) definitions.set(block.identifier, block)
      } else if (block.type === "blockquote" || block.type === "list" || block.type === "listItem") {
        visit(block.children as readonly Block[])
      }
    }
  }
  visit(document.children)
  return definitions
}

function linkTarget(value: string | undefined): string | undefined {
  const href = value?.trim()
  if (!href || /[\u0000-\u001f\u007f]/.test(href)) return
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(href)?.[0].toLowerCase()
  if (!scheme || linkSchemes.has(scheme)) return href
}

function font(size: number, family: string, weight: number, italic = false): string {
  return (italic ? "italic " : "") + weight + " " + size + "px " + family
}

function pushRun(
  runs: TextRun[],
  text: string,
  typeface: string,
  color: PaintColor | undefined,
  href: string | undefined,
  strikethrough: boolean | undefined,
): void {
  if (!text) return
  const last = runs.at(-1)
  if (
    last &&
    last.font === typeface &&
    last.color === color &&
    last.href === href &&
    !last.box &&
    last.strikethrough === strikethrough
  ) {
    runs[runs.length - 1] = { ...last, text: last.text + text }
  } else {
    runs.push({
      text,
      font: typeface,
      color,
      href,
      ...(strikethrough ? { strikethrough: true } : undefined),
    })
  }
}

function resolveImageDescriptor(
  node: Extract<Inline, { type: "image" | "imageReference" }>,
  definitions: ReadonlyMap<string, Definition>,
): MarkdownImage | undefined {
  const source = node.type === "image" ? node : definitions.get(node.identifier)
  if (!source) return undefined
  return { src: source.url, alt: node.alt ?? "", title: source.title ?? undefined }
}

function textRuns(content: readonly Inline[], appearance: Appearance, size: number, weight: number): TextRun[] {
  const runs: TextRun[] = []
  function append(text: string, style: InlineStyle, code = false): void {
    let outText = text
    let effSize = code || style.kbd ? Math.max(1, size - 1) : size
    if (style.script) {
      const mapped = mapUnicodeScript(text, style.script)
      if (mapped) outText = mapped
      else effSize = Math.max(9, Math.round(size * 0.78))
    }
    const family = code || style.kbd ? appearance.codeFontFamily : appearance.fontFamily
    const w = style.bold || style.kbd ? 600 : weight
    const typeface = font(effSize, family, style.bold ? 700 : w, style.italic)
    const color: PaintColor | undefined = style.href
      ? undefined
      : style.mark
        ? "warning"
        : style.kbd
          ? "codeTag"
          : code
            ? "codeString"
            : undefined
    pushRun(runs, outText, typeface, color, style.href, style.strikethrough)
  }
  function appendInlineMath(tex: string, style: InlineStyle): void {
    const plugin = appearance.plugins.find(plugin => plugin.inlineMath)
    if (!plugin) return append(`$${tex}$`, style)
    const { fontFamily, codeFontFamily } = appearance
    for (const run of plugin.inlineMath!(tex, {
      fontFamily, codeFontFamily, fontSize: size, weight, bold: Boolean(style.bold), italic: Boolean(style.italic),
    })) runs.push({ ...run, href: style.href, ...(style.strikethrough ? { strikethrough: true } : undefined) })
  }
  function visit(nodes: readonly Inline[], style: InlineStyle): void {
    let i = 0
    while (i < nodes.length) {
      const node = nodes[i]
      switch (node.type) {
        case "text":
          // Keep explicit Markdown line breaks while treating soft breaks as spaces.
          append(node.value.replace(/[ \t]*(?:\r\n|\r|\n)[ \t]*/g, " "), style)
          break
        case "break": append("\n", style); break
        case "html": {
          if (isInlineBreakHtml(node.value)) {
            append("\n", style)
            break
          }
          const openTag = matchSafeInlineHtmlOpen(node.value)
          if (openTag) {
            // Find matching closing whitelisted tag within the current sibling list.
            let closeIdx = -1
            for (let j = i + 1; j < nodes.length; j++) {
              const cand = nodes[j]
              if (cand.type === "html" && matchSafeInlineHtmlClose(cand.value) === openTag) {
                closeIdx = j
                break
              }
            }
            if (closeIdx !== -1) {
              const inner = nodes.slice(i + 1, closeIdx)
              const nextStyle: InlineStyle =
                openTag === "kbd" ? { ...style, kbd: true }
                : openTag === "mark" ? { ...style, mark: true }
                : { ...style, script: openTag }
              if (openTag === "kbd") append("[", nextStyle)
              visit(inner, nextStyle)
              if (openTag === "kbd") append("]", nextStyle)
              i = closeIdx + 1
              continue
            }
          }
          // Unknown or unsafe HTML (e.g. `<img onerror=...>`) stays inert plain text.
          append(node.value, style)
          break
        }
        case "inlineCode": append(node.value, style, true); break
        case "inlineMath": appendInlineMath(node.value, style); break
        case "footnoteReference": {
          const id = node.identifier.toLowerCase()
          const num = appearance.footnotes.numberById.get(id)
          const label = num !== undefined ? String(num) : (node.label ?? node.identifier)
          const sup = mapUnicodeScript(label, "sup") ?? `[${label}]`
          pushRun(
            runs,
            sup,
            font(Math.max(10, size - 1), appearance.fontFamily, 600, false),
            "accent",
            num !== undefined ? `#fn:${id}` : style.href,
            style.strikethrough,
          )
          break
        }
        case "strong": visit(node.children as readonly Inline[], { ...style, bold: true }); break
        case "emphasis": visit(node.children as readonly Inline[], { ...style, italic: true }); break
        case "delete": visit(node.children as readonly Inline[], { ...style, strikethrough: true }); break
        case "link": visit(node.children as readonly Inline[], { ...style, href: linkTarget(node.url) }); break
        case "linkReference":
          visit(node.children as readonly Inline[], { ...style, href: linkTarget(appearance.definitions.get(node.identifier)?.url) })
          break
        case "image":
        case "imageReference":
          append(node.alt ?? "", style)
          break
      }
      i++
    }
  }
  visit(content, {})
  return runs
}

type ProseSegment =
  | { readonly kind: "runs"; readonly runs: readonly TextRun[] }
  | { readonly kind: "image"; readonly image: MarkdownImage }

/** Split at images the app draws. They are views, so they cannot stand in a line of a paragraph. */
function splitInlineSegments(
  content: readonly Inline[],
  appearance: Appearance,
  size: number,
  weight: number,
): readonly ProseSegment[] | undefined {
  if (!appearance.renderImage) return
  const segments: ProseSegment[] = []
  let start = 0
  const flush = (end: number) => {
    const runs = textRuns(content.slice(start, end), appearance, size, weight)
    if (runs.length > 0) segments.push({ kind: "runs", runs })
  }
  content.forEach((node, i) => {
    const image = node.type === "image" || node.type === "imageReference"
      ? resolveImageDescriptor(node, appearance.definitions) : undefined
    if (!image) return
    flush(i)
    segments.push({ kind: "image", image })
    start = i + 1
  })
  if (start === 0) return
  flush(content.length)
  return segments
}

interface ProseProps {
  content: readonly Inline[]
  appearance: Appearance
  size?: number
  weight?: number
  align?: TextAlignment
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6
}

/** A paragraph of inline content. Its runs update in place, so a text selection survives a streamed edit. */
function Prose(props: ProseProps): Child {
  const size = () => props.size ?? props.appearance.fontSize
  const weight = () => props.weight ?? 400
  const isHeading = () => props.headingLevel !== undefined
  const segments = createMemo(
    () => splitInlineSegments(props.content, props.appearance, size(), weight()),
    undefined,
    { equals: sameValue },
  )
  const runs = createMemo(
    () => segments() ? [] : textRuns(props.content, props.appearance, size(), weight()),
    undefined,
    { equals: sameValue },
  )
  const heading = createMemo(() => {
    const label = isHeading() ? inlinePlainText(props.content).trim() : ""
    return label ? { role: "heading" as const, level: props.headingLevel, label } : undefined
  }, undefined, { equals: sameValue })
  const lineH = () => Math.ceil(size() * (isHeading() ? 1.35 : 1.55))

  return (
    <Show
      when={segments()}
      fallback={
        <Paragraph
          runs={runs()}
          font={font(size(), props.appearance.fontFamily, weight())}
          color={props.appearance.color}
          lineHeight={lineH()}
          whiteSpace="pre-wrap"
          align={props.align}
          selectable={props.appearance.selectable}
          onLink={props.appearance.onLink}
          accessibility={heading()}
        />
      }
    >
      {segs => (
        <Row wrap align="center" columnGap={3} rowGap={2} accessibility={heading()}>
          <Index each={segs()}>
            {seg => (
              <Switch>
                <Match when={seg().kind === "image"}>
                  {() => {
                    const img = (seg() as Extract<ProseSegment, { kind: "image" }>).image
                    return props.appearance.renderImage?.(img) ?? (
                      <Text
                        text={img.alt}
                        font={font(size(), props.appearance.fontFamily, weight())}
                        color={props.appearance.color}
                      />
                    )
                  }}
                </Match>
                <Match when={seg().kind === "runs"}>
                  <Paragraph
                    runs={(seg() as Extract<ProseSegment, { kind: "runs" }>).runs}
                    font={font(size(), props.appearance.fontFamily, weight())}
                    color={props.appearance.color}
                    lineHeight={lineH()}
                    whiteSpace="pre-wrap"
                    align={props.align}
                    selectable={props.appearance.selectable}
                    onLink={props.appearance.onLink}
                  />
                </Match>
              </Switch>
            )}
          </Index>
        </Row>
      )}
    </Show>
  )
}

type BlockOf<T extends Block["type"]> = Extract<Block, { type: T }>

function TableRowCells(props: {
  row: TableRow; columns: readonly Track[]; align: Table["align"]; header: boolean; appearance: Appearance
}): Child {
  return <Index each={props.columns}>
    {(_, column) => <GridCell class={props.header ? "bg-s2/55 dark:bg-s0 p-2" : "bg-s1 p-2"}>
      <Prose content={(props.row.children[column]?.children ?? []) as readonly Inline[]} appearance={props.appearance}
        align={props.align?.[column] ?? "left"} weight={props.header ? 600 : 400} />
    </GridCell>}
  </Index>
}

function TableBlock(props: { block: BlockOf<"table">; appearance: Appearance }): Child {
  const colCount = createMemo(() => props.block.children[0]?.children.length ?? 0)
  const isWide = createMemo(() => colCount() > WIDE_TABLE_COL_THRESHOLD)
  const columns = createMemo<readonly Track[]>(
    () => Array.from({ length: colCount() }, () => isWide() ? WIDE_TABLE_MIN_COL_WIDTH : fr(1)),
    undefined,
    { equals: (a, b) => a.length === b.length && a[0] === b[0] },
  )
  const grid = () => (
    <Grid columns={columns()} gap={1} align="stretch" class="bg-border rounded-md border border-border" clip>
      <Index each={props.block.children}>
        {(row, index) => <TableRowCells row={row()} columns={columns()} align={props.block.align} header={index === 0}
          appearance={props.appearance} />}
      </Index>
    </Grid>
  )
  return (
    <Show when={colCount() > 0}>
      <Show when={isWide()} fallback={grid()}>
        <ScrollView axis="horizontal" width="100%">
          {grid()}
        </ScrollView>
      </Show>
    </Show>
  )
}

function FrontmatterBlock(props: { block: BlockOf<"yaml">; appearance: Appearance }): Child {
  const entries = createMemo(() => parseFrontmatter(props.block.value), undefined, { equals: sameValue })
  const [expanded, setExpanded] = createSignal(true)
  return (
    <Show when={props.appearance.showFrontmatter && entries().length > 0}>
      <Col class="rounded-lg bg-s1 border border-border" clip>
        <PrimitiveButton
          ariaLabel={expanded() ? "Collapse frontmatter metadata" : "Expand frontmatter metadata"}
          class="px-3 py-2 gap-2 items-center cursor-pointer hover:bg-state-hover transition-colors duration-100"
          onPress={() => setExpanded(prev => !prev)}
        >
          <Icon icon={expanded() ? ChevronDown : ChevronRight} size={13} color="mutedText" />
          <Icon icon={FileText} size={13} color="mutedText" />
          <Text text="Metadata" class="text-xs font-semibold text-muted-text" />
          <Spacer />
          <Text text={`${entries().length} fields`} class="text-xs font-mono text-muted-text" />
        </PrimitiveButton>
        <Show when={expanded()}>
          <Col class="border-t border-border px-3 py-2 gap-1.5">
            <Index each={entries()}>
              {entry => (
                <Row gap={10} align="start">
                  <Text
                    text={entry().key}
                    width={110}
                    color="mutedText"
                    font={font(Math.max(11, props.appearance.fontSize - 2), props.appearance.codeFontFamily, 500)}
                    lineHeight={Math.ceil(props.appearance.fontSize * 1.4)}
                  />
                  <Show
                    when={Array.isArray(entry().value)}
                    fallback={
                      <Text
                        text={entry().value as string}
                        grow={1}
                        color="text"
                        font={font(Math.max(12, props.appearance.fontSize - 1), props.appearance.fontFamily, 400)}
                        lineHeight={Math.ceil(props.appearance.fontSize * 1.4)}
                      />
                    }
                  >
                    <Row wrap gap={4} grow={1}>
                      <Index each={entry().value as readonly string[]}>
                        {tag => (
                          <Row class="bg-s2 border border-border rounded px-1.5 py-0.5">
                            <Text
                              text={tag()}
                              color="text"
                              font={font(Math.max(11, props.appearance.fontSize - 2), props.appearance.codeFontFamily, 400)}
                            />
                          </Row>
                        )}
                      </Index>
                    </Row>
                  </Show>
                </Row>
              )}
            </Index>
          </Col>
        </Show>
      </Col>
    </Show>
  )
}

function DetailsDisclosure(props: { group: DetailsBlockGroup; appearance: Appearance }): Child {
  const [open, setOpen] = createSignal(props.group.defaultOpen)
  return (
    <Col class="rounded-lg bg-s1 border border-border" clip>
      <PrimitiveButton
        ariaLabel={props.group.summary}
        class="px-3 py-2 gap-2 items-center cursor-pointer hover:bg-state-hover transition-colors duration-100"
        onPress={() => setOpen(prev => !prev)}
      >
        <Icon icon={open() ? ChevronDown : ChevronRight} size={14} color="mutedText" />
        <Text
          text={props.group.summary}
          color="text"
          font={font(props.appearance.fontSize, props.appearance.fontFamily, 600)}
          lineHeight={Math.ceil(props.appearance.fontSize * 1.4)}
        />
      </PrimitiveButton>
      <Show when={open() && props.group.blocks.length > 0}>
        <Col class="border-t border-border p-3" gap={10}>
          <Blocks blocks={props.group.blocks} appearance={props.appearance} />
        </Col>
      </Show>
    </Col>
  )
}

function FootnoteRow(props: { entry: FootnoteEntry; appearance: Appearance }): Child {
  return (
    <Row gap={8} align="start">
      <Text
        text={`${props.entry.number}.`}
        width={26}
        align="right"
        color="mutedText"
        font={font(Math.max(11, props.appearance.fontSize - 1), props.appearance.fontFamily, 600)}
        lineHeight={Math.ceil(Math.max(11, props.appearance.fontSize - 1) * 1.5)}
      />
      <Col grow={1} gap={4}>
        <Blocks blocks={props.entry.block.children as readonly Block[]} appearance={props.appearance} />
      </Col>
      <Show when={props.appearance.footnotes.firstRefKeyById.has(props.entry.id)}>
        <Paragraph
          runs={[{
            text: "↩",
            font: font(Math.max(11, props.appearance.fontSize - 1), props.appearance.fontFamily, 500),
            href: `#fnref:${props.entry.id}`,
          }]}
          color="accent"
          selectable={false}
          onLink={props.appearance.onLink}
        />
      </Show>
    </Row>
  )
}

function FootnotesFooter(props: { entries: readonly FootnoteEntry[]; appearance: Appearance }): Child {
  return (
    <Show when={props.entries.length > 0}>
      <Col gap={8} padding={{ top: 8 }}>
        <Rect height={1} class="bg-border" />
        <Text text="Footnotes" class="text-xs font-semibold text-muted-text" />
        <Index each={props.entries}>
          {entry => <FootnoteRow entry={entry()} appearance={props.appearance} />}
        </Index>
      </Col>
    </Show>
  )
}

function Blocks(props: { blocks: readonly Block[]; appearance: Appearance }): Child {
  const entries = createMemo(
    () => groupDisplayBlocks(props.blocks, md => parseMarkdown(md).children),
    undefined,
    { equals: sameValue },
  )
  return (
    <Index each={entries()}>
      {entry => (
        <Show
          when={entry().kind === "details"}
          fallback={<BlockView block={(entry() as Extract<DisplayBlockEntry, { kind: "block" }>).block} appearance={props.appearance} />}
        >
          <DetailsDisclosure group={entry() as DetailsBlockGroup} appearance={props.appearance} />
        </Show>
      )}
    </Index>
  )
}

function BlockquoteBlock(props: { block: BlockOf<"blockquote">; appearance: Appearance }): Child {
  const alert = createMemo(() => detectBlockquoteAlert(props.block), undefined, { equals: sameValue })
  return (
    <Show
      when={alert()}
      fallback={
        <Row align="stretch" gap={12}>
          <Rect width={3} class="bg-control-border rounded-xs" />
          <Col grow={1} gap={8}><Blocks blocks={props.block.children as readonly Block[]} appearance={props.appearance} /></Col>
        </Row>
      }
    >
      {info => {
        const meta = () => ALERT_META[info().kind]
        return (
          <Col class={alertCardVariants({ kind: info().kind })}>
            <Row gap={6} align="center">
              <Icon icon={meta().icon} size={15} color={meta().color} />
              <Text
                text={meta().label}
                color={meta().color}
                font={font(props.appearance.fontSize, props.appearance.fontFamily, 600)}
                lineHeight={Math.ceil(props.appearance.fontSize * 1.4)}
              />
            </Row>
            <Show when={info().children.length > 0}>
              <Col gap={8}><Blocks blocks={info().children} appearance={props.appearance} /></Col>
            </Show>
          </Col>
        )
      }}
    </Show>
  )
}

function ListBlock(props: { block: BlockOf<"list">; appearance: Appearance }): Child {
  const start = () => props.block.start ?? 1
  const markerWidth = () => {
    const { block, appearance } = props
    const numbered = block.ordered ? String(start() + block.children.length - 1).length + 1 : 0
    const tasks = block.children.some(item => typeof item.checked === "boolean")
    return Math.max(appearance.fontSize, Math.ceil(appearance.fontSize * (numbered * .62 + (tasks ? 1.4 : 0))))
  }
  return <Col gap={props.block.spread ? 8 : 3}>
    <Index each={props.block.children}>
      {(item, index) => {
        const task = () => typeof item().checked === "boolean"
        const marker = () => {
          const number = (start() + index) + "."
          return task() ? (props.block.ordered ? number + " " : "") + (item().checked ? "☑" : "☐") : props.block.ordered ? number : "•"
        }
        return <Row gap={8} align="start">
          <Text text={marker()} width={markerWidth()} align="right" color={item().checked ? "accent" : "mutedText"}
            font={font(props.appearance.fontSize, props.appearance.fontFamily, 400)}
            lineHeight={Math.ceil(props.appearance.fontSize * 1.55)}
            accessibility={task()
              ? { role: "checkbox", label: item().checked ? "Completed task" : "Incomplete task", checked: item().checked === true, disabled: true }
              : false} />
          <Col grow={1} gap={item().spread ? 8 : 3}><Blocks blocks={item().children as readonly Block[]} appearance={props.appearance} /></Col>
        </Row>
      }}
    </Index>
  </Col>
}

function ParagraphBlock(props: { block: BlockOf<"paragraph">; appearance: Appearance }): Child {
  // A paragraph that is only an image goes to `renderImage`; a null result falls back to the alt text.
  const image = createMemo(() => {
    const { block, appearance } = props
    const only = block.children.length === 1 ? block.children[0] : undefined
    if (!appearance.renderImage || !(only?.type === "image" || only?.type === "imageReference")) return
    return resolveImageDescriptor(only, appearance.definitions)
  }, undefined, { equals: sameValue })
  const text = () => <Prose content={props.block.children as readonly Inline[]} appearance={props.appearance} />
  return <Show when={image()} keyed fallback={text()}>
    {descriptor => props.appearance.renderImage?.(descriptor()) ?? text()}
  </Show>
}

function pluginFor(appearance: Appearance, lang: string | null | undefined): MarkdownPlugin | undefined {
  const name = (lang ?? "").trim().toLowerCase()
  return name ? appearance.plugins.find(plugin => plugin.languages.includes(name)) : undefined
}

function PluginBlock(props: { plugin: MarkdownPlugin; code: string; appearance: Appearance }): Child {
  const { Block } = props.plugin
  return <Block
    code={props.code}
    fontFamily={props.appearance.fontFamily}
    codeFontFamily={props.appearance.codeFontFamily}
    fontSize={props.appearance.fontSize}
    color={props.appearance.color}
    selectable={props.appearance.selectable}
  />
}

/** A block's plugin, or its source as code. */
function SourceBlock(props: { code: string; lang: string | null | undefined; meta?: string | null; appearance: Appearance }): Child {
  const plugin = createMemo(() => pluginFor(props.appearance, props.lang))
  const meta = createMemo(() => parseCodeBlockMeta(props.meta), undefined, { equals: sameValue })
  const size = () => Math.max(1, props.appearance.fontSize - 1)
  return <Show when={plugin()} keyed fallback={
    <Code
      code={props.code}
      language={resolveCodeLanguage(props.lang ?? undefined)}
      font={font(size(), props.appearance.codeFontFamily, 400)}
      lineHeight={Math.ceil(size() * 1.55)}
      wrap={props.appearance.wrapCode}
      selectable={props.appearance.selectable}
      copyable={props.appearance.copyableCode}
      filename={meta().filename}
      highlightLines={meta().highlightLines}
      lineNumbers={meta().lineNumbers}
    />
  }>
    {plugin => <PluginBlock plugin={plugin()} code={props.code} appearance={props.appearance} />}
  </Show>
}

function CodeBlock(props: { block: BlockOf<"code">; appearance: Appearance }): Child {
  // Re-evaluate `renderCode` only when the fence header (`lang`/`meta`) or renderer changes; body updates stay reactive.
  const headerKey = createMemo(() => {
    if (!props.appearance.renderCode) return undefined
    const block = props.block
    return `${block.lang ?? ""}\0${block.meta ?? ""}`
  })
  const descriptor: MarkdownCodeBlock = {
    get code() { return props.block.value },
    get lang() { return props.block.lang ?? undefined },
    get meta() { return props.block.meta ?? undefined },
  }
  const builtin = () => <SourceBlock code={props.block.value} lang={props.block.lang} meta={props.block.meta} appearance={props.appearance} />
  return <Show when={headerKey() !== undefined ? headerKey() : false} keyed fallback={builtin()}>
    {() => props.appearance.renderCode?.(descriptor) ?? builtin()}
  </Show>
}

/**
 * One block. The block is compared structurally, so a re-parsed block that did not change does no work, and one that
 * did change updates its text in place while its kind stays the same.
 */
function BlockView(props: { block: Block; appearance: Appearance }): Child {
  const block = createMemo(() => props.block, undefined, { equals: sameValue })
  const type = createMemo(() => block().type)
  const node = <T extends Block["type"]>() => block() as BlockOf<T>
  return <Switch>
    <Match when={type() === "paragraph"}><ParagraphBlock block={node<"paragraph">()} appearance={props.appearance} /></Match>
    <Match when={type() === "heading"}>
      <Prose content={node<"heading">().children as readonly Inline[]} appearance={props.appearance} weight={600}
        headingLevel={node<"heading">().depth}
        size={Math.round(props.appearance.fontSize * headingScale[node<"heading">().depth - 1])} />
    </Match>
    <Match when={type() === "code"}><CodeBlock block={node<"code">()} appearance={props.appearance} /></Match>
    <Match when={type() === "math"}><SourceBlock code={node<"math">().value} lang="math" appearance={props.appearance} /></Match>
    <Match when={type() === "yaml"}><FrontmatterBlock block={node<"yaml">()} appearance={props.appearance} /></Match>
    <Match when={type() === "blockquote"}><BlockquoteBlock block={node<"blockquote">()} appearance={props.appearance} /></Match>
    <Match when={type() === "list"}><ListBlock block={node<"list">()} appearance={props.appearance} /></Match>
    <Match when={type() === "thematicBreak"}><Rect height={1} class="bg-border" /></Match>
    <Match when={type() === "table"}><TableBlock block={node<"table">()} appearance={props.appearance} /></Match>
    <Match when={type() === "html"}><Prose content={[node<"html">()]} appearance={props.appearance} /></Match>
  </Switch>
}

function useAppearance(props: MarkdownViewProps, onLinkOverride?: MarkdownViewProps["onLink"]): Accessor<Appearance> {
  const theme = useContext(ThemeContext)
  const definitions = createMemo(() => definitionsIn(props.document))
  const footnotes = createMemo(() => collectFootnotes(props.document))
  return createMemo(() => {
    // Unset fonts follow the theme's families and text scale.
    const { typography } = theme.get() as DesignTheme
    const fontSize = props.fontSize ?? defaultFontSize * (typography?.scale ?? 1)
    return {
      fontFamily: props.fontFamily ?? typography?.family ?? defaultFontFamily,
      fontSize: Number.isFinite(fontSize) && fontSize > 0 ? Math.max(1, fontSize) : defaultFontSize,
      codeFontFamily: props.codeFontFamily ?? typography?.monoFamily ?? defaultMonoFamily,
      color: props.color ?? "text",
      selectable: props.selectable ?? true,
      wrapCode: props.wrapCode ?? false,
      copyableCode: props.copyableCode ?? true,
      showFrontmatter: props.showFrontmatter ?? true,
      plugins: props.plugins ?? noPlugins,
      onLink: onLinkOverride ?? props.onLink,
      renderImage: props.renderImage,
      renderCode: props.renderCode,
      definitions: definitions(),
      footnotes: footnotes(),
    }
  })
}

/** Lay out an already parsed Markdown document. */
export function MarkdownView(props: MarkdownViewProps): Child {
  const appearance = useAppearance(props)
  const displayEntries = createMemo(
    () => groupDisplayBlocks(props.document.children, md => parseMarkdown(md).children),
    undefined,
    { equals: sameValue },
  )
  return <Col id={props.id} width={props.width} height={props.height} grow={props.grow} padding={props.padding}
    class={markdownViewVariants({ class: props.class })} vars={props.vars}
    style={props.style} gap={props.gap ?? 12} selectionScope={appearance().selectable}>
    <Index each={displayEntries()}>
      {entry => (
        <Show
          when={entry().kind === "details"}
          fallback={<BlockView block={(entry() as Extract<DisplayBlockEntry, { kind: "block" }>).block} appearance={appearance()} />}
        >
          <DetailsDisclosure group={entry() as DetailsBlockGroup} appearance={appearance()} />
        </Show>
      )}
    </Index>
    <FootnotesFooter entries={appearance().footnotes.entries} appearance={appearance()} />
  </Col>
}

type DocumentItem =
  | { key: string; block: Block }
  | { key: string; details: DetailsBlockGroup }
  | { key: string; footnote: FootnoteEntry; isFirstFootnote: boolean }
  | {
    key: string
    row: TableRow
    columns: readonly Track[]
    align: Table["align"]
    header: boolean
    continuesTable: boolean
  }

const cachedBlockItems = new WeakMap<Block, readonly DocumentItem[]>()

function itemsForBlock(block: Block, index: number): readonly DocumentItem[] {
  if (block.type === "definition" || block.type === "listItem" || block.type === "footnoteDefinition") return []
  // Blocks with explicit source offsets have index-independent keys and can be cached across streaming updates.
  const hasOffset = block.position?.start.offset !== undefined
  if (hasOffset) {
    const existing = cachedBlockItems.get(block)
    if (existing) return existing
  }
  const key = blockKey(block, index)
  let built: readonly DocumentItem[]
  if (block.type !== "table") {
    built = [{ key, block }]
  } else {
    const count = block.children[0]?.children.length ?? 0
    if (!count) return []
    const columns = Array.from({ length: count }, () => fr(1))
    built = block.children.map((row, rowIndex) => ({
      key: key + "/" + blockKey(row, rowIndex),
      row,
      columns,
      align: block.align,
      header: rowIndex === 0,
      continuesTable: rowIndex + 1 < block.children.length,
    }))
  }
  if (hasOffset) cachedBlockItems.set(block, built)
  return built
}

function documentItems(document: MarkdownDocument, footnotes: FootnoteIndex): readonly DocumentItem[] {
  const items: DocumentItem[] = []
  const grouped = groupDisplayBlocks(document.children, md => parseMarkdown(md).children)
  for (let index = 0; index < grouped.length; index++) {
    const entry = grouped[index]
    if (entry.kind === "details") {
      const offset = entry.position?.start.offset
      const key = offset === undefined ? `details:index:${index}` : `details:${offset}`
      items.push({ key, details: entry })
      continue
    }
    const blockItems = itemsForBlock(entry.block, index)
    for (let j = 0; j < blockItems.length; j++) items.push(blockItems[j])
  }
  for (let i = 0; i < footnotes.entries.length; i++) {
    const fn = footnotes.entries[i]
    items.push({ key: `footnote:${fn.id}`, footnote: fn, isFirstFootnote: i === 0 })
  }
  return items
}

type RowItem = Extract<DocumentItem, { row: TableRow }>
type BlockItem = Extract<DocumentItem, { block: Block }>
type DetailsItem = Extract<DocumentItem, { details: DetailsBlockGroup }>
type FootnoteItem = Extract<DocumentItem, { footnote: FootnoteEntry }>

/** A lazy item whose content can change without the list remounting its row. */
interface DocumentBox {
  readonly key: string
  readonly item: Accessor<DocumentItem>
  peek(): DocumentItem
  update(next: DocumentItem): void
}

function createBox(first: DocumentItem): DocumentBox {
  let current = first
  let sig: ReturnType<typeof createSignal<DocumentItem>> | undefined
  return {
    key: first.key,
    item: () => {
      sig ??= createSignal(current)
      return sig[0]()
    },
    peek: () => current,
    update(next: DocumentItem) {
      current = next
      if (sig) sig[1](() => next)
    },
  }
}

const boxKey = (box: DocumentBox) => box.key

/** Mount Markdown blocks and table rows only around the scroll viewport. */
export function LazyMarkdownView(props: LazyMarkdownViewProps): Child {
  const controller = props.controller ?? createScrollController()
  const anchorTargets = createMemo(() => {
    const map = new Map<string, string>()
    const headings = extractMarkdownHeadings(props.document)
    for (let i = 0; i < headings.length; i++) {
      map.set(`#${headings[i].slug}`, headings[i].key)
    }
    const fns = collectFootnotes(props.document)
    for (let i = 0; i < fns.entries.length; i++) {
      map.set(`#fn:${fns.entries[i].id}`, `footnote:${fns.entries[i].id}`)
    }
    for (const [id, refKey] of fns.firstRefKeyById.entries()) {
      map.set(`#fnref:${id}`, refKey)
    }
    return map
  })

  const handleLink = (href: string): void => {
    if (href.startsWith("#")) {
      const targets = anchorTargets()
      const targetKey = targets.get(href) ?? targets.get(href.toLowerCase())
      if (targetKey !== undefined) {
        controller.scrollTo(targetKey)
        return
      }
    }
    props.onLink?.(href)
  }

  const appearance = useAppearance(props, handleLink)
  const gap = () => props.gap ?? 12
  // A list remounts a row whose item object changes, and every parse makes new objects. Each key keeps one box for as
  // long as it exists: a block that grew while streaming updates the row in place (keeping its text selection), and
  // one that did not change is left alone.
  const boxes = new Map<string, DocumentBox>()
  let pending: [DocumentBox, DocumentItem][] = []
  const items = createMemo<readonly DocumentBox[]>(() => {
    const nextItems = documentItems(props.document, appearance().footnotes)
    const live = new Set<string>()
    const next = new Array<DocumentBox>(nextItems.length)
    for (let i = 0; i < nextItems.length; i++) {
      const item = nextItems[i]
      live.add(item.key)
      let box = boxes.get(item.key)
      if (!box) {
        box = createBox(item)
        boxes.set(item.key, box)
      } else {
        const prev = box.peek()
        if (!Object.is(prev, item) && !sameValue(prev, item)) pending.push([box, item])
      }
      next[i] = box
    }
    if (boxes.size !== live.size) {
      for (const key of boxes.keys()) if (!live.has(key)) boxes.delete(key)
    }
    return next
  })
  createRenderEffect(() => {
    items()
    const updates = pending
    pending = []
    batch(() => { for (const [box, item] of updates) box.update(item) })
  })
  const renderItem = (box: DocumentBox, index: Accessor<number>): Child => {
    const last = () => index() + 1 >= items().length
    const first = box.peek()
    if ("row" in first) {
      const row = () => box.item() as RowItem
      return <Col>
        <Grid columns={row().columns} columnGap={1} align="stretch" class="bg-border">
          <TableRowCells row={row().row} columns={row().columns} align={row().align} header={row().header}
            appearance={appearance()} />
        </Grid>
        {row().continuesTable ? <Rect height={1} class="bg-border" />
          : last() ? null : <Spacer grow={0} minLength={gap()} />}
      </Col>
    }
    if ("details" in first) {
      return <Col>
        <DetailsDisclosure group={(box.item() as DetailsItem).details} appearance={appearance()} />
        {last() ? null : <Spacer grow={0} minLength={gap()} />}
      </Col>
    }
    if ("footnote" in first) {
      const fnItem = () => box.item() as FootnoteItem
      return <Col gap={8}>
        <Show when={fnItem().isFirstFootnote}>
          <Col gap={8} padding={{ top: 8 }}>
            <Rect height={1} class="bg-border" />
            <Text text="Footnotes" class="text-xs font-semibold text-muted-text" />
          </Col>
        </Show>
        <FootnoteRow entry={fnItem().footnote} appearance={appearance()} />
        {last() ? null : <Spacer grow={0} minLength={6} />}
      </Col>
    }
    return <Col>
      <BlockView block={(box.item() as BlockItem).block} appearance={appearance()} />
      {last() ? null : <Spacer grow={0} minLength={gap()} />}
    </Col>
  }
  const estimate = createMemo(() => {
    const lineHeight = Math.ceil(appearance().fontSize * 1.55)
    const spacing = gap()
    return (box: DocumentBox): number => {
      const item = box.peek()
      if ("row" in item) {
        const rowChars = (item.row.position?.end.offset ?? 0) - (item.row.position?.start.offset ?? 0)
        const cols = Math.max(1, item.columns.length)
        const estLines = Math.max(1, Math.min(8, Math.ceil(rowChars / (cols * 28))))
        return estLines * lineHeight + 16 + (item.continuesTable ? 1 : spacing)
      }
      if ("details" in item) return 44 + spacing
      if ("footnote" in item) return (item.isFirstFootnote ? 36 : 0) + 2 * lineHeight + 8
      const { block } = item
      const lines = (block.position?.end.line ?? 1) - (block.position?.start.line ?? 1) + 1
      const chars = Math.max(0, (block.position?.end.offset ?? 0) - (block.position?.start.offset ?? 0))
      if (block.type === "thematicBreak") return 1 + spacing
      if (block.type === "yaml") return Math.max(44, lines * 22 + 36) + spacing
      if (block.type === "heading") return Math.max(1, Math.ceil(chars / 48)) * Math.ceil(lineHeight * 1.35) + spacing
      if (block.type === "code" || block.type === "math") {
        const plugin = pluginFor(appearance(), block.type === "math" ? "math" : block.lang)
        if (plugin?.estimateHeight) return plugin.estimateHeight(lines, lineHeight) + spacing
        return Math.max(1, lines - 2) * lineHeight + 44 + spacing
      }
      // Account for wrapped single-line Markdown paragraphs in O(1) using source byte span while keeping
      // `estimate` width-independent so LazyListState preserves its O(measured) `resizeOnly` fast path.
      const wrappedLines = Math.max(lines, Math.ceil(chars / 72))
      return Math.max(2, wrappedLines) * lineHeight + spacing
    }
  })

  return (
    <Col id={props.id} width={props.width} height={props.height} grow={props.grow ?? 1}
      class={markdownViewVariants({ class: props.class })} vars={props.vars} style={props.style}>
      <Layers grow={1} width="100%" alignment="topStart">
        <LazyList width="100%" height="100%" items={items()} itemKey={boxKey} renderItem={renderItem}
          estimatedItemHeight={estimate()} padding={props.padding} anchor={props.anchor} controller={controller}
          offset={props.offset} onScroll={props.onScroll} overscan={props.overscan}
          selectionScope={appearance().selectable} />
        <VerticalScrollbar controller={controller} />
      </Layers>
    </Col>
  )
}
