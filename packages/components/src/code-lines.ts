import type { PaintColor, ParagraphProps } from "@sunglint/ui"

export interface CodeLine {
  readonly lineNumber: number
  readonly text: string
  /** UTF-16 offset in the code source. */
  readonly start: number
}

export type CodeGutterCell = string | number | null | undefined
type GutterRow = readonly CodeGutterCell[] | undefined
type DrawBackground = NonNullable<ParagraphProps["drawBackground"]>
type LineCanvas = Parameters<DrawBackground>[0]

const columnGap = 10

export function codeLines(code: string): readonly CodeLine[] {
  const lines: CodeLine[] = []
  let start = 0
  for (const newline of code.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ lineNumber: lines.length + 1, start, text: code.slice(start, newline.index) })
    start = newline.index + newline[0].length
  }
  if (start < code.length) lines.push({ lineNumber: lines.length + 1, start, text: code.slice(start) })
  return lines
}

export function createGutter(font: string, numberedLines: number, rows?: readonly GutterRow[]) {
  let revision = -1
  let width = 0
  let columnEnds: readonly number[] = []
  const firstCustomColumn = numberedLines > 0 ? 1 : 0
  const measureWidth: NonNullable<ParagraphProps["measureInsetLeft"]> = ({ text, textRevision }) => {
    if (revision === textRevision) return width
    const widths: number[] = []
    if (numberedLines) {
      const digits = String(numberedLines).length
      // Measure the widest digit run for the default number column independently of the file length.
      widths[0] = Math.max(...Array.from({ length: 10 }, (_, digit) => text.measureText(font, String(digit).repeat(digits))))
    }
    for (const row of rows ?? []) row?.forEach((cell, index) => {
      const column = index + firstCustomColumn
      const label = cell == null ? "" : String(cell)
      widths[column] = Math.max(widths[column] ?? 0, label ? text.measureText(font, label) : 0)
    })

    // Leave room for the line texture's antialiasing edge before the first column.
    width = widths.length ? 2 : 0
    columnEnds = Array.from(widths, column => {
      const end = width + Math.ceil(column ?? 0)
      width = end + columnGap
      return end
    })
    revision = textRevision
    return width
  }

  return {
    measureWidth,
    draw(canvas: LineCanvas, index: number, y: number, lineHeight: number, insetLeft: number): void {
      const paint = { font, lineHeight, color: "mutedText", align: "end" } as const
      const offset = insetLeft - width
      if (numberedLines) canvas.fillText(String(index + 1), offset + columnEnds[0], y, paint)
      rows?.[index]?.forEach((cell, column) => {
        if (cell != null && cell !== "") canvas.fillText(String(cell), offset + columnEnds[column + firstCustomColumn], y, paint)
      })
    },
  }
}

export function drawCodeBackground(
  source: readonly CodeLine[], gutter: ReturnType<typeof createGutter> | undefined,
  background: ((line: CodeLine) => PaintColor | undefined) | undefined,
): DrawBackground {
  return (canvas, size, visualLines, insetLeft) => {
    if (source.length === 0) return
    let index = 0
    let active = -1
    let top = 0
    let bottom = 0
    let firstHeight = 0

    function paintLine() {
      if (active < 0) return
      const fill = background?.(source[active])
      if (fill) canvas.fillRect(0, top, size.width, bottom - top, fill)
      gutter?.draw(canvas, active, top, firstHeight, insetLeft)
    }

    for (const line of visualLines) {
      if (line.y >= size.height) break
      let start = Infinity
      for (const fragment of line.fragments) if (fragment.source) start = Math.min(start, fragment.source.start)
      if (start === Infinity) {
        // A text host can omit fragments for an empty hard line.
        const next = active + 1
        if (source[next]?.text !== "") continue
        index = next
      } else {
        while (index + 1 < source.length && source[index + 1].start <= start) index++
      }
      if (active !== index) {
        paintLine()
        active = index
        top = line.y
        firstHeight = line.height
      }
      bottom = Math.min(line.y + line.height, size.height)
    }
    paintLine()
  }
}
