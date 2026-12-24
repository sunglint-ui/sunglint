/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import {
  ColorPicker, Field, colorPickerTriggerVariants, formatHexColor, parseHexColor,
} from "../src"

describe("ColorPicker", () => {
  test("converts hex colors cleanly including 3/4/6/8-digit hex and alpha", () => {
    const parsed = parseHexColor("#3b82f6")!
    expect(parsed).toBeDefined()
    expect(formatHexColor(parsed, false)).toBe("#3b82f6")

    const short = parseHexColor("#f0a")!
    expect(formatHexColor(short, false)).toBe("#ff00aa")

    const alpha = parseHexColor("#3b82f680")!
    expect(Math.round(alpha.a * 255)).toBe(0x80)
    expect(formatHexColor(alpha, true)).toBe("#3b82f680")
  })

  test("opens popover, edits hex input, and drags Hue/Alpha/SV controls without preset swatches", () => {
    const [color, setColor] = createSignal("#3b82f6")

    const app = render(() => (
      <Col width={320} padding={16}>
        <Field label="Brand Accent">
          <ColorPicker
            width={180}
            showAlpha
            value={color()}
            onChange={setColor}
          />
        </Field>
      </Col>
    ))
    try {
      const trigger = app.getByRole("combobox", { name: "Brand Accent" })
      expect(trigger.value).toBe("#3b82f6")
      expect(trigger.expanded).toBe(false)

      // Open popover (no preset swatch buttons)
      expect(app.click(trigger)).toBe(true)
      expect(app.getByRole("combobox", { name: "Brand Accent" }).expanded).toBe(true)
      expect(app.queryAllByRole("button")).toHaveLength(0)

      // Click hue bar at left (red) -> changes color from blue
      const hueSlider = app.getByRole("slider", { name: "Hue" })
      expect(app.click({ x: hueSlider.bounds.x + 1, y: hueSlider.bounds.y + hueSlider.bounds.height / 2 })).toBe(true)
      expect(color()).not.toBe("#3b82f6")

      // Type a custom hex color directly
      const hexInput = app.getByRole("textbox", { name: "Hex color" })
      expect(app.click(hexInput)).toBe(true)
      expect(app.pressKey("a", { metaKey: true })).toBe(true)
      expect(app.typeText("#ff6600")).toBe(true)
      expect(color()).toBe("#ff6600")

      // Drag alpha slider to roughly 50% -> produces 8-digit hex with alpha < ff
      const alphaSlider = app.getByRole("slider", { name: "Opacity" })
      const alphaMid = { x: alphaSlider.bounds.x + alphaSlider.bounds.width * 0.5, y: alphaSlider.bounds.y + alphaSlider.bounds.height / 2 }
      expect(app.click(alphaMid)).toBe(true)
      expect(color().length).toBe(9)
      expect(color().startsWith("#ff6600")).toBe(true)

      // Drag SV plane to bottom-left (black) -> #000000xx
      const svPlane = app.getByRole("slider", { name: "Saturation and brightness" })
      expect(app.click({ x: svPlane.bounds.x + 0.1, y: svPlane.bounds.y + svPlane.bounds.height - 0.1 })).toBe(true)
      expect(color().startsWith("#000000")).toBe(true)

      // Escape dismisses popover
      expect(app.pressKey("Escape")).toBe(true)
      expect(app.getByRole("combobox", { name: "Brand Accent" }).expanded).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <ColorPicker
          ariaLabel="Accent"
          value="#3b82f6"
          class="rounded-full bg-panel border border-accent text-accent"
          classList={{ "bg-emerald-500 text-white": active() }}
        />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const trigger = root.children[0]
    const triggerProps = () => trigger.spec.props as Record<string, any>
    expect(triggerProps().style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(triggerProps().style.fill).toBe("panel")
    expect(triggerProps().style.border).toEqual({ width: 1, color: "accent" })
    expect((trigger.children[1].spec.props as Record<string, any>).color).toBe("accent")

    setActive(true)
    expect(triggerProps().style.fill).toBe("emerald-500")
    expect((trigger.children[1].spec.props as Record<string, any>).color).toBe("white")
    expect(colorPickerTriggerVariants({ size: "sm" })).toBeDefined()
  })
})
