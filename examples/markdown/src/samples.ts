export interface MarkdownSample {
  readonly id: string
  readonly label: string
  readonly filename: string
  readonly source: string
}

const OVERVIEW_MD = `# Sunglint Markdown Studio

A golden cross-platform desktop & web application built with **Sunglint**—Setup-once fine-grained TSX, a **macOS NavigationSplitView** spring-animated sidebar, **incremental streaming Markdown parsing**, Fenwick-tree **virtualized lists**, persistent **Store** file history, and a syntax-highlighted **CodeEditor**.

> **Try it right now:**
> 1. Click the **Sidebar Toggle** to feel the spring-animated macOS NavigationSplitView slide smoothly clear of the traffic lights.
> 2. Click **+** in the sidebar (or switch to **Files**) to create, filter, edit, and save Markdown notes persisted in \`createStore\`.
> 3. Switch to **Split** or **Source** mode to edit Markdown live in \`<CodeEditor language="markdown" />\` with instant syntax highlighting and virtualized preview.

## Product-Grade Capabilities

- [x] **macOS NavigationSplitView Sidebar** — full-height translucent sidebar powered by \`createAnimatedValue()\` + \`spring()\` and dynamic \`WindowControlsSpace\` safe-area coordination across macOS, Windows, and Linux.
- [x] **Incremental Streaming Markdown Parser** — parses top-level block boundaries (\`splitStableMarkdownPrefix\`) once per chunk inside a Web Worker with exact shifted source offsets, emitting lightweight AST deltas in $O(N)$ time.
- [x] **End-to-End Virtualized Lists** — \`LazyMarkdownView\` virtualizes document blocks and table rows, while \`<LazyList>\` virtualizes both the sidebar **Files** library and **Outline** headings.
- [x] **Persistent Document Store** — \`createStore()\` + \`useStore()\` tracks created, opened, dropped, and edited Markdown records with automatic \`StateStorage\` persistence, dirty indicators, inline rename, and \`Cmd/Ctrl + S\` saves.
- [x] **Live Markdown CodeEditor** — syntax-highlighted Markdown & fenced code blocks, line numbers, active-line highlight, quick snippet insertion, and instant off-thread preview sync.
- [ ] **Drop a large local Markdown file** — verify progressive streaming blocks and smooth 120fps scrolling.

## Architecture Snippet

\`\`\`tsx
import { Col, TitleBar, useSafeArea } from "@sunglint/ui"
import { LazyMarkdownView } from "@sunglint/components"

export function MarkdownWindow() {
  const safeArea = useSafeArea()

  return (
    <Col grow={1} align="stretch" class="bg-surface">
      <TitleBar
        height={44}
        leading={<FilenameBadge />}
        center={<SampleTabs />}
        trailing={<ActionControls />}
        style={{ fill: "panel", borderBottom: { width: 1, color: "border" } }}
      />
      <LazyMarkdownView grow={1} document={doc()} padding={28} />
    </Col>
  )
}
\`\`\`

## Two-Phase Background Parsing Pipeline

| Stage | Execution Thread | Main-Thread Cost | User Experience |
| :--- | :--- | ---: | :--- |
| First ~24 KB slice | Background Worker | < 2 ms commit | Instant first screen |
| Remaining megabytes | Background Worker | 0 ms (progress only) | Zero-jank 120fps scroll |
| Full AST + Headings + Stats | Background Worker | Single atomic commit | Full outline & virtual list |
| Split Editor Typing | Coalesced Worker | 0 ms parse | Responsive typing |

## Keyboard & Interaction Tips

1. Click any heading in the **Outline** sidebar to jump straight to its virtualized block key via \`ScrollController.scrollTo()\`.
2. Switch between **macOS / Windows / Linux** in the simulator bar to watch \`SafeAreaContext\` shift \`WindowControlsSpace\` between left traffic lights (\`74px\`) and right caption buttons (\`138px\`).
3. Click the green traffic light (or Windows maximize button) to expand or restore the window frame.

Explore the full documentation at [Sunglint Docs](/docs/) or browse all [UI Components](/docs/components/).
`

const SPEC_MD = `# Scene Graph, SafeArea & Worker Architecture

How **Sunglint** renders product-grade desktop & web apps from a single golden codebase under \`examples/markdown\`.

## 1. Zero-Jank Background Worker Parsing

When a large file (for example, a 5 MB Markdown specification or changelog) is dropped onto the window:

1. The \`File\` / \`Blob\` handle is posted directly into \`markdown-parser.worker.ts\`.
2. The Worker reads the first **24 KB**, snaps to the nearest paragraph boundary (\`\\n\\n\`), parses that slice, and posts \`{ kind: "preview" }\` back immediately.
3. While the user reads and scrolls the top of the document at full frame rate, the Worker streams the remaining bytes off-thread and reports lightweight numeric progress at most every **120 ms**—never triggering intermediate \`LazyMarkdownView\` tree diffs for offscreen content.
4. Once EOF arrives, the Worker parses the complete document, extracts all headings, counts words and lines, and posts a single atomic \`{ kind: "complete" }\` payload.

\`\`\`ts
// Inside markdown-parser.worker.ts
const previewSlice = snapToParagraphBoundary(initialText)
postMessage({
  kind: "preview",
  id,
  document: parseMarkdown(previewSlice),
  headings: extractMarkdownHeadings(previewDoc),
  bytesRead,
  totalBytes,
  parseMs,
})
// Remaining chunks buffer silently in the Worker -> ONE final parse at EOF.
\`\`\`

## 2. Real SafeArea & Window Controls

| Platform | SafeArea Insets | Window Controls | Drag Region |
| :--- | :--- | :--- | :--- |
| macOS Desktop | \`titleBar.left = 74\` | Native AppKit traffic lights | \`WindowDragRegion\` |
| Windows Desktop | \`titleBar.right = 138\` | Native DWM caption buttons | \`WindowDragRegion\` |
| Web Golden Preview | Simulated \`SafeAreaContext\` | Interactive GPU macOS / Win controls | Live switchable |

## 3. Golden Example Checklist

- [x] Canonical golden package in \`examples/markdown\`
- [x] Shared between Desktop (\`@sunglint/native/app\`) and Web (\`@sunglint/web\`)
- [x] Dedicated Web Worker for \`parseMarkdown\`, \`extractMarkdownHeadings\`, word & line counts
- [x] Two-phase instant first paint + zero-jank background completion
- [x] Live \`TitleBar\` + \`SafeArea\` + \`WindowControlsSpace\` with macOS / Windows controls
`

function buildStressMarkdown(): string {
  const lines: string[] = [
    "# Virtualization & Worker Stress Document (2,000+ Lines)",
    "",
    "Generated on demand with **60 sections**, **360+ table rows**, task lists, and syntax-highlighted TypeScript blocks. Parsed off the main thread in the **Web Worker** and virtualized by `LazyMarkdownView`.",
    "",
    "> Try selecting text near Section 1, scrolling down to Section 30, and copying (`Cmd/Ctrl + C`). Sunglint preserves cross-block selection even across evicted lazy windows.",
    "",
  ]
  for (let section = 1; section <= 60; section++) {
    lines.push(`## Section ${section} — Pipeline Stage ${(section % 4) + 1}`)
    lines.push("")
    lines.push(
      `Stage **${section}** validates incremental damage tracking, glyph atlas reuse, and layout caching for \`LazyList\` row #${section}. ` +
      `All parsing, heading extraction, and word counts ran off the main thread inside \`markdown-parser.worker.ts\`.`,
    )
    lines.push("")
    if (section % 3 === 1) {
      lines.push("| Metric | Target | Observed | Status |")
      lines.push("| :--- | ---: | ---: | :---: |")
      for (let r = 1; r <= 6; r++) {
        const ms = (0.16 + ((section * 7 + r * 3) % 19) * 0.04).toFixed(2)
        lines.push(`| Pass ${section}.${r} | < 1.00 ms | ${ms} ms | OK |`)
      }
      lines.push("")
    } else if (section % 3 === 2) {
      lines.push("```ts")
      lines.push(`export function stage${section}Frame(frame: number, dt: number): number {`)
      lines.push(`  const budget = 1000 / 120`)
      lines.push(`  const utilization = Math.min(1, dt / budget)`)
      lines.push(`  return Math.round((frame + utilization) * 100) / 100`)
      lines.push("}")
      lines.push("```")
      lines.push("")
    } else {
      lines.push(`- [x] Verify block key stability for section \`#${section}\``)
      lines.push(`- [x] Confirm background Worker parsing never drops frames`)
      lines.push(`- [ ] Drop a multi-MB \`.md\` file to benchmark two-phase streaming`)
      lines.push("")
    }
  }
  return lines.join("\n")
}

const DIAGRAMS_MATH_MD = `---
title: Diagrams, LaTeX Math & GFM Showcase
author: Sunglint Team
tags: [mermaid, latex, gfm, gpu]
---

# Diagrams, LaTeX Math & Alerts

Sunglint renders **Mermaid flowcharts** and **LaTeX math** with a 100% pure-TypeScript GPU layout and vector engine—zero DOM, identical output on macOS, Windows, and Web[^gpu]. Jump straight to [LaTeX Math](#3-latex-display-inline-math) or visit https://sunglint-ui.github.io/sunglint/.

> [!TIP]
> Click **Source** on any diagram or equation card to inspect raw markup, press <kbd>Cmd</kbd>+<kbd>S</kbd> to save, or click **Copy** on any fenced code block.

## 1. Mermaid Flowchart (Subgraphs, Shapes & Styled Edges)

\`\`\`mermaid
flowchart LR
  Input([Markdown Source]) --> Parser[[Streaming Parser]]
  subgraph Engine [Pure-TS GPU Pipeline]
    direction LR
    Parser -->|blocks| AST[(mdast Tree)]
    AST --> Mermaid{Mermaid?}
    AST --> Math{LaTeX?}
    Mermaid -->|flowchart| Sugiyama[Sugiyama Layout]
    Math -->|2D box| TeX[TeX Box Engine]
    Sugiyama --> GPU((GPU Canvas))
    TeX --> GPU
  end
  GPU ==> Screen([120fps Display])
  classDef accent fill:#2563eb,stroke:#1d4ed8,color:#ffffff
  class GPU accent
\`\`\`

### Sequence Diagram (Lifelines, Activations & Control Fragments)

\`\`\`mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant E as CodeEditor
  participant W as Worker
  participant G as GPU Scene
  U->>+E: Type keystroke
  E->>+W: parseMarkdownIncremental(edit)
  Note right of W: Reuses unchanged AST prefix
  alt Fast path hit
    W-->>E: Incremental delta (<0.15ms)
  else Fence or $$ changed
    W-->>-E: Full fast re-parse
  end
  E->>G: Commit visible blocks
  deactivate E
\`\`\`

### State Diagram (Composite States & Transitions)

\`\`\`mermaid
stateDiagram-v2
  direction LR
  [*] --> Idle
  Idle --> Streaming : drop 5MB file
  state Streaming {
    [*] --> PreviewSlice
    PreviewSlice --> BackgroundChunks : first 24 KB
    BackgroundChunks --> [*] : EOF
  }
  Streaming --> Interactive : atomic commit
  Interactive --> [*] : close
\`\`\`

### XY Chart & Pie Chart (Powered Directly by \`@sunglint/components\` \`chart/\`)

\`\`\`mermaid
xychart-beta
  title "100K-Word Typing Latency (ms)"
  x-axis [Baseline, RopeSafe, Incremental, Stream]
  y-axis "Latency (ms)" 0 --> 12
  bar [10.4, 1.8, 0.27, 0.12]
  line [10.4, 1.8, 0.27, 0.12]
\`\`\`

\`\`\`mermaid
pie showData
  title Frame Budget Allocation
  "GPU Present" : 45
  "Text Layout" : 25
  "Incremental Parse" : 15
  "Idle Headroom" : 15
\`\`\`

\`\`\`mermaid
gantt
  title Release Roadmap
  dateFormat YYYY-MM-DD
  section Core Engine
  Parser & AST        :done, p1, 2026-01-01, 5d
  Sugiyama & TeX GPU  :done, p2, after p1, 6d
  section Chart & Polish
  Dual-Axis & Presets :active, p3, after p2, 5d
  Release Candidate   :crit, p4, after p3, 3d
\`\`\`

\`\`\`mermaid
quadrantChart
  title Rendering Strategy Matrix
  x-axis Low Complexity --> High Complexity
  y-axis Low Impact --> High Impact
  quadrant-1 Strategic Bet
  quadrant-2 Quick Win
  quadrant-3 Defer
  quadrant-4 Optimize Later
  DirectDraw GPU: [0.78, 0.92]
  Lazy Wrap: [0.32, 0.85]
  Chart Presets: [0.28, 0.74]
  SVG Export: [0.42, 0.62]
\`\`\`

## 2. Code Meta, Line Highlights & Collapsible Details

\`\`\`ts title="pipeline.ts" {2,4-5} showLineNumbers
export async function* readDocument(chunks: AsyncIterable<string>, signal?: AbortSignal) {
  let source = ""
  for await (const chunk of chunks) {
    if (signal?.aborted) return
    yield parseMarkdown(source += chunk)
  }
}
\`\`\`

<details>
<summary>Show chemical & keyboard formatting notes</summary>

Water is H<sub>2</sub>O, a kibibyte is 2<sup>10</sup> bytes, and <mark>highlighted prose</mark> stays selectable alongside <kbd>Ctrl</kbd>+<kbd>K</kbd>.

</details>

## 3. LaTeX Display & Inline Math

Inline math like $E = mc^2$, $O(N \\log N)$, and $\\alpha + \\beta \\le \\gamma$ flows natively inside prose with full text selection. Complex inline 2D formulas such as $\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$ render directly on the GPU canvas.

### Gaussian Integral & Fourier Transform

$$
\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}, \\qquad \\hat{f}(\\xi) = \\int_{-\\infty}^{\\infty} f(x)\\,e^{-2\\pi i x \\xi}\\,dx
$$

### Matrix Multiplication & Piecewise Cases

$$
\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}
\\begin{pmatrix} x \\\\ y \\end{pmatrix}
=
\\begin{cases}
  ax + by & \\text{if } x \\ge 0 \\\\
  cx + dy & \\text{otherwise}
\\end{cases}
$$

### Series Convergence, Labeled Arrows & Augmented Matrices

$$
\\sum_{\\substack{1 \\le i \\le n \\\\ i \\neq j}} \\frac{1}{i^2} \\xrightarrow[n \\to \\infty]{\\text{Euler}} \\frac{\\pi^2}{6}, \\qquad A \\overset{\\text{def}}{=} \\left[\\begin{array}{cc|c} 1 & 2 & 5 \\\\ \\hline 3 & \\cancel{0} & 7 \\end{array}\\right] \\tag{1}
$$

## 4. GitHub Alerts & GFM Strikethrough

> [!NOTE]
> ~~Legacy DOM-based renderers~~ are replaced by pure GPU vector tessellation and unified text measurement.

> [!IMPORTANT]
> Currency amounts like $5 and $10 stay plain text and are never misparsed as inline LaTeX.

> [!WARNING]
> Incomplete or streaming diagrams gracefully fall back to syntax-highlighted source until the block is valid.

[^gpu]: All diagrams, equations, tables, and prose paint directly onto Sunglint's unified GPU quad and Lyon vector scene graph.
`

let cachedStress: string | undefined

export function getShowcaseSamples(): readonly MarkdownSample[] {
  return [
    {
      id: "overview",
      label: "Welcome",
      filename: "sunglint-markdown.md",
      source: OVERVIEW_MD,
    },
    {
      id: "diagrams-math",
      label: "Diagrams & Math",
      filename: "diagrams-and-math.md",
      source: DIAGRAMS_MATH_MD,
    },
    {
      id: "spec",
      label: "Architecture",
      filename: "architecture-spec.md",
      source: SPEC_MD,
    },
    {
      id: "stress",
      label: "2,000 Lines",
      filename: "virtualization-stress.md",
      get source() {
        return (cachedStress ??= buildStressMarkdown())
      },
    },
  ]
}
