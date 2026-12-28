/** @jsxImportSource @sunglint/ui */
import type { InlineBox, TextRun } from "@sunglint/ui"
import { layoutMath, projectInlineMath, type MathBox } from "./latex-layout"
import { parseLatex, type MathNode } from "./latex-parser"
import { MathBlock } from "./latex-view"
import type { MarkdownPlugin, MarkdownPluginInlineStyle } from "./plugin"

const serifFamily = 'Georgia, "Times New Roman", serif'
const maxFormulas = 512
/** Space between a formula and the words next to it, and between it and the lines above and below. */
const sideSpace = 1, lineSpace = 2

function formulaBox(ast: MathNode, { fontSize, fontFamily, codeFontFamily }: MarkdownPluginInlineStyle): InlineBox {
  let laidOut: { box: MathBox; revision: number; text: unknown } | undefined
  const layout = ({ text, textRevision }: Parameters<InlineBox["measure"]>[0]): MathBox => {
    if (laidOut?.revision !== textRevision || laidOut.text !== text) {
      const box = layoutMath(ast, (font, value) => text.measureText(font, value), {
        fontSize, sansFamily: fontFamily, monoFamily: codeFontFamily,
      })
      laidOut = { box, revision: textRevision, text }
    }
    return laidOut.box
  }
  return {
    measure(context) {
      const { width, ascent, descent } = layout(context)
      return { width: width + sideSpace * 2, ascent: ascent + lineSpace, descent: descent + lineSpace }
    },
    draw(canvas, x, baseline, color) {
      layout(canvas).paint(canvas, x + sideSpace, baseline, color)
    },
  }
}

// A paragraph is laid out again when a run's box is another object, so a formula parsed again keeps its box.
const formulas = new Map<string, readonly TextRun[]>()

function inlineMath(tex: string, style: MarkdownPluginInlineStyle): readonly TextRun[] {
  const { fontSize, weight, bold, italic, fontFamily, codeFontFamily } = style
  const key = JSON.stringify([tex, fontSize, weight, bold, italic, fontFamily, codeFontFamily])
  let runs = formulas.get(key)
  if (!runs) {
    const ast = parseLatex(tex), projected = projectInlineMath(ast)
    const font = (family: string, heavy: boolean, slanted: boolean) =>
      `${slanted ? "italic " : ""}${heavy ? 700 : weight} ${fontSize}px ${family}`
    runs = projected.kind === "flat"
      ? projected.runs.map(run => ({
          text: run.text, font: font(run.mono ? codeFontFamily : serifFamily, run.bold || bold, run.italic || italic),
        }))
      : [{ text: tex, font: font(codeFontFamily, bold, italic), box: formulaBox(ast, style) }]
    if (formulas.size >= maxFormulas) formulas.clear()
    formulas.set(key, runs)
  }
  return runs
}

/** Draw LaTeX in Markdown: `$...$`, `$$...$$` and fenced `math`, `latex` and `tex` blocks. */
export const mathPlugin: MarkdownPlugin = {
  languages: ["math", "latex", "tex"],
  Block: props => <MathBlock
    tex={props.code}
    fontFamily={props.fontFamily}
    codeFontFamily={props.codeFontFamily}
    fontSize={props.fontSize + 2}
    color={props.color}
    selectable={props.selectable}
  />,
  estimateHeight: (lines, lineHeight) => Math.max(84, lines * lineHeight + 52),
  inlineMath,
}
