import { expect, spyOn, test } from "bun:test"
import {
  Col, Overlay, Paragraph, Rect, ScrollView, Show, Text, ThemeContext, TitleBar, batch, createRenderEffect,
  defineShaderPaint, fallbackTheme, rawColor, registerEffect, resolveThemeColor, signal, useSafeArea, type Child, type Color, type PaintColor, type Theme,
} from "../src"
import { SafeAreaContext, createSafeArea, emptySafeArea, type HostNode } from "../src/host"
import { createHost } from "../src/runtime/fine-tree"
import { paintPruningStats } from "../src/runtime/direct-paint-sync"
import { setHostStyle } from "../src/runtime/host-props"
import { scopedSignal } from "../src/runtime/context"
import { Observation, createKeyedProjection } from "../src/runtime/reactive"
import { readPaintColor, readReducedMotion } from "../src/runtime/theme-fields"
import { mountScene, random } from "./harness"

const palette = (colors: Record<string, Color>, mode: Theme["mode"] = "light", reduce = false): Theme =>
  ({ mode, colors: { ...fallbackTheme.colors, ...colors }, motion: { reduce } })

test("one snapshot per scope, one projection per live field and no retained source after the last reader", () => {
  let snapshots = 0, projections = 0
  const source = signal([1, 2, 3])
  const read = createKeyedProjection((values: typeof source) => { snapshots++; return values.get() },
    (values, key: number) => { projections++; return values[key] })
  const invalidations: number[] = []
  const readers = Array.from({ length: 100 }, (_, i) =>
    new Observation(() => { invalidations.push(i) }))
  for (const [i, reader] of readers.entries()) reader.run(() => read(source, i === 0 ? 0 : 1))
  expect([snapshots, projections]).toEqual([1, 2])
  source.set([1, 2, 4])
  expect([snapshots, projections, invalidations]).toEqual([2, 4, []])
  batch(() => {
    source.set([7, 2, 4])
    expect(readers[1].run(() => read(source, 0))).toBe(7)
    expect(read(source, 0)).toBe(7)
  })
  expect(invalidations).toContain(0)
  readers[0].clear()
  readers[1].clear()
  snapshots = projections = 0
  source.set([8, 3, 4])
  expect([snapshots, projections]).toEqual([1, 1])
  for (const reader of readers) reader.clear()
  source.set([9, 4, 4])
  expect([snapshots, projections]).toEqual([1, 1])
})

test("a failed snapshot still tracks recovery and detaches its getter when cleared", () => {
  const ready = signal(false)
  let reads = 0, invalidations = 0
  const source = { get() {
    reads++
    if (!ready.get()) throw new Error("theme unavailable")
    return fallbackTheme
  } }
  const reader = new Observation(() => { invalidations++ })
  const read = () => reader.run(() => readPaintColor(source, "accent"))
  try {
    expect(read).toThrow("theme unavailable")
    ready.set(true)
    expect(invalidations).toBe(1)
    expect<Color>(read()).toBe(fallbackTheme.colors.accent)
    expect(reads).toBe(2)
  } finally { reader.clear() }
  ready.set(false)
  expect(reads).toBe(2)
})

test("unused theme keys skip the frame, a sparse change touches one paint and one input", () => {
  const app = mountScene(() => Col({ children: Array.from({ length: 256 }, (_, i) =>
    Rect({ width: 8, height: 1, style: { fill: i ? "text" : "accent" } })) }))
  try {
    app.tick()
    app.lastFrame?.tables.instances.flush(() => {})
    app.lastFrame?.tables.order.flush(() => {})
    app.lastFrame?.tables.rects.flush(() => {})
    const theme = app.theme.get()
    app.theme.set({ ...theme, colors: { ...theme.colors, highlight: "#ff1100" } })
    expect(app.hasPendingFrame).toBe(false)
    app.theme.set({ ...theme, colors: { ...theme.colors, accent: "#ffee22" } })
    const painted = paintPruningStats.hotBoxFastPath + paintPruningStats.coldBoxProbes
    const accentFrame = app.tick()
    // Only the box that reads the changed colour repaints; the other 255 are not even visited.
    expect(paintPruningStats.hotBoxFastPath + paintPruningStats.coldBoxProbes - painted).toBe(1)
    expect(accentFrame?.layoutPasses).toBe(0)
    expect(app.lastFrame!.tables.instances.flush(() => {})).toBe(1)
    expect(app.lastFrame!.tables.order.flush(() => {})).toBe(0)
    expect(app.lastFrame!.tables.rects.flush(() => {})).toBe(0)
    app.theme.set({ ...theme, colors: { ...theme.colors, accent: "#ffee22", background: "#ff00ff" } })
    const bgFrame = app.tick()
    expect(bgFrame).toBeDefined()
    expect(app.lastFrame!.tables.instances.flush(() => {})).toBe(0)
  } finally {
    app.dispose()
  }
})

test("paint observations follow final alpha, reduced motion and exact canvas.theme reads independently", () => {
  const next = random(312)
  const source = signal<Theme>(palette({ accent: "#33445501" }))
  const names: PaintColor[] = ["text", "accent", "accent/50", "accent/0", "transparent", rawColor("#abc")]
  const seen: Color[][] = names.map(() => [])
  const whole: Theme[] = []
  const motion: boolean[] = []
  const app = mountScene(() => ThemeContext.Provider({ value: source, get children() {
    return Col({ children: [
      ...names.map((name, i) => Rect({ height: 8, draw(canvas) { seen[i].push(canvas.resolveColor(name)) } })),
      Rect({ height: 8, draw(canvas) { whole.push(canvas.theme) } }),
      Rect({ height: 8, draw() { motion.push(readReducedMotion(source)) } }),
    ] })
  } }))
  try {
    app.tick()
    for (let i = 0; i < 128; i++) {
      const before = source.get()
      const accent = (["#33445501", "#33445502", "#334455ff", "#22334411"] as const)[Math.floor(next() * 4)]
      const theme = palette({ accent, text: next() < 0.5 ? "#fff" : "#aaa" }, next() < 0.5 ? "dark" : "light", next() < 0.25)
      const counts = seen.map(values => values.length)
      const motions = motion.length
      batch(() => { source.set(fallbackTheme); source.set(theme) })
      app.tick()
      expect(whole.at(-1)).toBe(theme)
      expect(motion.length).toBe(motions + Number(Boolean(before.motion?.reduce) !== Boolean(theme.motion?.reduce)))
      for (const [index, name] of names.entries()) {
        const expected = resolveThemeColor(theme, name)
        expect(seen[index].at(-1)).toBe(expected)
        expect(seen[index].length).toBe(counts[index] + Number(resolveThemeColor(before, name) !== expected))
      }
    }
  } finally { app.dispose() }
})

test("a missing colour is reported at the read and cannot block publication or recovery", () => {
  const source = signal<Theme>(palette({ "--status": "#012", accent: "#fff" }))
  const dirty: string[] = []
  const custom = new Observation(() => dirty.push("status"))
  const other = new Observation(() => dirty.push("other"))
  const read = () => custom.run(() => readPaintColor(source, "--status/50"))
  try {
    expect(read()).toBe(rawColor("#00112280"))
    other.run(() => readPaintColor(source, "accent"))
    source.set(palette({ accent: "#aaa" }))
    expect(dirty).toEqual(["status", "other"])
    expect(read).toThrow("Unknown theme color: --status/50")
    source.set(palette({ "--status": "#fff", accent: "#aaa" }))
    expect(dirty).toEqual(["status", "other", "status"])
    expect(read()).toBe(rawColor("#ffffff80"))
  } finally { custom.clear(); other.clear() }
})

test("a synchronous read pulls a pending provider switch and preserves publication to the other reader", () => {
  const a = signal(palette({ accent: "#111" })), b = signal(palette({ accent: "#222" }))
  const current = signal(a)
  let scope!: ReturnType<typeof scopedSignal<Theme>>
  const app = mountScene(() => ThemeContext.Provider({
    get value() { return current.get() },
    get children() { scope = scopedSignal(ThemeContext); return undefined },
  }))
  const wakes: number[] = []
  const readers = [0, 1].map(index => new Observation(() => wakes.push(index)))
  const read = (index: number) => readers[index].run(() => readPaintColor(scope, "accent"))
  try {
    app.tick()
    expect([read(0), read(1)]).toEqual([rawColor("#111"), rawColor("#111")])
    for (const next of [b, a, b]) {
      wakes.length = 0
      batch(() => {
        current.set(next)
        expect<Color>(read(0)).toBe(next.get().colors.accent)
        expect(wakes).toEqual([])
      })
      expect(wakes).toEqual([1])
      expect(read(1)).toBe(read(0))
    }
  } finally {
    for (const reader of readers) reader.clear()
    app.dispose()
  }
})

test("same-colour provider handoff migrates paint and retained uniform readers without rebuilding either", () => {
  for (const literal of [true, false]) {
    const start = palette({ accent: "#ff0000", text: "#00ff00" })
    const first = signal(start), second = signal(start)
    const owner = signal(first)
    const show = signal(true)
    const tint = signal<"accent" | "text">("accent")
    const seen: Color[] = []
    const probe = () => Rect({ height: 10, draw(canvas) { seen.push(canvas.resolveColor("accent")) } })
    const app = mountScene(() => Show({
      get when() { return show.get() },
      get children() { return ThemeContext.Provider({
        get value() { return owner.get() },
        get children() { return [
          probe(), Rect({ height: 16, style: { backdropEffect: { name: "blur", params: { tint: literal ? "accent" : tint } } } }),
        ] },
      }) },
      get fallback() { return probe() },
    }))
    const channels = () => {
      const result: number[] = []
      app.lastFrame!.tables.uniforms!.flush((bytes, start, length) => {
        result.push(...new Float32Array(bytes, start, length / 4))
      }, true)
      return result.slice(0, 4)
    }
    try {
      app.tick()
      expect(channels()).toEqual([1, 0, 0, 1])
      // The outgoing source may already have queued the publisher when the provider moves.
      batch(() => {
        if (literal) first.set(palette({ accent: "#fff" }))
        owner.set(second)
      })
      expect(app.tick()).toBeUndefined()
      first.set(palette({ accent: "#000" }))
      expect(app.hasPendingFrame).toBe(false)
      second.set(palette({ accent: "#0000ff", text: "#00ff00" }))
      app.tick()
      expect(channels()).toEqual([0, 0, 1, 1])
      expect(seen).toEqual(["#ff0000", "#0000ff"])
      if (!literal) {
        tint.set("text")
        expect(app.tick()?.drawCallbacks).toBe(0)
        expect(channels()).toEqual([0, 1, 0, 1])
      }
      show.set(false)
      app.tick()
      expect(seen.at(-1)).toBe(app.theme.get().colors.accent)
      second.set(start)
      expect(app.hasPendingFrame).toBe(false)
    } finally { app.dispose() }
  }
})

test("the title bar reads its reservations while explicit safe area reads retain the full snapshot", () => {
  const safe = createSafeArea()
  let barReads = 0, whole = 0
  const app = mountScene(() => SafeAreaContext.Provider({ value: safe, get children() {
    const area = useSafeArea()
    createRenderEffect(() => { area(); whole++ })
    return () => TitleBar({ get height() { barReads++; return 32 } })
  } }))
  try {
    app.tick()
    const reads = barReads
    safe.update({ ...emptySafeArea, bottom: 12 })
    expect(whole).toBe(2)
    expect(barReads).toBe(reads)
    safe.update({ ...emptySafeArea, titleBar: { height: 40, left: 0, right: 0 } })
    app.tick()
    expect(whole).toBe(3)
    expect(barReads).toBeGreaterThan(reads)
    expect(app.tree.root.layoutChildren[0].bounds.height).toBe(40)
  } finally { app.dispose() }
})

registerEffect("environment-tint", {
  stage: "paint",
  shader: defineShaderPaint({
    name: "test:environment-tint", uniformWords: 4, usesTime: false,
    fields: [{ name: "color", kind: "vec4f", offset: 0 }] as const,
    wgsl: "fn preparePaint(_o: u32, _s: vec2f, _k: f32) {}\nfn shadePaint(_uv: vec2f) -> vec4f { return vec4f(1.0); }",
  }),
  defaults: { color: rawColor("#ffffff") },
})

const themedBefore = { text: "#101010", accent: "#202020", border: "#303030", highlight: "#404040" } as const
const themedAfter = { text: "#a0a0a0", accent: "#b0b0b0", border: "#c0c0c0", highlight: "#d0d0d0" } as const
type App = ReturnType<typeof mountScene>
interface ThemedCase {
  view(): Child
  /** Runs after the mount, before the theme changes. */
  prepare?(app: App): void
  /** Runs after the theme changes. */
  finish?(app: App): void
}

const settle = (app: App) => {
  for (let i = 0; app.hasPendingFrame; i++) {
    if (i > 200) throw new Error("The scene never settled.")
    app.tick()
  }
}

/** Mount under the first theme, change it, and compare every draw table with a mount that only saw the second. */
function staleAfterThemeChange(cases: Record<string, () => ThemedCase>): string[] {
  const missed: string[] = []
  for (const [name, create] of Object.entries(cases)) for (const nested of [false, true]) {
    const run = (first: Theme, second: Theme) => {
      const source = signal(first), scene = create()
      const app = mountScene(() => nested
        ? ThemeContext.Provider({ value: source, get children() { return scene.view() } }) : scene.view())
      try {
        if (!nested) app.theme.set(first)
        settle(app)
        app.input.hover({ x: 20, y: 20 })
        settle(app)
        scene.prepare?.(app)
        settle(app)
        if (nested) source.set(second)
        else app.theme.set(second)
        settle(app)
        scene.finish?.(app)
        settle(app)
        const { order, instances, rects, anchors, uniforms } = app.lastFrame!.tables
        return [order, instances, rects, anchors, uniforms].map(table => {
          const bytes: number[] = []
          table?.flush((data, start, length) => { bytes.push(...new Uint8Array(data, start, length)) }, true)
          return bytes
        })
      } finally { app.dispose() }
    }
    const before = palette(themedBefore), after = palette(themedAfter), fresh = run(after, after)
    expect(Bun.deepEquals(run(before, before), fresh), `${name} must depend on the theme`).toBe(false)
    if (!Bun.deepEquals(run(before, after), fresh)) missed.push(`${name}${nested ? " (nested)" : ""}`)
  }
  return missed
}

test("every colour a box paints with is subscribed, so a theme change matches a fresh mount", () => {
  const gradient = { direction: "right", from: "accent", to: "highlight" } as const
  const base = { fill: rawColor("#ffffff") }, white = rawColor("#ffffff")
  const boxes: Record<string, Parameters<typeof Rect>[0]> = {
    fill: { style: { fill: "accent" } },
    gradient: { style: { fill: gradient } },
    border: { style: { ...base, border: { width: 1, color: "accent" } } },
    "default border": { style: { ...base, border: { width: 1 } } },
    "default side border": { style: { ...base, borderTop: { width: 2 } } },
    "one coloured side": { style: { ...base, borderTop: { width: 2, color: "accent" }, borderLeft: { width: 1 } } },
    shadow: { style: { ...base, shadow: { blur: 4, color: "accent" } } },
    ring: { style: { ...base, ring: { width: 2, color: "accent" } } },
    "default ring": { style: { ...base, ring: { width: 2 } } },
    "ring offset": { style: { ...base, ring: { width: 2, offsetWidth: 1, color: white, offsetColor: "accent" } } },
    "hovered fill": { style: { ...base, hover: { fill: "accent" } } },
    "hovered border": { style: { ...base, border: { width: 1, color: white }, hover: { borderColor: "accent" } } },
    "hovered shadow": { style: { ...base, hover: { shadow: { blur: 4, color: "accent" } } } },
    "hovered ring": { style: { ...base, hover: { ring: { width: 2, color: "accent" } } } },
    "group fill": { groupHover: { fill: "accent" }, style: base },
    "group border": { groupHover: { borderColor: "accent" }, style: { ...base, border: { width: 1, color: white } } },
    "group shadow": { groupHover: { shadow: { blur: 4, color: "accent" } }, style: base },
    "colour transition": { transition: { colors: { durationMs: 80 } }, style: { fill: "accent", border: { width: 1 } } },
    "paint effect colour": { style: { paintEffect: { name: "environment-tint", params: { color: "accent" } } } },
    "backdrop tint": { style: { backdropEffect: { name: "blur", params: { tint: "accent" } } } },
  }
  expect(staleAfterThemeChange(Object.fromEntries(Object.entries(boxes).map(([name, props]) => [name, () => ({
    view: () => Col({ padding: 10, hoverGroup: true, children: Rect({ width: 20, height: 20, ...props }) }),
  })])))).toEqual([])
})

test("text, custom drawing, overlays and culled or rewritten nodes follow a theme change like a fresh mount", () => {
  const at = (child: Child) => Col({ padding: 10, hoverGroup: true, children: child })
  expect(staleAfterThemeChange({
    text: () => ({ view: () => at(Text({ children: "text" })) }),
    "text colour": () => ({ view: () => at(Text({ color: "accent", children: "text" })) }),
    "hovered text": () => ({ view: () => at(Text({ color: rawColor("#fff"), style: { hover: { color: "accent" } }, children: "text" })) }),
    "group text": () => ({ view: () => at(Text({ color: rawColor("#fff"), groupHover: { color: "accent" }, children: "text" })) }),
    "group text fill": () => ({ view: () => at(Text({ color: rawColor("#fff"), groupHover: { fill: "accent" }, children: "text" })) }),
    paragraph: () => ({ view: () => at(Paragraph({ children: "paragraph" })) }),
    "paragraph run": () => ({ view: () => at(Paragraph({ color: rawColor("#fff"), runs: [{ text: "a " }, { text: "b", color: "accent", underline: true }] })) }),
    "paragraph link": () => ({ view: () => at(Paragraph({ color: rawColor("#fff"), runs: [{ text: "a " }, { text: "b", href: "#b" }] })) }),
    "canvas colour": () => ({ view: () => at(Rect({ width: 20, height: 20, draw(c, size) { c.fillRect(0, 0, size.width, size.height, "accent") } })) }),
    "canvas theme": () => ({ view: () => at(Rect({ width: 20, height: 20, draw(c, size) { c.fillRect(0, 0, size.width, size.height, c.theme.colors.accent as PaintColor) } })) }),
    "overlay panel": () => ({ view: () => Overlay({
      open: true, placement: { kind: "center" }, style: { fill: "accent", border: { width: 1 } }, children: Text({ children: "text" }),
    }) }),
    "overlay backdrop": () => ({ view: () => Overlay({
      open: true, placement: { kind: "center" }, backdrop: "accent", children: Rect({ width: 20, height: 20, style: { fill: rawColor("#fff") } }),
    }) }),
    "literal fill written over a themed border": () => {
      let box!: HostNode
      return {
        view: () => at(box = createHost("rect", { width: 20, height: 20, style: { fill: rawColor("#111111"), border: { width: 1, color: "accent" } } })),
        prepare(app) { setHostStyle(box, "fill", rawColor("#222222"), app.tree) },
      }
    },
    "text scrolled out of view": () => {
      const offset = signal(0)
      return {
        view: () => ScrollView({ height: 40, width: 100, get offset() { return offset.get() }, onScroll(next) { offset.set(next) }, children: [
          Text({ color: "accent", children: "text" }), Rect({ height: 400, style: { fill: rawColor("#fff") } }),
        ] }),
        prepare() { offset.set(200) },
        finish() { offset.set(0) },
      }
    },
    "layout in the same frame": () => {
      const width = signal(20)
      return {
        view: () => at(Rect({ get width() { return width.get() }, height: 20, style: { fill: "accent" } })),
        prepare(app) { app.tree.requestWake(); width.set(30) },
      }
    },
  })).toEqual([])
})
