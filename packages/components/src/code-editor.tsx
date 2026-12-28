/** @jsxImportSource @sunglint/ui */
import {
  Col, Rect, ThemeContext, createEffect, createSignal, untracked, useContext, withAlpha,
  type Child, type ClassList, type ClassValue, type ContainerProps, type EditorTextLayout, type KeyInputEvent,
  type PaintColor, type PointerInputEvent, type StyleVars, type ThemeColor, type ViewId,
} from "@sunglint/ui"
import { cva, defaultMonoFamily, type DesignTheme } from "@sunglint/tailwind"
import { pointerSessionInteract } from "./interact-hooks"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { codeRuns, resolveCodeLanguage, type CodeLanguage } from "./code-tokens"
import { TextFieldCore } from "./text-field-core"

export type CodeEditorVariant = "default" | "flush"

/** Reusable `<CodeEditor>` container variants compiled at build time via `cva`. */
export const codeEditorVariants = cva("", {
  variants: {
    variant: {
      default: "rounded-lg shadow-xs transition-all duration-150",
      flush: "",
    },
    invalid: {
      true: "",
      false: "",
    },
    focused: {
      true: "",
      false: "",
    },
    disabled: {
      true: "cursor-default",
      false: "cursor-text",
    },
  },
  compoundVariants: [
    { variant: "default", disabled: true, class: "bg-s2/50 border border-border" },
    { variant: "default", disabled: false, invalid: false, focused: false, class: "bg-control dark:bg-s0 border border-border" },
    { variant: "default", disabled: false, invalid: false, focused: true, class: "bg-control dark:bg-s0 border border-accent ring-2 ring-focus-ring/25" },
    { variant: "default", disabled: false, invalid: true, focused: false, class: "bg-control dark:bg-s0 border border-danger" },
    { variant: "default", disabled: false, invalid: true, focused: true, class: "bg-control dark:bg-s0 border border-danger ring-2 ring-danger/25" },
  ],
  defaultVariants: {
    variant: "default",
    invalid: false,
    focused: false,
    disabled: false,
  },
})

export interface CodeCursorPosition {
  /** 1-based logical line number. */
  readonly line: number
  /** 1-based UTF-16 column within the line. */
  readonly column: number
  /** 0-based UTF-16 character offset. */
  readonly offset: number
  /** Length of the active selection (0 when collapsed). */
  readonly selectionLength: number
}

/** UTF-16 offsets into the source text. */
export interface CodeRange {
  readonly start: number
  readonly end: number
}

export interface CodeEditorHandle {
  readonly focus: () => void
  /** Select a range and scroll its end into view. */
  readonly select: (start: number, end: number) => void
  /** Scroll vertically so that 1-based logical `line` appears at the top of the viewport. */
  readonly scrollToLine: (line: number) => void
}

export interface CodeEditorProps {
  id?: ViewId
  /** Controlled source text. */
  value: string
  /** Invoked whenever the code changes. */
  onChange?: (value: string) => void
  /** Invoked when pressing `Cmd+Enter` or `Ctrl+Enter`. */
  onSubmit?: (value: string) => void
  /** Invoked before built-in editor key handling; return `true` to consume the key event. */
  onKeyDown?: (event: KeyInputEvent) => boolean | void
  /** Invoked whenever cursor position or selection changes. */
  onCursorChange?: (cursor: CodeCursorPosition) => void
  /** Invoked when vertical scrolling changes the 1-based top visible logical line. */
  onScroll?: (topLine: number) => void
  /** Receives a handle that moves the selection, for example to the next search match. */
  ref?: (handle: CodeEditorHandle) => void
  /** Ranges to mark, such as search matches, in ascending order and without overlap. */
  highlights?: readonly CodeRange[]
  /** Index in `highlights` of the range to mark more strongly. */
  activeHighlight?: number
  /** Language used for syntax highlighting and comment toggling. Defaults to `"text"`. */
  language?: CodeLanguage | (string & {})
  /** Placeholder text shown when `value` is empty. */
  placeholder?: string
  /** Show the 1-based line-number gutter. Defaults to `true`. */
  lineNumbers?: boolean
  /** Highlight the logical line containing the caret. Defaults to `true`. */
  highlightActiveLine?: boolean
  /** Wrap long lines inside the viewport. Disable for horizontal scrolling. Defaults to `true`. */
  wrap?: boolean
  /** Number of spaces inserted by Tab / Shift+Tab. Defaults to `2`. */
  tabSize?: number
  /** Monospace font size in pixels. Defaults to `13`. */
  fontSize?: number
  /** Line height in pixels. Defaults to `Math.round(fontSize * 1.62)`. */
  lineHeight?: number
  /** Visual chrome style. `"flush"` removes outer borders/radius for seamless pane embedding. Defaults to `"default"`. */
  variant?: CodeEditorVariant
  /** Compile-time Tailwind classes overriding the editor frame. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  /** Optional editor surface background fill (useful for translucent desktop materials). */
  background?: PaintColor
  /** Optional gutter background fill. */
  gutterBackground?: PaintColor
  /** Visible row count used for default height when `height` and `grow` are omitted. Defaults to `12`. */
  rows?: number
  /** Disable pointer and keyboard interaction and dim the editor. */
  disabled?: boolean
  /** Allow focusing, selecting, and copying while preventing edits. */
  readOnly?: boolean
  /** Highlight the editor frame in the theme's danger state. */
  invalid?: boolean
  /** Optional maximum UTF-16 character length. */
  maxLength?: number
  /** Accessible name for screen readers. */
  ariaLabel?: string
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  height?: ContainerProps["height"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

interface TokenSpan {
  readonly start: number
  readonly end: number
  readonly color?: PaintColor
}

const PAD_X = 12
const PAD_Y = 10
const GUTTER_PAD_LEFT = 12
const GUTTER_PAD_RIGHT = 12
const SCROLLBAR_RAIL = 10
const SCROLLBAR_INSET = 4
const MIN_THUMB = 22

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/** Compute 1-based line and column for a UTF-16 offset. */
export function offsetToLineColumn(text: string, offset: number): { line: number; column: number } {
  const clamped = clamp(offset, 0, text.length)
  let line = 1
  let lastBreak = -1
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line++
      lastBreak = i
    }
  }
  return { line, column: clamped - lastBreak }
}

/** Indent or outdent the current line or multi-line selection. */
export function indentCodeSelection(
  value: string,
  selStart: number,
  selEnd: number,
  indent: string,
  dedent: boolean,
): { value: string; anchor: number; focus: number } {
  const start = clamp(Math.min(selStart, selEnd), 0, value.length)
  const end = clamp(Math.max(selStart, selEnd), 0, value.length)

  if (!dedent && start === end) {
    return {
      value: value.slice(0, start) + indent + value.slice(end),
      anchor: start + indent.length,
      focus: start + indent.length,
    }
  }

  const blockStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1
  // If selection ends right at column 0 of the next line, exclude that trailing empty line from block indent.
  const effectiveEnd = end > start && value.charCodeAt(end - 1) === 10 ? end - 1 : end
  const nextBreak = value.indexOf("\n", effectiveEnd)
  const blockEnd = nextBreak < 0 ? value.length : nextBreak
  const block = value.slice(blockStart, blockEnd)
  const lines = block.split("\n")

  let firstDelta = 0
  let totalDelta = 0
  const transformed = lines.map((line, index) => {
    if (!dedent) {
      if (index === 0) firstDelta = indent.length
      totalDelta += indent.length
      return indent + line
    }
    let remove = 0
    if (line.startsWith("\t")) {
      remove = 1
    } else {
      while (remove < indent.length && line.charCodeAt(remove) === 32) remove++
    }
    if (index === 0) firstDelta = -remove
    totalDelta -= remove
    return line.slice(remove)
  })

  const nextValue = value.slice(0, blockStart) + transformed.join("\n") + value.slice(blockEnd)
  const nextAnchor = start === end
    ? Math.max(blockStart, start + firstDelta)
    : Math.max(blockStart, start + firstDelta)
  const nextFocus = start === end
    ? nextAnchor
    : Math.max(nextAnchor, end + totalDelta)
  return { value: nextValue, anchor: nextAnchor, focus: nextFocus }
}

/** Insert a newline preserving the current line's leading indentation (and adding one level after `{` or `:`). */
export function autoIndentNewline(
  value: string,
  selStart: number,
  selEnd: number,
  indent: string,
): { value: string; anchor: number; focus: number } {
  const start = clamp(Math.min(selStart, selEnd), 0, value.length)
  const end = clamp(Math.max(selStart, selEnd), 0, value.length)
  const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1
  const beforeCaret = value.slice(lineStart, start)
  const leadingMatch = /^[ \t]*/.exec(beforeCaret)
  let baseIndent = leadingMatch ? leadingMatch[0] : ""
  const trimmedBefore = beforeCaret.trimEnd()
  const opensBlock = trimmedBefore.endsWith("{") || trimmedBefore.endsWith("[") || trimmedBefore.endsWith(":")
  if (opensBlock) baseIndent += indent
  const insertion = "\n" + baseIndent
  const nextValue = value.slice(0, start) + insertion + value.slice(end)
  const caret = start + insertion.length
  return { value: nextValue, anchor: caret, focus: caret }
}

function commentPrefixFor(language: CodeLanguage): string | undefined {
  switch (language) {
    case "typescript":
    case "tsx":
    case "javascript":
    case "jsx":
    case "rust":
    case "wgsl":
      return "//"
    case "bash":
    case "python":
      return "#"
    default:
      return undefined
  }
}

/** Toggle line comments on the active line or selected lines for languages with line comments. */
export function toggleLineComment(
  value: string,
  selStart: number,
  selEnd: number,
  language: CodeLanguage,
): { value: string; anchor: number; focus: number } | undefined {
  const prefix = commentPrefixFor(language)
  if (!prefix) return undefined
  const start = clamp(Math.min(selStart, selEnd), 0, value.length)
  const end = clamp(Math.max(selStart, selEnd), 0, value.length)
  const blockStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1
  const effectiveEnd = end > start && value.charCodeAt(end - 1) === 10 ? end - 1 : end
  const nextBreak = value.indexOf("\n", effectiveEnd)
  const blockEnd = nextBreak < 0 ? value.length : nextBreak
  const lines = value.slice(blockStart, blockEnd).split("\n")

  const nonEmpty = lines.filter(line => line.trim().length > 0)
  const allCommented = nonEmpty.length > 0 && nonEmpty.every(line => line.trimStart().startsWith(prefix))

  let firstDelta = 0
  let totalDelta = 0
  const transformed = lines.map((line, index) => {
    if (line.trim().length === 0) return line
    const leadLen = line.length - line.trimStart().length
    const lead = line.slice(0, leadLen)
    const rest = line.slice(leadLen)
    if (allCommented) {
      const strip = rest.startsWith(prefix + " ") ? prefix.length + 1 : rest.startsWith(prefix) ? prefix.length : 0
      if (index === 0) firstDelta = -strip
      totalDelta -= strip
      return lead + rest.slice(strip)
    }
    const added = prefix.length + 1
    if (index === 0) firstDelta = added
    totalDelta += added
    return lead + prefix + " " + rest
  })

  const nextValue = value.slice(0, blockStart) + transformed.join("\n") + value.slice(blockEnd)
  const nextAnchor = Math.max(blockStart, start + firstDelta)
  const nextFocus = start === end ? nextAnchor : Math.max(nextAnchor, end + totalDelta)
  return { value: nextValue, anchor: nextAnchor, focus: nextFocus }
}

const LARGE_TOKENIZE_THRESHOLD = 48 * 1024
const MAX_A11Y_VALUE_CHARS = 32 * 1024

function buildTokenSpans(text: string, language: CodeLanguage, baseOffset = 0): readonly TokenSpan[] {
  if (!text) return []
  const runs = codeRuns(text, language)
  const spans: TokenSpan[] = []
  let offset = baseOffset
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]
    const next = offset + run.text.length
    if (next > offset) spans.push({ start: offset, end: next, color: run.color })
    offset = next
  }
  return spans
}

function findFirstSpan(spans: readonly CodeRange[], offset: number): number {
  let lo = 0
  let hi = spans.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (spans[mid].end <= offset) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function CodeEditor(props: CodeEditorProps): Child {
  const theme = useContext(ThemeContext)
  const reduced = useReducedMotion()
  const [vSbHovered, setVSbHovered] = createSignal(false)
  const [vSbDragging, setVSbDragging] = createSignal(false)
  const [hSbHovered, setHSbHovered] = createSignal(false)
  const [hSbDragging, setHSbDragging] = createSignal(false)
  let sbGrabOffset = 0

  const isDisabled = () => Boolean(props.disabled)
  const isReadOnly = () => Boolean(props.readOnly)
  const isInvalid = () => Boolean(props.invalid)
  const showLineNumbers = () => props.lineNumbers ?? true
  const highlightActiveLine = () => props.highlightActiveLine ?? true
  const wrap = () => props.wrap ?? true
  const variant = (): CodeEditorVariant => props.variant ?? "default"
  const language = () => resolveCodeLanguage(props.language)
  const tabString = () => " ".repeat(clamp(Math.round(props.tabSize ?? 2), 1, 8))
  const typography = () => (theme.get() as DesignTheme).typography
  const fontSize = () => Math.round((props.fontSize ?? 13) * (typography()?.scale ?? 1))
  const lineHeight = () => props.lineHeight ?? Math.max(fontSize() + 6, Math.round(fontSize() * 1.62))
  const font = () => `400 ${fontSize()}px ${typography()?.monoFamily ?? defaultMonoFamily}`
  const rows = () => Math.max(2, Math.round(props.rows ?? 12))
  const defaultHeight = () => props.height ?? (props.grow !== undefined ? undefined : rows() * lineHeight() + PAD_Y * 2)
  const accessibleLabel = () => props.ariaLabel ?? props.placeholder ?? "Code editor"

  // Cached viewport-windowed syntax tokens (logical line lookup delegates directly to EditorTextLayout in O(log P))
  let cachedText: string | undefined
  let cachedLang: CodeLanguage | undefined
  let cachedSpans: readonly TokenSpan[] = []
  let cachedSpansFull = false
  let cachedWinStart = -1
  let cachedWinEnd = -1
  let cachedGutterDigits = 0
  let cachedGutterFont = ""
  let cachedGutterWidth = 0
  let cachedLogicalLines = 1

  function invalidateTokensIfTextChanged(displayText: string): void {
    if (cachedText !== displayText) {
      cachedText = displayText
      cachedSpans = []
      cachedSpansFull = false
      cachedWinStart = -1
      cachedWinEnd = -1
    }
  }

  function extractVisualText(layout: EditorTextLayout, fromVisual: number, toVisual: number): { text: string; startOffset: number; endOffset: number } {
    if (fromVisual > toVisual || layout.lineCount === 0) return { text: "", startOffset: 0, endOffset: 0 }
    const first = layout.lineAt(fromVisual)
    let startOffset = first.start
    let prevEnd = first.end
    const parts: string[] = [first.source]
    for (let i = fromVisual + 1; i <= toVisual; i++) {
      const row = layout.lineAt(i)
      if (row.start > prevEnd) {
        parts.push("\n".repeat(row.start - prevEnd))
      }
      parts.push(row.source)
      prevEnd = row.end
    }
    return { text: parts.join(""), startOffset, endOffset: prevEnd }
  }

  function resolveTokenSpans(
    displayText: string,
    layout: EditorTextLayout,
    firstVisualLine: number,
    lastVisualLine: number,
    visibleStartOffset: number,
    visibleEndOffset: number,
  ): readonly TokenSpan[] {
    invalidateTokensIfTextChanged(displayText)
    const lang = language()
    if (cachedLang !== lang) {
      cachedLang = lang
      cachedSpans = []
      cachedSpansFull = false
      cachedWinStart = -1
      cachedWinEnd = -1
    }
    if (lang === "text" || displayText.length === 0) return []

    // Normal files: tokenize whole document once (< 1ms) for exact multi-line syntax state.
    if (displayText.length <= LARGE_TOKENIZE_THRESHOLD) {
      if (!cachedSpansFull) {
        cachedSpans = buildTokenSpans(displayText, lang, 0)
        cachedSpansFull = true
      }
      return cachedSpans
    }

    // Large files (e.g. 5 MB): tokenize only the visible viewport window + overscan lines (< 0.08ms),
    // reconstructing from layout visual lines so JSC never flattens the large document rope.
    if (cachedWinStart >= 0 && visibleStartOffset >= cachedWinStart && visibleEndOffset <= cachedWinEnd) {
      return cachedSpans
    }
    const winFirst = Math.max(0, firstVisualLine - 40)
    const winLast = Math.min(layout.lineCount - 1, lastVisualLine + 40)
    const extracted = extractVisualText(layout, winFirst, winLast)
    cachedWinStart = extracted.startOffset
    cachedWinEnd = extracted.endOffset
    cachedSpans = buildTokenSpans(extracted.text, lang, extracted.startOffset)
    return cachedSpans
  }

  function resolveGutterWidth(measure?: (font: string, text: string) => number, lineCountHint?: number): number {
    if (!showLineNumbers()) return 0
    const lines = lineCountHint ?? core.layout?.paragraphCount ?? cachedLogicalLines
    cachedLogicalLines = lines
    const digits = Math.max(2, String(lines).length)
    const activeFont = font()
    if (measure && (digits !== cachedGutterDigits || activeFont !== cachedGutterFont)) {
      let maxDigit = 0
      for (let d = 0; d < 10; d++) {
        maxDigit = Math.max(maxDigit, measure(activeFont, String(d).repeat(digits)))
      }
      cachedGutterDigits = digits
      cachedGutterFont = activeFont
      cachedGutterWidth = Math.ceil(GUTTER_PAD_LEFT + maxDigit + GUTTER_PAD_RIGHT)
    }
    if (cachedGutterWidth > 0) return cachedGutterWidth
    return Math.ceil(GUTTER_PAD_LEFT + digits * fontSize() * 0.62 + GUTTER_PAD_RIGHT)
  }

  const emitCursor = (anchor: number, focus: number): void => {
    if (!props.onCursorChange) return
    const text = props.value
    const clamped = clamp(focus, 0, text.length)
    const layout = core.layout
    if (layout && layout.paragraphCount > 0) {
      const lineIdx = layout.paragraphAtOffset(clamped)
      props.onCursorChange({
        line: lineIdx + 1,
        column: clamped - layout.paragraphStart(lineIdx) + 1,
        offset: focus,
        selectionLength: Math.abs(focus - anchor),
      })
      return
    }
    const pos = offsetToLineColumn(text, clamped)
    props.onCursorChange({
      line: pos.line,
      column: pos.column,
      offset: focus,
      selectionLength: Math.abs(focus - anchor),
    })
  }

  const handleCodeKeyDown = (event: KeyInputEvent): boolean | void => {
    if (isDisabled()) return
    if (props.onKeyDown?.(event) === true || event.defaultPrevented) return true
    if (isReadOnly()) return
    const primary = event.metaKey || event.ctrlKey

    if (event.key === "Tab" && !primary && !event.altKey) {
      event.preventDefault()
      const [s, e] = core.selectionRange()
      const res = indentCodeSelection(props.value, s, e, tabString(), event.shiftKey)
      core.applyEdit(res.value, res.anchor, res.focus)
      return true
    }

    if (event.key === "Enter" && !primary && !event.altKey && !event.shiftKey) {
      event.preventDefault()
      const [s, e] = core.selectionRange()
      const res = autoIndentNewline(props.value, s, e, tabString())
      core.applyEdit(res.value, res.anchor, res.focus)
      return true
    }

    if (primary && !event.altKey && event.key === "/") {
      const [s, e] = core.selectionRange()
      const res = toggleLineComment(props.value, s, e, language())
      if (res) {
        event.preventDefault()
        core.applyEdit(res.value, res.anchor, res.focus)
        return true
      }
    }
  }

  const core = new TextFieldCore({
    multiline: true,
    wrap,
    value: () => props.value,
    onChange: next => props.onChange?.(next),
    onSubmit: val => props.onSubmit?.(val),
    onKeyDown: handleCodeKeyDown,
    onSelectionChange: ({ anchor, focus }) => emitCursor(anchor, focus),
    disabled: isDisabled,
    readOnly: isReadOnly,
    maxLength: () => props.maxLength,
    label: accessibleLabel,
    font,
    lineHeight,
    padX: () => PAD_X,
    padY: () => PAD_Y,
    gutterLeft: () => resolveGutterWidth(),
  })

  untracked(() => props.ref?.({
    focus: () => core.focusField(),
    select: (start, end) => core.setSelection(start, end),
    scrollToLine: line => core.scrollToLine(line),
  }))

  let lastReportedTopLine = -1
  createEffect(() => {
    // Subscribe to reactive vertical scroll offset.
    void core.scrollY
    const handler = props.onScroll
    if (!handler) return
    const topLine = core.topLogicalLine()
    if (topLine !== lastReportedTopLine) {
      lastReportedTopLine = topLine
      handler(topLine)
    }
  })

  const vSbGeometry = (railH: number) => {
    const m = core.scrollMetrics()
    const bottomInset = m.maxOffsetX > 0.5 ? SCROLLBAR_RAIL + 2 : SCROLLBAR_INSET
    const trackLen = Math.max(1, railH - SCROLLBAR_INSET - bottomInset)
    const ratio = m.contentHeight > 0 ? m.viewportHeight / m.contentHeight : 1
    const thumbLen = Math.min(trackLen, Math.max(MIN_THUMB, ratio * trackLen))
    const travel = Math.max(0, trackLen - thumbLen)
    const frac = m.maxOffset > 0 ? clamp(m.offset / m.maxOffset, 0, 1) : 0
    return { ...m, thumbLen, travel, thumbY: SCROLLBAR_INSET + frac * travel }
  }

  const hSbGeometry = (railW: number) => {
    const m = core.scrollMetrics()
    const leftInset = resolveGutterWidth() + SCROLLBAR_INSET
    const rightInset = m.maxOffset > 0.5 ? SCROLLBAR_RAIL + 2 : SCROLLBAR_INSET
    const trackLen = Math.max(1, railW - leftInset - rightInset)
    const ratio = m.contentWidth > 0 ? m.viewportWidth / m.contentWidth : 1
    const thumbLen = Math.min(trackLen, Math.max(MIN_THUMB, ratio * trackLen))
    const travel = Math.max(0, trackLen - thumbLen)
    const frac = m.maxOffsetX > 0 ? clamp(m.offsetX / m.maxOffsetX, 0, 1) : 0
    return { ...m, leftInset, thumbLen, travel, thumbX: leftInset + frac * travel }
  }

  const scrollToVThumbTop = (top: number, railH: number): void => {
    const g = vSbGeometry(railH)
    if (g.maxOffset <= 0.5) return
    const next = g.travel > 0 ? clamp((top - SCROLLBAR_INSET) / g.travel, 0, 1) * g.maxOffset : 0
    core.setScrollY(next)
  }

  const scrollToHThumbLeft = (left: number, railW: number): void => {
    const g = hSbGeometry(railW)
    if (g.maxOffsetX <= 0.5) return
    const next = g.travel > 0 ? clamp((left - g.leftInset) / g.travel, 0, 1) * g.maxOffsetX : 0
    core.setScrollX(next)
  }

  const handlePointer = (event: PointerInputEvent): void => {
    if (isDisabled() || event.button !== 0) return

    const vg = vSbGeometry(event.size.height)
    const hg = hSbGeometry(event.size.width)
    const onVRail = vg.maxOffset > 0.5 && event.position.x >= event.size.width - SCROLLBAR_RAIL
    const onHRail = hg.maxOffsetX > 0.5 && !onVRail
      && event.position.y >= event.size.height - SCROLLBAR_RAIL
      && event.position.x >= hg.leftInset

    if (event.type === "down" && onVRail) {
      event.preventDefault()
      const y = event.position.y
      if (y >= vg.thumbY && y <= vg.thumbY + vg.thumbLen) {
        sbGrabOffset = y - vg.thumbY
      } else {
        sbGrabOffset = vg.thumbLen / 2
        scrollToVThumbTop(y - sbGrabOffset, event.size.height)
      }
      setVSbDragging(true)
      return
    }
    if (vSbDragging()) {
      if (event.type === "move") scrollToVThumbTop(event.position.y - sbGrabOffset, event.size.height)
      else if (event.type === "up" || event.type === "cancel") setVSbDragging(false)
      return
    }

    if (event.type === "down" && onHRail) {
      event.preventDefault()
      const x = event.position.x
      if (x >= hg.thumbX && x <= hg.thumbX + hg.thumbLen) {
        sbGrabOffset = x - hg.thumbX
      } else {
        sbGrabOffset = hg.thumbLen / 2
        scrollToHThumbLeft(x - sbGrabOffset, event.size.width)
      }
      setHSbDragging(true)
      return
    }
    if (hSbDragging()) {
      if (event.type === "move") scrollToHThumbLeft(event.position.x - sbGrabOffset, event.size.width)
      else if (event.type === "up" || event.type === "cancel") setHSbDragging(false)
      return
    }

    // Clicking on the gutter selects the whole logical line
    const gutterW = resolveGutterWidth()
    if (event.type === "down" && gutterW > 0 && event.position.x < gutterW) {
      event.preventDefault()
      core.focusField("pointer")
      const y = event.position.y - PAD_Y + core.scrollY
      const rowOffset = core.rowStart(Math.floor(y / lineHeight()))
      const layout = core.layout
      if (layout && layout.paragraphCount > 0) {
        const lineIdx = layout.paragraphAtOffset(rowOffset)
        core.setSelection(layout.paragraphStart(lineIdx), layout.paragraphEnd(lineIdx))
      } else {
        const text = props.value
        const lineStart = text.lastIndexOf("\n", Math.max(0, rowOffset - 1)) + 1
        const nl = text.indexOf("\n", rowOffset)
        core.setSelection(lineStart, nl < 0 ? text.length : nl)
      }
      return
    }

    core.handlePointer(event)
  }

  return (
    <Col
      id={props.id}
      clip
      align="stretch"
      width={props.width}
      height={defaultHeight()}
      minWidth={props.minWidth ?? 160}
      maxWidth={props.maxWidth}
      grow={props.grow}
      alignSelf={props.alignSelf}
      class={codeEditorVariants({
        variant: variant(),
        invalid: isInvalid(),
        focused: core.focused,
        disabled: isDisabled(),
        class: props.class,
      })}
      vars={props.vars}
      style={props.background ? { fill: props.background } : undefined}
    >
      <Rect
        grow={1}
        cursor={
          isDisabled()
            ? "default"
            : vSbDragging() || hSbDragging()
              ? "grabbing"
              : vSbHovered() || hSbHovered()
                ? "pointer"
                : "text"
        }
        accessibility={() => ({
          role: "textbox",
          label: accessibleLabel(),
          value: props.value.length > MAX_A11Y_VALUE_CHARS ? props.value.slice(0, MAX_A11Y_VALUE_CHARS) : props.value,
          disabled: isDisabled(),
          multiline: true,
          onSetValue: next => {
            if (!isDisabled() && !isReadOnly() && typeof next === "string") {
              const limit = props.maxLength
              const normalized = next.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
              props.onChange?.(limit !== undefined ? normalized.slice(0, limit) : normalized)
            }
          },
        })}
        connect={host => core.connect(host)}
        interact={pointerSessionInteract(handlePointer, {
          onHoverMove: e => {
            const vg = vSbGeometry(e.size.height)
            const hg = hSbGeometry(e.size.width)
            const onV = vg.maxOffset > 0.5 && e.position.x >= e.size.width - SCROLLBAR_RAIL
            const onH = !onV && hg.maxOffsetX > 0.5
              && e.position.y >= e.size.height - SCROLLBAR_RAIL
              && e.position.x >= hg.leftInset
            setVSbHovered(onV)
            setHSbHovered(onH)
          },
        })}
        onPointerLeave={() => {
          setVSbHovered(false)
          setHSbHovered(false)
        }}
        onWheel={e => (e.ctrlKey || e.metaKey) ? 0 : core.handleWheel(e.deltaY, e.deltaX)}
        draw={(canvas, { width, height }) => {
          const lh = lineHeight()
          const textFont = font()
          const state = core.resolveLayout(canvas.text, width, height)
          const gutterW = resolveGutterWidth((f, t) => canvas.text.measureText(f, t), state.layout.paragraphCount)
          const textOriginX = gutterW + PAD_X
          const isDark = canvas.theme.mode !== "light"
          const activeLogicalLine = state.layout.paragraphAtOffset(state.caretOffset)

          const firstLine = Math.max(0, Math.floor((state.scrollY - PAD_Y) / lh))
          const lastLine = Math.min(
            state.layout.lineCount - 1,
            Math.ceil((state.scrollY + height) / lh),
          )
          const visibleStartOffset = firstLine <= lastLine ? state.layout.lineAt(firstLine).start : 0
          const visibleEndOffset = firstLine <= lastLine ? state.layout.lineAt(lastLine).end : 0
          const tokenSpans = resolveTokenSpans(
            state.displayText,
            state.layout,
            firstLine,
            lastLine,
            visibleStartOffset,
            visibleEndOffset,
          )

          // 1. Active logical line background highlight
          if (highlightActiveLine() && !isDisabled()) {
            const activeBg = core.focused
              ? withAlpha(canvas.theme.colors.accent, isDark ? 0.09 : 0.065)
              : withAlpha(canvas.theme.colors.text, isDark ? 0.035 : 0.03)
            for (let i = firstLine; i <= lastLine; i++) {
              const row = state.layout.lineAt(i)
              if (state.layout.paragraphAtOffset(row.start) === activeLogicalLine) {
                const y = PAD_Y + i * lh - state.scrollY
                canvas.fillRect(gutterW, y, Math.max(0, width - gutterW), lh, activeBg)
              }
            }
          }

          // 2. Marked ranges, then the selection
          const marks = props.highlights ?? []
          for (let i = findFirstSpan(marks, visibleStartOffset); i < marks.length && marks[i].start <= visibleEndOffset; i++) {
            const color = withAlpha(canvas.theme.colors.warning, i === props.activeHighlight ? 0.5 : 0.22)
            for (const b of state.layout.selection(
              Math.max(marks[i].start, visibleStartOffset), Math.min(marks[i].end, visibleEndOffset + 1),
            )) {
              canvas.fillRect(textOriginX + b.x - state.scrollX, PAD_Y + b.y - state.scrollY, b.width, b.height, color, 2)
            }
          }
          if (core.focused && state.selStart < state.selEnd) {
            // Rows outside the view are never read: wrapping them would move the rows on screen.
            const boxes = state.layout.selection(
              Math.max(state.selStart, visibleStartOffset), Math.min(state.selEnd, visibleEndOffset + 1),
            )
            const selColor = withAlpha(canvas.theme.colors.accent, isDark ? 0.28 : 0.22)
            for (let i = 0; i < boxes.length; i++) {
              const b = boxes[i]
              const y = PAD_Y + b.y - state.scrollY
              if (y + b.height < 0 || y > height) continue
              canvas.fillRect(textOriginX + b.x - state.scrollX, y, b.width, b.height, selColor, 2)
            }
          }

          // 3. Syntax-highlighted visible lines or placeholder
          if (state.displayText.length === 0) {
            if (props.placeholder) {
              canvas.fillText(props.placeholder, textOriginX, PAD_Y, {
                font: textFont,
                lineHeight: lh,
                color: "mutedText",
                maxWidth: Math.max(0, width - textOriginX - PAD_X),
                overflow: "ellipsis",
              })
            }
          } else {
            const baseColor: ThemeColor = isDisabled() ? "disabledText" : "text"
            let spanIdx = firstLine <= lastLine
              ? findFirstSpan(tokenSpans, state.layout.lineAt(firstLine).start)
              : 0

            for (let i = firstLine; i <= lastLine; i++) {
              const row = state.layout.lineAt(i)
              if (row.text.length === 0) continue
              const y = PAD_Y + i * lh - state.scrollY
              const rowStart = row.start
              const rowEnd = row.end

              if (isDisabled() || tokenSpans.length === 0) {
                canvas.fillText(row.text, textOriginX - state.scrollX, y, {
                  font: textFont,
                  lineHeight: lh,
                  color: baseColor,
                })
                continue
              }

              while (spanIdx < tokenSpans.length && tokenSpans[spanIdx].end <= rowStart) spanIdx++
              let cursor = rowStart
              let penX = textOriginX - state.scrollX
              let j = spanIdx
              while (cursor < rowEnd) {
                const span = j < tokenSpans.length ? tokenSpans[j] : undefined
                if (!span || span.start >= rowEnd) {
                  const slice = row.source.slice(cursor - rowStart, rowEnd - rowStart)
                  if (slice.length > 0) {
                    canvas.fillText(slice, penX, y, { font: textFont, lineHeight: lh, color: baseColor })
                  }
                  break
                }
                if (span.start > cursor) {
                  const gapEnd = Math.min(span.start, rowEnd)
                  const slice = row.source.slice(cursor - rowStart, gapEnd - rowStart)
                  if (slice.length > 0) {
                    canvas.fillText(slice, penX, y, { font: textFont, lineHeight: lh, color: baseColor })
                    penX += canvas.text.measureText(textFont, slice)
                  }
                  cursor = gapEnd
                  continue
                }
                const segEnd = Math.min(span.end, rowEnd)
                const slice = row.source.slice(cursor - rowStart, segEnd - rowStart)
                if (slice.length > 0) {
                  canvas.fillText(slice, penX, y, {
                    font: textFont,
                    lineHeight: lh,
                    color: span.color ?? baseColor,
                  })
                  penX += canvas.text.measureText(textFont, slice)
                }
                cursor = segEnd
                if (span.end <= rowEnd) j++
              }
              spanIdx = j
            }
          }

          // 4. IME preedit underline
          if (state.preeditStart >= 0 && state.preeditEnd > state.preeditStart) {
            const preBoxes = state.layout.selection(state.preeditStart, state.preeditEnd)
            for (let i = 0; i < preBoxes.length; i++) {
              const b = preBoxes[i]
              canvas.fillRect(
                textOriginX + b.x - state.scrollX,
                PAD_Y + b.y - state.scrollY + lh - 2,
                b.width,
                1.5,
                "accent",
              )
            }
          }

          // 5. Analytical SDF caret
          if (core.focused && !isDisabled()) {
            const caretH = Math.min(lh - 2, fontSize() + 4)
            const caretY = PAD_Y + state.caret.y - state.scrollY + (lh - caretH) / 2
            const caretX = textOriginX + state.caret.x - state.scrollX
            if (caretY + caretH >= 0 && caretY <= height && caretX >= gutterW - 1) {
              canvas.fillRect(caretX, caretY, 1.5, caretH, isInvalid() ? "danger" : "accent", 0.75)
            }
          }

          // 6. Sticky line-number gutter (painted over horizontally scrolled code for crisp clipping)
          if (gutterW > 0) {
            const gutterFill: PaintColor = props.gutterBackground
              ?? props.background
              ?? (variant() === "flush" ? "background" : "panel")
            canvas.fillRect(0, 0, gutterW, height, gutterFill)
            const dividerColor = withAlpha(canvas.theme.colors.border, isDark ? 0.65 : 0.8)
            canvas.fillRect(gutterW - 1, 0, 1, height, dividerColor)

            const activeGutterBg = core.focused
              ? withAlpha(canvas.theme.colors.accent, isDark ? 0.12 : 0.08)
              : withAlpha(canvas.theme.colors.text, isDark ? 0.04 : 0.03)
            const mutedNumColor = withAlpha(canvas.theme.colors.mutedText, 0.72)

            let lastDrawnLogical = -1
            for (let i = firstLine; i <= lastLine; i++) {
              const row = state.layout.lineAt(i)
              const logical = state.layout.paragraphAtOffset(row.start)
              const y = PAD_Y + i * lh - state.scrollY
              const isActive = highlightActiveLine() && !isDisabled() && logical === activeLogicalLine
              if (isActive) {
                canvas.fillRect(0, y, gutterW - 1, lh, activeGutterBg)
              }
              if (logical !== lastDrawnLogical && row.start === state.layout.paragraphStart(logical)) {
                lastDrawnLogical = logical
                canvas.fillText(String(logical + 1), gutterW - GUTTER_PAD_RIGHT, y, {
                  font: textFont,
                  lineHeight: lh,
                  color: isActive ? "text" : mutedNumColor,
                  align: "end",
                })
              }
            }
          }

          // 7. Floating analytical GPU SDF vertical scrollbar
          const sbMotion = resolveMotion(motionPresets.micro, reduced())
          const vg = vSbGeometry(height)
          if (vg.maxOffset > 0.5) {
            const isDrag = vSbDragging()
            const isHover = vSbHovered()
            const w = canvas.animated("ce-vsb-w", isDrag || isHover ? 6 : 4.5, sbMotion)
            const a = canvas.animated("ce-vsb-a", isDrag ? 0.68 : isHover ? 0.52 : 0.34, sbMotion)
            canvas.fillRect(width - w - 2, vg.thumbY, w, vg.thumbLen, withAlpha(canvas.theme.colors.mutedText, a), w / 2)
          }

          // 8. Floating analytical GPU SDF horizontal scrollbar (when wrap=false)
          const hg = hSbGeometry(width)
          if (hg.maxOffsetX > 0.5) {
            const isDrag = hSbDragging()
            const isHover = hSbHovered()
            const h = canvas.animated("ce-hsb-h", isDrag || isHover ? 6 : 4.5, sbMotion)
            const a = canvas.animated("ce-hsb-a", isDrag ? 0.68 : isHover ? 0.52 : 0.34, sbMotion)
            canvas.fillRect(hg.thumbX, height - h - 2, hg.thumbLen, h, withAlpha(canvas.theme.colors.mutedText, a), h / 2)
          }
        }}
      />
    </Col>
  )
}
