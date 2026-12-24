/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Rect, Row, Text, createEffect, createSignal, interact, type AccessibilityAction, type AccessibilityNode } from "../src/index"
import { createScene, type Batch } from "../src/host"
import { lightTheme } from "../../tailwind/src"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"

function setupScene() {
  let batches: readonly Batch[] = []
  let a11yNodes: readonly AccessibilityNode[] = []
  let pending: ((now: number) => void) | undefined
  let input!: HeadlessInput
  const size = { width: 320, height: 120, scale: 1 }
  const scene = createScene({
    ...headlessResources(),
    text: headlessText,
    theme: { get: () => lightTheme },
    viewport: () => size,
    requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
    connectInput(next) { return input = new HeadlessInput(next, () => size, headlessText, () => {}) },
    onAccessibility(nodes) { a11yNodes = nodes },
    presenter: {
      render(frame) {
        batches = frame.batches
        return { instanceWrites: 0, orderWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: frame.batches.length }
      },
      dispose() {},
    },
    onError(error) { throw error },
  })
  const tick = (now = 0) => { const cb = pending; pending = undefined; cb?.(now) }
  return {
    scene,
    tick,
    get batches() { return batches },
    get a11y() { return a11yNodes },
    get input() { return input },
    dispatchA11y(action: AccessibilityAction) {
      return scene.performAccessibility(action)
    },
  }
}

describe("InteractionTarget.setAria invariants (Phase 1)", () => {
  test("setAria before target.on('click') still synthesizes working accessibility.onPress", () => {
    const env = setupScene()
    let clicks = 0
    const ctrl = interact((target) => {
      // Deliberately publish ARIA BEFORE subscribing to click/pointerdown
      target.setAria({ role: "button", label: "Early Aria" })
      return target.on("click", () => { clicks++ })
    })

    try {
      env.scene.update(() => <Row width={100} height={32} interact={ctrl} />)
      env.tick(0)
      const nodes = env.a11y
      const btn = nodes.find(n => n.role === "button" && n.label === "Early Aria")
      expect(btn).toBeDefined()
      expect(btn!.pressable).toBe(true)

      expect(env.dispatchA11y({ id: btn!.id, action: "press" })).toBe(true)
      expect(clicks).toBe(1)
    } finally {
      env.scene.dispose()
    }
  })

  test("explicit onPress, onAdjust, onSetValue, step, level, and liveRegion pass through setAria", () => {
    const env = setupScene()
    let pressed = 0
    const adjusts: Array<-1 | 1> = []
    const setVals: Array<string | number> = []

    const sliderCtrl = interact((target) => {
      target.setAria({
        role: "slider",
        label: "Volume",
        valuemin: 0,
        valuemax: 100,
        valuenow: 50,
        step: 5,
        liveRegion: "polite",
        onPress: () => { pressed++ },
        onAdjust: (dir) => { adjusts.push(dir) },
        onSetValue: (val) => { setVals.push(val) },
      })
    })

    try {
      env.scene.update(() => <Rect width={160} height={24} interact={sliderCtrl} />)
      env.tick(0)
      const slider = env.a11y.find(n => n.role === "slider" && n.label === "Volume")
      expect(slider).toBeDefined()
      expect(slider!.min).toBe(0)
      expect(slider!.max).toBe(100)
      expect(slider!.value).toBe(50)
      expect(slider!.step).toBe(5)
      expect(slider!.liveRegion).toBe("polite")
      expect(slider!.adjustable).toBe(true)
      expect(slider!.pressable).toBe(true)

      expect(env.dispatchA11y({ id: slider!.id, action: "increment" })).toBe(true)
      expect(env.dispatchA11y({ id: slider!.id, action: "decrement" })).toBe(true)
      expect(env.dispatchA11y({ id: slider!.id, action: "setValue", value: 75 })).toBe(true)
      expect(env.dispatchA11y({ id: slider!.id, action: "press" })).toBe(true)

      expect(adjusts).toEqual([1, -1])
      expect(setVals).toEqual([75])
      expect(pressed).toBe(1)
    } finally {
      env.scene.dispose()
    }
  })

  test("JSX accessibility={false} suppresses setAria and explicit accessibility overrides setAria", () => {
    const env = setupScene()
    const ctrl = interact((target) => {
      target.setAria({ role: "button", label: "From Interact" })
    })

    try {
      env.scene.update(() => (
        <Row width={200} height={40}>
          <Rect width={50} height={32} accessibility={false} interact={ctrl} />
          <Rect width={50} height={32} accessibility={{ role: "checkbox", label: "Explicit Override", checked: true }} interact={ctrl} />
        </Row>
      ))
      env.tick(0)
      const nodes = env.a11y
      expect(nodes.find(n => n.label === "From Interact")).toBeUndefined()
      const cb = nodes.find(n => n.role === "checkbox" && n.label === "Explicit Override")
      expect(cb).toBeDefined()
      expect(cb!.checked).toBe(true)
    } finally {
      env.scene.dispose()
    }
  })

  test("toggling disabled via setAria updates disabled: paint state and group-disabled descendants", () => {
    const env = setupScene()
    const [disabled, setDisabled] = createSignal(false)
    let updateTarget: ((d: boolean) => void) | undefined

    const ctrl = interact((target) => {
      const sync = (d: boolean) => target.setAria({ role: "button", label: "Toggleable", disabled: d })
      updateTarget = sync
      sync(disabled())
      return () => { updateTarget = undefined }
    })

    try {
      env.scene.update(() => {
        createEffect(() => {
          const d = disabled()
          updateTarget?.(d)
        })
        return (
          <Row
            width={100}
            height={32}
            hoverGroup
            style={{ fill: "accent", disabled: { fill: "panel", opacity: 0.5 } }}
            interact={ctrl}
          >
            <Text text="Go" accessibility={false} color="onAccent" groupDisabled={{ color: "disabledText" }} />
          </Row>
        )
      })
      env.tick(0)
      expect(env.batches.find(b => b.composition?.opacity !== undefined)?.composition?.opacity ?? 1).toBe(1)

      setDisabled(true)
      env.tick(16)
      env.tick(32)
      expect(env.batches.find(b => b.composition?.opacity !== undefined)?.composition?.opacity).toBeCloseTo(0.5, 4)
      const node = env.a11y.find(n => n.label === "Toggleable")
      expect(node?.disabled).toBe(true)
    } finally {
      env.scene.dispose()
    }
  })
})
