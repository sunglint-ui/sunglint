import type { Child, PaintColor, TextRun } from "@sunglint/ui"

export interface MarkdownPluginStyle {
  readonly fontFamily: string
  readonly codeFontFamily: string
  readonly fontSize: number
  readonly color: PaintColor
  readonly selectable: boolean
}

export interface MarkdownPluginBlockProps extends MarkdownPluginStyle {
  readonly code: string
}

export interface MarkdownPluginInlineStyle extends Pick<MarkdownPluginStyle, "codeFontFamily" | "fontFamily" | "fontSize"> {
  readonly weight: number
  readonly bold: boolean
  readonly italic: boolean
}

/**
 * Draws a kind of content that `<Markdown>` otherwise shows as its source. A plugin is only in the bundle of an app
 * that imports it. The first plugin that covers a block wins.
 */
export interface MarkdownPlugin {
  /** Fenced code languages this draws, in lower case. `math` also covers `$$` blocks. */
  readonly languages: readonly string[]
  readonly Block: (props: MarkdownPluginBlockProps) => Child
  /** Height to assume for a block in `<LazyMarkdown>` before it is measured. */
  estimateHeight?(lines: number, lineHeight: number): number
  /** Runs for an inline `$...$` formula. Return the same `box` objects for the same formula and style. */
  inlineMath?(tex: string, style: MarkdownPluginInlineStyle): readonly TextRun[]
}
