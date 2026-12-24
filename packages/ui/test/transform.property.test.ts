import { expect, test } from "bun:test"
import { Col, Rect, Text, rawColor, signal, type TransformTarget } from "../src"
import { mountScene, random } from "./harness"

type App = ReturnType<typeof mountScene>

const settle = (app: App) => {
  for (let i = 0; app.hasPendingFrame; i++) {
    if (i > 200) throw new Error("The scene never settled.")
    app.tick()
  }
}

/** Every scene-core table of the last frame, plus which child a grid of points hits. */
function observe(app: App, hits: string[]) {
  const { order, instances, rects, anchors } = app.lastFrame!.tables
  const tables = [order, instances, rects, anchors].map(table => {
    const bytes: number[] = []
    table.flush((data, start, length) => { bytes.push(...new Uint8Array(data, start, length)) }, true)
    return bytes
  })
  hits.length = 0
  for (let y = 5; y < 100; y += 15) for (let x = 5; x < 150; x += 15) {
    hits.push("|")
    app.input.click({ x, y })
  }
  return { tables, hits: hits.join("") }
}

function mount(initial: TransformTarget | undefined) {
  const transform = signal(initial), hits: string[] = []
  const app = mountScene(() => Col({ padding: 20, children: [
    Rect({
      width: 40, height: 30, style: { fill: rawColor("#336699") }, onClick() { hits.push("a") },
      get transform() { return transform.get() },
    }),
    Col({ get transform() { return transform.get() }, children: [
      Text({ children: "moved" }), Rect({ width: 20, height: 20, style: { fill: rawColor("#993366") }, onClick() { hits.push("b") } }),
    ] }),
  ] }))
  settle(app)
  return { app, set(next: TransformTarget | undefined) { transform.set(next); settle(app) }, observe: () => observe(app, hits) }
}

test("setting, changing and removing a transform paints and hit-tests like a fresh mount", () => {
  const next = random(1207), pick = (values: readonly number[]) => values[Math.floor(next() * values.length)]
  const live = mount(undefined)
  try {
    let present = 0, removed = 0
    let previous: TransformTarget | undefined
    for (let i = 0; i < 80; i++) {
      const target: TransformTarget | undefined = next() < 0.3 ? undefined : {
        translateX: pick([0, 0.1, 12.3, -7.7, 40]), translateY: pick([0, 0.1, 9.9, -3.3]),
        scaleX: pick([1, 1.1, 0.7, 2]), scaleY: pick([1, 0.9, 1.3]), rotation: pick([0, 0, 0.1, 0.7]),
        origin: pick([0, 1]) ? { x: 0.1, y: 0.9 } : undefined,
      }
      if (target) present++
      else if (previous) removed++
      previous = target
      live.set(target)
      const fresh = mount(target)
      try { expect(live.observe(), JSON.stringify(target) ?? "removed").toEqual(fresh.observe()) }
      finally { fresh.app.dispose() }
    }
    expect(Math.min(present, removed)).toBeGreaterThan(5)
  } finally { live.app.dispose() }
})
