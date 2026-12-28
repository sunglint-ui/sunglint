import {
  EditorTextLayout,
  createSignal,
  type Bounds, type EditorTextEdit, type KeyInputEvent, type PointerInputEvent, type Size,
  type TextCaret, type TextInputCommand, type TextInputPreedit, type TextInputStreamConnection,
  type TextInputStreamTarget, type ViewHost,
} from "@sunglint/ui"
import type { EditorTextServices } from "@sunglint/ui/host"

interface HistorySnapshot {
  readonly value: string
  readonly anchor: number
  readonly focus: number
}

const MAX_HISTORY = 64
const DOUBLE_CLICK_MS = 380
const DOUBLE_CLICK_DIST = 6

let graphemeSegmenter: Intl.Segmenter | undefined

function getGraphemeStops(text: string): number[] {
  const seg = graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" })
  const stops = [0]
  for (const part of seg.segment(text)) {
    stops.push(part.index + part.segment.length)
  }
  return stops
}

export function prevGrapheme(text: string, offset: number): number {
  if (offset <= 0) return 0
  const stops = getGraphemeStops(text)
  for (let i = stops.length - 1; i >= 0; i--) {
    if (stops[i] < offset) return stops[i]
  }
  return 0
}

export function nextGrapheme(text: string, offset: number): number {
  if (offset >= text.length) return text.length
  const stops = getGraphemeStops(text)
  for (let i = 0; i < stops.length; i++) {
    if (stops[i] > offset) return stops[i]
  }
  return text.length
}

function charClass(ch: string): number {
  if (!ch) return 0
  if (/\s/.test(ch)) return 1
  if (/[\p{L}\p{N}_]/u.test(ch)) return 2
  return 3
}

export function prevWord(text: string, offset: number): number {
  let i = Math.min(offset, text.length)
  while (i > 0 && charClass(text[i - 1]) === 1) i--
  if (i === 0) return 0
  const cls = charClass(text[i - 1])
  while (i > 0 && charClass(text[i - 1]) === cls) i--
  return i
}

export function nextWord(text: string, offset: number): number {
  let i = Math.max(0, offset)
  const len = text.length
  while (i < len && charClass(text[i]) === 1) i++
  if (i >= len) return len
  const cls = charClass(text[i])
  while (i < len && charClass(text[i]) === cls) i++
  return i
}

export function wordRangeAt(text: string, offset: number): [number, number] {
  if (text.length === 0) return [0, 0]
  const idx = Math.min(offset, text.length - 1)
  const cls = charClass(text[idx])
  let start = idx
  let end = idx + 1
  while (start > 0 && charClass(text[start - 1]) === cls) start--
  while (end < text.length && charClass(text[end]) === cls) end++
  return [start, end]
}

export function clampOffset(offset: number, len: number): number {
  return Math.max(0, Math.min(len, offset))
}

export interface TextFieldCoreOptions {
  readonly multiline: boolean
  readonly wrap?: () => boolean
  readonly value: () => string
  readonly onChange: (next: string) => void
  readonly onSubmit?: (value: string) => void
  readonly onKeyDown?: (event: KeyInputEvent) => boolean | void
  readonly onFocusChange?: (focused: boolean) => void
  readonly onSelectionChange?: (selection: { readonly anchor: number; readonly focus: number }) => void
  readonly autoFocus?: () => boolean
  readonly selectOnFocus?: () => boolean
  readonly disabled: () => boolean
  readonly readOnly: () => boolean
  readonly mask?: () => boolean
  readonly maxLength?: () => number | undefined
  readonly label: () => string
  readonly font: () => string
  readonly lineHeight: () => number
  readonly padX: () => number
  readonly padY: () => number
  readonly gutterLeft?: () => number
}

export interface TextFieldRenderState {
  readonly displayText: string
  readonly layout: EditorTextLayout
  readonly selStart: number
  readonly selEnd: number
  readonly caretOffset: number
  readonly caret: TextCaret
  readonly preeditStart: number
  readonly preeditEnd: number
  readonly scrollX: number
  readonly scrollY: number
}

interface ScrollAnchor {
  readonly offset: number
  readonly within: number
  /** The scroll offset and text this was read for. */
  readonly y: number
  readonly text: string
}

export class TextFieldCore {
  private readonly focusedSig = createSignal(false)
  private readonly anchorSig = createSignal(0)
  private readonly focusSig = createSignal(0)
  private readonly preeditSig = createSignal<TextInputPreedit | undefined>(undefined)
  private readonly scrollXSig = createSignal(0)
  private readonly scrollYSig = createSignal(0)
  private readonly draggingSig = createSignal(false)

  private host?: ViewHost
  private conn?: TextInputStreamConnection
  private cachedLayout?: EditorTextLayout
  private cachedMaxLineWidthLayout?: EditorTextLayout
  private cachedMaxLineWidth = 0
  private cachedDisplayText?: string
  private cachedWrapWidth?: number
  private cachedFont?: string
  private cachedLineHeight?: number
  private scrollAnchor?: ScrollAnchor
  private pendingEdit?: { readonly prevText: string; readonly nextText: string; readonly edit: EditorTextEdit }
  private lastSize: Size = { width: 0, height: 0 }
  private preferredX?: number
  private preferredLine?: number
  private undoStack: HistorySnapshot[] = []
  private redoStack: HistorySnapshot[] = []
  private lastClickAt = 0
  private lastClickX = 0
  private lastClickY = 0
  private clickStreak = 0

  constructor(private readonly opts: TextFieldCoreOptions) {}

  get focused(): boolean { return this.focusedSig[0]() }
  get preedit(): TextInputPreedit | undefined { return this.preeditSig[0]() }
  get scrollX(): number { return this.scrollXSig[0]() }
  get scrollY(): number { return this.scrollYSig[0]() }
  get dragging(): boolean { return this.draggingSig[0]() }
  get layout(): EditorTextLayout | undefined { return this.cachedLayout }

  get anchor(): number { return clampOffset(this.anchorSig[0](), this.opts.value().length) }
  get focus(): number { return clampOffset(this.focusSig[0](), this.opts.value().length) }

  selectionRange(): [number, number] {
    const a = this.anchor
    const f = this.focus
    return a <= f ? [a, f] : [f, a]
  }

  setSelection(anchor: number, focus: number, clearPreferredX = true): void {
    const len = this.opts.value().length
    const nextAnchor = clampOffset(anchor, len)
    const nextFocus = clampOffset(focus, len)
    this.anchorSig[1](nextAnchor)
    this.focusSig[1](nextFocus)
    if (clearPreferredX) this.preferredX = undefined
    this.preferredLine = undefined
    this.ensureCaretVisible()
    this.conn?.reposition()
    this.opts.onSelectionChange?.({ anchor: nextAnchor, focus: nextFocus })
  }

  /** Replace the full value and selection atomically while recording an undo snapshot. */
  applyEdit(next: string, nextAnchor: number, nextFocus: number, editHint?: EditorTextEdit): void {
    if (this.opts.disabled() || this.opts.readOnly()) return
    const current = this.opts.value()
    const limit = this.opts.maxLength?.()
    const bounded = limit !== undefined && limit >= 0 && next.length > limit ? next.slice(0, limit) : next
    const anchor = clampOffset(nextAnchor, bounded.length)
    const focus = clampOffset(nextFocus, bounded.length)
    if (bounded !== current) {
      this.pushUndo()
      if (editHint && !this.isMasked() && (!this.preedit || this.preedit.text.length === 0)) {
        this.pendingEdit = { prevText: current, nextText: bounded, edit: editHint }
      }
    }
    this.anchorSig[1](anchor)
    this.focusSig[1](focus)
    this.preferredX = undefined
    this.preferredLine = undefined
    if (bounded !== current) this.opts.onChange(bounded)
    this.ensureCaretVisible()
    this.conn?.reposition()
    this.opts.onSelectionChange?.({ anchor, focus })
  }

  focusField(origin?: "pointer"): void {
    if (this.opts.disabled()) return
    this.conn?.focus(origin)
  }

  /** Where a visual row begins in the text. Wrapped lines take several rows. */
  rowStart(row: number): number {
    const layout = this.cachedLayout
    return layout && layout.lineCount > 0 ? layout.lineAt(clampOffset(row, layout.lineCount - 1)).start : 0
  }

  private isWrapped(): boolean {
    return this.opts.multiline && (this.opts.wrap?.() ?? true)
  }

  private textOriginX(): number {
    return (this.opts.gutterLeft?.() ?? 0) + this.opts.padX()
  }

  private computeMaxLineWidth(layout: EditorTextLayout): number {
    if (this.cachedMaxLineWidthLayout === layout) return this.cachedMaxLineWidth
    let maxW = 0
    const count = layout.lineCount
    if (count <= 1000) {
      for (let i = 0; i < count; i++) {
        const w = layout.lineWidth(i)
        if (w > maxW) maxW = w
      }
    } else {
      // O(1) lookup of top 4 longest unwrapped lines via precomputed logical index.
      const candidates = layout.longestParagraphLines
      for (let k = 0; k < candidates.length; k++) {
        const idx = candidates[k]
        if (idx >= 0 && idx < count) {
          const w = layout.lineWidth(idx)
          if (w > maxW) maxW = w
        }
      }
    }
    this.cachedMaxLineWidthLayout = layout
    this.cachedMaxLineWidth = maxW
    return maxW
  }

  setScrollX(nextX: number): void {
    const maxX = this.maxScrollX()
    const clamped = Math.max(0, Math.min(maxX, nextX))
    if (clamped !== this.scrollX) {
      this.scrollXSig[1](clamped)
      this.conn?.reposition()
    }
  }

  setScrollY(nextY: number): void {
    const layout = this.cachedLayout
    if (!layout?.estimated) return this.moveTo(Math.max(0, Math.min(this.maxScrollY(), nextY)))
    if (nextY <= 0) return this.moveTo(this.place(layout, 0, 0))
    if (nextY >= this.maxScrollY()) return this.moveTo(this.place(layout, this.cachedDisplayText!.length, layout.height))
    const top = this.topRow(layout)
    const move = nextY - (layout.caret(top.offset).y + top.within)
    // A short move counts from the text on screen, a long one lands on whichever row is there.
    if (Math.abs(move) < this.innerHeight()) return this.moveTo(this.place(layout, top.offset, top.within + move))
    const lh = this.opts.lineHeight()
    const row = layout.lineAt(Math.floor(nextY / lh))
    this.moveTo(this.place(layout, row.start, nextY % lh))
  }

  private moveTo(y: number): void {
    if (y === this.scrollY) return
    this.scrollYSig[1](y)
    this.conn?.reposition()
  }

  private innerHeight(): number {
    return Math.max(1, this.lastSize.height - this.opts.padY() * 2)
  }

  /** The row at the top of the view: the start of its text, and how far it is scrolled past. */
  private topRow(layout: EditorTextLayout): ScrollAnchor {
    const y = this.scrollY, known = this.scrollAnchor
    if (known && known.y === y && known.text === this.cachedDisplayText) return known
    const lh = this.opts.lineHeight()
    const row = Math.max(0, Math.min(layout.lineCount - 1, Math.floor(y / lh)))
    return { offset: layout.lineAt(row).start, within: y - row * lh, y, text: this.cachedDisplayText! }
  }

  /**
   * Scroll offset that puts the top of the view `below` px under the top of the row holding `offset`, kept inside the
   * text. A large file counts the rows it has not wrapped yet by an estimate, so the rows that become visible are
   * wrapped here and the offset follows the text until no count changes. Each round wraps a block for the first time.
   */
  private place(layout: EditorTextLayout, offset: number, below: number): number {
    const lh = this.opts.lineHeight(), innerH = this.innerHeight(), padY = this.opts.padY()
    for (;;) {
      const y = Math.max(0, Math.min(Math.max(0, layout.height - innerH), layout.caret(offset).y + below))
      const read = layout.materializedBlocks
      const last = Math.min(layout.lineCount - 1, Math.ceil((y + innerH + padY * 2) / lh))
      for (let row = Math.max(0, Math.floor((y - padY) / lh)); row <= last; row++) layout.lineAt(row)
      if (layout.materializedBlocks !== read) continue
      // Keep the exact number for the same place, so that settling again never writes the signal.
      const settled = Math.abs(y - this.scrollY) < 1e-3 ? this.scrollY : y
      const row = Math.max(0, Math.min(layout.lineCount - 1, Math.floor(settled / lh)))
      this.scrollAnchor = { offset: layout.lineAt(row).start, within: settled - row * lh, y: settled, text: this.cachedDisplayText! }
      return settled
    }
  }

  /** Return the 1-based logical line currently at the top of the scroll viewport. */
  topLogicalLine(): number {
    const lh = Math.max(1, this.opts.lineHeight())
    const visualIdx = Math.max(0, Math.floor(this.scrollY / lh))
    const layout = this.cachedLayout
    if (!layout || layout.lineCount === 0) return visualIdx + 1
    const clamped = Math.min(visualIdx, layout.lineCount - 1)
    return layout.paragraphAtOffset(layout.lineAt(clamped).start) + 1
  }

  /** Scroll vertically so that 1-based logical `line` aligns near the top of the viewport without stealing focus. */
  scrollToLine(line: number): void {
    const lh = Math.max(1, this.opts.lineHeight())
    const targetIdx = Math.max(0, Math.floor(line) - 1)
    const layout = this.cachedLayout
    if (layout && layout.paragraphCount > 0) {
      const clampedPara = Math.min(targetIdx, layout.paragraphCount - 1)
      const offset = layout.paragraphStart(clampedPara)
      if (layout.estimated) return this.moveTo(this.place(layout, offset, 0))
      this.setScrollY(layout.caret(offset).line * lh)
      return
    }
    this.setScrollY(targetIdx * lh)
  }

  scrollMetrics(): {
    offset: number
    maxOffset: number
    viewportHeight: number
    contentHeight: number
    offsetX: number
    maxOffsetX: number
    viewportWidth: number
    contentWidth: number
  } {
    const padX = this.opts.padX()
    const padY = this.opts.padY()
    const gutter = this.opts.gutterLeft?.() ?? 0
    const viewportHeight = Math.max(0, this.lastSize.height - padY * 2)
    const contentHeight = this.cachedLayout ? this.cachedLayout.height : this.opts.lineHeight()
    const maxOffset = Math.max(0, contentHeight - viewportHeight)
    const viewportWidth = Math.max(0, this.lastSize.width - gutter - padX * 2)
    const contentWidth = this.cachedLayout && !this.isWrapped()
      ? this.computeMaxLineWidth(this.cachedLayout)
      : viewportWidth
    const maxOffsetX = this.isWrapped() ? 0 : Math.max(0, contentWidth - viewportWidth + 12)
    return {
      offset: Math.min(this.scrollY, maxOffset),
      maxOffset,
      viewportHeight,
      contentHeight,
      offsetX: Math.min(this.scrollX, maxOffsetX),
      maxOffsetX,
      viewportWidth,
      contentWidth,
    }
  }

  private maxScrollX(): number {
    return this.scrollMetrics().maxOffsetX
  }

  private maxScrollY(): number {
    return this.scrollMetrics().maxOffset
  }

  private isMasked(): boolean {
    return Boolean(this.opts.mask?.())
  }

  private buildDisplayText(): { displayText: string; preeditStart: number; preeditEnd: number } {
    const raw = this.opts.value()
    const base = this.isMasked() ? "•".repeat(raw.length) : raw
    const pre = this.preedit
    if (!pre || pre.text.length === 0) {
      return { displayText: base, preeditStart: -1, preeditEnd: -1 }
    }
    const [selStart, selEnd] = this.selectionRange()
    const preText = this.isMasked() ? "•".repeat(pre.text.length) : pre.text
    return {
      displayText: base.slice(0, selStart) + preText + base.slice(selEnd),
      preeditStart: selStart,
      preeditEnd: selStart + preText.length,
    }
  }

  resolveLayout(services: EditorTextServices, width: number, height: number): TextFieldRenderState {
    this.lastSize = { width, height }
    const font = this.opts.font()
    const lineHeight = this.opts.lineHeight()
    const padX = this.opts.padX()
    const gutter = this.opts.gutterLeft?.() ?? 0
    const wrapWidth = this.isWrapped()
      ? Math.max(24, width - gutter - padX * 2)
      : this.opts.multiline
        ? Infinity
        : undefined
    const { displayText, preeditStart, preeditEnd } = this.buildDisplayText()

    let layout = this.cachedLayout
    if (
      !layout ||
      this.cachedDisplayText !== displayText ||
      this.cachedWrapWidth !== wrapWidth ||
      this.cachedFont !== font ||
      this.cachedLineHeight !== lineHeight
    ) {
      const edit =
        this.pendingEdit &&
        this.pendingEdit.prevText === this.cachedDisplayText &&
        this.pendingEdit.nextText === displayText
          ? this.pendingEdit.edit
          : undefined
      this.pendingEdit = undefined
      layout = new EditorTextLayout(displayText, font, lineHeight, services, wrapWidth, layout, edit)
      this.cachedLayout = layout
      this.cachedDisplayText = displayText
      this.cachedWrapWidth = wrapWidth
      this.cachedFont = font
      this.cachedLineHeight = lineHeight
    }

    const [selStart, selEnd] = this.selectionRange()
    const pre = this.preedit
    const caretOffset = pre && pre.text.length > 0
      ? preeditStart + clampOffset(pre.selectionEnd, pre.text.length)
      : this.focus
    let caret = layout.caret(caretOffset, this.preferredLine)

    // Keep scroll offsets valid on resize or content shrink
    let sx = this.scrollX
    let sy = this.scrollY
    if (!this.isWrapped()) {
      const innerW = Math.max(1, width - gutter - padX * 2)
      const contentW = this.opts.multiline ? this.computeMaxLineWidth(layout) : layout.lineWidth(0)
      const maxX = Math.max(0, contentW - innerW + (this.opts.multiline ? 12 : 2))
      if (sx > maxX) {
        sx = maxX
        this.scrollXSig[1](sx)
      }
    } else if (sx !== 0) {
      sx = 0
      this.scrollXSig[1](0)
    }
    if (this.opts.multiline) {
      if (layout.estimated) {
        // Wrapping the rows on screen can move the caret, and wrapping the caret's block can move the rows.
        for (let read = -1; read !== layout.materializedBlocks;) {
          const top = this.topRow(layout)
          sy = this.place(layout, top.offset, top.within)
          if (sy !== this.scrollY) this.scrollYSig[1](sy)
          read = layout.materializedBlocks
          caret = layout.caret(caretOffset, this.preferredLine)
        }
      } else {
        const maxY = Math.max(0, layout.height - this.innerHeight())
        if (sy > maxY) {
          sy = maxY
          this.scrollYSig[1](sy)
        }
      }
    }

    return {
      displayText,
      layout,
      selStart: pre && pre.text.length > 0 ? caretOffset : selStart,
      selEnd: pre && pre.text.length > 0 ? caretOffset : selEnd,
      caretOffset,
      caret,
      preeditStart,
      preeditEnd,
      scrollX: sx,
      scrollY: sy,
    }
  }

  measureContentHeight(width: number, services: EditorTextServices): number {
    const font = this.opts.font()
    const lineHeight = this.opts.lineHeight()
    const padX = this.opts.padX()
    const padY = this.opts.padY()
    const gutter = this.opts.gutterLeft?.() ?? 0
    const wrapWidth = this.isWrapped()
      ? Math.max(24, width - gutter - padX * 2)
      : this.opts.multiline
        ? Infinity
        : undefined
    const { displayText } = this.buildDisplayText()
    const layout = new EditorTextLayout(displayText, font, lineHeight, services, wrapWidth, this.cachedLayout)
    return layout.height + padY * 2
  }

  private ensureCaretVisible(): void {
    if (!this.host || this.lastSize.width <= 0 || this.lastSize.height <= 0) return
    const state = this.resolveLayout(this.host.text, this.lastSize.width, this.lastSize.height)
    const padX = this.opts.padX()
    const padY = this.opts.padY()
    const gutter = this.opts.gutterLeft?.() ?? 0
    if (!this.isWrapped()) {
      const innerW = Math.max(1, this.lastSize.width - gutter - padX * 2)
      let sx = state.scrollX
      if (state.caret.x < sx) sx = state.caret.x
      else if (state.caret.x > sx + innerW - 2) sx = state.caret.x - innerW + 2
      if (sx !== state.scrollX) this.scrollXSig[1](Math.max(0, sx))
    }
    if (this.opts.multiline) {
      const innerH = this.innerHeight()
      const lh = this.opts.lineHeight()
      const { layout, caret, scrollY } = state
      let below: number | undefined
      if (caret.y < scrollY) below = 0
      else if (caret.y + lh > scrollY + innerH) below = lh - innerH
      if (below !== undefined) {
        const sy = layout.estimated ? this.place(layout, layout.lineAt(caret.line).start, below)
          : Math.max(0, Math.min(Math.max(0, layout.height - innerH), caret.y + below))
        if (sy !== scrollY) this.scrollYSig[1](sy)
      }
    }
  }

  private pushUndo(): void {
    const current: HistorySnapshot = {
      value: this.opts.value(),
      anchor: this.anchor,
      focus: this.focus,
    }
    const last = this.undoStack[this.undoStack.length - 1]
    if (last && last.value === current.value && last.anchor === current.anchor && last.focus === current.focus) {
      return
    }
    this.undoStack.push(current)
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift()
    this.redoStack.length = 0
  }

  private sanitizeInserted(text: string): string {
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    return this.opts.multiline ? normalized : normalized.replace(/\n/g, " ")
  }

  replaceSelection(rawInsert: string): void {
    if (this.opts.disabled() || this.opts.readOnly()) return
    const current = this.opts.value()
    const [start, end] = this.selectionRange()
    let inserted = this.sanitizeInserted(rawInsert)
    const limit = this.opts.maxLength?.()
    if (limit !== undefined && limit >= 0) {
      const remaining = Math.max(0, limit - (current.length - (end - start)))
      if (inserted.length > remaining) inserted = inserted.slice(0, remaining)
    }
    const next = current.slice(0, start) + inserted + current.slice(end)
    if (next === current && start === end) return
    this.pushUndo()
    if (!this.isMasked() && (!this.preedit || this.preedit.text.length === 0)) {
      this.pendingEdit = {
        prevText: current,
        nextText: next,
        edit: { start, removedLength: end - start, insertedLength: inserted.length, insertedText: inserted },
      }
    }
    const caret = start + inserted.length
    this.anchorSig[1](caret)
    this.focusSig[1](caret)
    this.preferredX = undefined
    this.preferredLine = undefined
    this.opts.onChange(next)
    this.ensureCaretVisible()
    this.conn?.reposition()
    this.opts.onSelectionChange?.({ anchor: caret, focus: caret })
  }

  private deleteRange(start: number, end: number): void {
    if (this.opts.disabled() || this.opts.readOnly()) return
    const current = this.opts.value()
    const s = clampOffset(start, current.length)
    const e = clampOffset(end, current.length)
    if (s >= e) return
    this.pushUndo()
    const next = current.slice(0, s) + current.slice(e)
    if (!this.isMasked() && (!this.preedit || this.preedit.text.length === 0)) {
      this.pendingEdit = {
        prevText: current,
        nextText: next,
        edit: { start: s, removedLength: e - s, insertedLength: 0, insertedText: "" },
      }
    }
    this.anchorSig[1](s)
    this.focusSig[1](s)
    this.preferredX = undefined
    this.preferredLine = undefined
    this.opts.onChange(next)
    this.ensureCaretVisible()
    this.conn?.reposition()
    this.opts.onSelectionChange?.({ anchor: s, focus: s })
  }

  private undo(): boolean {
    if (this.opts.disabled() || this.opts.readOnly() || this.undoStack.length === 0) return false
    const snap = this.undoStack.pop()!
    this.redoStack.push({ value: this.opts.value(), anchor: this.anchor, focus: this.focus })
    this.anchorSig[1](snap.anchor)
    this.focusSig[1](snap.focus)
    this.preferredX = undefined
    this.opts.onChange(snap.value)
    this.ensureCaretVisible()
    this.conn?.reposition()
    this.opts.onSelectionChange?.({ anchor: snap.anchor, focus: snap.focus })
    return true
  }

  private redo(): boolean {
    if (this.opts.disabled() || this.opts.readOnly() || this.redoStack.length === 0) return false
    const snap = this.redoStack.pop()!
    this.undoStack.push({ value: this.opts.value(), anchor: this.anchor, focus: this.focus })
    this.anchorSig[1](snap.anchor)
    this.focusSig[1](snap.focus)
    this.preferredX = undefined
    this.opts.onChange(snap.value)
    this.ensureCaretVisible()
    this.conn?.reposition()
    this.opts.onSelectionChange?.({ anchor: snap.anchor, focus: snap.focus })
    return true
  }

  handleCommand(command: TextInputCommand): boolean {
    if (this.opts.disabled()) return false
    const current = this.opts.value()
    const [start, end] = this.selectionRange()
    switch (command) {
      case "insertLineBreak":
        if (this.opts.multiline) {
          this.replaceSelection("\n")
        } else {
          this.opts.onSubmit?.(current)
        }
        return true
      case "undo":
        return this.undo()
      case "redo":
        return this.redo()
      case "deleteBackward":
        if (start !== end) this.deleteRange(start, end)
        else this.deleteRange(prevGrapheme(current, start), start)
        return true
      case "deleteForward":
        if (start !== end) this.deleteRange(start, end)
        else this.deleteRange(start, nextGrapheme(current, start))
        return true
      case "deleteWordBackward":
        if (start !== end) this.deleteRange(start, end)
        else this.deleteRange(prevWord(current, start), start)
        return true
      case "deleteWordForward":
        if (start !== end) this.deleteRange(start, end)
        else this.deleteRange(start, nextWord(current, start))
        return true
    }
  }

  handleKeyDown(event: KeyInputEvent): void {
    if (this.opts.disabled()) return
    if (this.opts.onKeyDown?.(event) === true) return
    const current = this.opts.value()
    const [selStart, selEnd] = this.selectionRange()
    const hasSel = selStart !== selEnd
    const primary = event.metaKey || event.ctrlKey
    const wordMod = event.altKey || (event.ctrlKey && !event.metaKey)
    const key = event.key

    // Shortcuts: Select all, Undo/Redo
    if (primary && !event.altKey) {
      const lower = key.toLowerCase()
      if (lower === "a") {
        event.preventDefault()
        this.setSelection(0, current.length)
        return
      }
      if (lower === "z") {
        event.preventDefault()
        if (event.shiftKey) this.redo()
        else this.undo()
        return
      }
      if (lower === "y") {
        event.preventDefault()
        this.redo()
        return
      }
      if (key === "Enter" && this.opts.multiline) {
        event.preventDefault()
        this.opts.onSubmit?.(current)
        return
      }
    }

    if (key === "Backspace") {
      event.preventDefault()
      if (this.opts.readOnly()) return
      if (hasSel) this.deleteRange(selStart, selEnd)
      else if (event.metaKey) {
        // Cmd+Backspace deletes to line start
        const lineStart = current.lastIndexOf("\n", Math.max(0, selStart - 1)) + 1
        this.deleteRange(lineStart, selStart)
      } else if (wordMod) {
        this.deleteRange(prevWord(current, selStart), selStart)
      } else {
        this.deleteRange(prevGrapheme(current, selStart), selStart)
      }
      return
    }

    if (key === "Delete") {
      event.preventDefault()
      if (this.opts.readOnly()) return
      if (hasSel) this.deleteRange(selStart, selEnd)
      else if (wordMod) this.deleteRange(selStart, nextWord(current, selStart))
      else this.deleteRange(selStart, nextGrapheme(current, selStart))
      return
    }

    if (key === "Enter") {
      event.preventDefault()
      if (this.opts.multiline) {
        if (!this.opts.readOnly()) this.replaceSelection("\n")
      } else {
        this.opts.onSubmit?.(current)
      }
      return
    }

    if (key === "ArrowLeft") {
      event.preventDefault()
      if (!event.shiftKey && hasSel && !event.metaKey && !wordMod) {
        this.setSelection(selStart, selStart)
        return
      }
      let next: number
      if (event.metaKey) {
        next = this.lineStartOffset(this.focus)
      } else if (wordMod) {
        next = prevWord(current, this.focus)
      } else {
        next = prevGrapheme(current, this.focus)
      }
      this.setSelection(event.shiftKey ? this.anchor : next, next)
      return
    }

    if (key === "ArrowRight") {
      event.preventDefault()
      if (!event.shiftKey && hasSel && !event.metaKey && !wordMod) {
        this.setSelection(selEnd, selEnd)
        return
      }
      let next: number
      if (event.metaKey) {
        next = this.lineEndOffset(this.focus)
      } else if (wordMod) {
        next = nextWord(current, this.focus)
      } else {
        next = nextGrapheme(current, this.focus)
      }
      this.setSelection(event.shiftKey ? this.anchor : next, next)
      return
    }

    if (key === "Home") {
      event.preventDefault()
      const next = primary ? 0 : this.lineStartOffset(this.focus)
      this.setSelection(event.shiftKey ? this.anchor : next, next)
      return
    }

    if (key === "End") {
      event.preventDefault()
      const next = primary ? current.length : this.lineEndOffset(this.focus)
      this.setSelection(event.shiftKey ? this.anchor : next, next)
      return
    }

    if (key === "ArrowUp" || key === "ArrowDown") {
      event.preventDefault()
      const dir = key === "ArrowUp" ? -1 : 1
      if (!this.opts.multiline) {
        const next = dir < 0 ? 0 : current.length
        this.setSelection(event.shiftKey ? this.anchor : next, next)
        return
      }
      if (event.metaKey) {
        const next = dir < 0 ? 0 : current.length
        this.setSelection(event.shiftKey ? this.anchor : next, next)
        return
      }
      this.moveVertical(dir, event.shiftKey)
      return
    }
  }

  private lineStartOffset(offset: number): number {
    if (!this.opts.multiline) return 0
    const layout = this.cachedLayout
    if (layout && layout.lineCount > 0) {
      const caret = layout.caret(offset, this.preferredLine)
      return layout.lineAt(caret.line).start
    }
    return this.opts.value().lastIndexOf("\n", Math.max(0, offset - 1)) + 1
  }

  private lineEndOffset(offset: number): number {
    const val = this.opts.value()
    if (!this.opts.multiline) return val.length
    const layout = this.cachedLayout
    if (layout && layout.lineCount > 0) {
      const caret = layout.caret(offset, this.preferredLine)
      return layout.lineAt(caret.line).end
    }
    const idx = val.indexOf("\n", offset)
    return idx < 0 ? val.length : idx
  }

  private moveVertical(deltaLines: -1 | 1, extendSelection: boolean): void {
    const layout = this.cachedLayout
    if (!layout || layout.lineCount === 0) return
    let caret = layout.caret(this.focus, this.preferredLine)
    // The row above may belong to a block whose row count was an estimate until now.
    for (let read = -1; layout.estimated && deltaLines < 0 && read !== layout.materializedBlocks;) {
      read = layout.materializedBlocks
      if (caret.line > 0) layout.lineAt(caret.line - 1)
      caret = layout.caret(this.focus, this.preferredLine)
    }
    const targetX = this.preferredX ?? caret.x
    const nextLine = caret.line + deltaLines
    let nextOffset: number
    let nextPrefLine: number | undefined
    if (nextLine < 0) {
      nextOffset = 0
      nextPrefLine = 0
    } else if (nextLine >= layout.lineCount) {
      nextOffset = this.opts.value().length
      nextPrefLine = layout.lineCount - 1
    } else {
      const hit = layout.hit({ x: targetX, y: nextLine * layout.lineHeight + layout.lineHeight * 0.5 })
      nextOffset = hit.offset
      nextPrefLine = hit.line
    }
    this.preferredX = targetX
    this.setSelection(extendSelection ? this.anchor : nextOffset, nextOffset, false)
    this.preferredLine = nextPrefLine
  }

  private hitTestPoint(x: number, y: number, size: Readonly<Size>): TextCaret {
    if (!this.host) return { offset: 0, line: 0, x: 0, y: 0 }
    const state = this.resolveLayout(this.host.text, size.width, size.height)
    const textOriginX = this.textOriginX()
    const padY = this.opts.padY()
    const textTop = this.opts.multiline ? padY : (size.height - this.opts.lineHeight()) / 2
    const localX = x - textOriginX + state.scrollX
    const localY = this.opts.multiline ? y - textTop + state.scrollY : this.opts.lineHeight() * 0.5
    return state.layout.hit({ x: Math.max(0, localX), y: Math.max(0, localY) })
  }

  handlePointer(event: PointerInputEvent): void {
    if (this.opts.disabled() || event.button !== 0) return
    if (event.type === "down") {
      event.preventDefault()
      this.conn?.focus("pointer")
      const hit = this.hitTestPoint(event.position.x, event.position.y, event.size)
      const now = event.timestamp
      const near = Math.hypot(event.position.x - this.lastClickX, event.position.y - this.lastClickY) <= DOUBLE_CLICK_DIST
      if (now - this.lastClickAt <= DOUBLE_CLICK_MS && near) {
        this.clickStreak = (this.clickStreak % 3) + 1
      } else {
        this.clickStreak = 1
      }
      this.lastClickAt = now
      this.lastClickX = event.position.x
      this.lastClickY = event.position.y

      if (this.clickStreak === 2) {
        const [ws, we] = wordRangeAt(this.opts.value(), hit.offset)
        this.setSelection(ws, we)
        this.draggingSig[1](false)
      } else if (this.clickStreak === 3) {
        const ls = this.lineStartOffset(hit.offset)
        const le = this.lineEndOffset(hit.offset)
        this.setSelection(ls, le)
        this.draggingSig[1](false)
      } else {
        if (event.shiftKey) {
          this.setSelection(this.anchor, hit.offset)
        } else {
          this.setSelection(hit.offset, hit.offset)
          this.preferredLine = hit.line
        }
        this.draggingSig[1](true)
      }
    } else if (event.type === "move") {
      if (!this.dragging) return
      const hit = this.hitTestPoint(event.position.x, event.position.y, event.size)
      this.setSelection(this.anchor, hit.offset)
      this.preferredLine = hit.line
    } else if (event.type === "up" || event.type === "cancel") {
      if (this.dragging) this.draggingSig[1](false)
    }
  }

  handleWheel(deltaY: number, deltaX = 0): number {
    if (!this.opts.multiline) return 0
    let consumed = false
    if (deltaY !== 0) {
      const before = this.scrollY
      const maxY = this.maxScrollY()
      if (maxY > 0.5) {
        const layout = this.cachedLayout!
        if (layout.estimated) {
          const top = this.topRow(layout)
          this.moveTo(this.place(layout, top.offset, top.within + deltaY))
        } else this.moveTo(Math.max(0, Math.min(maxY, before + deltaY)))
        consumed = true
      }
    }
    if (deltaX !== 0 && !this.isWrapped()) {
      const before = this.scrollX
      const maxX = this.maxScrollX()
      if (maxX > 0.5) {
        const next = Math.max(0, Math.min(maxX, before + deltaX))
        if (next !== before) {
          this.scrollXSig[1](next)
          this.conn?.reposition()
        }
        consumed = true
      }
    }
    // A scrollable field consumes wheel movement at both ends (matching ScrollView).
    return consumed ? (deltaY !== 0 ? deltaY : deltaX) : 0
  }

  caretBounds(): Bounds | undefined {
    if (!this.host || this.lastSize.width <= 0 || this.lastSize.height <= 0) return undefined
    const state = this.resolveLayout(this.host.text, this.lastSize.width, this.lastSize.height)
    const textOriginX = this.textOriginX()
    const padY = this.opts.padY()
    const lh = this.opts.lineHeight()
    const textTop = this.opts.multiline ? padY : (this.lastSize.height - lh) / 2
    return {
      x: textOriginX + state.caret.x - state.scrollX,
      y: textTop + state.caret.y - state.scrollY,
      width: 1.5,
      height: lh,
    }
  }

  connect(host: ViewHost): { reposition(): void; dispose(): void } {
    this.host = host
    const self = this
    const target: TextInputStreamTarget = {
      mode: "stream",
      get label() { return self.opts.label() },
      setFocused(active) {
        self.focusedSig[1](active)
        if (!active) {
          self.preeditSig[1](undefined)
          self.draggingSig[1](false)
        }
        self.opts.onFocusChange?.(active)
      },
      onCommit(text) {
        self.preeditSig[1](undefined)
        self.replaceSelection(text)
      },
      onPreedit(preedit) {
        self.preeditSig[1](preedit)
        self.ensureCaretVisible()
      },
      caretBounds: () => self.caretBounds(),
      keyDown: event => self.handleKeyDown(event),
      command: cmd => self.handleCommand(cmd),
      copy() {
        if (self.isMasked()) return undefined
        const [s, e] = self.selectionRange()
        return s < e ? self.opts.value().slice(s, e) : undefined
      },
      cut() {
        if (self.isMasked() || self.opts.readOnly()) return
        const [s, e] = self.selectionRange()
        if (s < e) self.deleteRange(s, e)
      },
      paste(text) {
        self.replaceSelection(text)
      },
    }

    if (host.textInput) {
      this.conn = host.textInput.connect(target)
    } else {
      const focusConn = host.registerFocus({
        textInput: true,
        setFocused: active => target.setFocused?.(active),
        onKeyDown: event => self.handleKeyDown(event),
      })
      this.conn = { ...focusConn, reposition() {} }
    }

    if (this.opts.autoFocus?.() && !this.opts.disabled()) {
      this.conn.focus("pointer")
      if (this.opts.selectOnFocus?.()) {
        const len = this.opts.value().length
        this.setSelection(0, len)
      }
    }

    return {
      reposition: () => this.conn?.reposition(),
      dispose: () => {
        this.conn?.dispose()
        this.conn = undefined
        this.host = undefined
      },
    }
  }
}
