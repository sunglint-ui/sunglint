import { expect, test } from "bun:test"
import { Col, Grid, Rect, Row, Text, signal } from "@sunglint/ui"
import { createScene, readPointerState, type Batch } from "@sunglint/ui/host"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"

test("scene breakpoints follow the host viewport and preserve JSX precedence", () => {
  const theme = signal(lightTheme)
  const app = render(() => <Col width={300} class="p-3 items-start">
    <Rect class="w-5 md:w-1/2 h-8" accessibility={{ role: "img", label: "Responsive" }} />
    <Rect class="md:w-1/2 h-8" width={42} accessibility={{ role: "img", label: "Explicit" }} />
    <Text class="text-sm dark:text-lg dark:lowercase" text="Caption" />
  </Col>, { size: { width: 600, height: 200 }, theme })
  try {
    expect(app.getByRole("img", { name: "Responsive" }).bounds.width).toBe(20)
    expect(app.getByRole("img", { name: "Explicit" }).bounds.width).toBe(42)
    const lightHeight = app.getByRole("text", { name: "Caption" }).bounds.height
    app.resize({ width: 800, height: 200 })
    expect(app.getByRole("img", { name: "Responsive" }).bounds.width).toBe(138)
    expect(app.getByRole("img", { name: "Explicit" }).bounds.width).toBe(42)
    theme.set(darkTheme)
    app.resize({ width: 801, height: 200 })
    expect(app.getByRole("text", { name: "Caption" }).bounds.height).toBeGreaterThan(lightHeight)
    app.resize({ width: 767, height: 200 })
    expect(app.getByRole("img", { name: "Responsive" }).bounds.width).toBe(20)
  } finally { app.unmount() }
})

test("a clipped descendant can restore pointer targeting and bubble to its parent", () => {
  const clicks: string[] = []
  const app = render(() => <Col onClick={() => clicks.push("parent")}
    class="w-24 h-24 overflow-hidden pointer-events-none rounded-tl-3xl">
    <Rect class="w-24 h-24 pointer-events-auto" onClick={() => clicks.push("child")} />
  </Col>)
  try {
    app.click({ x: 2, y: 2 })
    expect(clicks).toEqual([])
    app.click({ x: 55, y: 10 })
    expect(clicks).toEqual(["child", "parent"])
  } finally { app.unmount() }
})

test("full-height stack children use the constrained inner height", () => {
  const app = render(() => <Col class="h-40 max-h-24 p-2">
    <Rect class="h-full" accessibility={{ role: "img", label: "Full height" }} />
  </Col>)
  try {
    expect(app.getByRole("img", { name: "Full height" }).bounds.height).toBe(80)
  } finally { app.unmount() }
})

test("a responsive grid can declare all of its tracks through class", () => {
  const app = render(() => <Grid width={200} class="sm:grid-cols-2 gap-x-4 gap-y-2">
    <Rect height={20} accessibility={{ role: "img", label: "First" }} />
    <Rect height={20} accessibility={{ role: "img", label: "Second" }} />
  </Grid>, { size: { width: 600, height: 200 } })
  try {
    expect(app.getByRole("img", { name: "Second" }).bounds).toMatchObject({ x: 0, y: 28, width: 200 })
    app.resize({ width: 640, height: 200 })
    expect(app.getByRole("img", { name: "Second" }).bounds).toMatchObject({ x: 108, y: 0, width: 92 })
  } finally { app.unmount() }
})

test("disabled: state repaints and updates opacity when accessibility.disabled toggles reactively", () => {
  const disabled = signal(false)
  let batches: readonly Batch[] = []
  let pending: ((now: number) => void) | undefined
  const size = { width: 200, height: 100, scale: 1 }
  const scene = createScene({
    ...headlessResources(),
    text: headlessText,
    theme: { get: () => lightTheme },
    viewport: () => size,
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    connectInput: interaction => new HeadlessInput(interaction, () => size, headlessText, () => {}),
    presenter: { render(frame) { batches = frame.batches; return { instanceWrites: 0, orderWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: frame.batches.length } }, dispose() {} },
    onError(error) { throw error },
  })
  const tick = (now: number) => { const cb = pending; pending = undefined; cb?.(now) }
  try {
    scene.update(() => <Rect width={40} height={20}
      accessibility={{ role: "button", label: "Save", disabled: disabled.get() }}
      class="bg-accent disabled:bg-panel disabled:opacity-50" />)
    tick(0)
    expect(batches[0]?.composition?.opacity ?? 1).toBe(1)
    disabled.set(true)
    tick(16)
    expect(batches[0]?.composition?.opacity).toBe(0.5)
    disabled.set(false)
    tick(32)
    expect(batches[0]?.composition?.opacity ?? 1).toBe(1)
  } finally { scene.dispose() }
})

test("active: state registers pointer targeting even without onClick or hover:", () => {
  let batches: readonly Batch[] = []
  let pending: ((now: number) => void) | undefined
  let input!: HeadlessInput
  const size = { width: 200, height: 100, scale: 1 }
  const scene = createScene({
    ...headlessResources(),
    text: headlessText,
    theme: { get: () => lightTheme },
    viewport: () => size,
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    connectInput(next) { return input = new HeadlessInput(next, () => size, headlessText, () => {}) },
    presenter: { render(frame) { batches = frame.batches; return { instanceWrites: 0, orderWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: frame.batches.length } }, dispose() {} },
    onError(error) { throw error },
  })
  const tick = (now: number) => { const cb = pending; pending = undefined; cb?.(now) }
  try {
    scene.update(() => <Rect width={40} height={20} class="bg-surface active:bg-panel active:opacity-50" />)
    tick(0)
    const state = readPointerState({})
    input.pointer.down({ pointerId: 1, point: { x: 10, y: 10 }, state: { ...state, buttons: 1 } }, 0)
    tick(16)
    expect(batches[0]?.composition?.opacity).toBe(0.5)
    input.pointer.up({ pointerId: 1, point: { x: 10, y: 10 }, state }, 0)
    tick(32)
    expect(batches[0]?.composition?.opacity ?? 1).toBe(1)
  } finally { scene.dispose() }
})

test("conditional classList merges with base class style and reacts to signal changes", () => {
  const active = signal(false)
  const dimmed = signal(false)
  let batches: readonly Batch[] = []
  let pending: ((now: number) => void) | undefined
  const size = { width: 200, height: 100, scale: 1 }
  const scene = createScene({
    ...headlessResources(),
    text: headlessText,
    theme: { get: () => lightTheme },
    viewport: () => size,
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    connectInput(next) { return new HeadlessInput(next, () => size, headlessText, () => {}) },
    presenter: { render(frame) { batches = frame.batches; return { instanceWrites: 0, orderWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: frame.batches.length } }, dispose() {} },
    onError(error) { throw error },
  })
  const tick = (now: number) => { const cb = pending; pending = undefined; cb?.(now) }
  try {
    scene.update(() => <Rect width={40} height={20}
      class="rounded-md border border-border"
      classList={{
        "bg-accent": active.get(),
        "bg-surface": !active.get(),
        "opacity-50": dimmed.get(),
      }}
    />)
    tick(0)
    const initialFill = batches[0]?.count
    expect(initialFill).toBeGreaterThan(0)
    expect(batches[0]?.composition?.opacity ?? 1).toBe(1)

    dimmed.set(true)
    tick(16)
    expect(batches[0]?.composition?.opacity).toBe(0.5)

    active.set(true)
    dimmed.set(false)
    tick(32)
    expect(batches[0]?.composition?.opacity ?? 1).toBe(1)
  } finally { scene.dispose() }
})

test("justify-* distributes children along Row and Col main axes", () => {
  const app = render(() => <Col width={200} height={120} class="justify-between">
    <Row width={200} height={20} class="justify-between">
      <Rect width={30} height={20} accessibility={{ role: "img", label: "Left" }} />
      <Rect width={40} height={20} accessibility={{ role: "img", label: "Right" }} />
    </Row>
    <Row width={200} height={20} class="justify-center gap-2">
      <Rect width={20} height={20} accessibility={{ role: "img", label: "CenterA" }} />
      <Rect width={20} height={20} accessibility={{ role: "img", label: "CenterB" }} />
    </Row>
    <Row width={200} height={20} class="justify-end">
      <Rect width={50} height={20} accessibility={{ role: "img", label: "End" }} />
    </Row>
  </Col>, { size: { width: 200, height: 120 } })
  try {
    expect(app.getByRole("img", { name: "Left" }).bounds.x).toBe(0)
    expect(app.getByRole("img", { name: "Right" }).bounds.x).toBe(160)
    expect(app.getByRole("img", { name: "CenterA" }).bounds.x).toBe(76)
    expect(app.getByRole("img", { name: "CenterB" }).bounds.x).toBe(104)
    expect(app.getByRole("img", { name: "End" }).bounds.x).toBe(150)
    expect(app.getByRole("img", { name: "Left" }).bounds.y).toBe(0)
    expect(app.getByRole("img", { name: "CenterA" }).bounds.y).toBe(50)
    expect(app.getByRole("img", { name: "End" }).bounds.y).toBe(100)
  } finally { app.unmount() }
})

test("italic line-through text and hover:shadow-* render expected quads", () => {
  let batches: readonly Batch[] = []
  let pending: ((now: number) => void) | undefined
  let input!: HeadlessInput
  const size = { width: 200, height: 100, scale: 1 }
  const scene = createScene({
    ...headlessResources(),
    text: headlessText,
    theme: { get: () => lightTheme },
    viewport: () => size,
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    connectInput(next) { return input = new HeadlessInput(next, () => size, headlessText, () => {}) },
    presenter: { render(frame) { batches = frame.batches; return { instanceWrites: 0, orderWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: frame.batches.length } }, dispose() {} },
    onError(error) { throw error },
  })
  const tick = (now: number) => { const cb = pending; pending = undefined; cb?.(now) }
  try {
    scene.update(() => <Col width={200} gap={8}>
      <Text class="italic line-through text-sm" text="Removed" />
      <Rect width={60} height={30} class="bg-surface hover:shadow-md" />
    </Col>)
    tick(0)
    // 7 cluster glyph quads ("Removed") + 1 strikethrough quad + 1 rect fill quad (no shadow yet)
    const totalQuads = () => batches.reduce((n, b) => n + b.count, 0)
    const beforeHover = totalQuads()
    expect(beforeHover).toBe(9)
    input.hover({ x: 10, y: 38 })
    tick(16)
    // Hovering adds the two shadow-md quads on the Rect
    expect(totalQuads()).toBe(beforeHover + 2)
    input.hover()
    tick(32)
    expect(totalQuads()).toBe(beforeHover)
  } finally { scene.dispose() }
})
