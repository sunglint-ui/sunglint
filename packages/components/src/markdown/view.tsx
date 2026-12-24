/** @jsxImportSource @sunglint/ui */
import {
  Col, Grid, GridCell, Index, Layers, LazyList, Match, Paragraph, Rect, Row, Show, Spacer, Switch, Text, ThemeContext,
  batch, createMemo, createRenderEffect, createScrollController, createSignal, fr, untracked, useContext,
  type Accessor, type Child, type ClassList, type ClassValue, type ContainerProps, type PaintColor,
  type ScrollViewProps, type StyleVars, type TextAlignment, type TextRun, type Track,
} from "@sunglint/ui"
import { cva, defaultFontFamily, defaultMonoFamily, type DesignTheme } from "@sunglint/tailwind"
import { Code } from "../code"
import { resolveCodeLanguage } from "../code-tokens"
import { VerticalScrollbar } from "../scrollbar"
import type { MarkdownDocument } from "./parser"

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
  /** Compile-time Tailwind classes overriding the markdown document container. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  onLink?(href: string): void
  /** Render a standalone image. Other images display their alt text. */
  renderImage?(image: MarkdownImage): Child
  /** Render a fenced code block (e.g. live interactive Sunglint). Return undefined to fall back to syntax-highlighted code. */
  renderCode?(block: MarkdownCodeBlock): Child | undefined
}

/** Reusable `<MarkdownView>` container variants compiled via `cva`. */
export const markdownViewVariants = cva("items-stretch")

export interface LazyMarkdownViewProps extends MarkdownViewProps, Pick<ScrollViewProps, "anchor" | "controller" | "offset" | "onScroll"> {
  overscan?: number
}

type Block = MarkdownDocument["children"][number]
type Inline = Extract<Block, { type: "paragraph" }>["children"][number]
type Definition = Extract<Block, { type: "definition" }>
type Table = Extract<Block, { type: "table" }>
type TableRow = Table["children"][number]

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
      case "html":
        out += node.value
        break
      case "break":
        out += " "
        break
      case "strong":
      case "emphasis":
      case "link":
      case "linkReference":
        out += inlinePlainText(node.children)
        break
      case "image":
      case "imageReference":
        out += node.alt ?? ""
        break
    }
  }
  return out
}

/** Extract top-level headings with their stable `LazyMarkdown` item keys for outline navigation. */
export function extractMarkdownHeadings(document: MarkdownDocument): readonly MarkdownHeading[] {
  const headings: MarkdownHeading[] = []
  document.children.forEach((block, index) => {
    if (block.type !== "heading") return
    const text = inlinePlainText(block.children).trim()
    if (!text) return
    headings.push({
      key: blockKey(block, index),
      depth: block.depth,
      text,
    })
  })
  return headings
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

interface Appearance {
  fontFamily: string
  fontSize: number
  codeFontFamily: string
  color: PaintColor
  selectable: boolean
  wrapCode: boolean
  definitions: ReadonlyMap<string, Definition>
  onLink: MarkdownViewProps["onLink"]
  renderImage: MarkdownViewProps["renderImage"]
  renderCode: MarkdownViewProps["renderCode"]
}

interface InlineStyle {
  bold?: boolean
  italic?: boolean
  href?: string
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
        visit(block.children)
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

function textRuns(content: readonly Inline[], appearance: Appearance, size: number, weight: number): TextRun[] {
  const runs: TextRun[] = []
  function append(text: string, style: InlineStyle, code = false): void {
    if (!text) return
    const typeface = font(code ? Math.max(1, size - 1) : size, code ? appearance.codeFontFamily : appearance.fontFamily,
      style.bold ? 700 : weight, style.italic)
    const color = code && !style.href ? "codeString" : undefined
    const last = runs.at(-1)
    if (last && last.font === typeface && last.color === color && last.href === style.href) {
      runs[runs.length - 1] = { ...last, text: last.text + text }
    } else {
      runs.push({ text, font: typeface, color, href: style.href })
    }
  }
  function visit(nodes: readonly Inline[], style: InlineStyle): void {
    for (const node of nodes) {
      switch (node.type) {
        case "text":
          // Keep explicit Markdown line breaks while treating soft breaks as spaces.
          append(node.value.replace(/[ \t]*(?:\r\n|\r|\n)[ \t]*/g, " "), style)
          break
        case "break": append("\n", style); break
        case "html": append(node.value, style); break
        case "inlineCode": append(node.value, style, true); break
        case "strong": visit(node.children, { ...style, bold: true }); break
        case "emphasis": visit(node.children, { ...style, italic: true }); break
        case "link": visit(node.children, { ...style, href: linkTarget(node.url) }); break
        case "linkReference":
          visit(node.children, { ...style, href: linkTarget(appearance.definitions.get(node.identifier)?.url) })
          break
        case "image":
        case "imageReference":
          append(node.alt ?? "", style)
          break
      }
    }
  }
  visit(content, {})
  return runs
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
  const runs = createMemo(() => textRuns(props.content, props.appearance, size(), weight()), undefined, { equals: sameValue })
  const label = createMemo(() => isHeading() ? runs().map(run => run.text).join("") : undefined)
  return <Paragraph runs={runs()} font={font(size(), props.appearance.fontFamily, weight())}
    color={props.appearance.color} lineHeight={Math.ceil(size() * (isHeading() ? 1.35 : 1.55))}
    whiteSpace="pre-wrap" align={props.align} selectable={props.appearance.selectable} onLink={props.appearance.onLink}
    accessibility={label() ? { role: "heading", level: props.headingLevel, label: label()! } : undefined} />
}

type BlockOf<T extends Block["type"]> = Extract<Block, { type: T }>

function TableRowCells(props: {
  row: TableRow; columns: readonly Track[]; align: Table["align"]; header: boolean; appearance: Appearance
}): Child {
  return <Index each={props.columns}>
    {(_, column) => <GridCell class={props.header ? "bg-s2/55 dark:bg-s0 p-2" : "bg-s1 p-2"}>
      <Prose content={props.row.children[column]?.children ?? []} appearance={props.appearance}
        align={props.align?.[column] ?? "left"} weight={props.header ? 600 : 400} />
    </GridCell>}
  </Index>
}

function TableBlock(props: { block: BlockOf<"table">; appearance: Appearance }): Child {
  const columns = createMemo(
    () => Array.from({ length: props.block.children[0]?.children.length ?? 0 }, () => fr(1)),
    undefined, { equals: (a, b) => a.length === b.length })
  return <Show when={columns().length > 0}>
    <Grid columns={columns()} gap={1} align="stretch" class="bg-border rounded-md border border-border" clip>
      <Index each={props.block.children}>
        {(row, index) => <TableRowCells row={row()} columns={columns()} align={props.block.align} header={index === 0}
          appearance={props.appearance} />}
      </Index>
    </Grid>
  </Show>
}

function Blocks(props: { blocks: readonly Block[]; appearance: Appearance }): Child {
  return <Index each={props.blocks}>{block => <BlockView block={block()} appearance={props.appearance} />}</Index>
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
          <Col grow={1} gap={item().spread ? 8 : 3}><Blocks blocks={item().children} appearance={props.appearance} /></Col>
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
    const source = only.type === "image" ? only : appearance.definitions.get(only.identifier)
    return source ? { src: source.url, alt: only.alt ?? "", title: source.title ?? undefined } : undefined
  }, undefined, { equals: sameValue })
  const text = () => <Prose content={props.block.children} appearance={props.appearance} />
  return <Show when={image()} keyed fallback={text()}>
    {descriptor => props.appearance.renderImage?.(descriptor()) ?? text()}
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
  const fallback = () => (
    <Code code={props.block.value} language={resolveCodeLanguage(props.block.lang ?? undefined)}
      font={font(Math.max(1, props.appearance.fontSize - 1), props.appearance.codeFontFamily, 400)}
      lineHeight={Math.ceil(Math.max(1, props.appearance.fontSize - 1) * 1.55)}
      wrap={props.appearance.wrapCode} selectable={props.appearance.selectable} />
  )
  return <Show when={headerKey() !== undefined ? headerKey() : false} keyed fallback={fallback()}>
    {() => props.appearance.renderCode?.(descriptor) ?? fallback()}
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
      <Prose content={node<"heading">().children} appearance={props.appearance} weight={600}
        headingLevel={node<"heading">().depth}
        size={Math.round(props.appearance.fontSize * headingScale[node<"heading">().depth - 1])} />
    </Match>
    <Match when={type() === "code"}><CodeBlock block={node<"code">()} appearance={props.appearance} /></Match>
    <Match when={type() === "blockquote"}>
      <Row align="stretch" gap={12}>
        <Rect width={3} class="bg-control-border rounded-xs" />
        <Col grow={1} gap={8}><Blocks blocks={node<"blockquote">().children} appearance={props.appearance} /></Col>
      </Row>
    </Match>
    <Match when={type() === "list"}><ListBlock block={node<"list">()} appearance={props.appearance} /></Match>
    <Match when={type() === "thematicBreak"}><Rect height={1} class="bg-border" /></Match>
    <Match when={type() === "table"}><TableBlock block={node<"table">()} appearance={props.appearance} /></Match>
    <Match when={type() === "html"}><Prose content={[node<"html">()]} appearance={props.appearance} /></Match>
  </Switch>
}

function useAppearance(props: MarkdownViewProps): Accessor<Appearance> {
  const theme = useContext(ThemeContext)
  const definitions = createMemo(() => definitionsIn(props.document))
  return createMemo(() => {
    // Unset fonts follow the theme's families and text scale.
    const { typography } = theme.get() as DesignTheme
    const fontSize = props.fontSize ?? defaultFontSize * (typography?.scale ?? 1)
    return {
      fontFamily: props.fontFamily ?? typography?.family ?? defaultFontFamily,
      fontSize: Number.isFinite(fontSize) && fontSize > 0 ? Math.max(1, fontSize) : defaultFontSize,
      codeFontFamily: props.codeFontFamily ?? typography?.monoFamily ?? defaultMonoFamily,
      color: props.color ?? "text", selectable: props.selectable ?? true, wrapCode: props.wrapCode ?? false,
      onLink: props.onLink, renderImage: props.renderImage, renderCode: props.renderCode, definitions: definitions(),
    }
  })
}

/** Lay out an already parsed Markdown document. */
export function MarkdownView(props: MarkdownViewProps): Child {
  const appearance = useAppearance(props)
  return <Col id={props.id} width={props.width} height={props.height} grow={props.grow} padding={props.padding}
    class={markdownViewVariants({ class: props.class })} vars={props.vars}
    style={props.style} gap={props.gap ?? 12} selectionScope={appearance().selectable}>
    <Index each={props.document.children}>
      {block => <BlockView block={block()} appearance={appearance()} />}
    </Index>
  </Col>
}

type DocumentItem = { key: string; block: Block } | {
  key: string
  row: TableRow
  columns: readonly Track[]
  align: Table["align"]
  header: boolean
  continuesTable: boolean
}

const cachedBlockItems = new WeakMap<Block, readonly DocumentItem[]>()

function itemsForBlock(block: Block, index: number): readonly DocumentItem[] {
  if (block.type === "definition" || block.type === "listItem") return []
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

function documentItems(document: MarkdownDocument): readonly DocumentItem[] {
  const items: DocumentItem[] = []
  const blocks = document.children
  for (let index = 0; index < blocks.length; index++) {
    const blockItems = itemsForBlock(blocks[index], index)
    for (let j = 0; j < blockItems.length; j++) items.push(blockItems[j])
  }
  return items
}

type RowItem = Extract<DocumentItem, { row: TableRow }>
type BlockItem = Extract<DocumentItem, { block: Block }>

/** A lazy item whose content can change without the list remounting its row. */
interface DocumentBox {
  readonly key: string
  readonly item: Accessor<DocumentItem>
  update(next: DocumentItem): void
}

function createBox(first: DocumentItem): DocumentBox {
  const [item, setItem] = createSignal(first)
  return { key: first.key, item, update: next => setItem(() => next) }
}

const boxKey = (box: DocumentBox) => box.key

/** Mount Markdown blocks and table rows only around the scroll viewport. */
export function LazyMarkdownView(props: LazyMarkdownViewProps): Child {
  const appearance = useAppearance(props)
  const gap = () => props.gap ?? 12
  // A list remounts a row whose item object changes, and every parse makes new objects. Each key keeps one box for as
  // long as it exists: a block that grew while streaming updates the row in place (keeping its text selection), and
  // one that did not change is left alone.
  const boxes = new Map<string, DocumentBox>()
  let pending: [DocumentBox, DocumentItem][] = []
  const items = createMemo<readonly DocumentBox[]>(() => {
    const nextItems = documentItems(props.document)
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
        const prev = untracked(box.item)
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
    if ("row" in untracked(box.item)) {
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
    return <Col>
      <BlockView block={(box.item() as BlockItem).block} appearance={appearance()} />
      {last() ? null : <Spacer grow={0} minLength={gap()} />}
    </Col>
  }
  const estimate = createMemo(() => {
    const lineHeight = Math.ceil(appearance().fontSize * 1.55)
    const spacing = gap()
    return (box: DocumentBox): number => {
      const item = box.item()
      if ("row" in item) return 2 * lineHeight + 16 + (item.continuesTable ? 1 : spacing)
      const { block } = item
      const lines = (block.position?.end.line ?? 1) - (block.position?.start.line ?? 1) + 1
      if (block.type === "thematicBreak") return 1 + spacing
      if (block.type === "heading") return 2 * lineHeight + spacing
      if (block.type === "code") return Math.max(1, lines - 2) * lineHeight + 16 + spacing
      return Math.max(2, lines) * lineHeight + spacing
    }
  })

  const controller = props.controller ?? createScrollController()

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
