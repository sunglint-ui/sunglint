/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Field, InputGroup, NumberInput, numberInputVariants } from "../src"

describe("NumberInput", () => {
  test("steps via keyboard arrows, Shift+Arrow, PageUp/PageDown, and buttons without floating-point drift", () => {
    const [val, setVal] = createSignal<number | undefined>(0.1)
    const submitted: (number | undefined)[] = []

    const app = render(() => (
      <Col width={240} padding={16}>
        <Field label="Opacity">
          <NumberInput
            value={val()}
            min={0}
            max={1}
            step={0.1}
            shiftStep={5}
            precision={2}
            onChange={setVal}
            onSubmit={v => submitted.push(v)}
          />
        </Field>
      </Col>
    ))
    try {
      const spin = app.getByRole("spinbutton", { name: "Opacity" })
      expect(spin.value).toBe(0.1)
      expect(spin.min).toBe(0)
      expect(spin.max).toBe(1)
      expect(spin.step).toBe(0.1)

      // Focus and step up twice -> exact 0.3 (no 0.30000000000000004 drift)
      expect(app.click(spin)).toBe(true)
      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(val()).toBe(0.3)

      // Shift+ArrowUp steps by 0.1 * 5 = 0.5 -> 0.8
      expect(app.pressKey("ArrowUp", { shiftKey: true })).toBe(true)
      expect(val()).toBe(0.8)

      // PageUp clamps at max = 1
      expect(app.pressKey("PageUp")).toBe(true)
      expect(val()).toBe(1)

      const incBtn = app.getByRole("button", { name: "Increment Opacity" })
      expect(incBtn.disabled).toBe(true)

      // Click decrement button -> 0.9
      const decBtn = app.getByRole("button", { name: "Decrement Opacity" })
      expect(decBtn.disabled).toBe(false)
      expect(app.click(decBtn)).toBe(true)
      expect(val()).toBe(0.9)

      // Enter triggers onSubmit with committed value
      expect(app.pressKey("Enter")).toBe(true)
      expect(submitted).toEqual([0.9])
    } finally {
      app.unmount()
    }
  })

  test("preserves intermediate typing drafts, clamps on Enter, supports wheel stepping only when focused, and supports split stepper", () => {
    const [qty, setQty] = createSignal<number | undefined>(10)
    const [emptyVal, setEmptyVal] = createSignal<number | undefined>(5)

    const app = render(() => (
      <Col width={260} padding={16} gap={12}>
        <NumberInput
          ariaLabel="Quantity"
          stepper="split"
          min={5}
          max={50}
          step={1}
          value={qty()}
          onChange={setQty}
        />
        <InputGroup>
          <NumberInput
            ariaLabel="Optional Limit"
            stepper="none"
            allowEmpty
            value={emptyVal()}
            onChange={setEmptyVal}
          />
        </InputGroup>
      </Col>
    ))
    try {
      const spin = app.getByRole("spinbutton", { name: "Quantity" })

      // Unfocused wheel does NOT step and does NOT hijack page scroll
      expect(app.scroll(spin, -40)).toBe(false)
      expect(qty()).toBe(10)

      // Click to focus, then wheel up increments and consumes wheel
      expect(app.click(spin)).toBe(true)
      expect(app.scroll(spin, -40)).toBe(true)
      expect(qty()).toBe(11)
      expect(app.scroll(spin, 40)).toBe(true)
      expect(qty()).toBe(10)

      // Typing out-of-range "2" does not prematurely clamp, then typing "5" yields 25
      expect(app.pressKey("a", { metaKey: true })).toBe(true)
      expect(app.typeText("2")).toBe(true)
      expect(qty()).toBe(2)
      expect(app.typeText("5")).toBe(true)
      expect(qty()).toBe(25)

      // Typing above max and pressing Enter clamps to max = 50
      expect(app.pressKey("a", { metaKey: true })).toBe(true)
      expect(app.typeText("999")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(qty()).toBe(50)

      // Split decrement button steps down to 49
      const decBtn = app.getByRole("button", { name: "Decrement Quantity" })
      expect(app.click(decBtn)).toBe(true)
      expect(qty()).toBe(49)

      // allowEmpty permits clearing to undefined
      const optSpin = app.getByRole("spinbutton", { name: "Optional Limit" })
      expect(app.click(optSpin)).toBe(true)
      expect(app.pressKey("a", { metaKey: true })).toBe(true)
      expect(app.pressKey("Backspace")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(emptyVal()).toBeUndefined()
    } finally {
      app.unmount()
    }
  })

  test("blocks edits and stepping when disabled or readOnly", () => {
    const [val, setVal] = createSignal<number | undefined>(42)

    const app = render(() => (
      <Col width={240} padding={16} gap={12}>
        <NumberInput ariaLabel="Locked" readOnly value={val()} onChange={setVal} />
        <NumberInput ariaLabel="Disabled" disabled value={val()} onChange={setVal} />
      </Col>
    ))
    try {
      const locked = app.getByRole("spinbutton", { name: "Locked" })
      expect(app.click(locked)).toBe(true)
      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(app.typeText("9")).toBe(true)
      expect(val()).toBe(42)

      const disabled = app.getByRole("spinbutton", { name: "Disabled" })
      expect(disabled.disabled).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("respects explicit width and maxWidth constraints inside stretched Col containers", () => {
    const [a, setA] = createSignal<number | undefined>(5)
    const [b, setB] = createSignal<number | undefined>(10)

    const app = render(() => (
      <Col width={520} padding={16} gap={12}>
        <NumberInput ariaLabel="Compact" stepper="split" width={140} value={a()} onChange={setA} />
        <NumberInput ariaLabel="Capped" maxWidth={200} value={b()} onChange={setB} />
      </Col>
    ))
    try {
      const compactDec = app.getByRole("button", { name: "Decrement Compact" })
      const compactInc = app.getByRole("button", { name: "Increment Compact" })
      const compactWidth = compactInc.bounds.x + compactInc.bounds.width - compactDec.bounds.x
      expect(compactWidth).toBe(140)

      const cappedSpin = app.getByRole("spinbutton", { name: "Capped" })
      const cappedInc = app.getByRole("button", { name: "Increment Capped" })
      const cappedRight = cappedInc.bounds.x + cappedInc.bounds.width
      expect(cappedRight - 16).toBeLessThanOrEqual(200)
      expect(cappedSpin.bounds.width).toBeLessThan(200)
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides", () => {
    const [highlighted, setHighlighted] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <NumberInput
          ariaLabel="Styled num"
          value={10}
          class="rounded-full bg-panel border border-border"
          classList={{ "border border-emerald-500": highlighted() }}
        />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const styled = root.children[0]
    const styledProps = () => styled.spec.props as Record<string, any>
    expect(styledProps().style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(styledProps().style.fill).toBe("panel")
    expect(styledProps().style.border).toEqual({ width: 1, color: "border" })
    setHighlighted(true)
    expect(styledProps().style.border).toEqual({ width: 1, color: "emerald-500" })
    expect(numberInputVariants({ size: "sm" })).toBeDefined()
  })
})
