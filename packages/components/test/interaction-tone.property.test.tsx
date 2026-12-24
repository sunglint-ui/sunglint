/** @jsxImportSource @sunglint/ui */
/** Invariant CA-2: hover and press stay visible, and never fade a fill towards the page. */
import { describe, expect, test } from "bun:test"
import { Glob } from "bun"
import { colorChannels, Rect, type RawColor } from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { createTheme } from "@sunglint/tailwind"
import { Button, type ButtonVariant } from "../src"
import { chartLegendItemVariants } from "../src/chart/primitives"
import { checkboxIndicatorVariants } from "../src/checkbox"
import { colorPickerTriggerVariants } from "../src/color-picker"
import { datePickerTriggerVariants } from "../src/date-picker"
import { fileDropzoneVariants, fileInputVariants } from "../src/file-input"
import { radioIndicatorVariants } from "../src/radio-group"
import { selectTriggerVariants } from "../src/select"
import { switchTrackVariants } from "../src/switch"
import { contrastRatio } from "../../tailwind/src/theme/contrast"
import { chromaticFamilies, grayFamilies } from "../../tailwind/src/theme/colors"

const modes = ["light", "dark"] as const
const modeProbe = cva("bg-s0 dark:bg-s1")

function buttonStyle(variant: ButtonVariant): Record<string, any> {
  const tree = new FineTree(() => {}, () => {})
  tree.mount(() => <Button variant={variant}>Action</Button>)
  return ((tree.root.children[0] as HostNode).spec.props as Record<string, any>).style
}

function classStyle(classes: string): Record<string, any> {
  const tree = new FineTree(() => {}, () => {})
  tree.mount(() => <Rect class={classes} />)
  return ((tree.root.children[0] as HostNode).spec.props as Record<string, any>).style
}

/** Source-over of a paint name on an opaque backdrop. */
function composite(top: RawColor | undefined, under: number[]): number[] {
  if (top === undefined) return under
  const [r, g, b, a] = colorChannels(top)
  return [r, g, b].map((channel, i) => channel * a + under[i]! * (1 - a))
}

const distance = (a: number[], b: number[]) => Math.max(...a.map((channel, i) => Math.abs(channel - b[i]!)))

describe("interaction tones", () => {
  test("every boxed Button variant changes on hover and press, over every surface step", () => {
    for (const variant of ["default", "secondary", "outline", "ghost", "destructive"] as const) {
      const style = buttonStyle(variant)
      for (const base of grayFamilies) {
        for (const mode of modes) {
          const { colors } = createTheme({ base }, mode)
          const paint = (name: string | undefined) => name === undefined ? undefined : colors[name.split("/")[0]!]
          for (const surface of ["s0", "s1", "s2", "s3"]) {
            const page = composite(colors[surface], [0, 0, 0])
            const look = (state: Record<string, any>) => [
              composite(paint(state.fill ?? style.fill), page),
              composite(paint(state.borderColor ?? style.border?.color), page),
            ].flat()
            for (const state of ["hover", "pressed"]) {
              const moved = distance(look(style), look(style[state]))
              expect({ variant, base, mode, surface, state, visible: moved > 0.01 })
                .toEqual({ variant, base, mode, surface, state, visible: true })
            }
          }
        }
      }
    }
  })

  test("every other restyled recipe visibly changes on hover", () => {
    // `dark:` classes resolve at mount, so judge the recipes against the mode the host is in.
    const mode = classStyle(modeProbe({})).fill === "s1" ? "dark" : "light"
    const { colors } = createTheme({}, mode)
    const paint = (name: string | undefined) => {
      if (name === undefined) return undefined
      const [role, alpha] = name.split("/")
      const [r, g, b, a] = colorChannels(colors[role!]!)
      const hex = [r, g, b, alpha === undefined ? a : a * Number(alpha) / 100]
      return `#${hex.map(channel => Math.round(channel * 255).toString(16).padStart(2, "0")).join("")}` as RawColor
    }
    const recipes = {
      select: selectTriggerVariants({}),
      date: datePickerTriggerVariants({}),
      color: colorPickerTriggerVariants({}),
      file: fileInputVariants({}),
      dropzone: fileDropzoneVariants({}),
      legend: chartLegendItemVariants({}),
      checkbox: checkboxIndicatorVariants({ checked: false }),
      checkboxInvalid: checkboxIndicatorVariants({ checked: false, invalid: true }),
      checkboxChecked: checkboxIndicatorVariants({ checked: true }),
      radio: radioIndicatorVariants({ selected: false }),
      radioInvalid: radioIndicatorVariants({ selected: false, invalid: true }),
      switchOn: switchTrackVariants({ checked: true }),
      switchOff: switchTrackVariants({ checked: false }),
    }
    for (const [recipe, classes] of Object.entries(recipes)) {
      const style = classStyle(classes)
      for (const surface of ["s0", "s1", "s2", "s3"]) {
        const page = composite(colors[surface], [0, 0, 0])
        const look = (state: Record<string, any>) => [
          composite(paint(state.fill ?? style.fill), page),
          (style.border?.width ?? 0) > 0 ? composite(paint(state.borderColor ?? style.border.color), page) : page,
        ].flat()
        const visible = distance(look(style), look(style.hover ?? {})) > 0.01
        expect({ recipe, mode, surface, visible }).toEqual({ recipe, mode, surface, visible: true })
      }
    }
  })

  test("an explicit link overrides a derived tone", () => {
    expect(createTheme({ links: { accentHover: "#123456" } }, "light").colors.accentHover).toBe("#123456")
  })

  test("solid fills move away from their text colour, so contrast never drops", () => {
    for (const family of chromaticFamilies) {
      for (const mode of modes) {
        const linked = createTheme({ links: { accent: "#b4541a" } }, mode)
        for (const theme of [createTheme({ accent: family, danger: family }, mode), linked]) {
          const { colors } = theme
          for (const [fill, on] of [["accent", "onAccent"], ["danger", "onDanger"]] as const) {
            const rest = contrastRatio(colors[on]!, colors[fill]!)
            const hover = contrastRatio(colors[on]!, colors[`${fill}Hover`]!)
            const active = contrastRatio(colors[on]!, colors[`${fill}Active`]!)
            expect(hover).toBeGreaterThan(rest)
            expect(active).toBeGreaterThan(hover)
          }
        }
      }
    }
  })

  test("component sources use no opaque grey or faded fill for hover and press", async () => {
    const root = new URL("../src/", import.meta.url).pathname
    const offenders: string[] = []
    for await (const file of new Glob("**/*.{ts,tsx}").scan(root)) {
      const source = await Bun.file(root + file).text()
      // Allowed: the darker step of a filled control (s3, or s1 above s0 in dark) and the pressed tint of a white one.
      for (const match of source.matchAll(/(?<!dark:)hover:bg-(?:s\d|surface|panel)(?:\/\d+)?|(?:hover|active):bg-(?:accent|danger|track)\/(?:[5-9]\d)/g)) {
        if (match[0] !== "hover:bg-s3") offenders.push(`${file}: ${match[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
