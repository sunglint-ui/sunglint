import { afterEach, describe, expect, test } from "bun:test"
import { render, type RenderResult } from "@sunglint/testing"
import { Text } from "@sunglint/ui"
import { LiveView, createLiveRegistry, type LiveReport } from "../src/index"

const header = `import { Col, Image, Paragraph, Rect, Text, createSignal, createEffect, onMount } from "@sunglint/ui"
import { Button } from "@sunglint/components"
`
const settle = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms))
const registry = await createLiveRegistry({ budgetMs: 40, resourceOrigins: ["https://images.example.com"] })
const escaped: unknown[] = []
const onRejection = (error: unknown) => { escaped.push(error) }
let scene: RenderResult | undefined

process.on("unhandledRejection", onRejection)
afterEach(() => {
  scene?.unmount()
  scene = undefined
  expect(escaped.splice(0)).toEqual([])
})

function show(code: string, componentProps: Record<string, unknown> = {}) {
  const errors: LiveReport[] = [], warnings: LiveReport[] = []
  const links: string[] = []
  scene = render(() => (
    <>
      <LiveView
        code={header + code} registry={registry} componentProps={componentProps} onOpenLink={href => links.push(href)}
        onError={report => errors.push(report)} onWarning={report => warnings.push(report)}
      />
      <Text text="Host" accessibility={{ role: "text", label: "Host" }} />
    </>
  ))
  return { scene, errors, warnings, links }
}

describe("a snippet cannot take its host down", () => {
  test("a failing event handler is reported once and leaves the view in place", async () => {
    const { scene, errors } = show(`export default () => <Button onPress={() => { null.x }}>Go</Button>`)
    scene.click(scene.getByRole("button", { name: "Go" }))
    scene.click(scene.getByRole("button", { name: "Go" }))
    expect(errors).toHaveLength(1)
    expect(errors[0].diagnostics[0].stage).toBe("runtime")
    expect(errors[0].cause).toBeInstanceOf(TypeError)
    expect(scene.queryByRole("button", { name: "Go" })).not.toBeNull()
  })

  test.each([
    ["an async handler", `export default () => <Button onPress={async () => { await 0; throw new Error("late") }}>Go</Button>`],
    ["a call nobody awaits", `const load = async () => { throw new Error("late") }; export default () => <Button onPress={() => { load() }}>Go</Button>`],
    ["a promise chain", `export default () => <Button onPress={() => { Promise.resolve().then(() => { throw new Error("late") }) }}>Go</Button>`],
    ["a timer", `export default () => <Button onPress={() => { setTimeout(() => { throw new Error("late") }, 1) }}>Go</Button>`],
    ["a microtask", `export default () => <Button onPress={() => { queueMicrotask(() => { throw new Error("late") }) }}>Go</Button>`],
  ])("%s that fails later is reported", async (_name, code) => {
    const { scene, errors } = show(code)
    scene.click(scene.getByRole("button", { name: "Go" }))
    await settle()
    expect(errors.map(report => report.diagnostics[0].message)).toEqual(["late"])
  })

  test("a rejection the snippet handles is not reported", async () => {
    const { scene, errors } = show(`
      const load = async () => { throw new Error("handled") }
      export default () => {
        const [state, setState] = createSignal("idle")
        return <Button onPress={async () => { try { await load() } catch (e) { setState(e.message) } }}>{state()}</Button>
      }`)
    scene.click(scene.getByRole("button", { name: "idle" }))
    await settle()
    expect(errors).toEqual([])
    expect(scene.queryByRole("button", { name: "handled" })).toBeNull()
    scene.advanceTime(16)
    expect(scene.queryByRole("button", { name: "handled" })).not.toBeNull()
  })

  test("a failing drawing is reported once, not once a frame", () => {
    const { scene, errors } = show(`export default () => <Rect width={20} height={20} draw={() => { null.x }} />`)
    scene.resize({ width: 500, height: 400 })
    scene.resize({ width: 600, height: 400 })
    expect(errors).toHaveLength(1)
    expect(scene.queryByLabel("Host")).not.toBeNull()
  })

  test.each([
    ["during setup", `export default () => { while (true) {} }`, false],
    ["in an event handler", `export default () => <Button onPress={() => { for (;;); }}>Go</Button>`, true],
    ["by recursion", `const f = (n) => n < 2 ? n : f(n - 1) + f(n - 2); export default () => <Button onPress={() => { f(90) }}>Go</Button>`, true],
    ["after an await", `export default () => <Button onPress={async () => { while (true) await 0 }}>Go</Button>`, true],
    ["inside a swallowed error", `export default () => <Button onPress={() => { while (true) { try { while (true) {} } catch {} } }}>Go</Button>`, true],
  ])("a loop that never ends %s is stopped and can be retried", async (_name, code, press) => {
    const { scene, errors } = show(code)
    if (press) scene.click(scene.getByRole("button", { name: "Go" }))
    await settle(80)
    scene.resize({ width: 700, height: 500 })
    expect(errors).toHaveLength(1)
    expect(errors[0].feedback).toContain("a loop that never ends")
    expect(scene.queryByLabel("Host")).not.toBeNull()
    const retry = scene.getByRole("button", { name: "Retry" })
    if (!press) return
    scene.click(retry)
    expect(scene.queryByRole("button", { name: "Go" })).not.toBeNull()
  })

  test("timers end with the view", async () => {
    let ticks = 0
    const { scene } = show(`
      setInterval(() => {}, 1)
      export default (props) => { setInterval(props.tick, 1); requestAnimationFrame(props.tick); return <Text text="x" /> }`, { tick: () => ticks++ })
    await settle()
    expect(ticks).toBeGreaterThan(1)
    scene.unmount()
    const before = ticks
    await settle()
    expect(ticks).toBe(before)
  })

  test("images load only from allowed origins, and each refusal is explained once", async () => {
    const { scene, warnings } = show(`export default () => <Col>
      <Image src="https://tracker.example/p.png?secret=1" width={10} height={10} />
      <Image src="/etc/hosts" width={10} height={10} />
      <Image src="https://images.example.com/a.png" width={10} height={10} />
      <Image src="data:image/png;base64,AAAA" width={10} height={10} />
      <Rect width={10} height={10} draw={c => { c.drawImage("https://images.example.com.evil.example/b.png", 0, 0, 5, 5) }} />
    </Col>`)
    scene.resize({ width: 500, height: 400 })
    await settle()
    expect(warnings.map(report => report.diagnostics[0].message)).toEqual([
      'Loading "https://tracker.example/p.png?secret=1" is not allowed here.',
      'Loading "/etc/hosts" is not allowed here.',
      'Loading "https://images.example.com.evil.example/b.png" is not allowed here.',
    ])
  })

  test("links go to the host", () => {
    const { scene, links } = show(`export default () => <Paragraph runs={[{ text: "Docs", href: "https://example.com/" }]} />`)
    scene.click({ x: 8, y: 8 })
    expect(links).toEqual(["https://example.com/"])
  })
})
