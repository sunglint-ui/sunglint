/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Layers, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import {
  Primitive,
  createControlHandle,
  headingVariants,
  type TextBoxHandle,
} from "../src"

describe("Primitive.* polymorphic headless primitives", () => {
  test("mounts a single real HostNode matching `as` with zero default visual styling", () => {
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Col>
        <Primitive.Button as={Row} ariaLabel="Row btn" />
        <Primitive.Button as={Col} ariaLabel="Col btn" />
        <Primitive.Checkbox as={Rect} checked={false} ariaLabel="Rect cb" width={16} height={16} />
        <Primitive.Switch as={Layers} checked={false} ariaLabel="Layers sw" width={36} height={20} />
        <Primitive.RadioGroup value="a">
          <Primitive.Radio as={Row} value="a" ariaLabel="Radio A" />
        </Primitive.RadioGroup>
        <Primitive.RadioGroup as={Col} value="b">
          <Primitive.Radio as={Rect} value="b" ariaLabel="Radio B" width={16} height={16} />
        </Primitive.RadioGroup>
      </Col>
    ))

    const rootCol = tree.root.children[0] as HostNode
    expect(rootCol.spec.kind).toBe("col")
    expect(rootCol.children.length).toBe(6)

    const [rowBtn, colBtn, rectCb, layersSw, bareRadioA, groupedCol] = rootCol.children as HostNode[]
    expect(rowBtn.spec.kind).toBe("row")
    expect(colBtn.spec.kind).toBe("col")
    expect(rectCb.spec.kind).toBe("rect")
    expect((rectCb.spec.props as Record<string, any>).style?.fill).toBeUndefined()
    expect((rectCb.spec.props as Record<string, any>).style?.border).toBeUndefined()
    expect(layersSw.spec.kind).toBe("layers")
    // Zero-node RadioGroup (no `as`) mounts its Radio child directly with no wrapper node.
    expect(bareRadioA.spec.kind).toBe("row")
    // RadioGroup with `as={Col}` mounts a single Col container.
    expect(groupedCol.spec.kind).toBe("col")
    expect((groupedCol.children[0] as HostNode).spec.kind).toBe("rect")
  })

  test("preserves Setup-once invariance for render-prop children across state updates", () => {
    const [checked, setChecked] = createSignal(false)
    let renderPropCalls = 0

    const app = render(() => (
      <Col padding={12} width={240}>
        <Primitive.Checkbox
          as={Row}
          ariaLabel="Setup once check"
          checked={checked()}
          onChange={setChecked}
          class="px-2 py-1"
        >
          {(state) => {
            renderPropCalls++
            return <Text text={state.checked ? "CHECKED" : "UNCHECKED"} accessibility={false} />
          }}
        </Primitive.Checkbox>
      </Col>
    ))

    try {
      expect(renderPropCalls).toBe(1)
      const cb = app.getByRole("checkbox", { name: "Setup once check" })
      expect(cb.checked).toBe(false)

      expect(app.click(cb)).toBe(true)
      expect(checked()).toBe(true)
      expect(app.getByRole("checkbox", { name: "Setup once check" }).checked).toBe(true)
      expect(renderPropCalls).toBe(1)

      setChecked(false)
      app.flush()
      expect(app.getByRole("checkbox", { name: "Setup once check" }).checked).toBe(false)
      expect(renderPropCalls).toBe(1)
    } finally {
      app.unmount()
    }
  })

  test("Primitive.Button, Primitive.Toggle, Primitive.Link handle click, keyboard, disabled, and inline Text link", () => {
    let buttonPresses = 0
    let linkPresses = 0
    let textLinkPresses = 0
    const [pressed, setPressed] = createSignal(false)
    const [disabled, setDisabled] = createSignal(false)

    const app = render(() => (
      <Col padding={16} gap={8} width={280}>
        <Primitive.Button
          as={Row}
          ariaLabel="Action Button"
          disabled={disabled()}
          onPress={() => { buttonPresses++ }}
          class="px-3 py-1.5"
        >
          <Text text="Run" accessibility={false} />
        </Primitive.Button>

        <Primitive.Toggle
          as={Row}
          ariaLabel="Pin Item"
          pressed={pressed()}
          onChange={setPressed}
          class="px-3 py-1.5"
        >
          {(state) => <Text text={state.pressed ? "Pinned" : "Pin"} accessibility={false} />}
        </Primitive.Toggle>

        <Primitive.Link
          as={Row}
          ariaLabel="Block Docs Link"
          href="https://sunglint.ui/docs"
          onPress={() => { linkPresses++ }}
          class="py-1"
        >
          <Text text="Docs" accessibility={false} />
        </Primitive.Link>

        <Primitive.Link
          as={Text}
          text="Inline Guide"
          href="https://sunglint.ui/guide"
          onPress={() => { textLinkPresses++ }}
        />
      </Col>
    ))

    try {
      const btn = app.getByRole("button", { name: "Action Button" })
      expect(app.click(btn)).toBe(true)
      expect(buttonPresses).toBe(1)
      expect(app.pressKey("Enter")).toBe(true)
      expect(buttonPresses).toBe(2)
      expect(app.pressKey(" ")).toBe(true)
      expect(buttonPresses).toBe(3)

      // Reactive disabled updates a11y & blocks activation
      setDisabled(true)
      app.flush()
      const disabledBtn = app.getByRole("button", { name: "Action Button" })
      expect(disabledBtn.disabled).toBe(true)
      app.click(disabledBtn)
      expect(buttonPresses).toBe(3)

      // Toggle button
      const toggle = app.getByRole("button", { name: "Pin Item" })
      expect(toggle.checked).toBe(false)
      expect(app.click(toggle)).toBe(true)
      expect(pressed()).toBe(true)
      expect(app.getByRole("button", { name: "Pin Item" }).checked).toBe(true)

      // Block link: click works, Enter fires ONCE (not twice), Space is ignored
      const link = app.getByRole("link", { name: "Block Docs Link" })
      expect(app.click(link)).toBe(true)
      expect(linkPresses).toBe(1)
      expect(app.pressKey("Enter")).toBe(true)
      expect(linkPresses).toBe(2)
      app.pressKey(" ")
      expect(linkPresses).toBe(2)

      // Inline as={Text} link
      const textLink = app.getByRole("link", { name: "Inline Guide" })
      expect(app.click(textLink)).toBe(true)
      expect(textLinkPresses).toBe(1)
      expect(app.pressKey("Enter")).toBe(true)
      expect(textLinkPresses).toBe(2)
    } finally {
      app.unmount()
    }
  })

  test("Primitive.Checkbox (including empty self-drawn Rect & indeterminate) and Primitive.Switch (click + drag)", () => {
    const [checked, setChecked] = createSignal<boolean | "indeterminate">("indeterminate")
    const [switched, setSwitched] = createSignal(false)

    const app = render(() => (
      <Col padding={16} gap={12} width={260}>
        {/* Self-drawn Rect with NO children must still register in accessibility tree */}
        <Primitive.Checkbox
          as={Rect}
          ariaLabel="Select All"
          checked={checked()}
          onChange={setChecked}
          width={20}
          height={20}
        />

        <Primitive.Switch
          as={Rect}
          ariaLabel="Airplane Mode"
          checked={switched()}
          onChange={setSwitched}
          width={44}
          height={24}
        />
      </Col>
    ))

    try {
      const cb = app.getByRole("checkbox", { name: "Select All" })
      expect(cb.checked).toBe("mixed")
      expect(app.click(cb)).toBe(true)
      expect(checked()).toBe(true)
      expect(app.getByRole("checkbox", { name: "Select All" }).checked).toBe(true)
      expect(app.pressKey(" ")).toBe(true)
      expect(checked()).toBe(false)
      expect(app.getByRole("checkbox", { name: "Select All" }).checked).toBe(false)

      const sw = app.getByRole("switch", { name: "Airplane Mode" })
      expect(sw.checked).toBe(false)
      expect(app.click(sw)).toBe(true)
      expect(switched()).toBe(true)
      expect(app.getByRole("switch", { name: "Airplane Mode" }).checked).toBe(true)

      // Drag left across switch track to turn it off
      const b = sw.bounds
      app.drag(
        { x: b.x + b.width - 4, y: b.y + b.height / 2 },
        { x: b.x + 4, y: b.y + b.height / 2 },
      )
      expect(switched()).toBe(false)
      expect(app.getByRole("switch", { name: "Airplane Mode" }).checked).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("Primitive.RadioGroup + Primitive.Radio support roving arrow navigation, disabled skipping, and looping", () => {
    const [plan, setPlan] = createSignal<"a" | "b" | "c">("a")

    const app = render(() => (
      <Col padding={16} width={260}>
        <Primitive.RadioGroup as={Col} gap={6} value={plan()} onChange={setPlan}>
          <Primitive.Radio as={Row} value="a" ariaLabel="Plan A" class="p-1">
            {(s) => <Text text={s.checked ? "[x] A" : "[ ] A"} accessibility={false} />}
          </Primitive.Radio>
          <Primitive.Radio as={Row} value="b" ariaLabel="Plan B" disabled class="p-1">
            <Text text="B" accessibility={false} />
          </Primitive.Radio>
          <Primitive.Radio as={Row} value="c" ariaLabel="Plan C" class="p-1">
            {(s) => <Text text={s.checked ? "[x] C" : "[ ] C"} accessibility={false} />}
          </Primitive.Radio>
        </Primitive.RadioGroup>
      </Col>
    ))

    try {
      const radioA = app.getByRole("radio", { name: "Plan A" })
      const radioB = app.getByRole("radio", { name: "Plan B" })
      const radioC = app.getByRole("radio", { name: "Plan C" })
      expect(radioA.checked).toBe(true)
      expect(radioB.disabled).toBe(true)
      expect(radioC.checked).toBe(false)

      expect(app.click(radioA)).toBe(true)
      // ArrowDown skips disabled Plan B and selects Plan C
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(plan()).toBe("c")
      expect(app.getByRole("radio", { name: "Plan C" }).checked).toBe(true)

      // ArrowRight wraps around back to Plan A
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(plan()).toBe("a")
      expect(app.getByRole("radio", { name: "Plan A" }).checked).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("Primitive.Slider supports single-thumb keyboard/drag/a11y and dual-thumb Tab cycling", () => {
    const [volume, setVolume] = createSignal(20)
    const [range, setRange] = createSignal<[number, number]>([20, 80])

    const app = render(() => (
      <Col padding={16} gap={16} width={260}>
        <Primitive.Slider
          as={Rect}
          ariaLabel="Volume"
          value={volume()}
          onChange={(v) => setVolume(v as number)}
          min={0}
          max={100}
          step={10}
          width={220}
          height={24}
        />

        <Primitive.Slider
          as={Rect}
          ariaLabel="Price"
          thumbLabels={["Min Price", "Max Price"]}
          value={range()}
          onChange={(v) => setRange(v as [number, number])}
          min={0}
          max={100}
          step={5}
          minStepsBetweenThumbs={2}
          width={220}
          height={24}
        />
      </Col>
    ))

    try {
      const volSlider = app.getByRole("slider", { name: "Volume" })
      expect(volSlider.value).toBe(20)

      // Click midpoint & keyboard navigation on single slider
      app.click({ x: volSlider.bounds.x + volSlider.bounds.width / 2, y: volSlider.bounds.y + 12 })
      expect(volume()).toBe(50)
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(volume()).toBe(60)
      expect(app.pressKey("Home")).toBe(true)
      expect(volume()).toBe(0)
      expect(app.pressKey("End")).toBe(true)
      expect(volume()).toBe(100)
      expect(app.getByRole("slider", { name: "Volume" }).value).toBe(100)

      // Dual-thumb slider exposes 2 a11y nodes and cycles thumbs with Tab
      const minSlider = app.getByRole("slider", { name: "Min Price" })
      const maxSlider = app.getByRole("slider", { name: "Max Price" })
      expect(minSlider.value).toBe(20)
      expect(maxSlider.value).toBe(80)

      // Click near left thumb, move right, then Tab to right thumb and move left
      const rb = minSlider.bounds
      app.click({ x: rb.x + rb.width / 2, y: rb.y + rb.height / 2 })
      const afterClickMin = range()[0]
      app.pressKey("ArrowRight")
      expect(range()[0]).toBe(afterClickMin + 5)
      app.pressKey("Tab")
      app.pressKey("ArrowLeft")
      expect(range()[0]).toBe(afterClickMin + 5)
      expect(range()[1]).toBe(75)
    } finally {
      app.unmount()
    }
  })

  test("Primitive.Label wraps controls without double-firing and supports `for={handle}` & keyboard-then-click", () => {
    const [agreed, setAgreed] = createSignal(false)
    let toggleCount = 0
    let separatePresses = 0
    const separateHandle = createControlHandle()

    const app = render(() => (
      <Col padding={16} gap={12} width={280}>
        <Primitive.Label as={Row} text="Accept Terms" gap={12} width={240} height={28}>
          <Primitive.Checkbox
            as={Rect}
            checked={agreed()}
            onChange={(next) => {
              toggleCount++
              setAgreed(next)
            }}
            width={20}
            height={20}
          />
          <Text text="Accept Terms" accessibility={false} />
        </Primitive.Label>

        <Primitive.Label as={Text} text="External Trigger" for={separateHandle} />
        <Primitive.Button
          as={Row}
          controlRef={separateHandle}
          ariaLabel="Bound Action"
          onPress={() => { separatePresses++ }}
          width={80}
          height={24}
        >
          <Text text="Go" accessibility={false} />
        </Primitive.Button>
      </Col>
    ))

    try {
      // Wrapped checkbox inherits accessible name from Primitive.Label
      const cb = app.getByRole("checkbox", { name: "Accept Terms" })
      expect(cb.checked).toBe(false)

      // 1. Clicking directly on the wrapped checkbox triggers ONCE (no double-toggle from label)
      expect(app.click(cb)).toBe(true)
      expect(toggleCount).toBe(1)
      expect(agreed()).toBe(true)

      // 2. Activating checkbox via keyboard Space does NOT swallow a subsequent click on the label text
      expect(app.pressKey(" ")).toBe(true)
      expect(toggleCount).toBe(2)
      expect(agreed()).toBe(false)

      // 3. Clicking the label's text area (to the right of the 20px checkbox) activates the checkbox ONCE
      const cbBounds = cb.bounds
      app.click({ x: cbBounds.x + 80, y: cbBounds.y + 10 })
      expect(toggleCount).toBe(3)
      expect(agreed()).toBe(true)

      // 4. Separate `<Primitive.Label as={Text} for={handle} />` activates the bound button
      app.click({ x: 30, y: cbBounds.y + 44 })
      expect(separatePresses).toBe(1)
    } finally {
      app.unmount()
    }
  })

  test("accessibility={false} opts out and explicit accessibility overrides setAria; Input & Heading live on Primitive", () => {
    const [val, setVal] = createSignal("")
    const [multi, setMulti] = createSignal("hello")
    let inputHandle: TextBoxHandle | undefined

    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Primitive.Input ariaLabel="Unstyled raw" value="raw" width={160} height={28} />
    ))
    const rawNode = tree.root.children[0] as HostNode
    expect(rawNode.spec.kind).toBe("rect")
    const rawProps = rawNode.spec.props as Record<string, any>
    expect(rawProps.style?.fill).toBeUndefined()
    expect(rawProps.style?.border).toBeUndefined()

    const app = render(() => (
      <Col padding={16} gap={8} width={260}>
        <Primitive.Heading level={1} text="Main Title" />
        <Primitive.Heading level={6} text="Muted Eyebrow" />
        <Primitive.Button as={Row} ariaLabel="Hidden Button" accessibility={false} width={80} height={24} />
        <Primitive.Checkbox
          as={Rect}
          checked={true}
          ariaLabel="Ignored"
          accessibility={{ role: "switch", label: "Overridden Switch", checked: true }}
          width={20}
          height={20}
        />
        <Primitive.Input
          ref={(h) => { inputHandle = h }}
          ariaLabel="Primitive Input"
          value={val()}
          onChange={setVal}
          height={28}
        />
        <Primitive.Input
          ariaLabel="Notes body"
          multiline
          value={multi()}
          onChange={setMulti}
          height={64}
        />
      </Col>
    ))

    try {
      const h1 = app.getByRole("heading", { name: "Main Title" })
      const h6 = app.getByRole("heading", { name: "Muted Eyebrow" })
      expect(h1.level).toBe(1)
      expect(h6.level).toBe(6)
      expect(h1.bounds.height).toBeGreaterThan(h6.bounds.height)
      expect(headingVariants({ level: 3 })).toBeDefined()

      expect(app.queryByRole("button", { name: "Hidden Button" })).toBeNull()
      const overridden = app.getByRole("switch", { name: "Overridden Switch" })
      expect(overridden.checked).toBe(true)

      const box = app.getByRole("textbox", { name: "Primitive Input" })
      expect(box.multiline).toBe(false)
      expect(app.click(box)).toBe(true)
      expect(app.typeText("hello")).toBe(true)
      expect(val()).toBe("hello")
      inputHandle?.clear()
      expect(val()).toBe("")

      const multiBox = app.getByRole("textbox", { name: "Notes body" })
      expect(multiBox.multiline).toBe(true)
      expect(app.click(multiBox)).toBe(true)
      expect(app.pressKey("End")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(app.typeText("world")).toBe(true)
      expect(multi()).toBe("hello\nworld")
    } finally {
      app.unmount()
    }
  })
})
