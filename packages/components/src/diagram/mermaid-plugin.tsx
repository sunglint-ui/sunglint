/** @jsxImportSource @sunglint/ui */
import type { MarkdownPlugin } from "../markdown/plugin"
import { MermaidDiagram } from "./mermaid"

/** Draw fenced `mermaid` blocks in Markdown as diagrams. */
export const mermaidPlugin: MarkdownPlugin = {
  languages: ["mermaid"],
  Block: props => <MermaidDiagram
    code={props.code}
    fontFamily={props.fontFamily}
    codeFontFamily={props.codeFontFamily}
    fontSize={Math.max(11, props.fontSize - 1)}
    selectable={props.selectable}
  />,
  estimateHeight: lines => Math.max(200, lines * 28 + 64),
}
