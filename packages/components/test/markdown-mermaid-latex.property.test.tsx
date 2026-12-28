/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Flowchart,
  LazyMarkdown,
  Markdown,
  MathBlock,
  MathView,
  MermaidDiagram,
  PieChart,
  SequenceDiagram,
  StateDiagram,
  createHeadingSlugger,
  extractMarkdownHeadings,
  mathPlugin,
  mermaidPlugin,
  parseMarkdown,
} from "@sunglint/components"
import { drawMermaidFlowchart } from "../src/diagram/flowchart"
import { clipPointToNodeBoundary, layoutMermaidFlowchart } from "../src/diagram/flowchart-layout"
import { parseMermaidPie, parseMermaidXYChart } from "../src/diagram/mermaid-chart-parser"
import { parseMermaid, parseMermaidFlowchart } from "../src/diagram/mermaid-parser"
import { drawMermaidSequence, layoutMermaidSequence, parseMermaidSequence } from "../src/diagram/sequence-engine"
import { parseMermaidStateDiagram, stateDiagramToFlowchart } from "../src/diagram/state-engine"
import { detectBlockquoteAlert, groupDisplayBlocks, parseCodeBlockMeta, parseFrontmatter, slugifyHeading, splitAutolinksInText } from "../src/markdown/extras"
import { layoutMath, projectInlineMath } from "../src/markdown/latex-layout"
import { extractEquationTag, parseLatex } from "../src/markdown/latex-parser"
import { Rect, type DrawCanvas, type VectorCanvas } from "@sunglint/ui"
import { FineTree, createLayout, layoutChildren, type HostNode, type ParagraphCache, type TextLayoutEngine } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src"

const noop = () => {}
const fence = "```"

function makeRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function descendants(node: HostNode): HostNode[] {
  return layoutChildren(node).flatMap(child => [child, ...descendants(child)])
}

function makeMockTextEngine(): TextLayoutEngine {
  return {
    measureText: (_font, value) => value.length * 7.5,
    prepareText() {
      return {
        text: "", font: "14px sans-serif", revision: 0, idealWidth: 40,
        wrap() { return false },
      }
    },
    wrapEditorText: () => [],
    prepareParagraph(_, props, revision) {
      const value = props.runs.map(run => run.text).join("")
      const idealWidth = value.length * 7.5
      const cache: ParagraphCache = {
        text: value, font: props.font ?? "14px sans-serif", runs: props.runs, revision,
        whiteSpace: props.whiteSpace ?? "pre-wrap", direction: "ltr", idealWidth,
        wrap(width, { lineHeight = 20 }) {
          cache.wrapped = {
            width, lineHeight,
            height: Math.max(1, Math.ceil(idealWidth / Math.max(width, 1))) * lineHeight,
            maxLines: Infinity, overflow: "clip", lines: [],
          }
          return true
        },
      }
      return cache
    },
  }
}

function makeRecordingCanvas(): {
  canvas: DrawCanvas
  rects: number
  texts: string[]
  vectorOps: number
  nonFiniteDetected: boolean
} {
  const state = { rects: 0, texts: [] as string[], vectorOps: 0, nonFiniteDetected: false }
  const checkFinite = (...nums: number[]) => {
    for (const n of nums) {
      if (!Number.isFinite(n)) state.nonFiniteDetected = true
    }
  }
  const vector: VectorCanvas = {
    save: noop, restore: noop,
    transform: (a, b, c, d, e, f) => checkFinite(a, b, c, d, e, f),
    translate: (x, y) => checkFinite(x, y),
    scale: (x, y = x) => checkFinite(x, y),
    rotate: a => checkFinite(a),
    beginPath: noop,
    moveTo: (x, y) => { checkFinite(x, y); state.vectorOps++ },
    lineTo: (x, y) => { checkFinite(x, y); state.vectorOps++ },
    quadTo: (cx, cy, x, y) => { checkFinite(cx, cy, x, y); state.vectorOps++ },
    bezierTo: (x1, y1, x2, y2, x, y) => { checkFinite(x1, y1, x2, y2, x, y); state.vectorOps++ },
    closePath: noop,
    rect: (x, y, w, h) => { checkFinite(x, y, w, h); state.vectorOps++ },
    roundedRect: (x, y, w, h, rx, ry = rx) => { checkFinite(x, y, w, h, rx, ry); state.vectorOps++ },
    circle: (cx, cy, r) => { checkFinite(cx, cy, r); state.vectorOps++ },
    ellipse: (cx, cy, rx, ry) => { checkFinite(cx, cy, rx, ry); state.vectorOps++ },
    arc: (cx, cy, r, s, e) => { checkFinite(cx, cy, r, s, e); state.vectorOps++ },
    fill: noop,
    stroke: noop,
  }
  const canvas: DrawCanvas = {
    textRevision: 1,
    theme: darkTheme,
    text: makeMockTextEngine(),
    resolveColor: () => "#ffffff" as never,
    fillRect(x, y, w, h) {
      checkFinite(x, y, w, h)
      state.rects++
    },
    fillText(text, x, y) {
      checkFinite(x, y)
      state.texts.push(text)
    },
    drawImage: () => "loaded",
    drawVideo: () => "ready",
    drawSvg: () => "loaded",
    drawVector(x, y, w, h, draw) {
      checkFinite(x, y, w, h)
      draw(vector)
      return "loaded"
    },
    animated: (_k, target) => target,
  }
  return {
    canvas,
    get rects() { return state.rects },
    get texts() { return state.texts },
    get vectorOps() { return state.vectorOps },
    get nonFiniteDetected() { return state.nonFiniteDetected },
  }
}

describe("Markdown extended parser (Math, Strikethrough, Alerts)", () => {
  test("parses display math, inline math, strikethrough, and guards currency & code fences", () => {
    const doc = parseMarkdown([
      "# Complexity $O(N \\log N)$ and ~~Old~~ New",
      "",
      "Price is $5 and $10 or $5+$10, while $E = mc^2$ and $\\alpha_1 + \\beta_2$ are math, and \\$x\\$ is escaped.",
      "",
      "$$",
      "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
      "$$",
      "",
      "$$ x_1 + x_2 = \\frac{1}{2} $$",
      "",
      "~~struck **bold** and `code`~~ and ~single tilde~",
      "",
      "> [!CAUTION]",
      "> Do not ignore `$$` inside code:",
      "",
      fence + "ts",
      "const cost = \"$x$\"",
      fence,
    ].join("\n"))

    const headings = extractMarkdownHeadings(doc)
    expect(headings).toHaveLength(1)
    expect(headings[0].text).toBe("Complexity O(N \\log N) and Old New")

    const para = doc.children[1]
    expect(para.type).toBe("paragraph")
    if (para.type === "paragraph") {
      const inlineMaths = para.children.filter(n => n.type === "inlineMath")
      expect(inlineMaths.map(n => n.type === "inlineMath" ? n.value : "")).toEqual(["E = mc^2", "\\alpha_1 + \\beta_2"])
      const plain = para.children.filter(n => n.type === "text").map(n => n.type === "text" ? n.value : "").join("")
      expect(plain).toContain("$5 and $10 or $5+$10")
    }

    expect(doc.children[2]).toMatchObject({
      type: "math",
      value: "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
    })
    expect(doc.children[3]).toMatchObject({
      type: "math",
      value: "x_1 + x_2 = \\frac{1}{2}",
    })

    const strikePara = doc.children[4]
    expect(strikePara.type).toBe("paragraph")
    if (strikePara.type === "paragraph") {
      expect(strikePara.children[0].type).toBe("delete")
    }

    const bq = doc.children[5]
    expect(bq.type).toBe("blockquote")
    if (bq.type === "blockquote") {
      const alert = detectBlockquoteAlert(bq)
      expect(alert?.kind).toBe("caution")
      expect(alert?.children).toHaveLength(1)
    }

    expect(doc.children[6]).toMatchObject({ type: "code", lang: "ts", value: 'const cost = "$x$"' })
  })

  test("handles streaming unclosed display math and math inside blockquotes", () => {
    const partial = parseMarkdown("$$\n\\sum_{i=1}^n i")
    expect(partial.children).toEqual([
      expect.objectContaining({ type: "math", value: "\\sum_{i=1}^n i" }),
    ])

    const quoted = parseMarkdown("> $$\n> a + b\n> $$")
    expect(quoted.children[0].type).toBe("blockquote")
    if (quoted.children[0].type === "blockquote") {
      expect(quoted.children[0].children[0]).toMatchObject({ type: "math", value: "a + b" })
    }
  })

  test("rejects inline non-alert tags like `> [!NOTE] **inline**`", () => {
    const doc = parseMarkdown("> [!NOTE] **inline**")
    const bq = doc.children[0]
    expect(bq.type).toBe("blockquote")
    if (bq.type === "blockquote") {
      expect(detectBlockquoteAlert(bq)).toBeUndefined()
    }
  })
})

describe("Mermaid flowchart parser & Sugiyama layout invariants", () => {
  test("parses all 14 shapes, directions, edge styles, labels, subgraphs, and classDefs", () => {
    const src = `
      %% comment ignored
      flowchart LR
        A[Rect] --> B(Rounded)
        B -->|yes| C([Stadium])
        C -- subroutine --> D[[Subroutine]]
        D -.-> E[(Database)]
        E ==> F((Circle))
        F <--> G(((Double)))
        G --o H{Decision}
        H --x I{{Hexagon}}
        I --- J[/Para/]
        J ~~~ K[\\ParaAlt\\]
        subgraph SG1 [Cluster One]
          L[/Trap\\] & M[\\TrapAlt/] --> N>Flag]:::hot
        end
        classDef hot fill:#ef4444,stroke:#991b1b,color:#ffffff
        style A fill:#dbeafe,stroke:#2563eb
    `
    const parsed = parseMermaidFlowchart(src)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.diagram.direction).toBe("LR")
    expect(parsed.diagram.nodes.length).toBe(14)
    expect(parsed.diagram.nodes.map(n => n.shape)).toEqual([
      "rect", "rounded", "stadium", "subroutine", "cylinder", "circle", "double-circle",
      "diamond", "hexagon", "parallelogram", "parallelogram-alt", "trapezoid", "trapezoid-alt", "asymmetric",
    ])
    expect(parsed.diagram.subgraphs).toHaveLength(1)
    expect(parsed.diagram.subgraphs[0]).toMatchObject({ id: "SG1", title: "Cluster One" })
    expect(parsed.diagram.nodes.find(n => n.id === "N")?.style).toMatchObject({ fill: "#ef4444", color: "#ffffff" })
    expect(parsed.diagram.nodes.find(n => n.id === "A")?.style).toMatchObject({ fill: "#dbeafe", stroke: "#2563eb" })

    const layout = layoutMermaidFlowchart(parsed.diagram, (_f, t) => t.length * 8)
    expect(layout.width).toBeGreaterThan(200)
    expect(layout.height).toBeGreaterThan(80)

    const rec = makeRecordingCanvas()
    drawMermaidFlowchart(rec.canvas, layout, 13, "sans-serif")
    expect(rec.nonFiniteDetected).toBe(false)
    expect(rec.vectorOps).toBeGreaterThan(40)
    expect(rec.texts).toContain("Cluster One")
    expect(rec.texts).toContain("Decision")
  })

  test("property: 100 random graphs (cycles, self-loops, subgraphs, parallel edges, all 5 directions) satisfy layout invariants", () => {
    const rng = makeRng(20261226)
    const dirs = ["TD", "TB", "BT", "LR", "RL"] as const
    const shapes = ["[A]", "(A)", "([A])", "[[A]]", "[(A)]", "((A))", "{A}", "{{A}}"] as const
    const ops = ["-->", "-.->", "==>", "<-->", "-->|lbl|"] as const
    const measure = (_f: string, t: string) => t.length * 7.5

    for (let trial = 0; trial < 100; trial++) {
      const dir = dirs[Math.floor(rng() * dirs.length)]
      const nodeCount = 1 + Math.floor(rng() * 10)
      const lines: string[] = [`flowchart ${dir}`]
      const hasSubgraph = nodeCount >= 4 && rng() > 0.4

      if (hasSubgraph) lines.push("  subgraph S1 [Group 1]")
      for (let i = 0; i < nodeCount; i++) {
        if (hasSubgraph && i === Math.floor(nodeCount / 2)) lines.push("  end")
        const shape = shapes[Math.floor(rng() * shapes.length)].replace("A", `Node ${i}${rng() > 0.7 ? "<br/>Sub" : ""}`)
        lines.push(`  N${i}${shape}`)
      }
      if (hasSubgraph && nodeCount < 2) lines.push("  end")

      const edgeCount = Math.floor(rng() * (nodeCount * 2 + 2))
      for (let e = 0; e < edgeCount; e++) {
        const u = Math.floor(rng() * nodeCount)
        const v = Math.floor(rng() * nodeCount)
        const op = ops[Math.floor(rng() * ops.length)]
        lines.push(`  N${u} ${op} N${v}`)
      }

      const parsed = parseMermaidFlowchart(lines.join("\n"))
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) continue

      const layout = layoutMermaidFlowchart(parsed.diagram, measure)
      expect(Number.isFinite(layout.width) && layout.width > 0).toBe(true)
      expect(Number.isFinite(layout.height) && layout.height > 0).toBe(true)
      expect(layout.nodes.length).toBe(parsed.diagram.nodes.length)

      const byId = new Map(layout.nodes.map(n => [n.id, n]))
      for (const node of layout.nodes) {
        expect(Number.isFinite(node.x) && Number.isFinite(node.y)).toBe(true)
        expect(node.width).toBeGreaterThanOrEqual(40)
        expect(node.height).toBeGreaterThanOrEqual(32)
        const maxLineW = Math.max(...node.lines.map(l => measure("", l)))
        expect(node.width).toBeGreaterThan(maxLineW)
      }

      // Every subgraph strictly contains its member nodes.
      for (const sg of layout.subgraphs) {
        for (const origNode of parsed.diagram.nodes) {
          if (origNode.subgraphId !== sg.id) continue
          const ln = byId.get(origNode.id)!
          expect(ln.x).toBeGreaterThanOrEqual(sg.x - 1e-6)
          expect(ln.y).toBeGreaterThanOrEqual(sg.y - 1e-6)
          expect(ln.x + ln.width).toBeLessThanOrEqual(sg.x + sg.width + 1e-6)
          expect(ln.y + ln.height).toBeLessThanOrEqual(sg.y + sg.height + 1e-6)
        }
      }

      // Every non-self-loop edge starts & ends on its clipped node boundaries.
      for (const edge of layout.edges) {
        expect(edge.points.length).toBeGreaterThanOrEqual(2)
        for (const p of edge.points) {
          expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true)
        }
        if (edge.from !== edge.to) {
          const src = byId.get(edge.from)!
          const dst = byId.get(edge.to)!
          const expectedStart = clipPointToNodeBoundary(src, edge.points[1].x, edge.points[1].y)
          const expectedEnd = clipPointToNodeBoundary(dst, edge.points[edge.points.length - 2].x, edge.points[edge.points.length - 2].y)
          expect(Math.hypot(edge.points[0].x - expectedStart.x, edge.points[0].y - expectedStart.y)).toBeLessThan(1e-3)
          expect(Math.hypot(edge.points[edge.points.length - 1].x - expectedEnd.x, edge.points[edge.points.length - 1].y - expectedEnd.y)).toBeLessThan(1e-3)
        }
      }

      // Painting emits strictly finite coordinates.
      const rec = makeRecordingCanvas()
      drawMermaidFlowchart(rec.canvas, layout, 13, "sans-serif")
      expect(rec.nonFiniteDetected).toBe(false)
    }
  })

  test("property: every streaming prefix of a Mermaid diagram parses safely without throwing", () => {
    const sample = [
      "flowchart TD",
      "  subgraph Core [Layout Engine]",
      "    A[Input] -->|parse| B{Valid?}",
      "    B -->|Yes| C((Render))",
      "    B -.->|No| D[Fallback]",
      "  end",
      "  classDef ok fill:#22c55e,color:#fff",
      "  class C ok",
    ].join("\n")
    for (let k = 0; k <= sample.length; k++) {
      const res = parseMermaidFlowchart(sample.slice(0, k))
      if (res.ok) {
        const layout = layoutMermaidFlowchart(res.diagram, (_f, t) => t.length * 8)
        expect(Number.isFinite(layout.width) && Number.isFinite(layout.height)).toBe(true)
      } else {
        expect(res.error.length).toBeGreaterThan(0)
      }
    }
  })

  test("reports unsupported diagram types gracefully", () => {
    const res = parseMermaidFlowchart("sequenceDiagram\n  Alice->>Bob: Hello")
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.reason).toBe("unsupported")
      expect(res.diagramType).toBe("sequenceDiagram")
    }
  })
})

describe("LaTeX math parser & 2D TeX box layout invariants", () => {
  test("parses and lays out fractions, radicals, integrals, matrices, cases, accents, and fonts", () => {
    const expressions = [
      "\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
      "\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}",
      "\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}",
      "\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^n = e",
      "\\sqrt[3]{x^2 + y^2} + \\binom{n}{k}",
      "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} = \\begin{cases} 1 & \\text{if } x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}",
      "\\vec{F} = m\\ddot{x}, \\quad \\widehat{y} = \\overline{x} + \\tilde{z} + \\boxed{\\mathbb{R}^n}",
      "\\textcolor{#3b82f6}{\\mathcal{L}(f)} \\neq \\emptyset",
    ]
    const measure = (_f: string, t: string) => t.length * 8

    for (const tex of expressions) {
      const ast = parseLatex(tex)
      const box = layoutMath(ast, measure, { fontSize: 16, display: true })
      expect(Number.isFinite(box.width) && box.width > 0).toBe(true)
      expect(Number.isFinite(box.ascent) && box.ascent > 0).toBe(true)
      expect(Number.isFinite(box.descent) && box.descent >= 0).toBe(true)
      expect(box.height).toBeCloseTo(box.ascent + box.descent, 6)

      const rec = makeRecordingCanvas()
      box.paint(rec.canvas, 10, 10 + box.ascent, "text")
      expect(rec.nonFiniteDetected).toBe(false)
      expect(rec.texts.length + rec.vectorOps + rec.rects).toBeGreaterThan(0)
    }
  })

  test("distinguishes flat-projectable inline math from 2D box inline math", () => {
    const flatCases = ["O(N)", "E = mc^2", "\\alpha + \\beta \\le \\gamma", "x_i^2", "\\mathbb{R}^n", "f'(x)"]
    for (const tex of flatCases) {
      const proj = projectInlineMath(parseLatex(tex))
      expect(proj.kind).toBe("flat")
      if (proj.kind === "flat") expect(proj.runs.length).toBeGreaterThan(0)
    }

    const boxCases = [
      "\\frac{a+b}{c}",
      "\\sqrt{x^2 + 1}",
      "\\sum_{i=1}^n i",
      "\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}",
      "\\vec{v}",
      "x_{a+b}^{c+d}",
    ]
    for (const tex of boxCases) {
      const proj = projectInlineMath(parseLatex(tex))
      expect(proj.kind).toBe("box")
    }
  })

  test("property: 100 random TeX trees and adversarial/truncated inputs never throw and yield finite non-negative boxes", () => {
    const rng = makeRng(987654321)
    const atoms = ["x", "y", "2", "\\alpha", "\\beta", "\\pi", "\\infty", "\\mathbb{R}", "\\text{hi}"]
    const ops = ["+", "-", "=", "\\le", "\\to", "\\times", "\\cdot"]
    const measure = (_f: string, t: string) => t.length * 7.5

    function genExpr(depth: number): string {
      if (depth >= 3) return atoms[Math.floor(rng() * atoms.length)]
      const choice = Math.floor(rng() * 7)
      switch (choice) {
        case 0: return `\\frac{${genExpr(depth + 1)}}{${genExpr(depth + 1)}}`
        case 1: return `\\sqrt{${genExpr(depth + 1)}}`
        case 2: return `${genExpr(depth + 1)}^{${genExpr(depth + 1)}}_{${genExpr(depth + 1)}}`
        case 3: return `\\left(${genExpr(depth + 1)} ${ops[Math.floor(rng() * ops.length)]} ${genExpr(depth + 1)}\\right)`
        case 4: return `\\sum_{i=0}^{n} ${genExpr(depth + 1)}`
        case 5: return `\\vec{${genExpr(depth + 1)}}`
        default: return `${genExpr(depth + 1)} ${ops[Math.floor(rng() * ops.length)]} ${genExpr(depth + 1)}`
      }
    }

    for (let i = 0; i < 100; i++) {
      const tex = genExpr(0)
      const ast = parseLatex(tex)
      const box = layoutMath(ast, measure, { fontSize: 15, display: i % 2 === 0 })
      expect(Number.isFinite(box.width) && box.width >= 0).toBe(true)
      expect(Number.isFinite(box.ascent) && box.ascent >= 0).toBe(true)
      expect(Number.isFinite(box.descent) && box.descent >= 0).toBe(true)
      const rec = makeRecordingCanvas()
      box.paint(rec.canvas, 0, box.ascent, "text")
      expect(rec.nonFiniteDetected).toBe(false)
    }

    // Adversarial inputs: deep nesting, stray braces, truncated commands, unknown commands.
    const adversarial = [
      "{".repeat(200) + "x" + "}".repeat(200),
      "}".repeat(50),
      "\\frac{1}{",
      "\\begin{pmatrix} 1 & 2 \\\\",
      "\\left( \\sqrt[3]{x +",
      "\\unknowncmd{abc} ^ _ \\",
      "",
    ]
    for (const tex of adversarial) {
      const ast = parseLatex(tex)
      const box = layoutMath(ast, measure, { fontSize: 14, display: true })
      expect(Number.isFinite(box.width) && box.width >= 0).toBe(true)
      expect(Number.isFinite(box.height) && box.height >= 0).toBe(true)
      const rec = makeRecordingCanvas()
      box.paint(rec.canvas, 0, box.ascent, "text")
      expect(rec.nonFiniteDetected).toBe(false)
    }
  })
})

describe("Markdown & LazyMarkdown view integration for Mermaid, LaTeX, Alerts & Strikethrough", () => {
  test("mounts Mermaid, display math, inline flat/2D math, strikethrough, and alerts with valid layout bounds", () => {
    const md = [
      "Flat inline $E = mc^2$ and ~~removed~~ text.",
      "",
      "Inline 2D $\\frac{a+b}{c}$ in prose.",
      "",
      "$$",
      "\\sum_{i=1}^n i = \\frac{n(n+1)}{2}",
      "$$",
      "",
      fence + "mermaid",
      "flowchart TD",
      "  A[Start] --> B{Check}",
      "  B -->|ok| C((Done))",
      fence,
      "",
      "> [!TIP]",
      "> Helpful tip body.",
    ].join("\n")

    const tree = new FineTree(noop, noop)
    const textEngine = makeMockTextEngine()
    try {
      tree.mount(() => <Markdown text={md} plugins={[mathPlugin, mermaidPlugin]} />)
      const layout = createLayout(0, tree.dirtyPaint, textEngine)
      const { height } = layout.measureRoot(tree.root, 640)
      layout.placeRoot(tree.root, height)
      expect(height).toBeGreaterThan(250)

      const allNodes = descendants(tree.root)
      // Flat inline math + strikethrough live in a single Paragraph with strikethrough run.
      const firstPara = allNodes.find(n => n.spec.kind === "paragraph")
      expect(firstPara?.spec.kind).toBe("paragraph")
      if (firstPara?.spec.kind === "paragraph") {
        expect(firstPara.spec.props.runs.some(r => r.strikethrough === true && r.text === "removed")).toBe(true)
        expect(firstPara.spec.props.runs.map(r => r.text).join("")).toContain("mc²")
      }

      // Mermaid diagram and MathView img nodes are mounted with positive measured dimensions.
      const imgRects = allNodes.filter(
        n => n.spec.kind === "rect" && typeof n.spec.props.accessibility === "object" && n.spec.props.accessibility?.role === "img",
      )
      expect(imgRects.length).toBeGreaterThanOrEqual(2) // display math + mermaid flowchart
      for (const r of imgRects) {
        expect(r.bounds.width).toBeGreaterThan(10)
        expect(r.bounds.height).toBeGreaterThan(10)
      }

      // GitHub alert renders its "Tip" header label.
      const texts = allNodes.filter(n => n.spec.kind === "text").map(n => n.spec.kind === "text" ? n.spec.props.text : "")
      expect(texts).toContain("Tip")
    } finally {
      tree.dispose()
    }
  })

  test("custom renderCode overrides built-in Mermaid and content without a plugin shows its source", () => {
    const md = `${fence}mermaid\nflowchart TD\nA --> B\n${fence}\n\n$$ x^2 $$`
    const tree = new FineTree(noop, noop)
    try {
      tree.mount(() => (
        <Markdown
          text={md}
          plugins={[mermaidPlugin]}
          renderCode={block => block.lang === "mermaid" ? <Rect id="custom-mermaid" height={40} /> : undefined}
        />
      ))
      const nodes = descendants(tree.root)
      expect(nodes.some(n => n.spec.props.id === "custom-mermaid")).toBe(true)
      // Without the math plugin, no img role math view is mounted.
      expect(
        nodes.some(n => n.spec.kind === "rect" && typeof n.spec.props.accessibility === "object" && n.spec.props.accessibility?.role === "img"),
      ).toBe(false)
    } finally {
      tree.dispose()
    }
  })

  test("standalone MermaidDiagram, MathBlock, MathView and LazyMarkdown mount cleanly", () => {
    const tree = new FineTree(noop, noop)
    try {
      tree.mount(() => (
        <LazyMarkdown
          height={400}
          plugins={[mathPlugin, mermaidPlugin]}
          text={`# Doc\n\n$$\n\\sqrt{x}\n$$\n\n${fence}mermaid\nflowchart LR\nX --> Y\n${fence}`}
        />
      ))
      const layout = createLayout(0, tree.dirtyPaint, makeMockTextEngine())
      const { height } = layout.measureRoot(tree.root, 640)
      layout.placeRoot(tree.root, height)
      expect(descendants(tree.root).some(n => n.spec.kind === "scroll")).toBe(true)
    } finally {
      tree.dispose()
    }

    const standalone = new FineTree(noop, noop)
    try {
      standalone.mount(() => (
        <>
          <MermaidDiagram code="flowchart TD\nA --> B" />
          <MathBlock tex="\\frac{1}{2}" />
          <MathView tex="x^2 + y^2" />
        </>
      ))
      const layout = createLayout(0, standalone.dirtyPaint, makeMockTextEngine())
      const { height } = layout.measureRoot(standalone.root, 640)
      layout.placeRoot(standalone.root, height)
      expect(height).toBeGreaterThan(100)
      expect(descendants(standalone.root).length).toBeGreaterThan(10)
    } finally {
      standalone.dispose()
    }
  })

  test("Phase 1: frontmatter, code meta, footnotes, autolinks, heading slugs, details, inline HTML, wide tables, and inline images", () => {
    expect(parseCodeBlockMeta('title="src/app.ts" {2,4-6} showLineNumbers')).toEqual({
      filename: "src/app.ts",
      highlightLines: new Set([2, 4, 5, 6]),
      lineNumbers: true,
    })

    const slugger = createHeadingSlugger()
    expect([slugger("Setup Guide"), slugger("Setup Guide"), slugger("中文 标题!")]).toEqual([
      "setup-guide",
      "setup-guide-1",
      "中文-标题",
    ])
    expect(slugifyHeading("API & Hooks")).toBe("api-hooks")

    expect(parseFrontmatter("title: \"Hello\"\ntags: [gpu, ui]\nlist:\n  - a\n  - b")).toEqual([
      { key: "title", value: "Hello" },
      { key: "tags", value: ["gpu", "ui"] },
      { key: "list", value: ["a", "b"] },
    ])

    const auto = splitAutolinksInText("See (https://example.com/a_(b)) and www.sunglint.dev!")
    expect(auto?.filter(n => n.type === "link").map(n => n.type === "link" ? n.url : "")).toEqual([
      "https://example.com/a_(b)",
      "https://www.sunglint.dev",
    ])

    const md = [
      "---",
      "title: Phase 1 Doc",
      "tags: [gfm, markdown]",
      "---",
      "",
      "# Getting Started",
      "",
      "Visit https://example.com/guide. Press <kbd>Cmd</kbd>, H<sub>2</sub>O, 2<sup>10</sup>, <mark>focus</mark>[^note].",
      "",
      "Inline badge ![badge](./badge.png) inside prose.",
      "",
      `${fence}ts title="demo.ts" {2} showLineNumbers`,
      "const a = 1",
      "const b = 2",
      fence,
      "",
      "<details>",
      "<summary>Hidden Section</summary>",
      "",
      "Revealed **markdown** body.",
      "",
      "</details>",
      "",
      "| C1 | C2 | C3 | C4 | C5 |",
      "| --- | --- | --- | --- | --- |",
      "| 1 | 2 | 3 | 4 | 5 |",
      "",
      "[^note]: Footnote body with www.example.org.",
    ].join("\n")

    const doc = parseMarkdown(md)
    expect(extractMarkdownHeadings(doc)).toMatchObject([{ slug: "getting-started", text: "Getting Started" }])

    const grouped = groupDisplayBlocks(doc.children, s => parseMarkdown(s).children)
    expect(grouped.some(g => g.kind === "details" && g.summary === "Hidden Section")).toBe(true)

    const tree = new FineTree(noop, noop)
    const inlineImages: string[] = []
    try {
      tree.mount(() => (
        <Markdown
          document={doc}
          renderImage={img => {
            inlineImages.push(img.src)
            return <Rect id="inline-badge" width={24} height={16} />
          }}
        />
      ))
      const layout = createLayout(0, tree.dirtyPaint, makeMockTextEngine())
      const { height } = layout.measureRoot(tree.root, 640)
      layout.placeRoot(tree.root, height)
      expect(height).toBeGreaterThan(200)

      const nodes = descendants(tree.root)
      const texts = nodes.filter(n => n.spec.kind === "text").map(n => n.spec.kind === "text" ? n.spec.props.text : "")
      const allRuns = nodes
        .filter(n => n.spec.kind === "paragraph")
        .flatMap(n => n.spec.kind === "paragraph" ? n.spec.props.runs : [])
      const joined = allRuns.map(r => r.text).join("")
      // Frontmatter metadata card, code filename + copy button, details summary, and footnotes footer mounted.
      expect(texts).toContain("Metadata")
      expect(joined).toContain("demo.ts")
      expect(texts).toContain("Copy")
      expect(texts).toContain("Hidden Section")
      expect(texts).toContain("Footnotes")
      // Inline image rendered via renderImage inside prose.
      expect(inlineImages).toEqual(["./badge.png"])
      expect(nodes.some(n => n.spec.props.id === "inline-badge")).toBe(true)
      // Wide 5-column table wrapped in horizontal ScrollView.
      const hScrolls = nodes.filter(n => n.spec.kind === "scroll" && n.spec.props.axis === "horizontal")
      expect(hScrolls.length).toBeGreaterThanOrEqual(2) // code block + wide table
      // Inline HTML rendered cleanly (`H₂O`, `2¹⁰`, `[Cmd]`, footnote superscript link `#fn:note`).
      expect(joined).toContain("H₂O")
      expect(joined).toContain("2¹⁰")
      expect(allRuns.some(r => r.href === "https://example.com/guide")).toBe(true)
      expect(allRuns.some(r => r.href === "#fn:note")).toBe(true)
      expect(allRuns.some(r => r.href === "#fnref:note")).toBe(true)
    } finally {
      tree.dispose()
    }
  })

  test("Phase 2: Mermaid sequenceDiagram, stateDiagram-v2, unified dispatch, and zoom/pan", () => {
    const seqCode = [
      "sequenceDiagram",
      "  title Request Pipeline",
      "  autonumber",
      "  actor U as User",
      "  participant A as API",
      "  participant DB as Postgres",
      "  U->>+A: GET /items",
      "  A->>A: Validate token",
      "  Note right of A: Cached JWT",
      "  alt Cache miss",
      "    A->>+DB: SELECT *",
      "    DB-->>-A: rows",
      "  else Cache hit",
      "    Note over A,DB: Return snapshot",
      "  end",
      "  A-->>-U: 200 OK",
    ].join("\n")

    const seqParsed = parseMermaid(seqCode)
    expect(seqParsed.ok).toBe(true)
    if (seqParsed.ok && seqParsed.diagram.kind === "sequence") {
      expect(seqParsed.diagram.title).toBe("Request Pipeline")
      expect(seqParsed.diagram.autonumber).toBe(true)
      expect(seqParsed.diagram.participants.map(p => [p.id, p.kind])).toEqual([
        ["U", "actor"],
        ["A", "participant"],
        ["DB", "participant"],
      ])
      const layout = layoutMermaidSequence(seqParsed.diagram, (_f, t) => t.length * 7.5)
      expect(Number.isFinite(layout.width) && layout.width > 300).toBe(true)
      expect(Number.isFinite(layout.height) && layout.height > 200).toBe(true)
      expect(layout.activations.length).toBeGreaterThanOrEqual(2)
      expect(layout.blocks).toHaveLength(1)
      expect(layout.blocks[0].dividers).toHaveLength(1)
      expect(layout.notes).toHaveLength(2)
      // Participants must be strictly ordered and non-overlapping.
      for (let i = 1; i < layout.participants.length; i++) {
        const prev = layout.participants[i - 1]
        const cur = layout.participants[i]
        expect(cur.cx - cur.width * 0.5).toBeGreaterThan(prev.cx + prev.width * 0.5)
      }
      // Exercise GPU draw pass without throwing and verify all vector/text coords are finite.
      const rec = makeRecordingCanvas()
      drawMermaidSequence(rec.canvas, layout, 13, "sans-serif")
      expect(rec.nonFiniteDetected).toBe(false)
      expect(rec.vectorOps).toBeGreaterThan(20)
      expect(rec.texts).toContain("Request Pipeline")
    }

    const stateCode = [
      "stateDiagram-v2",
      "  direction LR",
      "  [*] --> Idle",
      "  Idle : Waiting for input",
      "  Idle --> Active : start",
      "  state Active {",
      "    [*] --> Running",
      "    Running --> Paused : pause",
      "    Paused --> Running : resume",
      "    Running --> [*] : done",
      "  }",
      "  state Check <<choice>>",
      "  state ForkBar <<fork>>",
      "  Active --> Check",
      "  Check --> ForkBar : ok",
      "  ForkBar --> [*]",
      "  note right of Idle : Ready state",
    ].join("\n")

    const stateParsed = parseMermaid(stateCode)
    expect(stateParsed.ok).toBe(true)
    if (stateParsed.ok && stateParsed.diagram.kind === "state") {
      expect(stateParsed.diagram.direction).toBe("LR")
      expect(stateParsed.diagram.composites).toHaveLength(1)
      const projected = stateDiagramToFlowchart(stateParsed.diagram)
      const layout = layoutMermaidFlowchart(projected, (_f, t) => t.length * 7.5)
      expect(Number.isFinite(layout.width) && layout.width > 120).toBe(true)
      expect(Number.isFinite(layout.height) && layout.height > 80).toBe(true)
      expect(layout.nodes.some(n => n.shape === "state-start")).toBe(true)
      expect(layout.nodes.some(n => n.shape === "state-end")).toBe(true)
      expect(layout.nodes.some(n => n.shape === "state-fork")).toBe(true)
      const rec = makeRecordingCanvas()
      drawMermaidFlowchart(rec.canvas, layout, 13, "sans-serif")
      expect(rec.nonFiniteDetected).toBe(false)
      expect(rec.vectorOps).toBeGreaterThan(20)
    }

    // Unsupported diagram types still fail cleanly via unified parseMermaid.
    const unsupported = parseMermaid("erDiagram\n  CUSTOMER ||--o{ ORDER : places")
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) {
      expect(unsupported.reason).toBe("unsupported")
      expect(unsupported.diagramType).toBe("erDiagram")
    }

    // Property test: 100 randomized sequence & state diagrams + streaming prefixes never throw and stay finite.
    const rng = makeRng(0x5e0a2026)
    const arrows = ["->>", "-->>", "->", "-->", "-x", "--x", "-)", "--)"]
    for (let trial = 0; trial < 100; trial++) {
      const pCount = 2 + Math.floor(rng() * 4)
      const seqLines = ["sequenceDiagram"]
      if (rng() < 0.5) seqLines.push("  autonumber")
      for (let p = 0; p < pCount; p++) {
        seqLines.push(`  ${p === 0 ? "actor" : "participant"} P${p} as Node ${p}`)
      }
      const openBlocks = rng() < 0.5
      if (openBlocks) seqLines.push("  alt branch A")
      const msgCount = 2 + Math.floor(rng() * 6)
      for (let m = 0; m < msgCount; m++) {
        const a = Math.floor(rng() * pCount)
        const b = Math.floor(rng() * pCount)
        const arrow = arrows[Math.floor(rng() * arrows.length)]
        const mod = rng() < 0.25 ? "+" : rng() < 0.25 ? "-" : ""
        seqLines.push(`  P${a}${arrow}${mod}P${b}: msg ${m}`)
        if (openBlocks && m === 1) seqLines.push("  else branch B")
      }
      if (openBlocks && rng() < 0.8) seqLines.push("  end")
      const rawSeq = seqLines.join("\n")
      const res = parseMermaidSequence(rawSeq)
      expect(res.ok).toBe(true)
      if (res.ok) {
        const l = layoutMermaidSequence(res.diagram, (_f, t) => t.length * 7)
        expect(Number.isFinite(l.width) && l.width > 0).toBe(true)
        expect(Number.isFinite(l.height) && l.height > 0).toBe(true)
      }
      // Streaming prefix safety
      const cut = Math.floor(rawSeq.length * rng())
      parseMermaid(rawSeq.slice(0, cut))

      const stCount = 2 + Math.floor(rng() * 5)
      const stLines = ["stateDiagram-v2", `  [*] --> S0`]
      for (let s = 0; s < stCount; s++) {
        const next = (s + 1) % stCount
        stLines.push(`  S${s} --> S${next} : ev${s}`)
      }
      stLines.push(`  S${stCount - 1} --> [*]`)
      const rawState = stLines.join("\n")
      const stRes = parseMermaidStateDiagram(rawState)
      expect(stRes.ok).toBe(true)
      if (stRes.ok) {
        const fl = layoutMermaidFlowchart(stateDiagramToFlowchart(stRes.diagram), (_f, t) => t.length * 7)
        expect(Number.isFinite(fl.width) && fl.width > 0).toBe(true)
        expect(Number.isFinite(fl.height) && fl.height > 0).toBe(true)
      }
      parseMermaid(rawState.slice(0, Math.floor(rawState.length * rng())))
    }

    // View integration: MermaidDiagram mounts sequence + state diagrams with interactive zoom controls.
    const app = render(() => (
      <>
        <MermaidDiagram code={seqCode} />
        <MermaidDiagram code={stateCode} />
      </>
    ), { size: { width: 800, height: 2200 } })
    try {
      const snap = app.snapshot()
      expect(snap.some(n => n.label === "mermaid · sequence")).toBe(true)
      expect(snap.some(n => n.label === "mermaid · state (LR)")).toBe(true)
      const seqImgBefore = app.getByRole("img", { name: "Mermaid sequence diagram (3 participants)" })
      const widthBefore = seqImgBefore.bounds.width
      expect(widthBefore).toBeGreaterThan(200)

      const zoomInBtns = app.queryAllByRole("button", { name: "Zoom in Mermaid diagram" })
      expect(zoomInBtns.length).toBe(2)
      expect(app.click(zoomInBtns[0])).toBe(true)

      const seqImgAfter = app.getByRole("img", { name: "Mermaid sequence diagram (3 participants)" })
      expect(seqImgAfter.bounds.width).toBeGreaterThan(widthBefore)
      const resetBtn = app.getByRole("button", { name: "Reset Mermaid diagram zoom (125%)" })
      expect(app.click(resetBtn)).toBe(true)
      expect(app.getByRole("img", { name: "Mermaid sequence diagram (3 participants)" }).bounds.width).toBe(widthBefore)
    } finally {
      app.unmount()
    }
  })

  test("Phase 3: advanced LaTeX typography (overset/underset, xrightarrow, substack, cancel, augmented array, tag)", () => {
    const expressions = [
      "A \\overset{\\text{def}}{=} B \\underset{n \\to \\infty}{\\longrightarrow} C \\stackrel{?}{=} D",
      "X \\xrightarrow[g]{f} Y \\xleftarrow{h} Z \\xRightarrow[\\text{iff}]{} W \\xleftrightarrow[b]{a} V \\xhookrightarrow{\\iota} U",
      "\\sum_{\\substack{1 \\le i \\le n \\\\ i \\neq j}} x_{ij}",
      "\\frac{\\cancel{(x-1)}(x+1)}{\\bcancel{(x-1)}} + \\xcancel{0}",
      "\\underbrace{a + b + \\cdots + z}_{26\\text{ letters}} = \\overbrace{1 + 1}^{2}",
      "\\left[\\begin{array}{cc|c} 1 & 2 & 3 \\\\ \\hline 4 & 5 & 6 \\\\ \\hdashline 7 & 8 & 9 \\end{array}\\right]",
      "E = mc^2 \\tag{1}",
      "a^2 + b^2 = c^2 \\tag*{A.1}",
    ]

    for (const tex of expressions) {
      const ast = parseLatex(tex)
      const box = layoutMath(ast, (_f, t) => t.length * 8, { display: true, fontSize: 16 })
      expect(Number.isFinite(box.width) && box.width > 0).toBe(true)
      expect(Number.isFinite(box.ascent) && box.ascent > 0).toBe(true)
      expect(Number.isFinite(box.descent) && box.descent >= 0).toBe(true)
      const rec = makeRecordingCanvas()
      box.paint(rec.canvas, 10, 40, "text")
      expect(rec.nonFiniteDetected).toBe(false)
      // All 2D constructs route to box projection rather than flat runs.
      expect(projectInlineMath(ast).kind).toBe("box")
    }

    // Verify augmented array parsed colSeps & rowSeps faithfully.
    const augAst = parseLatex("\\begin{array}{|cc|c|} \\hline a & b & c \\\\ \\hdashline d & e & f \\\\ \\hline \\end{array}")
    expect(augAst.type).toBe("matrix")
    if (augAst.type === "matrix") {
      expect(augAst.colSeps).toEqual(["solid", "none", "solid", "solid"])
      expect(augAst.rowSeps).toEqual(["solid", "dashed", "solid"])
    }

    // Verify extractEquationTag separates display body and right-aligned tag cleanly.
    const tagged = extractEquationTag(parseLatex("E = mc^2 \\tag{42}"))
    expect(tagged.tag?.starred).toBe(false)
    expect(tagged.body.type).not.toBe("tag")

    const starredTag = extractEquationTag(parseLatex("f(x) = 0 \\tag*{*}"))
    expect(starredTag.tag?.starred).toBe(true)

    // Property test: streaming prefixes of complex Phase 3 TeX never throw and yield finite boxes.
    const combined = expressions.join(" + ")
    for (let cut = 0; cut <= combined.length; cut += 7) {
      const partial = parseLatex(combined.slice(0, cut))
      const box = layoutMath(partial, (_f, t) => t.length * 7.5, { display: true })
      expect(Number.isFinite(box.width) && box.width >= 0).toBe(true)
      expect(Number.isFinite(box.height) && box.height >= 0).toBe(true)
    }

    // View integration: <MathBlock> mounts tagged display equation cleanly with separate body + right tag MathViews.
    const app = render(() => (
      <MathBlock tex={"\\sum_{\\substack{1 \\le i \\le n \\\\ i \\neq j}} \\frac{1}{i^2} \\xrightarrow{n \\to \\infty} \\frac{\\pi^2}{6} \\tag{1}"} />
    ))
    try {
      const imgs = app.queryAllByRole("img")
      // 2 MathView imgs: the centered equation body + the right-aligned `(1)` tag.
      expect(imgs.length).toBe(2)
      expect(imgs[0].bounds.width).toBeGreaterThan(80)
      expect(imgs[1].bounds.x).toBeGreaterThan(imgs[0].bounds.x)
    } finally {
      app.unmount()
    }
  })

  test("Standalone diagram/ & chart/ components and Mermaid xychart-beta & pie delegation", () => {
    const xyCode = [
      "xychart-beta",
      "  title \"Quarterly Throughput\"",
      "  x-axis [Q1, Q2, Q3, Q4]",
      "  y-axis \"Ops/s\" 0 --> 120",
      "  bar \"Actual\" [42, 68, 95, 112]",
      "  line \"Target\" [50, 70, 90, 110]",
    ].join("\n")

    const pieCode = [
      "pie showData",
      "  title Workload Share",
      "  \"Render\" : 50",
      "  \"Layout\" : 30",
      "  \"Parse\" : 20",
    ].join("\n")

    const xyRes = parseMermaid(xyCode)
    expect(xyRes.ok).toBe(true)
    if (xyRes.ok && xyRes.diagram.kind === "xychart") {
      expect(xyRes.diagram.title).toBe("Quarterly Throughput")
      expect(xyRes.diagram.xCategories).toEqual(["Q1", "Q2", "Q3", "Q4"])
      expect(xyRes.diagram.yRange).toEqual([0, 120])
      expect(xyRes.diagram.series).toHaveLength(2)
    }
    expect(parseMermaidXYChart("xychart-beta\n  title \"Empty\"").ok).toBe(false)

    const pieRes = parseMermaid(pieCode)
    expect(pieRes.ok).toBe(true)
    if (pieRes.ok && pieRes.diagram.kind === "pie") {
      expect(pieRes.diagram.title).toBe("Workload Share")
      expect(pieRes.diagram.showData).toBe(true)
      expect(pieRes.diagram.slices).toHaveLength(3)
    }
    expect(parseMermaidPie("pie\n  \"Zero\" : 0").ok).toBe(false)

    // Streaming prefixes for xychart & pie never throw.
    for (let cut = 0; cut <= xyCode.length; cut += 5) parseMermaid(xyCode.slice(0, cut))
    for (let cut = 0; cut <= pieCode.length; cut += 4) parseMermaid(pieCode.slice(0, cut))

    // Mount standalone <Flowchart>, <SequenceDiagram>, <StateDiagram>, <PieChart> + Mermaid xychart & pie.
    const app = render(() => (
      <>
        <Flowchart
          direction="LR"
          title="Pipeline"
          nodes={[{ id: "A", label: "Parse" }, { id: "B", label: "Draw", shape: "stadium" }]}
          edges={[{ from: "A", to: "B", label: "AST" }]}
        />
        <SequenceDiagram
          title="Handshake"
          participants={[
            { id: "C", label: "Client", kind: "actor" },
            { id: "S", label: "Server", kind: "participant" },
          ]}
          statements={[
            { kind: "message", from: "C", to: "S", lineStyle: "solid", arrowKind: "filled", bidirectional: false, text: "SYN" },
          ]}
        />
        <StateDiagram
          direction="LR"
          states={[
            { id: "__start", label: "", descriptions: [], kind: "start", classes: [] },
            { id: "Ready", label: "Ready", descriptions: [], kind: "state", classes: [] },
          ]}
          transitions={[{ id: "t0", from: "__start", to: "Ready" }]}
        />
        <PieChart
          title="Budget"
          slices={[{ label: "A", value: 60 }, { label: "B", value: 40 }]}
          showValues
        />
        <MermaidDiagram code={xyCode} />
        <MermaidDiagram code={pieCode} />
      </>
    ), { size: { width: 800, height: 2200 } })
    try {
      const snap = app.snapshot()
      expect(snap.some(n => n.label === "Pipeline (LR)")).toBe(true)
      expect(snap.some(n => n.label === "Handshake")).toBe(true)
      expect(snap.some(n => n.label === "state (LR)")).toBe(true)
      expect(snap.some(n => n.label === "mermaid · xychart")).toBe(true)
      expect(snap.some(n => n.label === "mermaid · pie")).toBe(true)
      expect(snap.some(n => n.label === "Pie chart: Budget (2 slices)")).toBe(true)
      expect(snap.some(n => n.label === "Pie chart: Workload Share (3 slices)")).toBe(true)
      expect(snap.some(n => n.label === "Quarterly Throughput")).toBe(true)
    } finally {
      app.unmount()
    }

    // Mermaid gantt -> GanttChart / ChartIntervalSeries delegation.
    const ganttCode = [
      "gantt",
      "  title Sprint Plan",
      "  dateFormat YYYY-MM-DD",
      "  section Build",
      "  Design :done, d1, 2026-03-01, 3d",
      "  Implement :active, d2, after d1, 5d",
      "  Ship :crit, d3, after d2, 2d",
    ].join("\n")
    const ganttRes = parseMermaid(ganttCode)
    expect(ganttRes.ok).toBe(true)
    if (ganttRes.ok && ganttRes.diagram.kind === "gantt") {
      expect(ganttRes.diagram.title).toBe("Sprint Plan")
      expect(ganttRes.diagram.tasks).toHaveLength(3)
      expect(ganttRes.diagram.tasks[1]!.startMs).toBe(ganttRes.diagram.tasks[0]!.endMs)
      expect(ganttRes.diagram.tasks[2]!.startMs).toBe(ganttRes.diagram.tasks[1]!.endMs)
    }
    for (let cut = 0; cut <= ganttCode.length; cut += 6) parseMermaid(ganttCode.slice(0, cut))
    const ganttApp = render(() => <MermaidDiagram code={ganttCode} />, { size: { width: 640, height: 320 } })
    try {
      const gSnap = ganttApp.snapshot()
      expect(gSnap.some(n => n.label === "mermaid · gantt")).toBe(true)
      expect(gSnap.some(n => n.label === "Sprint Plan")).toBe(true)
      expect(gSnap.some(n => n.label === "Interval chart (3 intervals)")).toBe(true)
    } finally {
      ganttApp.unmount()
    }

    // Mermaid quadrantChart -> ChartRoot + ReferenceArea + ChartScatterSeries delegation.
    const quadrantCode = [
      "quadrantChart",
      "  title Priority Matrix",
      "  x-axis Low Effort --> High Effort",
      "  y-axis Low Impact --> High Impact",
      "  quadrant-1 Big Bet",
      "  quadrant-2 Quick Win",
      "  quadrant-3 Skip",
      "  quadrant-4 Fill In",
      "  Chart Export: [0.3, 0.8]",
      "  GPU Engine: [0.85, 0.92]",
    ].join("\n")
    const qRes = parseMermaid(quadrantCode)
    expect(qRes.ok).toBe(true)
    if (qRes.ok && qRes.diagram.kind === "quadrant") {
      expect(qRes.diagram.title).toBe("Priority Matrix")
      expect(qRes.diagram.quadrant1).toBe("Big Bet")
      expect(qRes.diagram.points).toHaveLength(2)
      expect(qRes.diagram.points[0]).toEqual({ label: "Chart Export", x: 0.3, y: 0.8 })
    }
    for (let cut = 0; cut <= quadrantCode.length; cut += 6) parseMermaid(quadrantCode.slice(0, cut))
    const qApp = render(() => <MermaidDiagram code={quadrantCode} />, { size: { width: 640, height: 380 } })
    try {
      const qSnap = qApp.snapshot()
      expect(qSnap.some(n => n.label === "mermaid · quadrant")).toBe(true)
      expect(qSnap.some(n => n.label === "Priority Matrix")).toBe(true)
      expect(qSnap.some(n => n.label === "Chart Export")).toBe(true)
      expect(qSnap.some(n => n.label === "GPU Engine")).toBe(true)
    } finally {
      qApp.unmount()
    }
  })
})
