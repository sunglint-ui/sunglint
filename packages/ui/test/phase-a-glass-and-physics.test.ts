import { expect, test } from "bun:test"
import {
  Col, FrameDegradationController, Overlay, Rect, builtinBlurShader, builtinGlassShader, createAnimatedValue,
  createSignal, signal, spring,
} from "../src"
import {
  AnimationSampler, Composition, Compositor, SceneFocus, createScene, isBackdrop,
  quadRecordWords, samplesContentBackdrop,
  type KeyInputEvent,
} from "../src/host"
import { manualFrames, noInput, noResources, tablePresenter } from "./harness"

function testClock() {
  const scheduled = new Map<number, () => void>()
  let nextId = 1
  const origSet = globalThis.setTimeout
  const origClear = globalThis.clearTimeout
  globalThis.setTimeout = ((fn: () => void) => {
    const id = nextId++
    scheduled.set(id, fn)
    return id as unknown as ReturnType<typeof setTimeout>
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id: number) => {
    scheduled.delete(id)
  }) as unknown as typeof clearTimeout
  return {
    pendingCount: () => scheduled.size,
    flushAll() {
      const fns = [...scheduled.values()]
      scheduled.clear()
      for (const fn of fns) fn()
    },
    restore() {
      globalThis.setTimeout = origSet
      globalThis.clearTimeout = origClear
    },
  }
}

test("Compositor sampleThroughOpacity walks nested translucent parents and modulates backdrop opacity", () => {
  const area = { x: 0, y: 0, width: 100, height: 100 }
  const outer = new Composition(() => area)
  const inner = new Composition(() => area)
  outer.configure(undefined, 0.5)
  inner.configure(outer, 0.5)

  const batch: Batch = {
    start: 0,
    count: 1,
    composition: inner,
    backdrop: { sigma: 10, sampleThroughOpacity: true, measure: () => area },
  }
  expect(samplesContentBackdrop([batch])).toBe(true)

  const plan = new Compositor().plan([batch], { width: 100, height: 100, pixelWidth: 100, pixelHeight: 100 })
  const backdropCmd = plan.commands.find(isBackdrop)
  expect(backdropCmd).toBeDefined()
  expect(backdropCmd!.opacity).toBeCloseTo(0.25, 5)
  expect(plan.commands.length).toBe(1)

  // Any zero-opacity ancestor culls the backdrop.
  outer.configure(undefined, 0)
  expect(samplesContentBackdrop([batch])).toBe(false)
})

test("ViewRecorder binds backdropEffect shaders on any box host, emits backdrop before shadow/fill/children, and preserves sampleThroughOpacity", () => {
  const clock = manualFrames()
  let latestBatches: readonly Batch[] = []
  const uniformFloats = new Float32Array(32)
  const scene = createScene({
    ...noResources,
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter: {
      render({ tables, batches }) {
        latestBatches = batches
        tables.uniforms?.flush((data, offset, length) => {
          uniformFloats.set(new Float32Array(data, offset, length / 4), offset / 4)
        }, true)
        return { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: batches.length }
      },
      dispose() {},
    },
    connectInput: noInput,
    onError(error) { throw error },
  })
  try {
    scene.update(() => Col({
      children: [
        Rect({
          width: 80,
          height: 30,
          style: {
            radius: 10,
            backdropEffect: {
              name: "glass",
              params: {
                blur: 16,
                refraction: 16,
                vibrancy: 1.5,
                rim: 1,
                tint: "#ffffff80",
                spotX: 0.5,
                spotY: 0.25,
                spotIntensity: 0.8,
              },
            },
          },
        }),
        Col({
          width: 80,
          height: 30,
          style: {
            backdropEffect: { name: "blur", params: { blur: 8 } },
            shadow: { color: "#00000040", blur: 12, offsetY: 4 },
            fill: "#ffffff40",
          },
          children: Rect({ width: 20, height: 10, style: { fill: "#111111" } }),
        }),
      ],
    }))
    clock.run(0)
    expect(latestBatches[0].shader).toBe(builtinGlassShader.id)
    expect(latestBatches[0].backdrop?.sigma).toBe(16)
    expect(latestBatches[0].backdrop?.maxDisplacement).toBe(40)
    // Container emits backdrop before its own outer shadow, fill, and child draws (zero shadow/child self-refraction).
    expect(latestBatches[1].shader).toBe(builtinBlurShader.id)
    expect(latestBatches[1].backdrop?.sigma).toBe(8)
    expect(latestBatches[1].backdrop?.maxDisplacement).toBe(0)
    expect(latestBatches.slice(2).some(batch => !batch.backdrop)).toBe(true)
    // Glass uniform words: tint[0..3], refraction[4], vibrancy[5], rim[6], spotX[7], spotY[8], spotIntensity[9]
    expect(uniformFloats[4]).toBeCloseTo(16, 4)
    expect(uniformFloats[5]).toBeCloseTo(1.5, 4)
    expect(uniformFloats[6]).toBeCloseTo(1, 4)
    expect(uniformFloats[7]).toBeCloseTo(0.5, 4)
    expect(uniformFloats[8]).toBeCloseTo(0.25, 4)
    expect(uniformFloats[9]).toBeCloseTo(0.8, 4)
  } finally {
    scene.dispose()
  }

  // A box host with BOTH shadow and backdropEffect at opacity < 1 still samples the underlying scene via sampleThroughOpacity,
  // and elides all backdrop passes at opacity === 0.
  const opacity = signal(0)
  let opacityBatches: readonly Batch[] = []
  const opClock = manualFrames()
  const opScene = createScene({
    ...noResources,
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    requestFrame: opClock.requestFrame,
    presenter: {
      render({ batches }) {
        opacityBatches = batches
        return { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: batches.length }
      },
      dispose() {},
    },
    connectInput: noInput,
    onError(error) { throw error },
  })
  const compositor = new Compositor()
  const viewport = { width: 200, height: 100, pixelWidth: 200, pixelHeight: 100 }
  try {
    opScene.update(() => Col({
      width: 120,
      height: 60,
      opacity,
      style: {
        radius: 12,
        shadow: { color: "#00000050", blur: 16, offsetY: 6 },
        backdropEffect: { name: "glass", params: { blur: 6 } },
        fill: "#ffffff30",
      },
      children: Rect({ width: 40, height: 20, style: { fill: "#222222" } }),
    }))
    opClock.run(0)
    const hiddenPlan = compositor.plan(opacityBatches, viewport)
    expect(hiddenPlan.commands).toHaveLength(0)
    hiddenPlan.commit()

    opacity.set(0.5)
    opClock.run(16)
    expect(samplesContentBackdrop(opacityBatches)).toBe(true)
    const halfPlan = compositor.plan(opacityBatches, viewport)
    const backdropCmd = halfPlan.commands.find(isBackdrop)
    expect(backdropCmd?.opacity).toBe(0.5)
    halfPlan.commit()
  } finally {
    opScene.dispose()
  }
})

test("FrameDegradationController uses hysteresis against single-frame spikes and recovers cleanly", () => {
  const ctrl = new FrameDegradationController({ slowFrameMs: 33, enterFrames: 4, recoverFrameMs: 20, recoverFrames: 3 })
  expect(ctrl.tier()).toBe("full")
  expect(ctrl.recordFrame(50)).toBe("full")
  expect(ctrl.recordFrame(12)).toBe("full") // fast frame resets slow streak
  expect(ctrl.recordFrame(45)).toBe("full")
  expect(ctrl.recordFrame(45)).toBe("full")
  expect(ctrl.recordFrame(45)).toBe("full")
  expect(ctrl.recordFrame(45)).toBe("reduced")

  // Intermediate frames in [20, 33] reset fast recovery streak.
  expect(ctrl.recordFrame(10)).toBe("reduced")
  expect(ctrl.recordFrame(25)).toBe("reduced")
  expect(ctrl.recordFrame(10)).toBe("reduced")
  expect(ctrl.recordFrame(10)).toBe("reduced")
  expect(ctrl.recordFrame(10)).toBe("full")
})

test("Spring hitstopMs and AnimatedValue.hitstop clamp velocity before releasing smoothly", () => {
  const sampler = new AnimationSampler()
  const v = createAnimatedValue(0)
  v.animateTo(100, spring({ responseMs: 200, dampingRatio: 0.9, hitstopMs: 40 }))

  expect(sampler.sample(v, 0).value).toBe(0)
  const clamped = sampler.sample(v, 25)
  expect(clamped.value).toBe(0)
  expect(clamped.velocity).toBe(0)

  const released = sampler.sample(v, 70)
  expect(released.value).toBeGreaterThan(0)
  expect(released.velocity).toBeGreaterThan(0)

  // Mid-flight hitstop() clamps velocity at current position.
  const atPause = sampler.sample(v, 70).value
  v.hitstop(30)
  const locked1 = sampler.sample(v, 80)
  expect(locked1.value).toBeCloseTo(atPause, 4)
  expect(locked1.velocity).toBe(0)
  const resumed = sampler.sample(v, 130)
  expect(resumed.value).toBeGreaterThan(atPause)
})

test("OverlayManager enforces deadlock freedom for trapped empty modals while keeping interactive escape guard", () => {
  const clock = manualFrames()
  let focus!: SceneFocus
  let interaction!: Parameters<Parameters<typeof createScene>[0]["connectInput"]>[0]
  let dismisses = 0
  const [hasInteractive, setHasInteractive] = createSignal(false)

  const scene = createScene({
    ...noResources,
    viewport: () => ({ width: 200, height: 120, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter: tablePresenter(),
    connectInput(sceneInteraction) {
      interaction = sceneInteraction
      focus = new SceneFocus(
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
        dismissOnBackdrop: false,
        dismissOnEscape: false,
        placement: { kind: "center" },
        width: 120,
        onDismiss: () => { dismisses++ },
        get children() {
          return hasInteractive()
            ? Rect({ width: 60, height: 24, onClick: () => {}, accessibility: { role: "button", label: "Close" } })
            : Rect({ width: 60, height: 24, style: { fill: "#ffffff" } })
        },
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
    // Empty modal with both dismissOnBackdrop=false and dismissOnEscape=false must still yield to Escape.
    interaction.overlayKeyDown({ ...esc })
    expect(dismisses).toBe(1)

    // With an interactive control present, explicit dismissOnEscape=false is preserved.
    setHasInteractive(true)
    clock.run(16)
    interaction.overlayKeyDown({ ...esc })
    expect(dismisses).toBe(1)
  } finally {
    scene.dispose()
  }
})
