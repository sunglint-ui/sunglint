import { expect, test } from "bun:test"
import {
  Col, FrameDegradationController, Overlay, Rect, Row, createAnimatedValue, createSignal, signal, spring,
  type Bounds, type Color, type Theme,
} from "../src"
import {
  AnimationSampler, Composition, Compositor, SceneFocus, createScene, isBackdrop, isComposite,
  samplesContentBackdrop, type Batch, type Clip, type CompositeCommand, type KeyInputEvent,
} from "../src/host"
import { manualFrames, noInput, noResources, random, tablePresenter } from "./harness"
import { testDark as darkTheme } from "./themes"

function pick<T>(next: () => number, values: readonly T[]): T {
  return values[Math.floor(next() * values.length)]
}

function intRange(next: () => number, min: number, max: number): number {
  return min + Math.floor(next() * (max - min + 1))
}

function collectBackdropCommands(commands: readonly CompositeCommand[], area: Bounds): { cmd: ReturnType<typeof isBackdrop> extends never ? never : Extract<CompositeCommand, { kind: "backdrop" }>; area: Bounds }[] {
  const out: { cmd: Extract<CompositeCommand, { kind: "backdrop" }>; area: Bounds }[] = []
  for (const cmd of commands) {
    if (isBackdrop(cmd)) out.push({ cmd, area })
    else if (isComposite(cmd)) out.push(...collectBackdropCommands(cmd.children, cmd.bounds))
  }
  return out
}

test("Property: transparent-transition BackdropPass sampling walks translucent ancestors accurately", () => {
  const next = random(0xC001_5A11)
  const area = { x: 0, y: 0, width: 120, height: 80 }
  const opacities = [0, 0.15, 0.4, 0.75, 1] as const
  const modes = ["sampleThroughOpacity", "sampleParent", "none"] as const

  for (let trial = 0; trial < 80; trial++) {
    const depth = intRange(next, 1, 5)
    const chain: Composition[] = []
    for (let i = 0; i < depth; i++) {
      const scope = new Composition(() => area)
      const opacity = pick(next, opacities)
      scope.configure(chain[i - 1], opacity)
      chain.push(scope)
    }

    const leaf = chain[chain.length - 1]
    const mode = pick(next, modes)
    const batch: Batch = {
      start: 0,
      count: 1,
      composition: leaf,
      backdrop: {
        sigma: 8,
        sampleThroughOpacity: mode === "sampleThroughOpacity",
        sampleParent: mode === "sampleParent",
        measure: () => area,
      },
    }

    // A leading backdrop has no earlier paint in any ancestor.
    let expectedScope: Composition | undefined = leaf
    let expectedOpacity = 1
    if (mode === "sampleThroughOpacity") {
      while (expectedScope && expectedScope.opacity < 1) {
        expectedOpacity *= expectedScope.opacity
        expectedScope = expectedScope.parent
      }
    } else if (mode === "sampleParent") {
      expectedOpacity = leaf.opacity
      expectedScope = leaf.parent
    }

    let ancestorAllOpaque = true
    for (let s = expectedScope; s; s = s.parent) {
      if (s.opacity < 1) {
        ancestorAllOpaque = false
        break
      }
    }
    const expectedSamplesContent = expectedOpacity > 0 && ancestorAllOpaque
    expect(samplesContentBackdrop([batch])).toBe(expectedSamplesContent)

    const plan = new Compositor().plan([batch], { width: 120, height: 80, pixelWidth: 120, pixelHeight: 80 })
    const found = collectBackdropCommands(plan.commands, { x: 0, y: 0, width: 120, height: 80 })

    // If any scope above/equal to stopped target has opacity <= 0, Compositor skips rendering it.
    let anyZero = false
    for (let s = expectedScope; s; s = s.parent) {
      if (s.opacity <= 0) {
        anyZero = true
        break
      }
    }
    if (expectedOpacity <= 0 || anyZero) {
      expect(found.length).toBe(0)
    } else {
      expect(found.length).toBe(1)
      expect(found[0].cmd.opacity).toBeCloseTo(expectedOpacity, 6)
      // Under sampleThroughOpacity when a backdrop samples content, it must sit at root (outside CompositePass).
      if (mode === "sampleThroughOpacity" && expectedSamplesContent) {
        expect(isBackdrop(plan.commands[0])).toBe(true)
      }
    }
  }
})

test("Property: nested glass clip bounds and viewport scaling stay inside active render target area", () => {
  const next = random(0xC002_B00D)

  for (let trial = 0; trial < 100; trial++) {
    const width = intRange(next, 80, 600)
    const height = intRange(next, 80, 500)
    const scale = pick(next, [1, 1.5, 2, 3])
    const originX = pick(next, [0, -20, 15, 40])
    const originY = pick(next, [0, -10, 12, 30])
    const viewport = {
      width,
      height,
      pixelWidth: Math.round(width * scale),
      pixelHeight: Math.round(height * scale),
      originX,
      originY,
    }

    const outerOpacity = pick(next, [0.5, 0.85, 1])
    const innerOpacity = pick(next, [0.4, 0.7, 1])
    const outerBox = {
      x: originX + intRange(next, -20, Math.floor(width / 2)),
      y: originY + intRange(next, -20, Math.floor(height / 2)),
      width: intRange(next, 40, width),
      height: intRange(next, 40, height),
    }
    const outer = new Composition(() => outerBox)
    outer.configure(undefined, outerOpacity)
    const inner = new Composition(() => outerBox)
    inner.configure(outer, innerOpacity)

    const clip: Clip | undefined = next() < 0.75
      ? {
        bounds: {
          x: originX + intRange(next, -40, width - 10),
          y: originY + intRange(next, -40, height - 10),
          width: intRange(next, 0, width + 40),
          height: intRange(next, 0, height + 40),
        },
      }
      : undefined

    const sigma = next() * 28
    const useSampleThrough = next() < 0.5
    const measureBox = {
      x: originX + intRange(next, -30, width + 20),
      y: originY + intRange(next, -30, height + 20),
      width: intRange(next, 0, 260),
      height: intRange(next, 0, 220),
    }
    const batch: Batch = {
      start: 0,
      count: 1,
      clip,
      composition: next() < 0.7 ? inner : undefined,
      backdrop: {
        sigma,
        sampleThroughOpacity: useSampleThrough,
        sampleParent: !useSampleThrough && next() < 0.5,
        measure: () => measureBox,
      },
    }

    const rootArea = { x: 0, y: 0, width: viewport.pixelWidth, height: viewport.pixelHeight }
    const plan = new Compositor().plan([batch], viewport)
    const emitted = collectBackdropCommands(plan.commands, rootArea)

    for (const { cmd, area } of emitted) {
      const b = cmd.bounds
      expect(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.width) && Number.isFinite(b.height)).toBe(true)
      expect(b.width).toBeGreaterThan(0)
      expect(b.height).toBeGreaterThan(0)
      expect(b.x).toBeGreaterThanOrEqual(area.x)
      expect(b.y).toBeGreaterThanOrEqual(area.y)
      expect(b.x + b.width).toBeLessThanOrEqual(area.x + area.width)
      expect(b.y + b.height).toBeLessThanOrEqual(area.y + area.height)

      expect(cmd.filterSize.width).toBeGreaterThanOrEqual(1)
      expect(cmd.filterSize.height).toBeGreaterThanOrEqual(1)
      expect(cmd.sigma).toBeGreaterThanOrEqual(0)
      expect(cmd.opacity).toBeGreaterThan(0)
      expect(cmd.opacity).toBeLessThanOrEqual(1)

      expect(plan.backdropSize).toBeDefined()
      expect(plan.backdropFilterSize).toBeDefined()
      expect(plan.backdropSize!.width).toBeGreaterThanOrEqual(b.width)
      expect(plan.backdropSize!.height).toBeGreaterThanOrEqual(b.height)
      expect(plan.backdropFilterSize!.width).toBeGreaterThanOrEqual(cmd.filterSize.width)
      expect(plan.backdropFilterSize!.height).toBeGreaterThanOrEqual(cmd.filterSize.height)
    }
  }
})

test("Property: createScene keeps partial redraw for non-overlapping sibling animations next to static glass", () => {
  const clock = manualFrames()
  const renderedDirtyRects: (Readonly<Bounds> | undefined)[] = []
  const fill = signal<Color>("#ff0000")
  const scene = createScene({
    ...noResources,
    viewport: () => ({ width: 320, height: 120, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter: tablePresenter(frame => { renderedDirtyRects.push(frame.dirtyRect) }, true),
    connectInput: noInput,
    theme: { get: () => darkTheme as Theme },
    onError: error => { throw error },
  })
  try {
    scene.update(() => Row({
      gap: 100,
      children: [
        Rect({ width: 30, height: 24, style: { fill } }),
        Rect({ width: 80, height: 40, style: { backdropEffect: { name: "glass", params: { blur: 6, tint: "#ffffff40", rim: 0.5 } } } }),
      ],
    }))
    clock.run(0)
    expect(renderedDirtyRects[0]).toBeUndefined()

    fill.set("#00ff00")
    clock.run(16)
    expect(renderedDirtyRects[1]).toEqual({ x: 0, y: 0, width: 30, height: 24 })
  } finally {
    scene.dispose()
  }
})

test("Property: OverlayManager modal Deadlock Freedom holds across randomized escape/backdrop configs", () => {
  const next = random(0xC005_DEAD)

  for (let trial = 0; trial < 40; trial++) {
    const clock = manualFrames()
    let interaction!: Parameters<Parameters<typeof createScene>[0]["connectInput"]>[0]
    let dismisses = 0
    const dismissOnBackdrop = next() < 0.5
    const dismissOnEscape = next() < 0.5
    const hasInteractiveChild = next() < 0.5

    const scene = createScene({
      ...noResources,
      viewport: () => ({ width: 200, height: 120, scale: 1 }),
      requestFrame: clock.requestFrame,
      presenter: tablePresenter(),
      connectInput(sceneInteraction) {
        interaction = sceneInteraction
        return {
          focus: new SceneFocus(
            { isFocused: () => true, focus() {}, blur() {} },
            {
              focusOrder: () => sceneInteraction.focusOrder(),
              focusAllowed: node => sceneInteraction.focusAllowed(node),
              overlayKeyDown: event => sceneInteraction.overlayKeyDown(event),
              overlayBlur: () => sceneInteraction.overlayBlur(),
              contextMenuFor: node => sceneInteraction.contextMenuFor(node),
            },
          ),
          pointer: { reconcile() {}, dispose() {} },
          viewHost: noInput().viewHost,
          openLink() {},
        }
      },
      onError(error) { throw error },
    })

    try {
      scene.update(() => Col({
        children: Overlay({
          open: true,
          modal: true,
          dismissOnBackdrop,
          dismissOnEscape,
          placement: { kind: "center" },
          width: 120,
          onDismiss: () => { dismisses++ },
          children: hasInteractiveChild
            ? Rect({ width: 60, height: 24, onClick: () => {}, accessibility: { role: "button", label: "Close" } })
            : Rect({ width: 60, height: 24, style: { fill: "#ffffff" } }),
        }),
      }))
      clock.run(0)

      const esc: KeyInputEvent = {
        key: "Escape",
        code: "Escape",
        repeat: false,
        modifiers: { alt: false, ctrl: false, meta: false, shift: false },
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true },
      }
      interaction.overlayKeyDown(esc)

      const shouldEscapeDismiss = dismissOnEscape || (!dismissOnBackdrop && !hasInteractiveChild)
      expect(dismisses).toBe(shouldEscapeDismiss ? 1 : 0)
    } finally {
      scene.dispose()
    }
  }
})

test("Property: FrameDegradationController hysteresis state machine matches oracle across random frame times", () => {
  const next = random(0xC006_DE6A)

  for (let trial = 0; trial < 100; trial++) {
    const slowFrameMs = intRange(next, 20, 50)
    const recoverFrameMs = intRange(next, 5, slowFrameMs - 1)
    const enterFrames = intRange(next, 1, 8)
    const recoverFrames = intRange(next, 1, 10)
    const ctrl = new FrameDegradationController({ slowFrameMs, recoverFrameMs, enterFrames, recoverFrames })

    let tier: "full" | "reduced" = "full"
    let slowCount = 0
    let fastCount = 0

    for (let step = 0; step < 60; step++) {
      const kind = next()
      const dt = kind < 0.08
        ? pick(next, [NaN, -5, Infinity])
        : kind < 0.42
          ? slowFrameMs + 1 + next() * 30
          : kind < 0.78
            ? Math.max(0, recoverFrameMs - 0.5 - next() * 10)
            : recoverFrameMs + next() * (slowFrameMs - recoverFrameMs)

      if (Number.isFinite(dt) && dt >= 0) {
        if (dt > slowFrameMs) {
          fastCount = 0
          slowCount++
          if (tier === "full" && slowCount >= enterFrames) {
            tier = "reduced"
            slowCount = 0
          }
        } else if (dt < recoverFrameMs) {
          slowCount = 0
          fastCount++
          if (tier === "reduced" && fastCount >= recoverFrames) {
            tier = "full"
            fastCount = 0
          }
        } else {
          slowCount = 0
          fastCount = 0
        }
      }

      expect(ctrl.recordFrame(dt)).toBe(tier)
      expect(ctrl.tier()).toBe(tier)
      expect(ctrl.isDegraded()).toBe(tier === "reduced")
    }

    // Verify reset clears state back to full.
    ctrl.reset()
    expect(ctrl.tier()).toBe("full")
    expect(ctrl.isDegraded()).toBe(false)
    if (enterFrames > 1) {
      // A single slow frame after reset must not immediately degrade.
      expect(ctrl.recordFrame(slowFrameMs + 50)).toBe("full")
    }
  }
})

test("Property: spring hitstopMs holds initial position with zero velocity before settling smoothly", () => {
  const next = random(0xC007_5709)

  for (let trial = 0; trial < 60; trial++) {
    const sampler = new AnimationSampler()
    const from = (next() - 0.5) * 400
    const delta = (next() < 0.5 ? -1 : 1) * (15 + next() * 200)
    const to = from + delta
    const responseMs = intRange(next, 80, 350)
    const dampingRatio = 0.65 + next() * 0.55
    const hitstopMs = intRange(next, 12, 60)

    const v = createAnimatedValue(from)
    v.animateTo(to, spring({ responseMs, dampingRatio, hitstopMs }))

    const start = sampler.sample(v, 0)
    expect(start.value).toBeCloseTo(from, 6)
    expect(start.velocity).toBe(0)

    const lockPoint = hitstopMs * (0.2 + next() * 0.7)
    const duringHitstop = sampler.sample(v, lockPoint)
    expect(duringHitstop.value).toBeCloseTo(from, 6)
    expect(duringHitstop.velocity).toBe(0)
    expect(duringHitstop.done).toBe(false)

    // Mid-flight sampling must remain finite and settle cleanly.
    const mid = sampler.sample(v, hitstopMs + responseMs * 0.5)
    expect(Number.isFinite(mid.value)).toBe(true)
    expect(Number.isFinite(mid.velocity)).toBe(true)

    const settled = sampler.sample(v, hitstopMs + responseMs * 14)
    expect(Number.isFinite(settled.value)).toBe(true)
    expect(Math.abs(settled.value - to)).toBeLessThan(0.5)
  }
})
