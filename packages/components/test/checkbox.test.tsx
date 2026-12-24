/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Text, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Checkbox, Label, checkboxIndicatorVariants, type CheckboxState } from "../src"

describe("Checkbox", () => {
  test("toggles via click, Space, Enter, and composed Label click; handles indeterminate -> true and disabled", () => {
    const [checked, setChecked] = createSignal<CheckboxState>(false)
    const [disabled, setDisabled] = createSignal(false)

    const app = render(() => (
      <Label text="Accept terms" disabled={disabled()} class="gap-2.5">
        <Checkbox checked={checked()} disabled={disabled()} onChange={setChecked} />
        <Text text="Accept terms" accessibility={false} class="text-sm font-medium text-text" />
      </Label>
    ))
    try {
      const box = app.getByRole("checkbox", { name: "Accept terms" })
      expect(box.checked).toBe(false)
      expect(box.bounds.width).toBe(16)
      expect(box.bounds.height).toBe(16)

      expect(app.click(box)).toBe(true)
      expect(checked()).toBe(true)
      expect(app.getByRole("checkbox", { name: "Accept terms" }).checked).toBe(true)

      expect(app.pressKey(" ")).toBe(true)
      expect(checked()).toBe(false)

      setChecked("indeterminate")
      app.flush()
      expect(app.getByRole("checkbox", { name: "Accept terms" }).checked).toBe("mixed")
      expect(app.pressKey("Enter")).toBe(true)
      expect(checked()).toBe(true)

      // Clicking composed Label text to the right of the indicator also toggles
      expect(app.click({ x: box.bounds.x + 40, y: box.bounds.y + 8 })).toBe(true)
      expect(checked()).toBe(false)

      setDisabled(true)
      app.flush()
      expect(app.getByRole("checkbox", { name: "Accept terms" }).disabled).toBe(true)
      app.click(app.getByRole("checkbox", { name: "Accept terms" }))
      app.pressKey(" ")
      expect(checked()).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("supports standalone ariaLabel and invalid state", () => {
    const [selected, setSelected] = createSignal(false)
    const app = render(() => (
      <Col gap={8}>
        <Checkbox ariaLabel="Select row" checked={selected()} onChange={setSelected} />
        <Checkbox ariaLabel="Required consent" checked={false} invalid />
      </Col>
    ))
    try {
      const box = app.getByRole("checkbox", { name: "Select row" })
      expect(box.checked).toBe(false)
      app.click(box)
      expect(selected()).toBe(true)
      expect(app.getByRole("checkbox", { name: "Required consent" })).toBeDefined()
    } finally {
      app.unmount()
    }
  })

  test("supports sm size and compiled class/classList overrides on single Rect host", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <Checkbox ariaLabel="Compact" size="sm" checked={false} />
        <Checkbox
          ariaLabel="Custom pill"
          checked={true}
          class="size-6 rounded-full bg-emerald-500 border border-emerald-500"
          classList={{ "border border-sky-500 bg-sky-500": active() }}
        />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const [compactNode, pillNode] = root.children
    expect(compactNode.spec.kind).toBe("rect")
    expect((compactNode.spec.props as Record<string, any>).width).toBe(14)
    expect((compactNode.spec.props as Record<string, any>).height).toBe(14)

    expect(pillNode.spec.kind).toBe("rect")
    const pillProps = () => pillNode.spec.props as Record<string, any>
    expect(pillProps().width).toBe(24)
    expect(pillProps().style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(pillProps().style.fill).toBe("emerald-500")
    expect(pillProps().style.border).toEqual({ width: 1, color: "emerald-500" })

    setActive(true)
    expect(pillProps().style.fill).toBe("sky-500")
    expect(pillProps().style.border).toEqual({ width: 1, color: "sky-500" })

    expect(checkboxIndicatorVariants({ checked: true, size: "sm" })).toBeDefined()
  })
})
