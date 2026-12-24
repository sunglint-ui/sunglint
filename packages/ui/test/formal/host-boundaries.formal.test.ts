import { mark } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { Col, Rect, createEffect, signal } from "../../src/index"
import { hostPrimitives } from "../../src/host-primitives"
import { createScene } from "../../src/runtime/scene"
import { classifyHostProp, PropEffect } from "../../src/runtime/host-prop-effects"
import { setHostProp } from "../../src/runtime/host-props"
import { FineTree } from "../../src/runtime/fine-tree"
import { createHostNode, type HostNode } from "../../src/runtime/tree-nodes"
import { createSpec } from "../../src/runtime/views"
import { headlessText } from "../../../testing/src/text"
import { manualFrames, noInput, noResources, stubScene } from "../harness"

const viewport = () => ({ width: 120, height: 120, scale: 1 })
const onError = (error: unknown) => { throw error }

test("each reattached descendant belongs to its direct parent and nearest accessible container", () => {
  for (const depth of [0, 1, 4]) {
    const app = stubScene(viewport(), true)
    const visible = signal(true)
    const branch: HostNode[] = []
    app.scene.update(() => {
      let child = Rect({ width: 40, height: 20, accessibility: { role: "button", label: "item" } })
      branch.push(child)
      for (let i = 0; i < depth; i++) {
        child = Col({ children: child })
        branch.push(child)
      }
      const nav = Col({ accessibility: { role: "navigation", label: "nav" }, children: child })
      branch.push(nav)
      return Col({ children: () => visible.get() ? nav : undefined })
    })
    try {
      for (const live of [true, false, true, false, true]) {
        visible.set(live)
        app.settle()
        const nodes = app.accessibility()
        if (!live) {
          expect(nodes).toHaveLength(0)
          expect(branch.at(-1)!.owner).toBeUndefined()
          continue
        }
        const nav = nodes.find(n => n.label === "nav")
        expect(nav).toBeDefined()
        expect(nodes.find(n => n.label === "item")?.parentId).toBe(nav!.id)
        for (let i = 1; i < branch.length; i++) expect(branch[i - 1].owner).toBe(branch[i])
      }
    } finally { app.scene.dispose() }
  }
})

test("the host owns its frame token across coalescing, delivery and cancellation", () => {
  for (const deliveries of [0, 1, 4]) {
    const options = {
      ...noResources, viewport, onError, connectInput: noInput, clock: manualFrames(), requests: 0,
      requestFrame(callback: (time: number) => void) {
        this.requests++
        return this.clock.requestFrame(callback)
      },
    }
    const scene = createScene(options)
    scene.update(() => Rect({ width: 12, height: 12 }))
    for (let i = 0; i < deliveries; i++) {
      scene.requestFrame()
      expect(options.clock.pending).toBe(true)
      options.clock.run(i)
      scene.requestFrame()
    }
    expect(options.requests).toBe(deliveries + 1)
    scene.dispose()
    expect(options.clock.pending).toBe(false)
  }
})

test("a synchronous scene distinguishes requests, presentation and rejected submissions", () => {
  for (const mode of ["request", "present", "reject"] as const) {
    const count = 10_000
    let registrations = 0, reads = 0, renders = 0, commits = 0, cleanups = 0
    let depth = 0, peak = 0
    const scene = createScene({
      ...noResources, connectInput: noInput, onError,
      requestFrame(deliver) {
        if (++registrations > count) throw new Error("extra frame")
        peak = Math.max(peak, ++depth)
        try { deliver(registrations) } finally { depth-- }
        return () => { throw new Error("cancelled a delivered frame") }
      },
      viewport() {
        // No signal changes or tracked work to hide a lost explicit request.
        if (++reads < count && mode === "request") scene.requestFrame()
        return viewport()
      },
      presenter: {
        ...noResources.presenter,
        render() {
          if (++renders < count && mode === "reject") return undefined
          return noResources.presenter.render()
        },
        dispose() { cleanups++ },
      },
      onFrame() {
        if (++commits < count && mode === "present") scene.requestPresent()
      },
    })
    scene.requestPresent()
    scene.dispose()
    expect({ registrations, reads, renders, commits, depth, peak, cleanups }).toEqual({
      registrations: count, reads: count, renders: mode === "request" ? 1 : count,
      commits: mode === "present" ? count : 1, depth: 0, peak: 1, cleanups: 1,
    })
  }
})

for (const stop of ["draw", "lineFlush", "imageFlush", "render", "linePrune", "imagePrune", "frame"]) {
  test("dispose during " + stop + " stops the frame and releases every acquired texture once", () => {
    const clock = manualFrames()
    const version = signal(0)
    const textures: { references: number }[] = []
    const trace: string[] = []
    let armed = false
    function visit(phase: string) {
      if (!armed) return
      trace.push(phase)
      if (phase === stop) scene.dispose()
    }
    const scene = createScene({
      ...noResources, viewport, onError, connectInput: noInput, requestFrame: clock.requestFrame, text: headlessText,
      lineTextures: {
        ...noResources.lineTextures,
        emitTextLine(target, _text, _font, _color, x, y) {
          const tex = { id: textures.length + 1, references: 1, x: 0, width: 20, height: 16 }
          textures.push(tex)
          mark(target, tex, x, y)
        },
        flush: () => visit("lineFlush"), prune: () => visit("linePrune"),
        dispose() {
          expect(textures.map(t => t.references)).toEqual(textures.map(() => 0))
          trace.push("cleanup")
        },
      },
      imageTextures: { ...noResources.imageTextures, flush: () => visit("imageFlush"), prune: () => visit("imagePrune") },
      presenter: { ...noResources.presenter, render() { visit("render"); return noResources.presenter.render() } },
      onFrame: () => visit("frame"),
    })
    scene.update(() => Col({ children: [
      Rect({ width: 60, height: 20, draw(canvas) { canvas.fillText(String(version.get()), 0, 0); visit("draw") } }),
      Rect({ width: 60, height: 20, draw() { version.get(); visit("nextDraw") } }),
    ] }))
    clock.run(0)
    armed = true
    version.set(1)
    clock.run(16)
    expect(trace).toContain(stop)
    expect(trace.slice(trace.indexOf(stop))).toEqual([stop, "cleanup"])
    expect(textures).toHaveLength(2)
    expect(textures.map(t => t.references)).toEqual([0, 0])
    scene.dispose()
    expect(trace.filter(p => p === "cleanup")).toHaveLength(1)
    expect(clock.pending).toBe(false)
  })
}

test("the declared effect bound covers the channels requested by real host mutations", () => {
  // Observe direct calls rather than counting downstream propagation as a second request.
  class Recorder extends FineTree {
    mask = 0
    override invalidateLayout() { this.mask |= PropEffect.Layout }
    override markSizeDirty() { this.mask |= PropEffect.Layout }
    override markTextDirty() { this.mask |= PropEffect.TextLayout }
    override markPaintDirty() { this.mask |= PropEffect.Paint }
    override markPaintScopeDirty() { this.mask |= PropEffect.PaintScope }
    override markPresentationDirty() { this.mask |= PropEffect.Presentation }
    override syncTransition() { this.mask |= PropEffect.Presentation }
    override markAccessibilityDirty() { this.mask |= PropEffect.Accessibility }
    override markDragRegionDirty() { this.mask |= PropEffect.DragRegion }
  }
  const tree = new Recorder()
  const inputs = {
    width: 61, height: 20, minWidth: 8, maxHeight: 64, alignSelf: "start", justifySelf: "center",
    sizing: "intrinsic", padding: 3, grow: 2, shrink: 1, opacity: 0.5, transform: { scale: 2 },
    visibility: "hidden", zIndex: 5, pointerEvents: "none", accessibility: { role: "button" },
    style: { fill: "text" }, onClick: () => {}, hoverGroup: "test", windowDragRegion: true,
    color: "accent", font: "14px monospace", text: "next", direction: "rtl", underline: true,
  }
  for (const kind of Object.values(hostPrimitives)) {
    for (const [key, value] of Object.entries(inputs)) {
      const node = createHostNode(createSpec(kind, { text: "before" }))
      tree.mask = 0
      setHostProp(node, key, value, tree)
      const bound = classifyHostProp(kind, key)
      expect(tree.mask & ~bound).toBe(0)
      if (key === "width" || key === "height") expect(tree.mask).toBe(PropEffect.Layout)
    }
  }
})

test("shared size and placement inputs invalidate layout on leaf and container hosts", () => {
  for (const key of ["width", "height", "alignSelf", "justifySelf", "sizing"] as const) {
    for (const kind of Object.values(hostPrimitives)) expect(classifyHostProp(kind, key) & PropEffect.Layout).toBeTruthy()
  }
  for (const key of ["width", "height"] as const) {
    const app = stubScene(viewport())
    app.scene.update(() => Rect({ width: 10, height: 10 }))
    app.settle()
    const node = app.tree.root.children[0]
    for (const value of [61, 10, 0, 37]) {
      setHostProp(node, key, value, app.tree)
      expect(app.hasPendingFrame()).toBe(true)
      app.settle()
      expect(node.bounds[key]).toBe(value)
      setHostProp(node, key, value, app.tree)
      expect(app.hasPendingFrame()).toBe(false)
    }
    app.scene.dispose()
  }
})

test("stopping during a queued effect cancels the remainder of the user work", () => {
  for (let stop = 0; stop < 4; stop++) {
    const clock = manualFrames()
    const calls: number[] = []
    const scene = createScene({ ...noResources, viewport, onError, connectInput: noInput, requestFrame: clock.requestFrame })
    scene.update(() => {
      for (let i = 0; i < 4; i++) createEffect(() => {
        calls.push(i)
        if (i === stop) scene.dispose()
      })
      return Rect({ width: 20, height: 10 })
    })
    clock.run(0)
    expect(calls).toEqual([0, 1, 2, 3].slice(0, stop + 1))
    expect(clock.pending).toBe(false)
  }
})

test("failure reports the first cause once, after cancellation and cleanup", () => {
  for (const phase of ["connect", "throw", "failAndThrow", "scheduling", "scheduled", "running"]) {
    for (const throwCleanup of [false, true]) {
      const clock = manualFrames()
      const trace: string[] = []
      const reports: unknown[] = []
      const cause = new Error(phase)
      const registrationError = new Error("registration")
      const cancelError = new Error("cancel")
      const cleanupError = new Error("cleanup")
      const scene = createScene({
        ...noResources, viewport,
        connectInput(_, fail) {
          if (phase === "connect") {
            fail(cause)
            fail(new Error("duplicate"))
          }
          return noInput()
        },
        requestFrame(callback) {
          if (phase === "throw") throw cause
          if (phase === "failAndThrow") {
            scene.fail(cause)
            throw registrationError
          }
          const cancel = clock.requestFrame(callback)
          if (phase === "scheduling") scene.fail(cause)
          return () => {
            cancel()
            trace.push("cancel")
            throw cancelError
          }
        },
        presenter: {
          ...noResources.presenter,
          dispose() {
            trace.push("cleanup")
            if (throwCleanup) throw cleanupError
          },
        },
        onError(error) { reports.push(error); trace.push("reported") },
      })
      if (phase === "running") {
        scene.update(() => Rect({
          width: 10, height: 10,
          draw() { scene.fail(cause); trace.push("unwind") },
        }))
        clock.run(0)
      } else {
        scene.requestFrame()
        if (phase === "scheduled") scene.fail(cause)
      }
      scene.fail(new Error("late"))
      scene.dispose()
      const cancelled = phase === "scheduling" || phase === "scheduled"
      const expected = [cause]
      if (phase === "failAndThrow") expected.push(registrationError)
      if (cancelled) expected.push(cancelError)
      if (throwCleanup) expected.push(cleanupError)
      expect(trace).toEqual([...(cancelled ? ["cancel"] : phase === "running" ? ["unwind"] : []), "cleanup", "reported"])
      expect(reports).toHaveLength(1)
      if (expected.length === 1) expect(reports[0]).toBe(cause)
      else {
        expect(reports[0]).toBeInstanceOf(AggregateError)
        expect((reports[0] as AggregateError).errors).toEqual(expected)
      }
      expect(clock.pending).toBe(false)
    }
  }
})
