/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Separator } from "../src"

describe("Separator", () => {
  test("renders 1px horizontal and vertical dividers and hides decorative rules from accessibility", () => {
    const app = render(() => (
      <Col width={240} gap={8}>
        <Separator />
        <Separator decorative={false} ariaLabel="Section divider" />
        <Row align="center" gap={8}>
          <Text text="Docs" />
          <Separator orientation="vertical" decorative={false} ariaLabel="Nav divider" />
          <Text text="API" />
        </Row>
      </Col>
    ))
    try {
      const horiz = app.getByRole("text", { name: "Section divider" })
      expect(horiz.bounds.height).toBe(1)
      expect(horiz.bounds.width).toBe(240)

      const vert = app.getByRole("text", { name: "Nav divider" })
      expect(vert.bounds.width).toBe(1)
      expect(vert.bounds.height).toBeGreaterThanOrEqual(16)
    } finally {
      app.unmount()
    }
  })

  test("renders a centered label in horizontal mode", () => {
    const app = render(() => (
      <Col width={280}>
        <Separator label="or continue with" decorative={false} />
      </Col>
    ))
    try {
      const labeled = app.getByRole("text", { name: "or continue with" })
      expect(labeled.bounds.width).toBeGreaterThan(0)
      expect(labeled.bounds.height).toBeGreaterThan(0)
    } finally {
      app.unmount()
    }
  })

  test("seam mode paints a 1px hairline centered in the parent gap without altering sibling spacing", () => {
    const app = render(() => (
      <Col width={280} gap={16}>
        <Col gap={16}>
          <Text text="Section One" />
          <Separator seam decorative={false} ariaLabel="Gap hairline" />
          <Text text="Section Two" />
        </Col>
        <Row align="center" gap={16}>
          <Text text="Left Nav" />
          <Separator orientation="vertical" seam decorative={false} ariaLabel="Nav hairline" />
          <Text text="Right Nav" />
        </Row>
      </Col>
    ))
    try {
      const one = app.getByLabel("Section One")
      const two = app.getByLabel("Section Two")
      const hLine = app.getByRole("text", { name: "Gap hairline" })
      // Spacing stays 16px (NOT 16 + 1 + 16 = 33px)
      expect(two.bounds.y - (one.bounds.y + one.bounds.height)).toBeCloseTo(16, 1)
      expect(hLine.bounds.height).toBeCloseTo(1, 1)
      expect(hLine.bounds.y + 0.5).toBeCloseTo(one.bounds.y + one.bounds.height + 8, 1)

      const left = app.getByLabel("Left Nav")
      const right = app.getByLabel("Right Nav")
      const vLine = app.getByRole("text", { name: "Nav hairline" })
      expect(right.bounds.x - (left.bounds.x + left.bounds.width)).toBeCloseTo(16, 1)
      expect(vLine.bounds.width).toBeCloseTo(1, 1)
      expect(vLine.bounds.x + 0.5).toBeCloseTo(left.bounds.x + left.bounds.width + 8, 1)
      expect(vLine.bounds.height).toBeGreaterThan(0)
    } finally {
      app.unmount()
    }
  })

  test("Separator supports compiled class and classList overrides", () => {
    const [accent, setAccent] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Col>
        <Separator
          class="h-0.5 bg-panel"
          classList={{ "bg-accent": accent() }}
        />
        <Separator
          class="h-1 rounded-full bg-surface border border-border"
        />
        <Separator
          label="Section"
          class="gap-4 text-accent"
        />
      </Col>
    ))

    const rootCol = tree.root.children[0]
    const [styledRule, customRule, labeledRow] = rootCol.children
    const styledProps = styledRule.spec.props as Record<string, any>
    expect(styledProps.height).toBe(2)
    expect(styledProps.style.fill).toBe("panel")

    setAccent(true)
    expect((styledRule.spec.props as Record<string, any>).style.fill).toBe("accent")

    const customProps = customRule.spec.props as Record<string, any>
    expect(customProps.height).toBe(4)
    expect(customProps.style.fill).toBe("surface")
    expect(customProps.style.border).toEqual({ width: 1, color: "border" })

    const labeledProps = labeledRow.spec.props as Record<string, any>
    expect(labeledProps.gap).toBe(16)
  })
})
