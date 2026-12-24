import { expect, test } from "bun:test"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { createCompiler, fixedColorWarnings } from "../src/compiler"

const defaults = readFileSync(createRequire(import.meta.url).resolve("tailwindcss/theme.css"), "utf8")
const themeCss = `@theme static {
  --theme-base: zinc;
  --theme-accent: blue;
}`
const compiler = await createCompiler(defaults, themeCss, 16)

test("compiles outer shadows, box-host backdrop blur and named group hover", () => {
  // Tailwind's default shadows are black at an alpha, which is the theme's shadow role.
  expect(compiler.style("container", "group/item rounded-md shadow-md")).toEqual({
    hoverGroup: "item", style: { radius: 6, shadow: [
      { offsetX: 0, offsetY: 4, blur: 6, spread: -1, color: "shadow/10" },
      { offsetX: 0, offsetY: 2, blur: 4, spread: -2, color: "shadow/10" },
    ] },
  })
  expect(compiler.style("rect", "rounded-md shadow-md backdrop-blur-md")).toEqual({
    style: {
      radius: 6,
      backdropEffect: { name: "blur", params: { blur: 12 } },
      shadow: [
        { offsetX: 0, offsetY: 4, blur: 6, spread: -1, color: "shadow/10" },
        { offsetX: 0, offsetY: 2, blur: 4, spread: -2, color: "shadow/10" },
      ],
    },
  })
  expect(compiler.style("container", "shadow-[0_2px_12px_#00000033] backdrop-blur-[5px]")).toEqual({
    style: {
      backdropEffect: { name: "blur", params: { blur: 5 } },
      shadow: [{ offsetX: 0, offsetY: 2, blur: 12, spread: 0, color: "shadow/20" }],
    },
  })
  expect(compiler.style("rect", "shadow-none backdrop-blur-none")).toEqual({
    style: { backdropEffect: { name: "blur", params: { blur: 0 } }, shadow: [] },
  })
  expect(() => compiler.style("image", "backdrop-blur-md")).toThrow(/<Image>/)
  expect(compiler.style("rect", "shadow-inner").style?.shadow).toMatchObject([{ inset: true, blur: 4 }])
  expect(compiler.style("rect", "inset-shadow-sm").style?.shadow).toMatchObject([{ inset: true, offsetX: 0, offsetY: 2, blur: 4 }])
  expect(compiler.style("rect", "inset-shadow-sm inset-shadow-white/10").style?.shadow).toEqual([
    { inset: true, offsetX: 0, offsetY: 2, blur: 4, spread: 0, color: "white/10" },
  ])
  expect(compiler.style("rect", "inset-shadow-sm shadow-sm").style?.shadow).toHaveLength(3)
  expect(compiler.style("rect", "inset-shadow-none").style?.shadow).toEqual([])
  expect(compiler.style("rect", "shadow-[inset_0_1px_0_#ffffff1a,0_2px_6px_#000000cc]").style?.shadow).toEqual([
    { inset: true, offsetX: 0, offsetY: 1, blur: 0, spread: 0, color: "white/10.2" },
    { offsetX: 0, offsetY: 2, blur: 6, spread: 0, color: "shadow/80" },
  ])
  expect(compiler.style("rect", "shadow-[inset_0_1px_0_#0000001a,0_2px_6px_#000000cc]").style?.shadow).toEqual([
    { inset: true, offsetX: 0, offsetY: 1, blur: 0, spread: 0, color: "shadow/10.2" },
    { offsetX: 0, offsetY: 2, blur: 6, spread: 0, color: "shadow/80" },
  ])
  for (const classes of ["shadow-sm/20", "shadow-sm shadow-shadow/20"]) {
    const shadow = compiler.style("rect", classes).style?.shadow
    expect(Array.isArray(shadow) && shadow.map(layer => layer.color)).toEqual(["shadow/20", "shadow/20"])
  }
  const tinted = compiler.style("rect", "shadow-md shadow-accent/30").style?.shadow
  expect(Array.isArray(tinted) && tinted.map(layer => layer.color)).toEqual(["accent/30", "accent/30"])
  expect(compiler.style("rect", "opacity-0 group-hover/item:opacity-100 group-hover/item:bg-blue-500")).toMatchObject({
    opacity: 0, groupHover: { name: "item", opacity: 1, fill: "blue-500" },
  })
  expect(compiler.style("text", "invisible group-hover:visible group-hover:text-red-500")).toMatchObject({
    visibility: "hidden", groupHover: { visibility: "visible", color: "red-500" },
  })
})

test("compiles named and unnamed group focus-within independently of group hover", () => {
  expect(compiler.style("container", "invisible group-hover/item:visible group-focus-within/item:visible"))
    .toEqual({
      visibility: "hidden", groupHover: { name: "item", visibility: "visible" },
      groupFocusWithin: { name: "item", visibility: "visible" },
    })
  expect(compiler.style("text", "group-focus-within:opacity-50 group-focus-within:text-red-500/50")).toEqual({
    groupFocusWithin: { opacity: 0.5, color: "red-500/50" },
  })
  expect(compiler.style("rect", "border group-focus-within:bg-(--fill) group-focus-within:border-red-500", true)).toMatchObject({
    groupFocusWithin: { fill: { binding: "--fill", type: "color" }, borderColor: "red-500" },
  })
  expect(compiler.style("rect", "group-focus-within:border-red-500")).toEqual({
    groupFocusWithin: { borderColor: "red-500" },
  })
  expect(compiler.style("rect", "group-hover:scale-105 group-hover:ring-2 group-hover:ring-accent group-hover:shadow-md")).toMatchObject({
    groupHover: {
      transform: { scale: 1.05 },
      ring: { width: 2, color: "accent" },
      shadow: expect.any(Array),
    },
  })
  expect(() => compiler.style("rect", "group-focus-within:w-8")).toThrow("group-focus-within: can change fill")
})

test("compiles Rect color overrides and unified transition channels", () => {
  const props = compiler.style("rect",
    "w-16 bg-panel border hover:bg-s2 hover:border-red-500 transition-colors duration-75 ease-linear")
  expect(props).toEqual({
    width: 64,
    style: {
      fill: "panel",
      border: { width: 1 },
      hover: { fill: "s2", borderColor: "red-500" },
    },
    transition: { colors: { durationMs: 75, easing: "linear" } },
  })
  expect(compiler.style("rect", "hover:bg-red-500 transition-colors")).toMatchObject({
    transition: { colors: { durationMs: 150, easing: [0.4, 0, 0.2, 1] } },
  })
  expect(compiler.style("rect", "bg-red-500 transition-all duration-200")).toMatchObject({
    style: { fill: "red-500" },
    transition: { all: { durationMs: 200, easing: [0.4, 0, 0.2, 1] } },
  })
  expect(compiler.style("rect", "bg-red-500 transition-colors transition-transform transition-opacity duration-200")).toMatchObject({
    transition: {
      colors: { durationMs: 200, easing: [0.4, 0, 0.2, 1] },
      transform: { durationMs: 200, easing: [0.4, 0, 0.2, 1] },
      opacity: { durationMs: 200, easing: [0.4, 0, 0.2, 1] },
    },
  })
  expect(compiler.style("rect", "hover:bg-accent/20 active:bg-accent/35")).toEqual({
    style: { hover: { fill: "accent/20" }, pressed: { fill: "accent/35" } },
  })
  expect(() => compiler.style("rect", "hover:w-32")).toThrow("can change fill, border and text colors")
  expect(compiler.style("rect", "hover:border-red-500")).toEqual({
    style: { hover: { borderColor: "red-500" } },
  })
  expect(() => compiler.style("rect", "transition-shadow")).toThrow("Use transition, transition-all")
  expect(compiler.style("rect", "duration-200")).toEqual({})
  expect(compiler.componentStyle("duration-200")).toEqual({
    box: { transition: { __timing: { durationMs: 200 } } },
  })
  expect(compiler.style("rect", "bg-(--fill)")).toEqual({
    __hasVars: true,
    style: { fill: { __sunglintVar: "--fill", kind: "color" } },
  })
})

test("transition easing uses the configured Tailwind curve", async () => {
  const configured = await createCompiler(defaults, `${themeCss}\n@theme {
    --default-transition-timing-function: linear;
    --ease-out: cubic-bezier(0.2, 0.8, 0.4, 1);
  }`, 16)
  expect(configured.style("rect", "transition-opacity").transition?.opacity?.easing).toBe("linear")
  expect(configured.style("rect", "transition-opacity ease-out").transition?.opacity?.easing).toEqual([0.2, 0.8, 0.4, 1])
  expect(configured.style("rect", "transition-opacity ease-[cubic-bezier(0.5,-0.2,0.8,1.2)]")
    .transition?.opacity?.easing).toEqual([0.5, -0.2, 0.8, 1.2])
})

test("tw uses Tailwind's colour families, roles and the accent and base aliases", () => {
  expect(compiler.style("rect", "bg-transparent border border-muted-text/40")).toEqual({
    style: { fill: "transparent", border: { width: 1, color: "mutedText/40" } },
  })
  expect(compiler.style("text", "text-on-accent")).toEqual({ color: "onAccent" })
  expect(compiler.style("text", "text-(--tone)", true)).toEqual({ color: { binding: "--tone", type: "color" } })
  expect(compiler.style("rect", "bg-red-50 border border-red-700/40")).toEqual({
    style: { fill: "red-50", border: { width: 1, color: "red-700/40" } },
  })
  expect(compiler.style("rect", "bg-accent-100 hover:bg-base-200")).toEqual({
    style: { fill: "accent-100", hover: { fill: "base-200" } },
  })
  expect(compiler.style("rect", "bg-white")).toEqual({ style: { fill: "white" } })
  expect(compiler.style("text", "text-black/60")).toEqual({ color: "black/60" })
  expect(() => compiler.style("rect", "bg-red")).toThrow()
  expect(compiler.style("rect", "bg-[#1e293b]")).toEqual({ style: { fill: "#1e293b" } })
  expect(compiler.style("rect", "bg-[#1e293b]/50")).toEqual({ style: { fill: "#1e293b80" } })
  expect(compiler.style("text", "text-[rgb(30_41_59)]")).toEqual({ color: "#1e293b" })
  expect(compiler.style("rect", "shadow-[0_1px_2px_#123456]")).toEqual({
    style: { shadow: [{ color: "#123456", offsetX: 0, offsetY: 1, blur: 2, spread: 0 }] },
  })
  expect(fixedColorWarnings(compiler.style("rect", "bg-[#1e293b]"))).toEqual([
    expect.stringContaining("#1e293b does not follow dark mode"),
  ])
  expect(fixedColorWarnings(compiler.style("rect", "bg-[#1e293b] dark:bg-surface"))).toEqual([])
})

test("white and black compile with a warning", () => {
  expect(fixedColorWarnings(compiler.style("rect", "bg-white border border-black/10"))).toEqual([
    expect.stringContaining("white does not follow dark mode"),
    expect.stringContaining("black does not follow dark mode"),
  ])
  expect(fixedColorWarnings(compiler.style("rect", "bg-surface border"))).toEqual([])
})

test("transform and opacity utilities compile uniformly for rect, container, and text", () => {
  expect(compiler.style("rect", "translate-x-2 -translate-y-4 transition-transform delay-[0.055s] duration-360 ease-linear"))
    .toEqual({
      transform: { translateX: 8, translateY: -16 },
      transition: { transform: { delayMs: 55, durationMs: 360, easing: "linear" } },
    })
  expect(compiler.style("container", "translate-x-3 scale-95 -rotate-45 origin-top-left opacity-80 transition-all duration-200"))
    .toEqual({
      opacity: 0.8,
      transform: { translateX: 12, scale: 0.95, rotation: -Math.PI / 4, origin: { x: 0, y: 0 } },
      transition: { all: { durationMs: 200, easing: [0.4, 0, 0.2, 1] } },
    })
  expect(compiler.style("text", "scale-x-50 rotate-90 origin-bottom-right transition-opacity duration-100"))
    .toEqual({
      transform: { scaleX: 0.5, rotation: Math.PI / 2, origin: { x: 1, y: 1 } },
      transition: { opacity: { durationMs: 100, easing: [0.4, 0, 0.2, 1] } },
    })
  expect(compiler.style("rect", "transition-colors delay-55")).toMatchObject({
    transition: { colors: { delayMs: 55 } },
  })
  expect(() => compiler.style("rect", "translate-y-1/2")).toThrow("Unsupported length")
  expect(() => compiler.style("text", "transition-colors")).toThrow("Text does not support transition-colors")

  expect(compiler.style("container",
    "translate-x-(--x) translate-y-(--y) scale-(--s) rotate-(--r) opacity-(--a) transition-transform delay-(--wait) duration-360",
    true,
  )).toMatchObject({
    opacity: { binding: "--a", type: "number" },
    transform: {
      translateX: { binding: "--x", type: "number" },
      translateY: { binding: "--y", type: "number" },
      scale: { binding: "--s", type: "number" },
      rotation: { binding: "--r", type: "number" },
    },
    transition: { transform: { delayMs: { binding: "--wait", type: "time" }, durationMs: 360 } },
  })
})

test("containers compile state colors, reactive fills, and combined transitions", () => {
  expect(compiler.style("container",
    "p-2 rounded-md border hover:bg-s2 active:bg-s3 focus:border-focus-ring transition-colors transition-transform duration-100 ease-out",
  )).toMatchObject({
    padding: 8,
    style: {
      radius: 6,
      hover: { fill: "s2" },
      pressed: { fill: "s3" },
      focused: { borderColor: "focusRing" },
    },
    transition: {
      colors: { durationMs: 100, easing: [0, 0, 0.2, 1] },
      transform: { durationMs: 100, easing: [0, 0, 0.2, 1] },
    },
  })
  expect(compiler.style("container", "bg-(--fill)", true)).toEqual({
    style: { fill: { binding: "--fill", type: "color" } },
  })
  expect(compiler.style("container", "focus:border-focus-ring")).toEqual({
    style: { focused: { borderColor: "focusRing" } },
  })
  expect(() => compiler.style("container", "active:w-32")).toThrow("can change fill, border and text colors")
  expect(compiler.style("text", "hover:text-red-500")).toEqual({ style: { hover: { color: "red-500" } } })
  expect(compiler.style("rect", "bg-panel focus-visible:bg-accent active:scale-95 disabled:opacity-50")).toEqual({
    style: { fill: "panel", focusVisible: { fill: "accent" }, pressed: { transform: { scale: 0.95 } }, disabled: { opacity: 0.5 } },
  })
})

test("axis and side utilities compile to padding and border edges", () => {
  expect(compiler.style("container", "p-4 px-2 py-3 pt-1 pl-0 border border-x-2 border-t-0 border-b-accent"))
    .toEqual({
      padding: { top: 4, right: 8, bottom: 12, left: 0 },
      style: {
        border: { width: 1 },
        borderTop: { width: 0 },
        borderRight: { width: 2 },
        borderBottom: { width: 1, color: "accent" },
        borderLeft: { width: 2 },
      },
    })
  expect(compiler.style("rect", "border-b border-b-(--edge) hover:border-blue-500 transition-colors", true))
    .toMatchObject({
      style: {
        borderBottom: { width: 1, color: { binding: "--edge", type: "color" } },
        hover: { borderColor: "blue-500" },
      },
      transition: { colors: { durationMs: 150 } },
    })
  expect(compiler.style("rect", "border-b-red-500")).toEqual({
    style: { borderBottom: { color: "red-500" } },
  })
})

test("full width and height utilities emit 100% sizes while absolute inset-0 uses matchParent", () => {
  expect(compiler.style("rect", "w-full h-full")).toEqual({ width: "100%", height: "100%" })
  expect(compiler.style("rect", "size-full")).toEqual({ width: "100%", height: "100%" })
  expect(compiler.style("rect", "absolute w-full h-full")).toEqual({ width: "100%", height: "100%", sizing: "overlay" })
  expect(compiler.style("rect", "absolute inset-0")).toEqual({ sizing: "matchParent" })
  expect(compiler.style("container", "absolute w-16 self-start justify-self-end")).toEqual({
    sizing: "overlay", width: 64, alignSelf: "start", justifySelf: "end",
  })
  expect(compiler.style("container", "self-stretch justify-self-stretch")).toEqual({
    alignSelf: "stretch", justifySelf: "stretch",
  })
  expect(compiler.style("rect", "w-full")).toEqual({ width: "100%" })
  expect(compiler.style("rect", "w-1/2 h-2/3").width).toBe("50%")
  expect(compiler.style("rect", "absolute h-full w-16")).toEqual({ sizing: "overlay", height: "100%", width: 64 })
})

test("compiles Tailwind typography and explicit resets on text", () => {
  expect(compiler.style("text", "text-sm font-semibold font-mono text-center whitespace-pre-wrap select-text underline"))
    .toEqual({ font: expect.stringMatching(/^600 14px ui-monospace/), lineHeight: 20, align: "center",
      whiteSpace: "pre-wrap", selectable: true, underline: true })
  expect(compiler.style("text", "text-[13px] font-[550] leading-5 capitalize select-none no-underline"))
    .toMatchObject({ font: expect.stringMatching(/^550 13px /), lineHeight: 20, textTransform: "capitalize", selectable: false, underline: false })
  expect(compiler.style("text", "text-xl leading-tight").lineHeight).toBe(25)
  expect(compiler.style("text", "truncate")).toEqual({ maxLines: 1, overflow: "ellipsis" })
  expect(compiler.style("text", "line-clamp-3").maxLines).toBe(3)
  expect(compiler.style("text", "line-clamp-none")).toEqual({ maxLines: Infinity, overflow: "clip" })
  expect(() => compiler.style("text", "block")).toThrow()
})

test("targets grid tracks and spans, scroll layout, and image object fitting", () => {
  expect(compiler.style("grid", "grid-cols-2 gap-x-3 gap-y-5")).toEqual({
    columns: [{ fraction: 1 }, { fraction: 1 }], columnGap: 12, rowGap: 20,
  })
  expect(compiler.style("grid-cell", "col-span-2 row-span-3")).toEqual({ columnSpan: 2, rowSpan: 3 })
  expect(compiler.style("scroll", "p-4 gap-2 z-10 bg-panel")).toMatchObject({ padding: 16, gap: 8, zIndex: 10, style: { fill: "panel" } })
  expect(compiler.style("image", "object-contain -z-10 cursor-grab")).toMatchObject({ fit: "contain", zIndex: -10, cursor: "grab" })
  expect(compiler.style("stack", "items-center overflow-hidden pointer-events-none")).toMatchObject({
    align: "center", clip: true, pointerEvents: "none",
  })
  expect(() => compiler.style("rect", "object-cover")).toThrow("unsupported on a rect")
  expect(() => compiler.style("scroll", "overflow-visible")).toThrow("unsupported on a scroll")
})

test("combines mode and viewport rules using Tailwind order and retains the base text weight", () => {
  const style = compiler.style("text", "text-sm font-semibold text-black md:text-lg dark:text-white")
  expect(style.variants).toMatchObject({
    widths: [768], dark: true, styles: [
      { font: expect.stringMatching(/^600 14px /), color: "black" },
      { font: expect.stringMatching(/^600 18px /), color: "black" },
      { font: expect.stringMatching(/^600 14px /), color: "white" },
      { font: expect.stringMatching(/^600 18px /), color: "white" },
    ],
  })
  expect(fixedColorWarnings(style)).toEqual([])
})

test("compiles physical corner radii, gradient stops, and focus-visible rings", () => {
  expect(compiler.style("rect",
    "rounded-md rounded-t-2xl bg-linear-to-br from-blue-500 from-10% via-accent to-surface ring-2 ring-offset-2 ring-accent focus-visible:ring-focus-ring",
  )).toMatchObject({
    style: {
      radius: { topLeft: 16, topRight: 16, bottomLeft: 6, bottomRight: 6 },
      fill: { kind: "linear-gradient", direction: "bottomRight", from: "blue-500", fromAt: 0.1, via: "accent", to: "surface" },
      ring: { width: 2, offsetWidth: 2, color: "accent" },
      focusVisible: { ring: { color: "focusRing" } },
    },
  })
})

test("size limits compile from lengths and reactive bindings", () => {
  expect(compiler.style("container", "min-w-16 max-w-32 min-h-4 max-h-20")).toEqual({
    minWidth: 64, maxWidth: 128, minHeight: 16, maxHeight: 80,
  })
  expect(compiler.style("rect", "min-w-(--limit) max-w-none", true)).toEqual({
    minWidth: { binding: "--limit", type: "number" },
  })
})

test("text utilities carry their native typography props", () => {
  expect(compiler.style("text", "tracking-wide uppercase tabular-nums text-muted-text")).toEqual({
    letterSpacing: "0.025em", textTransform: "uppercase", tabularNums: true, color: "mutedText",
  })
  expect(compiler.style("text", "-tracking-wide")).toEqual({ letterSpacing: "-0.025em" })
  expect(compiler.style("text", "tabular-nums normal-nums")).toEqual({ tabularNums: false })
  expect(compiler.style("text", "tracking-[2px] normal-case normal-nums")).toEqual({
    letterSpacing: 2, textTransform: "none", tabularNums: false,
  })
})

test("custom families, app colours and role links follow the theme in both modes", async () => {
  const compiler = await createCompiler(defaults, `
@theme {
  --theme-base: stone;
  --theme-accent: clay;
  --color-clay-500: #b4541a;
  --color-status-surface: color-mix(in srgb, var(--color-red-500) 10%, transparent);
  --color-danger: var(--color-orange-600);
}
:root[data-theme="dark"] {
  --theme-accent: sky;
  --color-status-surface: color-mix(in srgb, var(--color-red-500) 18%, transparent);
}
`, 16)
  expect(compiler.style("rect", "bg-status-surface border border-danger hover:bg-status-surface/50")).toEqual({
    style: {
      fill: "--color-status-surface",
      border: { width: 1, color: "danger" },
      hover: { fill: "--color-status-surface/50" },
    },
  })
  expect(compiler.style("rect", "bg-clay-100")).toEqual({ style: { fill: "clay-100" } })
  expect(compiler.style("rect", "bg-clay-500")).toEqual({ style: { fill: "clay-500" } })
  const scales = { clay: { 500: "#b4541a" } }
  expect(compiler.theme("light")).toEqual({
    base: "stone", accent: "clay", scales,
    links: { danger: "orange-600", "--color-status-surface": "red-500/10" },
  })
  expect(compiler.theme("dark")).toEqual({
    base: "stone", accent: "sky", scales,
    links: { danger: "orange-600", "--color-status-surface": "red-500/18" },
  })

  await expect(createCompiler(defaults, ':root[data-theme="dark"] { --color-missing: var(--color-red-500) }', 16))
    .rejects.toThrow("defined for light mode")
  expect((await createCompiler(defaults, "@theme { --color-panel: #eeeef1; --color-status-online: #00ff00 }", 16)).theme("light"))
    .toEqual({ links: { panel: "#eeeef1", "--color-status-online": "#00ff00" } })
  await expect(createCompiler(defaults, "@theme { --color-panel: not-a-color }", 16))
    .rejects.toThrow("--color-panel is a role and must be a theme colour link or CSS colour")
  await expect(createCompiler(defaults, "@theme { --color-a: var(--color-red-500); --color-b: var(--color-a) }", 16))
    .rejects.toThrow("--color-b is an app colour and must be a theme colour link or CSS colour")
  await expect(createCompiler(defaults, "@theme { --theme-accent: #0068d7 }", 16))
    .rejects.toThrow("--theme-accent must name a colour family")
  await expect(createCompiler(defaults, "@theme { --color-red-500: #ff0000 }", 16))
    .rejects.toThrow("would change a built-in colour")
  await expect(createCompiler(defaults, "@theme { --color-white: #fefefe }", 16)).rejects.toThrow("is fixed")
})

test("canonical theme.css compiles cleanly, matches stock light/dark themes, and supports @import + .dark selectors", async () => {
  const { checkTheme, createTheme, darkTheme, lightTheme, roles } = await import("@sunglint/tailwind")
  const canonicalCss = await Bun.file(new URL("../theme.css", import.meta.url)).text()
  const canonical = await createCompiler(defaults, canonicalCss, 16)
  const light = createTheme(canonical.theme("light"), "light")
  const dark = createTheme(canonical.theme("dark"), "dark")
  expect(checkTheme(light)).toEqual([])
  expect(checkTheme(dark)).toEqual([])
  for (const role of roles) {
    expect(light.colors[role]).toBe(lightTheme.colors[role])
    expect(dark.colors[role]).toBe(darkTheme.colors[role])
  }

  // @import of canonical stylesheets and .dark / [data-theme="dark"] selectors work cleanly
  const extended = await createCompiler(defaults, `
@import "tailwindcss";
@import "@sunglint/tailwind/theme.css";
@import "./extra.css";
@theme {
  --theme-accent: emerald;
}
.dark {
  --color-accent: var(--color-emerald-400);
}
[data-theme="dark"] {
  --color-surface: var(--color-zinc-900);
}
`, 16, {
    themeFile: "/app/theme.css",
    resolveImport(specifier) {
      expect(specifier).toBe("./extra.css")
      return {
        file: "/app/extra.css",
        css: `@theme { --color-status-online: var(--color-green-500); }\n@utility surface-custom { @apply bg-s1 rounded-lg; }`,
      }
    },
  })
  expect(extended.theme("light")).toEqual({
    accent: "emerald",
    links: { "--color-status-online": "green-500" },
  })
  expect(extended.theme("dark")).toEqual({
    accent: "emerald",
    links: {
      "--color-status-online": "green-500",
      accent: "emerald-400",
      surface: "zinc-900",
    },
  })
  expect(extended.style("stack", "surface-custom")).toEqual({ style: { fill: "s1", radius: 8 } })
})

test("tw.theme reads the families, fonts, radii and shadows from the theme file only", async () => {
  // Tailwind's own --font-sans, --radius-* and --shadow-* defaults are ignored.
  expect(compiler.theme("light")).toEqual({ base: "zinc", accent: "blue" })
  expect((await createCompiler(defaults, "", 16)).theme("dark")).toEqual({})

  const themed = await createCompiler(defaults, `@theme static {
  --font-sans: Inter, system-ui, sans-serif;
  --radius-lg: 0.75rem;
  --radius-sm: 2px;
  --shadow-md: 0 4px 12px rgb(0 0 0 / 0.15);
  --color-on-accent: var(--color-surface);
  --color-success: var(--color-cyan-600);
}
:root[data-theme="dark"] {
  --shadow-md: 0 4px 12px rgb(0 0 0 / 0.4);
}
`, 16)
  expect(themed.theme("light")).toEqual({
    links: { onAccent: "surface", success: "cyan-600" },
    typography: { family: "Inter, system-ui, sans-serif" },
    radius: { sm: 2, lg: 12 },
    shadows: { md: [{ offsetX: 0, offsetY: 4, blur: 12, spread: 0, color: "shadow/15" }] },
  })
  expect(themed.theme("dark").shadows).toEqual({ md: [{ offsetX: 0, offsetY: 4, blur: 12, spread: 0, color: "shadow/40" }] })
  await expect(createCompiler(defaults, ':root[data-theme="dark"] { --radius-huge: 40px }', 16)).rejects.toThrow("Dark override --radius-huge")
})

test("bg-gradient-to-* alias and default CJK sans/mono font stacks compile cleanly", () => {
  expect(compiler.style("rect", "bg-gradient-to-r from-red-500 to-blue-500")).toEqual({
    style: { fill: { kind: "linear-gradient", direction: "right", from: "red-500", to: "blue-500" } },
  })
  expect(compiler.style("text", "text-sm font-semibold").font).toContain('"PingFang SC"')
  expect(compiler.style("text", "text-xs font-mono").font).toContain("ui-monospace")
})

test("italic, line-through, justify-*, flex-1/flex-none, and state shadows compile cleanly", () => {
  expect(compiler.style("text", "italic text-sm font-semibold").font).toMatch(/^italic 600 14px /)
  expect(compiler.style("text", "italic not-italic text-sm").font).toMatch(/^400 14px /)
  expect(compiler.style("text", "line-through")).toEqual({ strikethrough: true })
  expect(compiler.style("text", "line-through no-underline")).toEqual({ underline: false, strikethrough: false })

  expect(compiler.style("stack", "justify-start")).toEqual({ justify: "start" })
  expect(compiler.style("stack", "justify-center")).toEqual({ justify: "center" })
  expect(compiler.style("stack", "justify-end")).toEqual({ justify: "end" })
  expect(compiler.style("stack", "justify-between")).toEqual({ justify: "between" })
  expect(compiler.style("stack", "justify-around")).toEqual({ justify: "around" })
  expect(compiler.style("stack", "justify-evenly")).toEqual({ justify: "evenly" })

  expect(compiler.style("rect", "flex-1")).toEqual({ grow: 1, shrink: 1, basis: 0 })
  expect(compiler.style("rect", "flex-2")).toEqual({ grow: 2, shrink: 1, basis: 0 })
  expect(compiler.style("rect", "flex-auto")).toEqual({ grow: 1, shrink: 1, basis: "auto" })
  expect(compiler.style("rect", "flex-initial")).toEqual({ grow: 0, shrink: 1, basis: "auto" })
  expect(compiler.style("rect", "flex-none")).toEqual({ grow: 0, shrink: 0, basis: "auto" })
  expect(compiler.style("rect", "basis-0")).toEqual({ basis: 0 })
  expect(compiler.style("rect", "basis-auto")).toEqual({ basis: "auto" })
  expect(compiler.style("rect", "basis-1/2")).toEqual({ basis: "50%" })
  expect(compiler.style("rect", "basis-24")).toEqual({ basis: 96 })
  expect(compiler.style("rect", "flex-1 basis-24")).toEqual({ grow: 1, shrink: 1, basis: 96 })
  expect(compiler.style("rect", "shrink-0")).toEqual({ shrink: 0 })
  expect(compiler.style("rect", "shrink")).toEqual({ shrink: 1 })
  expect(compiler.style("rect", "shrink-[2]")).toEqual({ shrink: 2 })

  expect(compiler.style("rect", "shadow-sm hover:shadow-md hover:shadow-accent/30 active:shadow-none")).toEqual({
    style: {
      shadow: [
        { color: "shadow/10", offsetX: 0, offsetY: 1, blur: 3, spread: 0 },
        { color: "shadow/10", offsetX: 0, offsetY: 1, blur: 2, spread: -1 },
      ],
      hover: {
        shadow: [
          { color: "accent/30", offsetX: 0, offsetY: 4, blur: 6, spread: -1 },
          { color: "accent/30", offsetX: 0, offsetY: 2, blur: 4, spread: -2 },
        ],
      },
      pressed: { shadow: [] },
    },
  })
})

test("common unsupported web-layout utilities emit actionable Sunglint alternatives", () => {
  expect(() => compiler.style("stack", "flex")).toThrow('Use <Row> or <Col> instead of "flex"')
  expect(() => compiler.style("stack", "flex-col")).toThrow('Use <Row> or <Col> instead of "flex-row" / "flex-col"')
  expect(() => compiler.style("stack", "space-y-4")).toThrow("Use gap-* on <Row> or <Col> instead of space-x-*/space-y-*")
  expect(() => compiler.style("rect", "m-4")).toThrow("Margins are not supported")
  expect(() => compiler.style("rect", "relative")).toThrow('Use <Layers> with "absolute" children or <Overlay>')
  expect(() => compiler.style("rect", "justify-between")).toThrow("Use justify-* on <Row> or <Col>")
  expect(() => compiler.style("rect", "hidden")).toThrow("Use <Show when={...}>")
})

test("compiles Tailwind v4 3D rotate, perspective, and backface-visibility utilities", () => {
  const result = compiler.style("rect", "rotate-x-45 -rotate-y-180 rotate-z-12 perspective-[900px] backface-hidden")
  expect(result.transform).toBeDefined()
  expect(result.transform!.rotateX).toBeCloseTo((45 * Math.PI) / 180, 6)
  expect(result.transform!.rotateY).toBeCloseTo((-180 * Math.PI) / 180, 6)
  expect(result.transform!.rotation).toBeCloseTo((12 * Math.PI) / 180, 6)
  expect(result.transform!.perspective).toBe(900)
  expect(result.transform!.backfaceVisibility).toBe("hidden")

  expect(compiler.style("rect", "perspective-normal backface-visible")).toEqual({
    transform: { perspective: 500, backfaceVisibility: "visible" },
  })
  expect(compiler.style("rect", "perspective-none")).toEqual({
    transform: { perspective: 0 },
  })

  const stateResult = compiler.style("rect", "hover:rotate-y-12 active:-rotate-x-6")
  expect(stateResult.style?.hover?.transform?.rotateY).toBeCloseTo((12 * Math.PI) / 180, 6)
  expect(stateResult.style?.pressed?.transform?.rotateX).toBeCloseTo((-6 * Math.PI) / 180, 6)

  // Skew remains unsupported
  expect(() => compiler.style("rect", "skew-x-6")).toThrow()
})
