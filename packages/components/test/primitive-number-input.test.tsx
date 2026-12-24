/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { FineTree, createScene, type AccessibilityNode, type HostNode } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import {
  NumberInput,
  Primitive,
  createControlHandle,
  type NumberInputHandle,
} from "../src"

describe("Phase A: Primitive.NumberInput & useNumberInput (spinbutton)", () => {
  test("mounts a single zero-chrome Rect with no default fill or border", () => {
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Primitive.NumberInput ariaLabel="Raw spinbutton" value={42} width={120} height={28} />
    ))
    const rawNode = tree.root.children[0] as HostNode
    expect(rawNode.spec.kind).toBe("rect")
    const rawProps = rawNode.spec.props as Record<string, any>
    expect(rawProps.style?.fill).toBeUndefined()
    expect(rawProps.style?.border).toBeUndefined()
  })

  test("supports keyboard stepping, Shift/Page stepping, wheel when focused, Label linking, and external stepper buttons", () => {
    const [val, setVal] = createSignal<number | undefined>(0.2)
    const submitted: (number | undefined)[] = []
    let handle: NumberInputHandle | undefined
    const labelRef = createControlHandle()

    const app = render(() => (
      <Col padding={16} gap={10} width={260}>
        <Primitive.Label as={Text} text="Gain" for={labelRef} />
        <Row gap={6} class="items-center">
          <Primitive.Button
            as={Row}
            ariaLabel="Custom Minus"
            preserveFocus
            onPress={() => handle?.decrement()}
            width={24}
            height={28}
          >
            <Text text="-" accessibility={false} />
          </Primitive.Button>
          <Primitive.NumberInput
            ref={h => { handle = h }}
            controlRef={labelRef}
            ariaLabel="Gain"
            value={val()}
            onChange={setVal}
            onSubmit={v => submitted.push(v)}
            min={0}
            max={1}
            step={0.1}
            shiftStep={5}
            precision={2}
            width={120}
            height={28}
          />
          <Primitive.Button
            as={Row}
            ariaLabel="Custom Plus"
            preserveFocus
            onPress={() => handle?.increment()}
            width={24}
            height={28}
          >
            <Text text="+" accessibility={false} />
          </Primitive.Button>
        </Row>
      </Col>
    ))

    try {
      const spin = app.getByRole("spinbutton", { name: "Gain" })
      expect(spin.value).toBe(0.2)
      expect(spin.min).toBe(0)
      expect(spin.max).toBe(1)
      expect(spin.step).toBe(0.1)
      expect(spin.adjustable).toBe(true)
      expect(spin.editable).toBe(true)

      // Unfocused wheel does not step
      expect(app.scroll(spin, -40)).toBe(false)
      expect(val()).toBe(0.2)

      // Focus via click -> ArrowUp without float drift -> Shift+ArrowUp -> wheel down
      expect(app.click(spin)).toBe(true)
      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(val()).toBe(0.3)
      expect(app.pressKey("ArrowUp", { shiftKey: true })).toBe(true)
      expect(val()).toBe(0.8)
      expect(app.scroll(spin, 40)).toBe(true)
      expect(val()).toBe(0.7)

      // Custom external Primitive.Button triggers imperative handle
      const plusBtn = app.getByRole("button", { name: "Custom Plus" })
      expect(app.click(plusBtn)).toBe(true)
      expect(val()).toBe(0.8)
      const minusBtn = app.getByRole("button", { name: "Custom Minus" })
      expect(app.click(minusBtn)).toBe(true)
      expect(val()).toBe(0.7)

      // Enter commits and invokes onSubmit
      expect(app.click(spin)).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(submitted).toEqual([0.7])
    } finally {
      app.unmount()
    }
  })

  test("LLM / assistive technology can operate both Primitive.NumberInput and NumberInput via pure accessibility actions (increment, decrement, setValue)", () => {
    const [primVal, setPrimVal] = createSignal<number | undefined>(10)
    const [styledVal, setStyledVal] = createSignal<number | undefined>(50)
    let nodes: readonly AccessibilityNode[] = []
    let pending: ((now: number) => void) | undefined
    const size = { width: 320, height: 200, scale: 1 }

    const scene = createScene({
      ...headlessResources(),
      text: headlessText,
      theme: { get: () => darkTheme },
      viewport: () => size,
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput: interaction => new HeadlessInput(interaction, () => size, headlessText, () => {}),
      onAccessibility: next => { nodes = next },
      onError: err => { throw err },
    })

    const flush = (t: number) => {
      const cb = pending
      pending = undefined
      cb?.(t)
    }

    try {
      scene.update(() => (
        <Col padding={12} gap={12} width={280}>
          <Primitive.NumberInput
            ariaLabel="Headless Count"
            value={primVal()}
            onChange={setPrimVal}
            min={0}
            max={20}
            step={5}
            width={140}
            height={28}
          />
          <NumberInput
            ariaLabel="Styled Threshold"
            value={styledVal()}
            onChange={setStyledVal}
            min={0}
            max={100}
            step={10}
          />
        </Col>
      ))
      flush(0)

      const primSpin = nodes.find(n => n.role === "spinbutton" && n.label === "Headless Count")!
      const styledSpin = nodes.find(n => n.role === "spinbutton" && n.label === "Styled Threshold")!
      expect(primSpin).toBeDefined()
      expect(styledSpin).toBeDefined()
      expect(primSpin.adjustable).toBe(true)
      expect(styledSpin.adjustable).toBe(true)

      // Pure accessibility actions (zero pointer coordinates!)
      expect(scene.performAccessibility({ id: primSpin.id, action: "increment" })).toBe(true)
      flush(16)
      expect(primVal()).toBe(15)
      expect(nodes.find(n => n.id === primSpin.id)?.value).toBe(15)

      expect(scene.performAccessibility({ id: primSpin.id, action: "decrement" })).toBe(true)
      flush(32)
      expect(primVal()).toBe(10)

      expect(scene.performAccessibility({ id: primSpin.id, action: "setValue", value: 999 })).toBe(true)
      flush(48)
      expect(primVal()).toBe(20) // clamped to max

      // Styled NumberInput also responds to increment / decrement via shared useNumberInput!
      expect(scene.performAccessibility({ id: styledSpin.id, action: "increment" })).toBe(true)
      flush(64)
      expect(styledVal()).toBe(60)
      expect(scene.performAccessibility({ id: styledSpin.id, action: "decrement" })).toBe(true)
      flush(80)
      expect(styledVal()).toBe(50)
    } finally {
      scene.dispose()
    }
  })
})
