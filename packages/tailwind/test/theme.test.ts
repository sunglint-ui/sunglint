import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import { Col, Rect, createRenderEffect, signal, useContext, type Child, type Theme } from "@sunglint/ui"
import { SceneFocus, ThemeContext, createComponent, createScene } from "@sunglint/ui/host"
import {
  checkTheme, compositeOver, contrastRatio, createTheme, darkTheme, defaultThemeConfig, generateScale, lightTheme,
  relativeLuminance, steps, tailwindColors,
} from "../src"

const step = (family: keyof typeof tailwindColors, value: number) => tailwindColors[family][steps.indexOf(value as never)]

const tailwindLight = createTheme(defaultThemeConfig, "light")
const tailwindDark = createTheme(defaultThemeConfig, "dark")

test("bundling the public theme entry never resolves compiler dependencies", async () => {
  const compilerImports: string[] = []
  const built = await Bun.build({
    entrypoints: [fileURLToPath(import.meta.resolve("@sunglint/tailwind"))],
    target: "browser",
    plugins: [{
      name: "check-runtime-dependencies",
      setup(builder) {
        builder.onResolve({ filter: /^(?:@babel\/|tailwindcss(?:\/|$)|postcss(?:\/|$)|colorjs\.io(?:\/|$)|magic-string(?:\/|$))/ }, ({ path }) => {
          compilerImports.push(path)
          return { path, external: true }
        })
      },
    }],
  })
  expect(built.success).toBe(true)
  expect(compilerImports).toEqual([])
})

test("numbered family colours are stable across modes and support explicit mirroring", () => {
  expect(tailwindLight.colors["red-500"]).toBe(step("red", 500))
  expect(tailwindLight.colors["red-50"]).toBe(step("red", 50))
  expect(tailwindDark.colors["red-50"]).toBe(step("red", 50))
  expect(tailwindDark.colors["red-700"]).toBe(step("red", 700))
  expect(createTheme({ mirrorScales: true }, "dark").colors["red-50"]).toBe(step("red", 950))
  expect(tailwindDark.colors["red-500"]).toBe(step("red", 500))
  // The accent and base aliases follow the theme's families, mirrored the same way.
  expect(tailwindLight.colors["accent-100"]).toBe(step("blue", 100))
  expect(tailwindDark.colors["base-100"]).toBe(step("zinc", 900))
  expect(createTheme({ accent: "violet" }, "light").colors["accent-600"]).toBe(step("violet", 600))
  expect(tailwindLight.colors.white).toBe("#ffffff")
  expect(tailwindDark.colors.white).toBe("#ffffff")
})

test("roles follow the step table for the base and accent families", () => {
  const stone = createTheme({ base: "stone", accent: "emerald" }, "light")
  expect(stone.colors).toMatchObject({
    background: step("stone", 50), surface: "#ffffff", border: step("stone", 200), text: step("stone", 900),
    mutedText: step("stone", 500), accent: step("emerald", 600), selection: step("emerald", 100),
    danger: step("red", 600), codeKeyword: step("violet", 600),
  })
  const dark = createTheme({ base: "stone", accent: "emerald" }, "dark")
  expect(dark.colors).toMatchObject({
    background: step("stone", 950), surface: step("stone", 900), text: step("stone", 50),
    accent: step("emerald", 500), highlight: step("emerald", 950), danger: step("red", 500),
  })
  // onAccent is whichever of white and the darkest base step reads better on the accent.
  expect(tailwindLight.colors.onAccent).toBe("#ffffff")
  for (const [theme, base] of [[tailwindLight, "zinc"], [tailwindDark, "zinc"], [stone, "stone"], [dark, "stone"]] as const) {
    const { accent, onAccent } = theme.colors
    expect(["#ffffff", step(base, 950)]).toContain(onAccent)
    const best = Math.max(contrastRatio("#ffffff", accent), contrastRatio(step(base, 950), accent))
    expect(contrastRatio(onAccent, accent)).toBe(best)
  }
  expect(() => createTheme({ accent: "teal-ish" }, "light")).toThrow('Theme accent "teal-ish" is not a colour family')
})

test("custom scales keep the given steps, fill the rest and get darker step by step", () => {
  const clay = generateScale("#b4541a")
  expect(clay).toHaveLength(11)
  expect(clay[5]).toBe("#b4541a")
  for (let i = 1; i < clay.length; i++) expect(relativeLuminance(clay[i])).toBeLessThan(relativeLuminance(clay[i - 1]))
  const partial = generateScale({ 100: "#ffe4d6", 700: "#7a3410" })
  expect(partial[1]).toBe("#ffe4d6")
  expect(partial[7]).toBe("#7a3410")

  const theme = createTheme({ accent: "clay", scales: { clay: "#b4541a" } }, "light")
  expect(theme.colors["clay-500"]).toBe("#b4541a")
  expect(theme.colors.accent).toBe(clay[6])
  expect(createTheme({ scales: { clay: "#b4541a" } }, "dark").colors["clay-100"]).toBe(clay[1])
  expect(() => createTheme({ scales: { red: "#ff0000" } }, "light")).toThrow("would replace a built-in name")
  expect(() => createTheme({ scales: { Brand: "#ff0000" } }, "light")).toThrow("lower-case")
})

test("links re-point roles and define app colours from the table, without chaining", () => {
  const config = {
    links: { selection: "green-100", "--diff-add": "green-500/20", "--diff-note": "surface/50" },
  }
  const light = createTheme(config, "light")
  const dark = createTheme(config, "dark")
  expect(light.colors.selection).toBe(step("green", 100))
  expect(dark.colors.selection).toBe(step("green", 100))
  expect(createTheme({ ...config, mirrorScales: true }, "dark").colors.selection).toBe(step("green", 900))
  expect(light.colors["--diff-add"]).toBe(step("green", 500) + "33")
  expect(light.colors["--diff-note"]).toBe("#ffffff80")
  expect(createTheme({ links: { text: "#123456" } }, "light").colors.text).toBe("#123456")
  expect(() => createTheme({ links: { "--a": "red-500", "--b": "--a" } }, "light")).toThrow("Theme link --b must point at")
  expect(() => createTheme({ links: { text: "not-a-color" } }, "light")).toThrow("Theme link text must point at")
  expect(() => createTheme({ links: { madeUp: "red-500" } }, "light")).toThrow("must name a role or an app colour")
})

test("contrastRatio composites translucent foregrounds and checkTheme catches low-alpha contrast failures", () => {
  expect(contrastRatio("#000000", "#ffffff")).toBe(21)
  expect(compositeOver("#00000080", "#ffffff")).toBe("#7f7f7f")
  // 20% black on white is light grey (~#cccccc) and fails 4.5:1 contrast.
  expect(contrastRatio("#00000033", "#ffffff")).toBeLessThan(2)

  expect(checkTheme(lightTheme)).toEqual([])
  expect(checkTheme(darkTheme)).toEqual([])
  const faded = checkTheme(createTheme({ links: { mutedText: "text/20" } }, "light"))
  expect(faded.map(issue => issue.colors)).toContainEqual(["mutedText", "background"])

  const yellow = checkTheme(createTheme({ accent: "yellow" }, "light"))
  expect(yellow.map(issue => issue.colors)).toContainEqual(["accent", "background"])
  const broken = checkTheme(createTheme({ scales: { odd: { 100: "#222222", 900: "#eeeeee" } } }, "light"))
  expect(broken.some(issue => issue.message.includes("odd-"))).toBe(true)
  // A plain ui theme without roles has nothing to check.
  expect(checkTheme({ mode: "light", colors: { background: "#ffffff" } })).toEqual([])
})

const noop = () => {}
const unexpected = (): never => { throw new Error("This scene uses no text or image resources.") }
const text = {
  clearCache: noop, measureText: unexpected, wrapEditorText: unexpected,
  prepareText: unexpected, prepareParagraph: unexpected,
}

function fixture(view: () => Child, theme: { get(): Theme }) {
  let pending: ((now: number) => void) | undefined
  let time = 0
  const scene = createScene({
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    text,
    lineTextures: { emitText: unexpected, emitTextLine: unexpected, emitParagraph: unexpected, prune: noop, dispose: noop },
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    presenter: {
      render: () => ({ orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0 }),
      dispose: noop,
    },
    connectInput(interaction) {
      const focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop }, interaction)
      return {
        focus,
        pointer: { reconcile: noop, dispose: noop },
        openLink: noop,
        viewHost: (node, bounds) => ({ text, clientBounds: bounds, isFocused: () => true,
          registerFocus: target => focus.register(node, target) }),
      }
    },
    theme,
    onError(error) { throw error },
  })
  scene.update(view)
  const frame = () => {
    const callback = pending
    pending = undefined
    callback?.(time += 16)
  }
  frame()
  return { frame, dispose: () => scene.dispose() }
}

test("ThemeContext is reactive: readers rerun when the scene theme changes and the component body runs once", () => {
  const theme = signal<Theme>(tailwindLight)
  const seen: string[] = []
  let setups = 0
  function Probe() {
    setups++
    const active = useContext(ThemeContext)
    createRenderEffect(() => { seen.push(active.get().mode) })
    return Rect({ grow: 1 })
  }
  const scene = fixture(() => createComponent(Probe, {}), theme)
  theme.set(tailwindDark)
  scene.frame()
  expect(seen).toEqual(["light", "dark"])
  expect(setups).toBe(1)
  scene.dispose()
})

test("a nested ThemeContext.Provider overrides ThemeContext reads and rendered colours for its subtree", () => {
  const nested = signal<Theme>(createTheme({ accent: "emerald" }, "light"))
  const modes: string[] = []
  const painted: string[] = []
  function Probe() {
    const active = useContext(ThemeContext)
    createRenderEffect(() => { modes.push(active.get().mode) })
    return Rect({
      width: 20, height: 20,
      draw(canvas) { painted.push(canvas.resolveColor("accent")) },
    })
  }
  const scene = fixture(() => Col({
    get children() {
      return [
        createComponent(Probe, {}),
        ThemeContext.Provider({ value: nested, get children() { return createComponent(Probe, {}) } }),
      ]
    },
  }), signal(darkTheme))
  expect(modes).toEqual(["dark", "light"])
  expect(painted).toEqual([darkTheme.colors.accent, nested.get().colors.accent])
  nested.set(createTheme({ accent: "amber" }, "dark"))
  scene.frame()
  expect(modes).toEqual(["dark", "light", "dark"])
  expect(painted.at(-1)).toBe(nested.get().colors.accent)
  scene.dispose()
})
