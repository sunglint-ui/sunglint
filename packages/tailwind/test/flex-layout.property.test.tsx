import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { unpackClassValue } from "@sunglint/ui/internal/class-token"
import { render } from "../../testing/src"
import { createCompiler } from "../src/compiler.ts"
import { cn } from "../src/runtime.ts"

const defaultCss = readFileSync(new URL("../node_modules/tailwindcss/theme.css", import.meta.url), "utf8")
const compiler = await createCompiler(defaultCss, "", 16)

function tok(classes: string) {
  const compiled = compiler.componentStyle(classes)
  return {
    __sunglintTw: true as const,
    ...(compiled.box ? { box: compiled.box } : {}),
    ...(compiled.text ? { text: compiled.text } : {}),
  }
}

test("Property: flex-1 vs flex-auto vs basis-* lowering and cn() reset associativity", () => {
  // TW-Flex-1: flex-1 compiles to zero basis, distinct from flex-auto ("auto").
  expect(compiler.style("stack", "flex-1")).toEqual({ grow: 1, shrink: 1, basis: 0 })
  expect(compiler.style("stack", "flex-auto")).toEqual({ grow: 1, shrink: 1, basis: "auto" })
  expect(compiler.style("stack", "flex-initial")).toEqual({ grow: 0, shrink: 1, basis: "auto" })
  expect(compiler.style("stack", "flex-none")).toEqual({ grow: 0, shrink: 0, basis: "auto" })
  expect(compiler.style("stack", "flex-[1_0_120px]")).toEqual({ grow: 1, shrink: 0, basis: 120 })
  expect(compiler.style("stack", "flex-[2_1_25%]")).toEqual({ grow: 2, shrink: 1, basis: "25%" })

  // TW-Reset: later flex-auto / flex-initial / flex-none / basis-auto MUST overwrite earlier flex-1's basis: 0.
  expect(unpackClassValue(cn(tok("flex-1"), tok("flex-auto")))).toEqual({ grow: 1, shrink: 1, basis: "auto" })
  expect(unpackClassValue(cn(tok("flex-auto"), tok("flex-1")))).toEqual({ grow: 1, shrink: 1, basis: 0 })
  expect(unpackClassValue(cn(tok("flex-1"), tok("flex-none")))).toEqual({ grow: 0, shrink: 0, basis: "auto" })
  expect(unpackClassValue(cn(tok("flex-1"), tok("basis-auto")))).toEqual({ grow: 1, shrink: 1, basis: "auto" })
  expect(unpackClassValue(cn(tok("flex-1"), tok("basis-24")))).toEqual({ grow: 1, shrink: 1, basis: 96 })
  expect(unpackClassValue(cn(tok("basis-1/2"), tok("flex-1")))).toEqual({ grow: 1, shrink: 1, basis: 0 })

  // TW-Channel-Isolation: flex/basis utilities stay strictly on box channel, never leak to text channel.
  const dual = compiler.componentStyle("flex-1 basis-1/2 shrink-0 text-sm text-accent")
  expect(dual.box).toEqual({ grow: 1, shrink: 0, basis: "50%" })
  expect(dual.text).not.toHaveProperty("grow")
  expect(dual.text).not.toHaveProperty("shrink")
  expect(dual.text).not.toHaveProperty("basis")

  // Associativity across triples from flex/basis utility set.
  const pool = ["flex-1", "flex-2", "flex-auto", "flex-initial", "flex-none", "basis-0", "basis-auto", "basis-24", "basis-1/2", "grow-0", "shrink-0"]
  const tokens = pool.map(tok)
  for (let i = 0; i < tokens.length; i++) {
    for (let j = 0; j < tokens.length; j += 2) {
      for (let k = 0; k < tokens.length; k += 3) {
        const left = unpackClassValue(cn(cn(tokens[i], tokens[j]), tokens[k]))
        const right = unpackClassValue(cn(tokens[i], cn(tokens[j], tokens[k])))
        const flat = unpackClassValue(cn(tokens[i], tokens[j], tokens[k]))
        expect(left).toEqual(right)
        expect(left).toEqual(flat)
      }
    }
  }
})

test("End-to-end: Row with 4 flex-1 children keeps equal widths across dynamic content changes", () => {
  const [labels, setLabels] = createSignal<readonly [string, string, string, string]>([
    "A",
    "Medium length column title",
    "B",
    "Very very long dynamic content that would previously blow up flex-1 width",
  ])

  const app = render(() => (
    <Row class="w-full gap-3">
      <Col class="flex-1" accessibility={{ role: "group", label: "c0" }}><Text>{() => labels()[0]}</Text></Col>
      <Col class="flex-1" accessibility={{ role: "group", label: "c1" }}><Text>{() => labels()[1]}</Text></Col>
      <Col class="flex-1" accessibility={{ role: "group", label: "c2" }}><Text>{() => labels()[2]}</Text></Col>
      <Col class="flex-1" accessibility={{ role: "group", label: "c3" }}><Text>{() => labels()[3]}</Text></Col>
    </Row>
  ), { size: { width: 400, height: 200 } })

  try {
    const assertEqualRow = (viewportW: number) => {
      const expectedW = (viewportW - 3 * 12) / 4
      for (let i = 0; i < 4; i++) {
        const b = app.getByRole("group", { name: `c${i}` }).bounds
        expect(b.width).toBeCloseTo(expectedW, 3)
        expect(b.x).toBeCloseTo(i * (expectedW + 12), 3)
      }
    }

    assertEqualRow(400)

    // Mutate content wildly across all 4 cells — widths MUST NOT shift.
    setLabels(["Super wide string AAAAAAAAAAAAAAAAAAAAAAA", "x", "Another long label here", "y"])
    app.flush()
    assertEqualRow(400)

    // Resize viewport — all 4 children scale equally.
    app.resize({ width: 636, height: 200 })
    assertEqualRow(636)
  } finally {
    app.unmount()
  }
})

test("End-to-end: Col with 4 flex-1 children keeps equal heights independent of content", () => {
  const app = render(() => (
    <Col class="h-full gap-2">
      <Row class="flex-1" accessibility={{ role: "group", label: "r0" }}><Text>Short</Text></Row>
      <Row class="flex-1" accessibility={{ role: "group", label: "r1" }}><Rect height={180} /></Row>
      <Row class="flex-1" accessibility={{ role: "group", label: "r2" }}><Rect height={12} /></Row>
      <Row class="flex-1" accessibility={{ role: "group", label: "r3" }}><Rect height={240} /></Row>
    </Col>
  ), { size: { width: 300, height: 424 } })

  try {
    const expectedH = (424 - 3 * 8) / 4 // 100
    for (let i = 0; i < 4; i++) {
      const b = app.getByRole("group", { name: `r${i}` }).bounds
      expect(b.height).toBeCloseTo(expectedH, 3)
      expect(b.y).toBeCloseTo(i * (expectedH + 8), 3)
    }
  } finally {
    app.unmount()
  }
})

test("End-to-end: flex-1 vs flex-auto contrast and joint min/max water-filling through Tailwind", () => {
  const app = render(() => (
    <Col class="w-full">
      <Row class="w-[100px]">
        <Rect class="flex-1 min-w-[90px] h-5" accessibility={{ role: "img", label: "min90" }} />
        <Rect class="flex-1 max-w-[40px] h-5" accessibility={{ role: "img", label: "max40" }} />
      </Row>
      <Row class="w-[400px]">
        <Col class="flex-auto" accessibility={{ role: "group", label: "auto0" }}><Rect width={20} height={10} /></Col>
        <Col class="flex-auto" accessibility={{ role: "group", label: "auto1" }}><Rect width={180} height={10} /></Col>
      </Row>
    </Col>
  ), { size: { width: 400, height: 100 } })

  try {
    // CE-2 through full Tailwind JSX -> Rust pipeline: [90, 10], NOT [90, 40].
    expect(app.getByRole("img", { name: "min90" }).bounds.width).toBeCloseTo(90, 3)
    expect(app.getByRole("img", { name: "max40" }).bounds.width).toBeCloseTo(10, 3)

    // flex-auto preserves content-based base sizing: bases [20, 180], remaining 200 -> [120, 280].
    expect(app.getByRole("group", { name: "auto0" }).bounds.width).toBeCloseTo(120, 3)
    expect(app.getByRole("group", { name: "auto1" }).bounds.width).toBeCloseTo(280, 3)
  } finally {
    app.unmount()
  }
})
