import { Col } from "@sunglint/ui"
import { Markdown, mathPlugin } from "@sunglint/components"

const SAMPLE_MD = [
  "# GPU-Native Markdown",
  "",
  "Inline math like $E = mc^2$ and ~~strikethrough~~ flow natively inside selectable prose, and so do 2D formulas such as $\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$.",
  "",
  "> [!TIP]",
  "> Code fences support `title`, line highlights `{2,4}`, and `showLineNumbers`.",
  "",
  '```ts title="stream.ts" {2} showLineNumbers',
  "for await (const text of source) {",
  "  setMarkdown(previous => previous + text)",
  "}",
  "```",
  "",
  "$$",
  "\\sum_{i=1}^{n} \\frac{1}{i^2} \\xrightarrow{n \\to \\infty} \\frac{\\pi^2}{6} \\tag{1}",
  "$$",
  "",
  "<details>",
  "<summary>Inline HTML & Chemical Notation</summary>",
  "",
  "Water is H<sub>2</sub>O, a kibibyte is 2<sup>10</sup> bytes, and <mark>highlighted text</mark> stays selectable alongside <kbd>Cmd</kbd>+<kbd>F</kbd>.",
  "",
  "</details>",
].join("\n")

export default function MarkdownRichAndMathDemo() {
  return (
    <Col class="gap-2">
      <Markdown text={SAMPLE_MD} plugins={[mathPlugin]} />
    </Col>
  )
}
