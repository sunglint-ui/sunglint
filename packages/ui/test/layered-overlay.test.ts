import { recordText, mark } from "./glyph-fixture"
import { expect, test } from "bun:test"
import { Col, Overlay, Rect, createSignal, type Bounds, type Child } from "../src"
import {
  Composition, Compositor, SceneFocus, batchScissor, createScene, isBackdrop, isComposite, samplesContentBackdrop,
  type AccessibilityNode, type LineTextures, type OverlaySurfaceState, type RenderFrame, type ScenePresenter,
} from "../src/host"

const unsupported = (): never => { throw new Error("unexpected text call") }
const stubText = {
  clearCache() {},
  measureText: unsupported,
  wrapEditorText: unsupported,
  prepareText: unsupported,
  prepareParagraph: unsupported,
}

const emptyLines: LineTextures = {
  ...recordText(() => ({ id: 1, x: 0, width: 10, height: 16, references: 1 })),
  emitParagraph: (target, line, _fragments, x) => mark(target, { id: 1, x: 0, width: 10, height: 16, references: 1 }, x, line.y),
  prune() {},
  dispose() {},
}

const emptyImages = {
  image: () => { throw new Error("unused") },
  svg: () => { throw new Error("unused") },
  prune() {},
  dispose() {},
}

function mountLayeredScene(
  view: () => Child,
  options: {
    size?: { width: number; height: number; scale?: number }
    overlayBounds?: () => Bounds | undefined
    fitOverlaySurface?: boolean
    partialRedraw?: boolean
    onOverlaySurface?: (state: OverlaySurfaceState) => void
    onAccessibility?: (nodes: readonly AccessibilityNode[]) => void
    onFrame?: () => void
  } = {},
) {
  const frames: RenderFrame[] = []
  let scheduled: ((now: number) => void) | undefined
  let now = 0
  let interaction: Parameters<Parameters<typeof createScene>[0]["connectInput"]>[0] | undefined
  const size = { width: 320, height: 48, scale: 1, ...options.size }

  const presenter: ScenePresenter = {
    layered: true,
    partialRedraw: options.partialRedraw ?? false,
    render(frame) {
      frames.push({
        ...frame,
        batches: [...frame.batches],
        overlay: frame.overlay && { ...frame.overlay, batches: [...frame.overlay.batches], hitRegions: [...frame.overlay.hitRegions] },
      })
      return {
        orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0,
        textureUploads: 0, drawCalls: frame.batches.length + (frame.overlay?.batches.length ?? 0),
      }
    },
    dispose() {},
  }

  const scene = createScene({
    viewport: () => size,
    overlayViewport: options.overlayBounds,
    fitOverlaySurface: options.fitOverlaySurface,
    onOverlaySurface: options.onOverlaySurface,
    onAccessibility: options.onAccessibility,
    onFrame: options.onFrame,
    requestFrame(callback) {
      scheduled = callback
      return () => { if (scheduled === callback) scheduled = undefined }
    },
    presenter,
    text: stubText,
    lineTextures: emptyLines,
    imageTextures: emptyImages,
    connectInput(sceneInteraction) {
      interaction = sceneInteraction
      const focus = new SceneFocus(
        { isFocused: () => true, focus() {}, blur() {} },
        {
          focusOrder: () => sceneInteraction.focusOrder(),
          focusAllowed: node => sceneInteraction.focusAllowed(node),
          overlayKeyDown: event => sceneInteraction.overlayKeyDown(event),
          overlayBlur: () => sceneInteraction.overlayBlur(),
          contextMenuFor: node => sceneInteraction.contextMenuFor(node),
        },
      )
      return {
        focus,
        pointer: { reconcile() {}, dispose() {} },
        viewHost: (node, bounds) => ({
          clientBounds: bounds,
          text: stubText,
          registerFocus: target => focus.register(node, target),
          isFocused: () => true,
        }),
        openLink() {},
      }
    },
    onError(error) { throw error },
  })
  scene.update(view)

  function flush(stepMs = 16): RenderFrame | undefined {
    const run = scheduled
    scheduled = undefined
    if (!run) return undefined
    now += stepMs
    const before = frames.length
    run(now)
    return frames.length > before ? frames[frames.length - 1] : undefined
  }

  return { scene, frames, flush, interaction: () => interaction!, size }
}

test("layered scene splits content and overlay batches and out-paints past negative and positive content bounds", () => {
  const [open, setOpen] = createSignal(false)
  const [clippedOpen, setClippedOpen] = createSignal(false)
  const [menuHits, setMenuHits] = createSignal(0)
  const [dismissed, setDismissed] = createSignal<string | undefined>(undefined)
  const surfaceStates: OverlaySurfaceState[] = []
  let overlayArea: Bounds = { x: -100, y: -50, width: 1280, height: 800 }

  const harness = mountLayeredScene(() => Col({
    width: 320, height: 48,
    children: [
      Rect({ width: 80, height: 32, style: { fill: "border" }, anchorRef: "trigger" }),
      Overlay({
        get open() { return open() },
        width: 180,
        placement: { kind: "anchor", anchor: "trigger", side: "bottom", gap: 4 },
        onDismiss: reason => { setDismissed(reason); setOpen(false) },
        get children() {
          return Rect({
            width: 180, height: 140, style: { fill: "accent" },
            interact: t => t.on("pointerdown", () => setMenuHits(n => n + 1)),
          })
        },
      }),
      Overlay({
        get open() { return clippedOpen() },
        width: 60,
        placement: { kind: "point", x: -40, y: 100 },
        clipToContent: true,
        get children() { return Rect({ width: 60, height: 24, style: { fill: "border" } }) },
      }),
    ],
  }), {
    overlayBounds: () => overlayArea,
    onOverlaySurface: state => surfaceStates.push(state),
  })

  try {
    // Frame 1: no overlay active -> content renders, overlay has 0 batches.
    const f1 = harness.flush()!
    expect(f1.contentDirty).toBe(true)
    expect(f1.batches.length).toBeGreaterThan(0)
    expect(f1.overlay?.active).toBe(false)
    expect(f1.overlay?.batches).toEqual([])
    expect(f1.overlay?.hitRegions).toEqual([])
    expect(f1.overlay?.clearColor).toEqual([0, 0, 0, 0])

    // Open menu: menu out-paints past content height (48px) into y = 36..176.
    setOpen(true)
    const f2 = harness.flush()!
    expect(f2.contentDirty).toBe(false)
    expect(f2.overlay?.dirty).toBe(true)
    expect(f2.overlay?.active).toBe(true)
    expect(f2.overlay?.batches.length).toBeGreaterThan(0)
    expect(f2.overlay?.dismissOnOutside).toBe(true)
    expect(f2.overlay?.modal).toBe(false)
    expect(f2.overlay?.hitRegions).toEqual([{ x: 0, y: 36, width: 180, height: 140 }])
    expect(f2.overlay?.paintedBounds).toEqual({ x: 0, y: 36, width: 180, height: 140 })

    // Verify content and overlay batches never share a range or merge across the boundary.
    const contentEnd = Math.max(...f2.batches.map(b => b.start + b.count))
    const overlayStart = Math.min(...f2.overlay!.batches.map(b => b.start))
    expect(overlayStart).toBeGreaterThanOrEqual(contentEnd)

    // Hit-testing at out-painted world coordinates (y = 120 > content height 48) reaches the menu item!
    const hit = harness.interaction().hitTest({ x: 40, y: 120 }, "press", 0)
    expect(hit).toBeDefined()
    hit!.pointerHandler(0)?.({
      type: "down", button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true,
      timestamp: 0, pressure: 0.5, tiltX: 0, tiltY: 0,
      position: { x: 40, y: 84 }, world: { x: 40, y: 120 }, size: { width: 180, height: 140 },
      translation: { x: 0, y: 0 }, delta: { x: 0, y: 0 }, velocity: { x: 0, y: 0 },
      shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {},
    })
    expect(menuHits()).toBe(1)

    // Moving overlayViewport (e.g. host page scrolled) marks overlay dirty without repainting content.
    overlayArea = { x: -120, y: -90, width: 1280, height: 800 }
    harness.scene.requestFrame()
    const f3 = harness.flush()!
    expect(f3.contentDirty).toBe(false)
    expect(f3.overlay?.dirty).toBe(true)
    expect(f3.overlay?.bounds).toEqual(overlayArea)

    // clipToContent keeps an overlay clamped inside [0..320] x [0..48].
    setClippedOpen(true)
    const f4 = harness.flush()!
    expect(f4.overlay?.hitRegions.at(-1)).toEqual({ x: 8, y: 16, width: 60, height: 24 })

    // Outside click dismisses the menu and notifies overlay surface state change.
    setClippedOpen(false)
    harness.flush()
    expect(harness.interaction().outsidePointerDown({ x: 250, y: 120 })).toBe(true)
    expect(dismissed()).toBe("outside")
    const fClosed = harness.flush()!
    expect(fClosed.overlay?.active).toBe(false)
    expect(fClosed.overlay?.dirty).toBe(true)
    expect(fClosed.overlay?.batches).toEqual([])
    expect(surfaceStates.length).toBeGreaterThanOrEqual(4)
  } finally {
    harness.scene.dispose()
  }
})

test("layered scene keeps contentDirty and overlayDirty independent and preserves content partial redraw", () => {
  const [contentColor, setContentColor] = createSignal<"border" | "accent">("border")
  const [menuColor, setMenuColor] = createSignal<"border" | "accent">("border")

  const harness = mountLayeredScene(() => Col({
    width: 320, height: 200,
    children: [
      Rect({ width: 80, height: 40, get style() { return { fill: contentColor() } }, anchorRef: "btn" }),
      Overlay({
        open: true,
        width: 140,
        placement: { kind: "anchor", anchor: "btn", side: "bottom", gap: 4 },
        get children() { return Rect({ width: 140, height: 100, get style() { return { fill: menuColor() } } }) },
      }),
    ],
  }), {
    size: { width: 320, height: 200 },
    overlayBounds: () => ({ x: -40, y: -20, width: 640, height: 480 }),
    partialRedraw: true,
  })

  try {
    const f1 = harness.flush()!
    expect(f1.contentDirty).toBe(true)
    expect(f1.overlay?.dirty).toBe(true)

    // Updating only the overlay repaints overlay only; contentDirty stays false.
    setMenuColor("accent")
    const f2 = harness.flush()!
    expect(f2.contentDirty).toBe(false)
    expect(f2.overlay?.dirty).toBe(true)

    // Updating only content repaints content with a partial dirtyRect; overlay stays clean!
    setContentColor("accent")
    const f3 = harness.flush()!
    expect(f3.contentDirty).toBe(true)
    expect(f3.overlay?.dirty).toBe(false)
    expect(f3.dirtyRect).toEqual({ x: 0, y: 0, width: 80, height: 40 })
  } finally {
    harness.scene.dispose()
  }
})

test("an anchor in an out-painted parent can open a nested overlay", () => {
  const [top, setTop] = createSignal(100)
  const dismissed: string[] = []
  const harness = mountLayeredScene(() => Overlay({
    open: true, width: 120,
    placement: () => ({ kind: "absolute", x: 20, y: top() }),
    get children() {
      return Col({ children: [
        Rect({ width: 120, height: 32, anchorRef: "menu", style: { fill: "border" } }),
        Overlay({
          open: true, width: 80,
          placement: { kind: "anchor", anchor: "menu", side: "bottom", gap: 6 },
          onDismiss: reason => { dismissed.push(reason) },
          get children() {
            return Rect({ width: 80, height: 32, style: { fill: "accent" }, onClick() {} })
          },
        }),
      ] })
    },
  }), {
    size: { width: 200, height: 80 },
    overlayBounds: () => ({ x: -40, y: -30, width: 420, height: 340 }),
    fitOverlaySurface: true,
  })

  try {
    const frame = harness.flush()!
    expect(frame.overlay?.hitRegions).toEqual([
      { x: 20, y: 100, width: 120, height: 32 }, { x: 20, y: 138, width: 80, height: 32 },
    ])
    expect(harness.interaction().hitTest({ x: 30, y: 145 }, "press", 0)).toBeDefined()
    expect(dismissed).toEqual([])

    setTop(400)
    expect(harness.flush()!.overlay?.active).toBe(false)
    expect(dismissed).toEqual(["anchor-hidden"])
  } finally {
    harness.scene.dispose()
  }
})

test("an overlay that moves at the end of a frame gets another frame", () => {
  const [left, setLeft] = createSignal(0)
  const harness = mountLayeredScene(() => Overlay({
    open: true, width: 60, margin: 0, placement: () => ({ kind: "point", x: left(), y: 4 }),
    get children() { return Rect({ width: 60, height: 24, style: { fill: "border" } }) },
  }), { onFrame: () => { if (left() < 3) setLeft(left() + 1) } })
  try {
    expect(Array.from({ length: 5 }, () => harness.flush()?.overlay?.hitRegions[0]?.x)).toEqual([0, 1, 2, 3, undefined])
  } finally {
    harness.scene.dispose()
  }
})

test("clipToContent clips absolute overlays, shadows, and interactive bounds through resize and toggling", () => {
  const [clip, setClip] = createSignal(true)
  let accessible: readonly AccessibilityNode[] = []
  let actions = 0
  let keyboardMenus = 0
  const harness = mountLayeredScene(() => Overlay({
    open: true, width: 100, opacity: 0.5,
    get clipToContent() { return clip() },
    placement: { kind: "absolute", x: 160, y: 20 },
    style: { fill: "accent", shadow: { color: "border", blur: 6, offsetX: 4 } },
    get children() {
      return Rect({
        id: "panel-action", width: 100, height: 32, style: { fill: "border" }, onClick() {},
        accessibility: { role: "button", label: "Panel action", onPress: () => { actions++ } },
        onContextMenu(event) { if (event.source === "keyboard") keyboardMenus++ },
      })
    },
  }), {
    size: { width: 200, height: 100 },
    overlayBounds: () => ({ x: -40, y: -30, width: 420, height: 340 }),
    fitOverlaySurface: true,
    onAccessibility: nodes => { accessible = nodes },
  })

  const hit = (x: number) => harness.interaction().hitTest({ x, y: 30 }, "press", 0)
  const accessibleAction = () => accessible.find(node => node.label === "Panel action")
  function checkClip(width: number) {
    const overlay = harness.flush()!.overlay!
    expect(overlay.bounds.x + overlay.bounds.width).toBe(width)
    expect(overlay.paintedBounds!.x + overlay.paintedBounds!.width).toBe(width)
    expect(overlay.hitRegions).toEqual([{ x: 160, y: 20, width: width - 160, height: 32 }])
    expect(overlay.batches.length).toBeGreaterThan(1)
    for (const batch of overlay.batches) expect(batch.clip!.bounds.x + batch.clip!.bounds.width).toBe(width)
    expect(hit(width - 1)).toBeDefined()
    expect(hit(width + 1)).toBeUndefined()
    expect(accessibleAction()?.bounds).toEqual({ x: 160, y: 20, width: width - 160, height: 32 })
    expect(harness.scene.performAccessibility({
      id: accessibleAction()!.id, action: "press", point: { x: width + 1, y: 30 },
    })).toBe(false)
    return overlay.batches[0]!.composition!.revision
  }

  try {
    const revision = checkClip(200)
    harness.size.width = 195
    harness.scene.requestFrame()
    expect(checkClip(195)).toBeGreaterThan(revision)

    harness.size.width = 145
    harness.scene.requestFrame()
    const hidden = harness.flush()!.overlay!
    expect(hidden.active).toBe(false)
    expect(hidden.hitRegions).toEqual([])
    expect(hit(165)).toBeUndefined()
    expect(accessibleAction()).toBeUndefined()

    setClip(false)
    const outpaint = harness.flush()!.overlay!
    expect(outpaint.hitRegions).toEqual([{ x: 160, y: 20, width: 100, height: 32 }])
    expect(hit(210)).toBeDefined()
    expect(accessibleAction()?.bounds).toEqual({ x: 160, y: 20, width: 100, height: 32 })
    expect(harness.scene.performAccessibility({
      id: accessibleAction()!.id, action: "press", point: { x: 210, y: 30 },
    })).toBe(true)
    expect(actions).toBe(1)
    const interaction = harness.interaction()
    const button = interaction.focusOrder().find(node => node.spec.props.id === "panel-action")!
    expect(interaction.contextMenuFor(button)).toBe(true)
    expect(keyboardMenus).toBe(1)
  } finally {
    harness.scene.dispose()
  }
})

test("Compositor maps scissors, captures and backdrop blur into a surface with a negative origin", () => {
  const scissor = batchScissor(
    { bounds: { x: -40, y: -10, width: 120, height: 80 } },
    800, 600, 2, 2,
    -100, -50,
  )
  // (-40 - -100) * 2 = 120, (-10 - -50) * 2 = 80
  expect(scissor).toEqual({ x: 120, y: 80, width: 240, height: 160 })

  const compositor = new Compositor()
  const scope = new Composition(() => ({ x: -40, y: -10, width: 100, height: 60 }))
  scope.configure(undefined, 0.5)
  const plan = compositor.plan([
    { start: 0, count: 2, composition: scope },
    { start: 2, count: 1, backdrop: { sigma: 6, measure: () => ({ x: -40, y: -10, width: 100, height: 60 }) } },
  ], {
    width: 400, height: 300, pixelWidth: 800, pixelHeight: 600,
    originX: -100, originY: -50,
  })

  expect(plan.commands.find(isBackdrop)?.bounds).toMatchObject({ x: 81, y: 41 })
  const composite = plan.commands.find(isComposite)!
  expect(composite).toBeDefined()
  expect(composite.bounds.x).toBeLessThanOrEqual(120)
  expect(composite.bounds.y).toBeLessThanOrEqual(80)
  expect(composite.bounds.x + composite.bounds.width).toBeGreaterThanOrEqual(120 + 200)
  expect(composite.bounds.y + composite.bounds.height).toBeGreaterThanOrEqual(80 + 120)
})

test("overlay backdrop capture follows the nearest opacity boundary", () => {
  const bounds = () => ({ x: 0, y: 0, width: 50, height: 50 })
  const parent = new Composition(bounds)
  const child = new Composition(bounds)
  const batch = { start: 0, count: 1, composition: child, backdrop: { sigma: 6, measure: bounds } }
  const sampleParent = { ...batch, backdrop: { ...batch.backdrop, sampleParent: true } }
  parent.configure(undefined, 1)
  child.configure(parent, 0.5)
  expect(samplesContentBackdrop([batch])).toBe(false)
  expect(samplesContentBackdrop([sampleParent])).toBe(true)
  parent.configure(undefined, 0.5)
  expect(samplesContentBackdrop([sampleParent])).toBe(false)
  parent.configure(undefined, 1)
  child.configure(parent, 0)
  expect(samplesContentBackdrop([sampleParent])).toBe(false)
})

test("fitOverlaySurface shrinks overlay bounds to painted bounds and collapses to zero when inactive", () => {
  const [open, setOpen] = createSignal(false)
  const states: OverlaySurfaceState[] = []
  const harness = mountLayeredScene(() => Col({
    width: 200, height: 60,
    children: [
      Rect({ width: 60, height: 24, style: { fill: "border" }, anchorRef: "btn" }),
      Overlay({
        get open() { return open() },
        width: 120,
        placement: { kind: "point", x: -30, y: 40 },
        get children() { return Rect({ width: 120, height: 90, style: { fill: "accent" } }) },
      }),
    ],
  }), {
    size: { width: 200, height: 60 },
    overlayBounds: () => ({ x: -400, y: -300, width: 1600, height: 1000 }),
    fitOverlaySurface: true,
    onOverlaySurface: state => states.push(state),
  })

  try {
    const f1 = harness.flush()!
    expect(f1.overlay?.active).toBe(false)
    expect(f1.overlay?.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })

    setOpen(true)
    const f2 = harness.flush()!
    expect(f2.overlay?.active).toBe(true)
    // Shrunk tightly around the out-painted 120x90 panel at (-30, 40), not the 1600x1000 screen!
    expect(f2.overlay?.bounds).toEqual({ x: -30, y: 40, width: 120, height: 90 })
    expect(states.at(-1)?.bounds).toEqual({ x: -30, y: 40, width: 120, height: 90 })

    setOpen(false)
    const f3 = harness.flush()!
    expect(f3.overlay?.active).toBe(false)
    expect(f3.overlay?.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(f3.overlay?.dirty).toBe(true)
  } finally {
    harness.scene.dispose()
  }
})

/** World-space edges [left, top, right, bottom] a panel's box and outer shadows can touch, straight from the CSS model. */
function panelInk(
  panel: Bounds, shadows: readonly { blur: number; spread: number; offsetX: number; offsetY: number }[],
  t = { translateX: 0, translateY: 0, scale: 1, rotate: 0 },
): [number, number, number, number] {
  const edges: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
  const boxes = [{ x: 0, y: 0, w: panel.width, h: panel.height }, ...shadows.map(s => {
    const out = s.spread + s.blur * 1.5
    return { x: s.offsetX - out, y: s.offsetY - out, w: panel.width + out * 2, h: panel.height + out * 2 }
  })]
  const cx = panel.width / 2, cy = panel.height / 2, cos = Math.cos(t.rotate) * t.scale, sin = Math.sin(t.rotate) * t.scale
  for (const b of boxes) for (const px of [b.x, b.x + b.w]) for (const py of [b.y, b.y + b.h]) {
    const x = panel.x + t.translateX + cx + (px - cx) * cos - (py - cy) * sin
    const y = panel.y + t.translateY + cy + (px - cx) * sin + (py - cy) * cos
    edges[0] = Math.min(edges[0], x); edges[1] = Math.min(edges[1], y)
    edges[2] = Math.max(edges[2], x); edges[3] = Math.max(edges[3], y)
  }
  return edges
}

const edgesOf = (b: Readonly<Bounds>): [number, number, number, number] => [b.x, b.y, b.x + b.width, b.y + b.height]

test("fitOverlaySurface contains the panel shadow and leaves hit regions on the panel", () => {
  const shadow = { color: "border", blur: 24, spread: 2, offsetX: 0, offsetY: 8 } as const
  const [shadowed, setShadowed] = createSignal(true)
  const panel = { x: -30, y: 40, width: 120, height: 90 }
  const harness = mountLayeredScene(() => Overlay({
    open: true, width: 120, placement: { kind: "point", x: -30, y: 40 },
    get style() { return shadowed() ? { fill: "accent", shadow } as const : { fill: "accent" } as const },
    children: Rect({ width: 120, height: 90, style: { fill: "border" } }),
  }), {
    size: { width: 200, height: 60 },
    overlayBounds: () => ({ x: -400, y: -300, width: 1600, height: 1000 }),
    fitOverlaySurface: true,
  })
  try {
    const first = harness.flush()!.overlay!
    const [left, top, right, bottom] = edgesOf(first.bounds), ink = panelInk(panel, [shadow])
    expect(left).toBeLessThanOrEqual(ink[0])
    expect(top).toBeLessThanOrEqual(ink[1])
    expect(right).toBeGreaterThanOrEqual(ink[2])
    expect(bottom).toBeGreaterThanOrEqual(ink[3])
    expect(first.hitRegions).toEqual([panel])

    setShadowed(false)
    expect(harness.flush()!.overlay!.bounds).toEqual(panel)
    setShadowed(true)
    expect(harness.flush()!.overlay!.bounds).toEqual(first.bounds)
  } finally { harness.scene.dispose() }
})

test("property: the fitted surface covers every shadow under any placement and transform, and stays tight", () => {
  let seed = 0x5eed
  const random = () => (seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0, (seed >>> 0) / 2 ** 32)
  const between = (min: number, max: number) => Math.round(min + random() * (max - min))
  const container = { x: -400, y: -300, width: 1200, height: 900 }
  const still = { translateX: 0, translateY: 0, scale: 1, rotate: 0 }
  for (let run = 0; run < 60; run++) {
    const panel = { x: between(-300, 500), y: between(-200, 400), width: between(20, 160), height: between(20, 120) }
    const shadows = Array.from({ length: between(0, 3) }, () => ({
      color: "border" as const, blur: between(0, 40), spread: between(-6, 10), offsetX: between(-20, 20), offsetY: between(-20, 20),
    }))
    const [transform, setTransform] = createSignal(still)
    const harness = mountLayeredScene(() => Overlay({
      open: true, width: panel.width, placement: { kind: "absolute", x: panel.x, y: panel.y },
      style: { fill: "accent", shadow: shadows }, get transform() { return transform() },
      children: Rect({ width: panel.width, height: panel.height, style: { fill: "border" } }),
    }), { size: { width: 200, height: 60 }, overlayBounds: () => container, fitOverlaySurface: true })
    try {
      let bounds = harness.flush()!.overlay!.bounds
      for (const next of [still, {
        translateX: between(-60, 60), translateY: between(-60, 60), scale: between(50, 180) / 100, rotate: run % 3 ? 0 : random() * 6,
      }]) {
        setTransform(next)
        bounds = harness.flush()?.overlay?.bounds ?? bounds
        const got = edgesOf(bounds), limit = edgesOf(container)
        const rest = panelInk(panel, shadows), ink = panelInk(panel, shadows, next)
        const context = JSON.stringify({ run, panel, shadows, next, bounds })
        for (const side of [0, 1, 2, 3] as const) {
          const outward = side < 2 ? -1 : 1
          // Work outward-positive so one comparison covers all four edges.
          const need = Math.min(outward * ink[side], outward * limit[side]), have = outward * got[side]
          expect(have + 0.01, context).toBeGreaterThanOrEqual(need)
          // Rotation bounds the union rectangle, not each shadow, so only axis-aligned panels are held tight.
          if (next.rotate !== 0) continue
          const most = Math.max(outward * ink[side], outward * rest[side])
          expect(have, context).toBeLessThanOrEqual(Math.min(most + 16 + 4, outward * limit[side]) + 0.01)
        }
      }
    } finally { harness.scene.dispose() }
  }
})

test("a panel transition does not resize the fitted surface on every frame", () => {
  const [open, setOpen] = createSignal(false)
  const motion = { opacity: 0, scale: 0.97, translateY: -12 }
  const harness = mountLayeredScene(() => Overlay({
    get open() { return open() }, width: 120, placement: { kind: "absolute", x: 40, y: 40 },
    style: { fill: "accent", shadow: { color: "border", blur: 8, offsetY: 2 } },
    transition: { enter: motion, exit: motion, enterAnimation: { durationMs: 160 }, exitAnimation: { durationMs: 160 } },
    get children() { return Rect({ width: 120, height: 90, style: { fill: "border" } }) },
  }), {
    size: { width: 200, height: 60 }, overlayBounds: () => ({ x: -400, y: -300, width: 1600, height: 1000 }), fitOverlaySurface: true,
  })
  try {
    harness.flush()
    for (const next of [true, false]) {
      setOpen(next)
      const seen = new Set<string>()
      let frames = 0
      for (let i = 0; i < 40; i++) {
        const overlay = harness.flush()?.overlay
        if (overlay?.active) { frames++; seen.add(JSON.stringify(overlay.bounds)) }
      }
      expect(frames).toBeGreaterThan(5)
      expect(seen.size).toBeLessThanOrEqual(2)
    }
  } finally { harness.scene.dispose() }
})

test("panel fades update shared backdrop opacity without resolving placement or repainting content", () => {
  const [opacity, setOpacity] = createSignal(0.75)
  let placements = 0
  const harness = mountLayeredScene(() => Overlay({
    open: true, width: 100, get opacity() { return opacity() },
    placement() { placements++; return { kind: "absolute", x: 20, y: 10 } },
    style: { fill: "accent" }, backdrop: "#0004",
    children: Rect({ width: 100, height: 24, style: { fill: "border" } }),
  }))
  try {
    const initial = harness.flush()!.overlay!
    const before = placements
    expect(initial.batches.length).toBeGreaterThan(1)
    const panel = initial.batches[0].composition!
    for (const value of [0.25, 0.5, 0, 0.6]) {
      setOpacity(value)
      const frame = harness.flush()!
      expect(frame.contentDirty).toBe(false)
      expect(frame.overlay!.dirty).toBe(true)
      expect(placements).toBe(before)
      expect(panel.opacity).toBe(value)
      expect(frame.overlay!.batches.length > 0).toBe(value > 0)
      for (const batch of frame.overlay!.batches) expect(batch.composition).toBe(panel)
    }
  } finally { harness.scene.dispose() }
})
