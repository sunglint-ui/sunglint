/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Slider, sliderVariants } from "../src"

describe("Slider", () => {
  test("single slider updates via pointer drag and keyboard stepping with decimal step precision", () => {
    const [val, setVal] = createSignal(0.5)
    const committed: (number | [number, number])[] = []

    const app = render(() => (
      <Slider
        ariaLabel="Opacity"
        min={0}
        max={1}
        step={0.1}
        value={val()}
        onChange={setVal}
        onCommit={v => committed.push(v)}
        width={224}
      />
    ))
    try {
      const slider = app.getByRole("slider", { name: "Opacity" })
      expect(slider.value).toBe(0.5)

      // Click near 70% of usable track (inset 12, usable 200 -> x = 12 + 140 = 152)
      app.click({ x: 152, y: 14 })
      expect(val()).toBe(0.7)
      expect(committed.at(-1)).toBe(0.7)

      // ArrowRight steps cleanly by +0.1 without float drift (0.8, not 0.7999999999)
      app.pressKey("ArrowRight")
      expect(val()).toBe(0.8)

      // ArrowLeft steps down by -0.1
      app.pressKey("ArrowLeft")
      expect(val()).toBe(0.7)

      // Home / End jump to bounds
      app.pressKey("Home")
      expect(val()).toBe(0)
      app.pressKey("End")
      expect(val()).toBe(1)
    } finally {
      app.unmount()
    }
  })

  test("range slider supports dual thumbs, prevents crossing with minStepsBetweenThumbs, and switches thumbs with Tab", () => {
    const [range, setRange] = createSignal<[number, number]>([20, 80])

    const app = render(() => (
      <Slider
        ariaLabel="Price"
        min={0}
        max={100}
        step={10}
        minStepsBetweenThumbs={1}
        value={range()}
        onChange={setRange}
        width={224}
      />
    ))
    try {
      const minThumb = app.getByRole("slider", { name: "Price minimum" })
      const maxThumb = app.getByRole("slider", { name: "Price maximum" })
      expect(minThumb.value).toBe(20)
      expect(maxThumb.value).toBe(80)

      // Click at 30% -> moves nearest thumb (min: 20 -> 30)
      app.click({ x: 12 + 60, y: 14 })
      expect(range()).toEqual([30, 80])

      // Click at 90% -> moves nearest thumb (max: 80 -> 90)
      app.click({ x: 12 + 180, y: 14 })
      expect(range()).toEqual([30, 90])

      // Tab into slider -> focuses min thumb (0), ArrowRight increments min (30 -> 40)
      app.pressKey("ArrowLeft") // currently focused thumb is 1 (max): 90 -> 80
      expect(range()).toEqual([30, 80])

      // Shift+Tab switches back from thumb 1 to thumb 0 inside the slider
      app.pressKey("Tab", { shiftKey: true })
      app.pressKey("End") // attempts to push min to 100, clamped to max - minGap (80 - 10 = 70)
      expect(range()).toEqual([70, 80])

      // Tab switches forward from thumb 0 to thumb 1
      app.pressKey("Tab")
      app.pressKey("Home") // attempts to push max to 0, clamped to min + minGap (70 + 10 = 80)
      expect(range()).toEqual([70, 80])
    } finally {
      app.unmount()
    }
  })

  test("vertical slider maps bottom to min and top to max and respects disabled", () => {
    const [gain, setGain] = createSignal(50)
    const [disabled, setDisabled] = createSignal(false)

    const app = render(() => (
      <Slider
        ariaLabel="Gain"
        orientation="vertical"
        min={0}
        max={100}
        step={5}
        showTicks
        value={gain()}
        disabled={disabled()}
        onChange={setGain}
        height={224}
      />
    ))
    try {
      const slider = app.getByRole("slider", { name: "Gain" })
      expect(slider.bounds.width).toBe(28)
      expect(slider.bounds.height).toBe(224)

      // Top of track (y = 12) -> 100
      app.click({ x: 14, y: 12 })
      expect(gain()).toBe(100)

      // Bottom of track (y = 212) -> 0
      app.click({ x: 14, y: 212 })
      expect(gain()).toBe(0)

      // 75% from bottom (y = 12 + 0.25 * 200 = 62) -> 75
      app.click({ x: 14, y: 62 })
      expect(gain()).toBe(75)

      // Disabled ignores input
      setDisabled(true)
      app.flush()
      app.click({ x: 14, y: 12 })
      app.pressKey("ArrowUp")
      expect(gain()).toBe(75)
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <Slider
          ariaLabel="Styled slider"
          value={40}
          class="w-48 h-9 text-emerald-500 bg-panel rounded-full"
          classList={{ "border border-emerald-500": active() }}
        />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const sliderNode = root.children[0]
    const sProps = () => sliderNode.spec.props as Record<string, any>
    expect(sProps().width).toBe(192)
    expect(sProps().height).toBe(36)
    expect(sProps().style.fill).toBe("panel")
    setActive(true)
    expect(sProps().style.border).toEqual({ width: 1, color: "emerald-500" })
    expect(sliderVariants({ state: "dragging" })).toBeDefined()
  })
})
