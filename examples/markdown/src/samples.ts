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
