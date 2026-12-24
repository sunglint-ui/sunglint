/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { render } from "@sunglint/testing"
import { Col, Paragraph, Rect, Row, ScrollView, Text, Layers, createEffect, createSignal, onCleanup, onMount } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const noop = () => {}

test("a real TSX button updates its scene on pointer and keyboard input", () => {
  function Counter(props: { step: number }) {
    const [count, setCount] = createSignal(0)
    return <Col>
      <Button size="sm" onPress={() => setCount(count() + props.step)}>Add</Button>
      <Text text={`Count: ${count()}`} />
    </Col>
  }

  const [step, setStep] = createSignal(1)
  const app = render(() => <Counter step={step()} />)
  try {
    const add = app.getByRole("button", { name: "Add" })
    expect(app.getByLabel("Count: 0").role).toBe("text")
    expect(app.click(add)).toBe(true)
    expect(app.getByLabel("Add").focused).toBe(true)
    expect(app.getByLabel("Count: 1")).toBeDefined()
    expect(app.pressKey("Enter")).toBe(true)
    expect(app.getByLabel("Count: 2")).toBeDefined()
    // A reactive prop reaches the mounted view without discarding its state.
    setStep(3)
    expect(app.click(add)).toBe(true)
    expect(app.getByLabel("Count: 5")).toBeDefined()
    // Rerendering mounts a new view, so its state starts over.
    app.rerender(() => <Counter step={4} />)
    expect(app.getByLabel("Count: 0")).toBeDefined()
  } finally { app.unmount() }
})

test("mount and input queries include changes from frame-end effects", () => {
  const [enabled, setEnabled] = createSignal(false)
  function Status() {
    const [ready, setReady] = createSignal(false)
    const [status, setStatus] = createSignal("Initializing")
    onMount(() => setReady(true))
    createEffect(() => { if (ready()) setStatus(enabled() ? "Enabled" : "Ready") })
    return <Col>
      <Button onPress={() => setEnabled(true)}>Enable</Button>
      <Text text={status()} />
    </Col>
  }
  const app = render(() => <Status />)
  try {
    expect(app.getByLabel("Ready")).toBeDefined()
    app.click(app.getByRole("button", { name: "Enable" }))
    expect(app.getByLabel("Enabled")).toBeDefined()
  } finally {
    app.unmount()
  }
})

test("hover and Tab reveal actions through the scene's group styles", () => {
  const app = render(() => <Col>
    <Row hoverGroup="item" onKeyDown={noop} accessibility={{ role: "button", label: "Item" }}>
      <Text text="Item" accessibility={false} />
      <Col visibility="hidden" groupHover={{ name: "item", visibility: "visible" }}
        groupFocusWithin={{ name: "item", visibility: "visible" }}>
        <Button size="icon-sm" variant="ghost" ariaLabel="Pin item" onPress={noop}>
          <Text text="★" accessibility={false} />
        </Button>
      </Col>
    </Row>
    <Button onPress={noop}>Done</Button>
  </Col>)
  const pin = () => app.queryByRole("button", { name: "Pin item" })
  try {
    expect(pin()).toBeNull()
    app.hover(app.getByLabel("Item"))
    expect(pin()).not.toBeNull()
    app.hover()
    expect(pin()).toBeNull()
    app.pressKey("Tab")
    expect(app.getByLabel("Item").focused).toBe(true)
    expect(pin()).not.toBeNull()
    app.pressKey("Tab")
    expect(pin()?.focused).toBe(true)
    app.pressKey("Tab")
    expect(app.getByLabel("Done").focused).toBe(true)
    expect(pin()).toBeNull()
  } finally { app.unmount() }
})

test("wheel input changes visible query results and ignores stale node bounds", () => {
  const rowHeight = 22
  const app = render(() => <ScrollView width={100} height={rowHeight}>
    <Button size="sm" height={rowHeight} onPress={noop}>First</Button>
    <Button size="sm" height={rowHeight} onPress={noop}>Second</Button>
  </ScrollView>)
  try {
    const first = app.getByLabel("First")
    expect(app.queryByLabel("Second")).toBeNull()
    expect(app.scroll({ x: 2, y: 2 }, rowHeight)).toBe(true)
    expect(app.queryByRole("button", { name: "First" })).toBeNull()
    expect(app.getByRole("button", { name: "Second" }).bounds.y).toBe(0)
    expect(() => app.click(first)).toThrow("no longer visible")
  } finally { app.unmount() }
})

test("the manual clock samples a running animation and keeps queries at the current time", () => {
  const [x, setX] = createSignal(0)
  const app = render(() => <Rect width={32} height={20}
    accessibility={{ role: "img", label: "Marker" }}
    transform={{ translateX: x() }} transition={{ transform: { durationMs: 100, easing: "linear" } }} />)
  try {
    setX(60)
    app.flush()
    expect(app.getByLabel("Marker").bounds.x).toBe(0)
    app.advanceTime(50)
    expect(app.getByLabel("Marker").bounds.x).toBeCloseTo(30)
    expect(app.getByLabel("Marker").bounds.x).toBeCloseTo(30)
    app.advanceTime(50)
    expect(app.getByLabel("Marker").bounds.x).toBeCloseTo(60)
  } finally { app.unmount() }
})

test("role queries report ambiguity and independent scenes dispose their effects", () => {
  let cleanups = 0
  function Actions() {
    onCleanup(() => { cleanups++ })
    return <Col>
      <Button onPress={noop}>Build</Button>
      <Button onPress={noop}>Build</Button>
      <Paragraph runs={[{ text: "Latest " }, { text: "build", font: "600 14px system-ui" }]} />
    </Col>
  }
  const first = render(() => <Actions />)
  const second = render(() => <Actions />)
  try {
    const name = /Build/g
    const buttons = first.queryAllByRole("button", { name })
    expect(buttons).toHaveLength(2)
    expect(name.lastIndex).toBe(0)
    expect(() => first.getByRole("button", { name })).toThrow("Found 2 visible nodes")
    expect(() => first.getByLabel("Missing")).toThrow("No visible node matched")
    expect(() => second.click(buttons[0])).toThrow("Expected a node from this test scene")
    expect(first.getByLabel("Latest build").role).toBe("text")
    first.unmount()
    first.unmount()
    expect(cleanups).toBe(1)
    expect(second.queryAllByRole("button")).toHaveLength(2)
  } finally {
    first.unmount()
    second.unmount()
  }
  expect(cleanups).toBe(2)
})

test("restacking zIndex updates stationary hover without moving the pointer or changing logical order", () => {
  const [z, setZ] = createSignal(1)
  const hovered = new Set<string>()
  const clicks: string[] = []
  function Overlapping() {
    return <Layers width={100} height={60} alignment="topStart">
      <Rect width={100} height={60} zIndex={z()}
        accessibility={{ role: "button", label: "First" }}
        onPointerEnter={() => hovered.add("First")}
        onPointerLeave={() => hovered.delete("First")}
        interact={t => t.on("pointerdown", () => { clicks.push("First") })} />
      <Rect width={100} height={60}
        accessibility={{ role: "button", label: "Second" }}
        onPointerEnter={() => hovered.add("Second")}
        onPointerLeave={() => hovered.delete("Second")}
        interact={t => t.on("pointerdown", () => { clicks.push("Second") })} />
    </Layers>
  }
  const app = render(() => <Overlapping />)
  try {
    app.hover({ x: 20, y: 20 })
    expect([...hovered]).toEqual(["First"])
    expect(app.snapshot().map(node => node.label)).toEqual(["First", "Second"])
    setZ(-1)
    app.flush()
    expect([...hovered]).toEqual(["Second"])
    expect(app.snapshot().map(node => node.label)).toEqual(["First", "Second"])
    app.click({ x: 20, y: 20 })
    expect(clicks).toEqual(["Second"])
  } finally {
    app.unmount()
  }
})
