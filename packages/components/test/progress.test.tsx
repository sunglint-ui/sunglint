/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Progress } from "../src"

describe("Progress", () => {
  test("clamps determinate values, updates reactively, and sizes tracks by size prop", () => {
    const [val, setVal] = createSignal(40)

    const app = render(() => (
      <Col gap={12} width={240}>
        <Progress ariaLabel="Upload" value={val()} max={100} />
        <Progress ariaLabel="Small" size="sm" value={150} max={100} />
        <Progress ariaLabel="Large" size="lg" variant="success" value={-10} max={100} />
      </Col>
    ))
    try {
      const upload = app.getByRole("progressbar", { name: "Upload" })
      expect(upload.value).toBe(40)
      expect(upload.min).toBe(0)
      expect(upload.max).toBe(100)
      expect(upload.bounds.height).toBe(8)

      const small = app.getByRole("progressbar", { name: "Small" })
      expect(small.value).toBe(100)
      expect(small.bounds.height).toBe(4)

      const large = app.getByRole("progressbar", { name: "Large" })
      expect(large.value).toBe(0)
      expect(large.bounds.height).toBe(12)

      setVal(85)
      app.flush()
      expect(app.getByRole("progressbar", { name: "Upload" }).value).toBe(85)
    } finally {
      app.unmount()
    }
  })

  test("renders indeterminate loading state and cleans up animation on unmount", () => {
    const [value, setValue] = createSignal<number | undefined>(undefined)

    const app = render(() => (
      <Col width={220}>
        <Progress ariaLabel="Syncing workspace" value={value()} variant="warning" />
      </Col>
    ))
    try {
      const bar = app.getByRole("progressbar", { name: "Syncing workspace" })
      expect(bar.value).toBe("loading")
      expect(bar.bounds.height).toBe(8)

      setValue(60)
      app.flush()
      const settled = app.getByRole("progressbar", { name: "Syncing workspace" })
      expect(settled.value).toBe(60)
      expect(settled.max).toBe(100)
    } finally {
      app.unmount()
    }
  })

  test("Progress supports compiled class and classList overrides", () => {
    const [highlight, setHighlight] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Col>
        <Progress
          value={50}
          class="h-4 rounded-md bg-panel"
          classList={{ "border border-accent/50": highlight() }}
        />
        <Progress
          value={30}
          class="h-3 rounded-sm bg-surface border border-border"
        />
      </Col>
    ))

    const rootCol = tree.root.children[0]
    const [styledBar, customBar] = rootCol.children
    const styledProps = styledBar.spec.props as Record<string, any>
    expect(styledProps.height).toBe(16)
    expect(styledProps.style.fill).toBe("panel")
    expect(styledProps.style.radius).toBe(6)

    setHighlight(true)
    expect((styledBar.spec.props as Record<string, any>).style.border).toEqual({ width: 1, color: "accent/50" })

    const customProps = customBar.spec.props as Record<string, any>
    expect(customProps.height).toBe(12)
    expect(customProps.style.fill).toBe("surface")
    expect(customProps.style.border).toEqual({ width: 1, color: "border" })
  })
})
