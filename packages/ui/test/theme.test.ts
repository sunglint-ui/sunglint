import { expect, test } from "bun:test"
import {
  Col, Rect, ThemeContext, fallbackTheme, mixColors, parseColorName, rawColor, resolveThemeColor, signal, withAlpha,
  type Color, type PaintColor, type RawColor, type Theme,
} from "../src"
import { createScene } from "../src/host"
import { testDark, testLight } from "./themes"
import { focusInput, noResources, noop } from "./harness"

test("paint names resolve with alpha, transparency and raw colours", () => {
  expect(resolveThemeColor(testLight, "red/50")).toBe("#e7000b80")
  expect(resolveThemeColor(testLight, "shadow/12")).toBe("#0000001f")
  expect(resolveThemeColor(testLight, "transparent")).toBe("#00000000")
  expect(resolveThemeColor(testLight, rawColor("#123456"))).toBe("#123456")
  expect(() => resolveThemeColor(testLight, "red/150" as PaintColor)).toThrow("Unknown theme color: red/150")
  expect(() => resolveThemeColor(testLight, "--missing")).toThrow("Unknown theme color: --missing")
  expect(rawColor("#12" as Color)).toBe("#12" as RawColor)
  // A cached table belongs to one theme object, so a changed table resolves afresh.
  const recoloured: Theme = { ...testLight, colors: { ...testLight.colors, red: "#00ff00" } }
  expect(resolveThemeColor(recoloured, "red/50")).toBe("#00ff0080")
})

test("app colours are ordinary names in the table", () => {
  const theme: Theme = { ...testLight, colors: { ...testLight.colors, "--status": "#1a7f371f" } }
  expect(resolveThemeColor(theme, "--status")).toBe("#1a7f371f")
  // Alpha multiplies an alpha the colour already has.
  expect(resolveThemeColor(theme, "--status/50")).toBe("#1a7f3710")
})

test("the fallback theme defines the names ui paints with", () => {
  for (const name of ["background", "border", "text", "accent", "selection", "highlight", "backdrop"] as const) {
    expect(resolveThemeColor(fallbackTheme, name)).toMatch(/^#[0-9a-f]{6,8}$/)
  }
  expect(fallbackTheme.mode).toBe("dark")
})

test("colour helpers", () => {
  expect(parseColorName("green-100/12")).toEqual({ name: "green-100", alpha: 0.12 })
  expect(parseColorName("surface")).toEqual({ name: "surface", alpha: 1 })
  expect(parseColorName("surface/x")).toBeUndefined()
  expect(withAlpha("#ff0000", 0.5)).toBe("#ff000080" as RawColor)
  expect(mixColors("#000000", "#ffffff", 0.5)).toBe("#808080ff" as RawColor)
})

test("a nested ThemeContext.Provider overrides rendered colours and canvas.theme for its subtree", () => {
  const rootTheme = signal<Theme>(testLight)
  const subtreeTheme = signal<Theme>(testDark)
  const seenOuter: { mode: string; accent: string }[] = []
  const seenInner: { mode: string; accent: string }[] = []

  let pending: ((now: number) => void) | undefined
  let time = 0
  const scene = createScene({
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    ...noResources,
    connectInput: interaction => ({ ...focusInput(interaction), pointer: { reconcile: noop, dispose: noop } }),
    theme: rootTheme,
    onError(error) { throw error },
  })
  const frame = () => {
    const callback = pending
    pending = undefined
    callback?.(time += 16)
  }

  scene.update(() => Col({
    children: [
      Rect({
        width: 40, height: 20,
        draw(canvas) { seenOuter.push({ mode: canvas.theme.mode, accent: canvas.resolveColor("accent") }) },
      }),
      ThemeContext.Provider({
        value: subtreeTheme,
        get children() {
          return Rect({
            width: 40, height: 20,
            draw(canvas) { seenInner.push({ mode: canvas.theme.mode, accent: canvas.resolveColor("accent") }) },
          })
        },
      }),
    ],
  }))
  frame()

  expect(seenOuter).toEqual([{ mode: "light", accent: resolveThemeColor(testLight, "accent") }])
  expect(seenInner).toEqual([{ mode: "dark", accent: resolveThemeColor(testDark, "accent") }])

  // Updating the nested theme signal repaints ONLY the nested subtree with the new colour.
  const customSubtree: Theme = { ...testDark, colors: { ...testDark.colors, accent: "#12ab34" } }
  subtreeTheme.set(customSubtree)
  frame()
  expect(seenOuter).toHaveLength(1)
  expect(seenInner).toEqual([
    { mode: "dark", accent: resolveThemeColor(testDark, "accent") },
    { mode: "dark", accent: "#12ab34" },
  ])

  scene.dispose()
})
