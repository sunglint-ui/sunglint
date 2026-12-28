import type { LayoutItemOrder } from "../layout/protocol"
import { batch } from "../runtime/reactive"
import type { HostNode } from "../runtime/tree-nodes"
import type { Key } from "../runtime/views"
import type { ParagraphCache } from "./layout"
import type { ParagraphCaret, ParagraphSelection } from "./paragraph-selection"

export interface DocumentBlock {
  readonly node: HostNode
  readonly selection: ParagraphSelection
  readonly item?: Key
  readonly ordinal: number
}

export interface DocumentCaret extends ParagraphCaret {
  readonly block: DocumentBlock
}

interface TextRange {
  readonly text: string
  readonly start: number
  readonly end: number
  readonly boxes?: ParagraphCache["boxes"]
}

interface BlockRange extends TextRange {
  readonly block: DocumentBlock
}

interface DocumentRange {
  readonly anchor: DocumentCaret
  readonly head: DocumentCaret
  readonly forward: boolean
  readonly blocks: readonly BlockRange[]
}

function equalCaret(a: DocumentCaret, b: DocumentCaret): boolean {
  return a.block.selection === b.block.selection && a.offset === b.offset && a.line === b.line && a.x === b.x
}

function preservesText(span: TextRange, old: TextRange): boolean {
  return span.text === old.text || span.text.startsWith(old.text.slice(0, old.end))
}

/** A drawing is copied whole, even when the selection covers only a part of it. */
function copiedText({ text, start, end, boxes }: TextRange): string {
  let copied = ""
  for (const box of boxes ?? []) {
    if (box.end <= start || box.start >= end) continue
    copied += text.slice(start, Math.max(start, box.start)) + box.text
    start = box.end
  }
  return copied + text.slice(start, Math.max(start, end))
}

/** Store the selection in document order and give each paragraph its local range. */
export class DocumentSelection {
  private range?: DocumentRange
  // Only text and local offsets survive eviction. The view tree retains the two endpoint rows.
  private readonly visited = new Map<Key, Map<number, TextRange>>()

  constructor(private readonly list?: Pick<LayoutItemOrder, "itemIndex">) {}

  get anchor(): DocumentCaret | undefined { return this.range?.anchor }
  get head(): DocumentCaret | undefined { return this.range?.head }

  get hasRange(): boolean {
    const range = this.range
    return Boolean(range && (range.anchor.block.selection !== range.head.block.selection || range.anchor.offset !== range.head.offset))
  }

  select(blocks: readonly DocumentBlock[], anchor: DocumentCaret, head: DocumentCaret): void {
    const previous = this.range
    if (previous && equalCaret(previous.anchor, anchor) && equalCaret(previous.head, head)) return
    if (!previous || previous.anchor.block.selection !== anchor.block.selection || previous.anchor.offset !== anchor.offset) {
      this.visited.clear()
    }
    const range = this.project(blocks, anchor, head)
    if (range) this.show(range)
    else this.clear()
  }

  selectAll(blocks: readonly DocumentBlock[]): void {
    let anchor: DocumentCaret | undefined
    let head: DocumentCaret | undefined
    for (const block of blocks) {
      const extent = block.selection.textRange()
      if (!extent) continue
      anchor ??= { block, offset: extent.start }
      head = { block, offset: extent.end }
    }
    if (anchor && head) this.select(blocks, anchor, head)
  }

  refresh(blocks: readonly DocumentBlock[]): void {
    const previous = this.range
    if (!previous) return
    const next = this.project(blocks, previous.anchor, previous.head)
    if (!next || !this.preservesRange(previous, next)) {
      this.clear()
      return
    }
    this.show(next)
  }

  copy(): string | undefined {
    const range = this.range
    if (!range || !this.hasRange) return
    return (this.list ? this.visitedInRange(this.list, range) : range.blocks).map(copiedText).join("\n\n")
  }

  clear(): void {
    const previous = this.range
    this.range = undefined
    this.visited.clear()
    if (previous) batch(() => {
      for (const { block } of previous.blocks) block.selection.clear()
    })
  }

  private preservesRange(previous: DocumentRange, next: DocumentRange): boolean {
    if (this.list) {
      return next.blocks.every(span => {
        const { item, ordinal } = span.block
        const saved = item === undefined ? undefined : this.visited.get(item)?.get(ordinal)
        return !saved || preservesText(span, saved)
      })
    }
    return next.blocks.length === previous.blocks.length && next.blocks.every((span, index) => {
      const old = previous.blocks[index]
      return span.block.selection === old.block.selection && span.start === old.start && span.end === old.end && preservesText(span, old)
    })
  }

  private visitedInRange(list: Pick<LayoutItemOrder, "itemIndex">, { anchor, head, forward }: DocumentRange): TextRange[] {
    const first = (forward ? anchor : head).block
    const last = (forward ? head : anchor).block
    if (first.item === undefined || last.item === undefined) return []
    const firstIndex = list.itemIndex(first.item)
    const lastIndex = list.itemIndex(last.item)
    if (firstIndex === undefined || lastIndex === undefined) return []
    const rows: { index: number; ranges: Map<number, TextRange> }[] = []
    for (const [key, ranges] of this.visited) {
      const index = list.itemIndex(key)
      if (index !== undefined && index >= firstIndex && index <= lastIndex) rows.push({ index, ranges })
    }
    return rows.sort((a, b) => a.index - b.index).flatMap(({ index, ranges }) => {
      const start = index === firstIndex ? first.ordinal : 0
      const end = index === lastIndex ? last.ordinal : Infinity
      return [...ranges].filter(([ordinal]) => ordinal >= start && ordinal <= end)
        .sort(([a], [b]) => a - b).map(([, span]) => span)
    })
  }

  private project(blocks: readonly DocumentBlock[], anchor: DocumentCaret, head: DocumentCaret): DocumentRange | undefined {
    const anchorIndex = blocks.findIndex(block => block.selection === anchor.block.selection)
    const headIndex = blocks.findIndex(block => block.selection === head.block.selection)
    if (anchorIndex < 0 || headIndex < 0) return
    anchor = { ...anchor, block: blocks[anchorIndex] }
    head = { ...head, block: blocks[headIndex] }
    const forward = anchorIndex === headIndex ? anchor.offset <= head.offset : anchorIndex < headIndex
    const first = forward ? anchor : head
    const last = forward ? head : anchor
    const selected: BlockRange[] = []
    for (let index = Math.min(anchorIndex, headIndex); index <= Math.max(anchorIndex, headIndex); index++) {
      const block = blocks[index]
      const extent = block.selection.textRange()
      if (!extent) {
        if (block === first.block || block === last.block) return
        continue
      }
      const start = block === first.block ? first.offset : extent.start
      const end = block === last.block ? last.offset : extent.end
      if (start < extent.start || end > extent.end ||
          (block === first.block && !block.selection.isBoundary(start)) ||
          (block === last.block && !block.selection.isBoundary(end))) return
      selected.push({ block, text: extent.text, start, end, boxes: extent.boxes })
    }
    return { anchor, head, forward, blocks: selected }
  }

  private show(range: DocumentRange): void {
    const previous = this.range
    this.range = range
    const remaining = new Set(range.blocks.map(span => span.block.selection))
    batch(() => {
      for (const { block } of previous?.blocks ?? []) {
        if (!remaining.has(block.selection)) block.selection.clear()
      }
      for (const { block, text, start, end, boxes } of range.blocks) {
        const { item, ordinal, selection } = block
        if (item !== undefined) {
          let saved = this.visited.get(item)
          if (!saved) this.visited.set(item, saved = new Map())
          saved.set(ordinal, { text, start, end, boxes })
        }
        const anchor = range.forward ? start : end
        const offset = range.forward ? end : start
        selection.setRange(anchor, block === range.head.block ? range.head : { offset })
      }
    })
  }
}
