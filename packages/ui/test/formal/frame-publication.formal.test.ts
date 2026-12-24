import { expect, test } from "bun:test"
import {
  Col, Grid, Overlay, Rect, createGeometry, createOverlayAnchor, defineShaderPaint, fallbackTheme,
  rawColor, signal, type Accessor, type ViewGeometry,
} from "../../src"
import type { RenderFrame } from "../../src/render/presenter"
import { FineTree } from "../../src/runtime/fine-tree"
import { createScene } from "../../src/runtime/scene"
import { manualFrames, noInput, noResources, tablePresenter } from "../harness"

const pulse = defineShaderPaint({
  name: "frame-publication", wgsl: "", uniformWords: 1, usesTime: false,
  fields: [{ name: "phase", kind: "f32", offset: 0 }],
})

function makeChannel() {
  const width = signal(20), phase = signal(1), opacity = signal(0.6), x = signal(0)
  const color = signal(rawColor("#113344"))
  const view = () => Col({ children: [
    Grid({ columns: [40], rows: [20], children: Rect({ width, height: 16, style: { fill: color } }) }),
    Rect({ width: 30, height: 12, style: { fill: pulse.bind({ phase }) } }),
    Rect({ width: 20, height: 12, opacity, transform: { translateX: x }, style: { fill: rawColor("#555555") } }),
  ] })
  return { view, width, phase, opacity, x, color }
}

const Edit = { color: 1, width: 2, opacity: 4, move: 8, uniform: 16 } as const

function change(channel: ReturnType<typeof makeChannel>, mask: number) {
  if (mask & Edit.color) channel.color.set(rawColor(channel.color.get() === rawColor("#113344") ? "#335577" : "#113344"))
  if (mask & Edit.width) channel.width.set(50 - channel.width.get())
  if (mask & Edit.opacity) channel.opacity.set(channel.opacity.get() === 0.6 ? 0.4 : 0.6)
  if (mask & Edit.move) channel.x.set(5 - channel.x.get())
  if (mask & Edit.uniform) channel.phase.set(channel.phase.get() + 1)
}

function fixture(layered = true, partialRedraw = true) {
  const clock = manualFrames(), tree = new FineTree()
  const content = makeChannel(), overlay = makeChannel()
  const theme = signal(fallbackTheme)
  const viewport = { width: 480, height: 300, scale: 1 }
  const bounds = { x: 0, y: 0, width: 480, height: 300 }
  const refs = [createOverlayAnchor(), createOverlayAnchor()]
  const selected = signal(refs[0])
  const open = signal(true)
  const hooks: { before?: () => void; render?: () => void; reject: number } = { reject: 0 }
  const frames: RenderFrame[] = []
  const presenter = tablePresenter(undefined, partialRedraw)
  let now = 0, commits = 0
  let geometry!: Accessor<ViewGeometry | undefined>
  const scene = createScene({
    ...noResources, viewTree: tree, theme, requestFrame: clock.requestFrame, connectInput: noInput,
    viewport: () => viewport,
    overlayViewport() { hooks.before?.(); return bounds },
    onFrame() { commits++ },
    onError(error) { throw error },
    presenter: {
      ...presenter, layered, maxDamageRects: 8, damageStage: "paint",
      render(frame) {
        frames.push(frame)
        hooks.render?.()
        const uploaded = presenter.render(frame)
        if (hooks.reject > 0) { hooks.reject--; return undefined }
        return uploaded
      },
    },
  })
  scene.update(() => {
    geometry = createGeometry(selected.get)
    return Col({ children: [
      content.view(),
      ...refs.map(anchorRef => Rect({ anchorRef, width: 10, height: 10 })),
      Overlay({ get open() { return open.get() }, placement: { kind: "absolute", x: 180, y: 110 },
        width: 60, get children() { return overlay.view() } }),
    ] })
  })
  function flush() {
    frames.length = 0
    for (let i = 0; i < 8 && clock.pending; i++) clock.run(now += 16)
    if (clock.pending) throw new Error("Publication did not settle")
    // Read only the host contract. 1 = content, 2 = overlay, 3 = both, 0 = shared. No attempt gives [].
    return frames.map(f => (f.contentDirty ? 1 : 0) | (f.overlay?.dirty ? 2 : 0))
  }
  flush()
  return { tree, content, overlay, open, theme, refs, selected, geometry, viewport, bounds, hooks, frames, scene, flush,
    get commits() { return commits } }
}

test("a forced present joins current work before consumption and survives as new work after it", () => {
  for (const phase of ["before", "render"] as const) for (const reject of [0, 1, 2]) {
    const app = fixture()
    try {
      const { scene, hooks, overlay } = app
      hooks[phase] = () => {
        hooks[phase] = undefined
        scene.requestPresent()
        scene.requestPresent()
      }
      hooks.reject = reject
      overlay.color.set(rawColor("#222222"))
      const expected = phase === "before" ? Array(reject + 1).fill(3) : [2, ...Array(Math.max(1, reject)).fill(3)]
      expect(app.flush()).toEqual(expected)
      expect(app.commits).toBe(1 + expected.length - reject)
      expect(app.frames.at(-1)?.dirtyRect).toBeUndefined()
    } finally { app.scene.dispose() }
  }
})

test("sparse damage stays with the surface that draws each pixel", () => {
  const contentBox = { x: 0, y: 0, width: 20, height: 16 }
  // Each pair of distant edits must keep its coverage on a shared target. On
  // split targets an overlay edit must not pollute this or the next content frame.
  for (const [edit, y, width, height] of [
    [Edit.color, 110, 20, 16], [Edit.width, 110, 30, 16], [Edit.opacity, 142, 20, 12], [Edit.move, 142, 25, 12], [Edit.uniform, 130, 30, 12],
  ]) for (const layered of [false, true]) {
    const app = fixture(layered)
    try {
      change(app.overlay, edit)
      change(app.content, Edit.color)
      expect(app.flush()).toEqual([layered ? 3 : 0])
      const frame = app.frames[0]
      if (layered) {
        expect(frame.dirtyRect).toEqual(contentBox)
        expect(frame.dirtyRects).toBeUndefined()
        change(app.overlay, edit)
        expect(app.flush()).toEqual([2])
        change(app.content, Edit.color)
        expect(app.flush()).toEqual([1])
        expect(app.frames[0].dirtyRect).toEqual(contentBox)
      } else {
        expect(frame.dirtyRects?.slice().sort((a, b) => a.x - b.x)).toEqual([contentBox, { x: 180, y, width, height }])
      }
    } finally { app.scene.dispose() }
  }
})

test("rebinding geometry publishes the new target without submitting an unchanged surface", () => {
  for (const layered of [false, true]) {
    const app = fixture(layered)
    try {
      const first = app.geometry()!.frame.y
      for (const i of [1, 0, 1]) {
        app.selected.set(app.refs[i])
        const attempts = app.flush()
        expect(app.geometry()?.frame.y).toBe(first + i * 10)
        expect(attempts).toEqual([])
      }
      expect(app.commits).toBe(1)
    } finally { app.scene.dispose() }
  }
})

test("all content and overlay edit subsets publish their own surfaces through rejection", () => {
  const app = fixture()
  try {
    for (let content = 0; content < 32; content++) for (let overlay = 0; overlay < 32; overlay++) {
      const expected = (content ? 1 : 0) | (overlay ? 2 : 0)
      const before = app.commits
      app.hooks.reject = expected ? 1 : 0
      change(app.content, content)
      change(app.overlay, overlay)
      app.scene.requestFrame()
      expect(app.flush()).toEqual(expected ? [expected, expected] : [])
      expect(app.commits - before).toBe(expected ? 1 : 0)
      if (content) expect(app.frames[1].dirtyRect).toBeUndefined()
    }
  } finally { app.scene.dispose() }
})

test("the surface set follows viewport, visibility and resource changes", () => {
  const app = fixture()
  try {
    const tick = () => { app.scene.requestFrame(); return app.flush() }
    app.tree.invalidateLayout()
    expect(tick()).toEqual([1])
    app.tree.markPaintScopeDirty()
    expect(tick()).toEqual([1])
    app.viewport.width++
    expect(tick()).toEqual([3])
    app.bounds.width++
    expect(tick()).toEqual([2])
    app.open.set(false)
    expect(app.flush()).toEqual([2])
    expect(app.frames[0].overlay?.active).toBe(false)
    change(app.content, Edit.color)
    expect(app.flush()).toEqual([1])
    expect(app.frames[0].dirtyRect).toEqual({ x: 0, y: 0, width: 20, height: 16 })
    app.bounds.height++
    expect(tick()).toEqual([2])
    app.viewport.width++
    expect(tick()).toEqual([1])
    // The inactive target now inherits its bounds from the content viewport.
    app.bounds.width = 0
    expect(tick()).toEqual([2])
    app.viewport.width++
    expect(tick()).toEqual([3])
    app.viewport.scale++
    expect(tick()).toEqual([3])
    app.open.set(true)
    expect(app.flush()).toEqual([2])
    expect(app.frames[0].overlay?.active).toBe(true)
    app.scene.invalidateText()
    expect(app.flush()).toEqual([3])
    app.scene.invalidateTextures()
    expect(app.flush()).toEqual([3])
    app.theme.set({ ...fallbackTheme, colors: { ...fallbackTheme.colors, background: "#aa1144" } })
    expect(app.flush()).toEqual([1])
    expect(app.frames[0].dirtyRect).toBeUndefined()
  } finally { app.scene.dispose() }
})

test("new work arriving during a failed render joins the retry only", () => {
  for (const first of [1, 2]) {
    const app = fixture()
    try {
      const [a, b] = first === 1 ? [app.content, app.overlay] : [app.overlay, app.content]
      app.hooks.render = () => {
        app.hooks.render = undefined
        change(b, Edit.move)
      }
      app.hooks.reject = 2
      change(a, Edit.uniform)
      expect(app.flush()).toEqual([first, 3, 3])
      expect(app.commits).toBe(2)
    } finally { app.scene.dispose() }
  }
})

test("uniform-only changes still submit when the presenter never tracks damage", () => {
  for (const layered of [false, true]) {
    const app = fixture(layered, false)
    try {
      for (const mask of [1, 2, 3]) {
        if (mask & 1) change(app.content, Edit.uniform)
        if (mask & 2) change(app.overlay, Edit.uniform)
        app.hooks.reject = 1
        expect(app.flush()).toEqual(layered ? [mask, mask] : [0, 0])
      }
    } finally { app.scene.dispose() }
  }
})

test("local resizing publishes placement and paint independently on the same target", () => {
  const app = fixture()
  try {
    for (const width of [12, 32, 18, 20]) for (const expected of [1, 2]) {
      const channel = expected === 1 ? app.content : app.overlay
      channel.width.set(width)
      expect(app.flush()).toEqual([expected])
      // DirectDraw path: verify surface isolation and sparse content dirtyRect directly on RenderFrame.
      const f = app.frames.at(-1)!
      expect(f.contentDirty).toBe(expected === 1)
      expect(f.overlay?.dirty).toBe(expected === 2)
      if (expected === 1) expect(f.dirtyRect).toBeDefined()
    }
  } finally {
    app.scene.dispose()
  }
})

test("repeated uniform samples that round to the same f32 need no submission", () => {
  for (const layered of [false, true]) {
    const app = fixture(layered)
    try {
      for (const phase of [1 + 1e-9, 1 - 1e-9, 1]) {
        app.content.phase.set(phase)
        app.overlay.phase.set(phase)
        expect(app.flush()).toEqual([])
      }
      change(app.overlay, Edit.uniform)
      expect(app.flush()).toEqual([layered ? 2 : 0])
    } finally { app.scene.dispose() }
  }
})

test("a rejected partial frame cannot be replaced by just the next edit's bounds", () => {
  for (const layered of [false, true]) {
    const app = fixture(layered)
    try {
      app.hooks.render = () => {
        app.hooks.render = undefined
        change(app.content, Edit.uniform)
      }
      app.hooks.reject = 1
      change(app.content, Edit.color)
      expect(app.flush()).toEqual(layered ? [1, 1] : [0, 0])
      expect(app.frames[0].dirtyRect).toEqual({ x: 0, y: 0, width: 20, height: 16 })
      expect(app.frames[1].dirtyRect).toBeUndefined()
    } finally { app.scene.dispose() }
  }
})
