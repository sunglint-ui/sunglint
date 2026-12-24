import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { colorChannels } from "@sunglint/ui"
import {
  checkTheme, darkTheme, lightTheme, relativeLuminance, roleSource, surfaceStepRoles,
} from "../src"
import { createCompiler } from "../src/compiler"

const defaults = readFileSync(createRequire(import.meta.url).resolve("tailwindcss/theme.css"), "utf8")
const themeCss = `@theme static {
  --theme-base: zinc;
  --theme-accent: blue;
}`

test("s0..s9 luminance ladder is strictly monotonic in light and dark modes", () => {
  const lightLum = surfaceStepRoles.map(role => relativeLuminance(lightTheme.colors[role]))
  const darkLum = surfaceStepRoles.map(role => relativeLuminance(darkTheme.colors[role]))

  for (let i = 1; i < surfaceStepRoles.length; i++) {
    expect(lightLum[i]).toBeLessThan(lightLum[i - 1])
    expect(darkLum[i]).toBeGreaterThan(darkLum[i - 1])
  }
  expect(checkTheme(lightTheme)).toEqual([])
  expect(checkTheme(darkTheme)).toEqual([])
})

test("polarity-inverted state overlay and glass roles resolve alpha channels and compile", async () => {
  expect(roleSource("stateHover", "light")).toBe("black/5")
  expect(roleSource("stateHover", "dark")).toBe("white/7")
  expect(roleSource("stateActive", "light")).toBe("black/11")
  expect(roleSource("glassTint", "dark")).toBe("base-900/24")

  expect(colorChannels(lightTheme.colors.stateHover)).toEqual([0, 0, 0, Math.round(0.05 * 255) / 255])
  expect(colorChannels(darkTheme.colors.stateHover)).toEqual([1, 1, 1, Math.round(0.07 * 255) / 255])

  const compiler = await createCompiler(defaults, themeCss, 16)
  expect(compiler.style("rect", "bg-s2 border border-s4 hover:bg-state-hover active:bg-state-active")).toEqual({
    style: {
      fill: "s2",
      border: { width: 1, color: "s4" },
      hover: { fill: "stateHover" },
      pressed: { fill: "stateActive" },
    },
  })
})

test("built-in region-*, surface-* and backdrop-* presets compile and support inline atomic overrides on any box host", async () => {
  const compiler = await createCompiler(defaults, themeCss, 16)

  // Horizontal Z=0 workspace regions preserve visual-focus polarity (focal brightest -> receding outward; darkroom extreme dark)
  const regionExpected: ReadonlyArray<[string, string, string]> = [
    ["region-focal", "s0", "s1"],
    ["region-dock", "s1", "s1"],
    ["region-aux", "s2", "s0"],
    ["region-shelf", "s2", "s0"],
    ["region-well", "s3", "black"],
    ["region-chrome", "s2", "s0"],
    ["region-ground", "s3", "black"],
    ["region-darkroom", "s9", "black"],
  ]
  for (const [name, lightFill, darkFill] of regionExpected) {
    const compiled = compiler.style("stack", name)
    expect(compiled.style?.fill).toBe(lightFill)
    expect(compiled.style?.radius).toBeUndefined()
    expect(compiled.style?.shadow).toBeUndefined()
    expect(compiled.style?.backdropEffect).toBeUndefined()
    expect(compiled.variants?.dark).toBe(true)
    expect(compiled.variants?.styles[1]?.style?.fill).toBe(darkFill)
  }

  // Solid surface preset with inline radius + border color override
  expect(compiler.style("stack", "surface-card rounded-2xl border-accent/40")).toEqual({
    style: {
      fill: "s1",
      radius: 16,
      border: { width: 1, color: "accent/40" },
    },
  })

  // Floating surface adapts light (s0) -> dark (s3) automatically
  const floating = compiler.style("stack", "surface-floating")
  expect(floating.style?.fill).toBe("s0")
  expect(floating.variants?.dark).toBe(true)
  expect(floating.variants?.styles[1]?.style?.fill).toBe("s3")
  expect(floating.style?.shadow?.length).toBeGreaterThan(0)

  // Pure backdrop-glass preset + native backdrop-blur-* + atomic backdrop-* overrides on any box host
  expect(
    compiler.style("rect", "backdrop-glass backdrop-blur-[1.5px] backdrop-refract-24 backdrop-vibrancy-140 backdrop-rim-95 backdrop-tint-[#ffffff1a]"),
  ).toEqual({
    style: {
      backdropEffect: {
        name: "glass",
        params: {
          blur: 1.5,
          refraction: 24,
          vibrancy: 1.4,
          rim: 0.95,
          tint: "#ffffff1a",
        },
      },
    },
  })

  // Explicit backdrop-blur-* overrides preset blur cleanly on containers as well as rects
  const frostedCard = compiler.style("stack", "bg-s1/78 dark:bg-s1/74 backdrop-blur-md border border-glass-border rounded-xl")
  expect(frostedCard.style?.fill).toBe("s1/78")
  expect(frostedCard.style?.radius).toBe(12)
  expect(frostedCard.style?.border).toEqual({ width: 1, color: "glassBorder" })
  expect(frostedCard.style?.backdropEffect).toEqual({ name: "blur", params: { blur: 12 } })
  expect(frostedCard.variants?.dark).toBe(true)
  expect(frostedCard.variants?.styles[1]?.style?.fill).toBe("s1/74")

  // Arbitrary decimal brackets also work for vibrancy and rim on box hosts
  expect(compiler.style("stack", "backdrop-glass backdrop-vibrancy-[1.35] backdrop-rim-[0.82]")).toEqual({
    style: {
      backdropEffect: {
        name: "glass",
        params: {
          blur: 5,
          refraction: 18,
          vibrancy: 1.35,
          rim: 0.82,
          tint: "glassTint",
        },
      },
    },
  })

  // Floating glass preset + backdrop-blur-[2px] override + theme color tint with alpha modifier and reactive tint binding
  const tinted = compiler.style("stack", "backdrop-glass-floating backdrop-blur-[2px] backdrop-tint-accent/20 border border-glass-border rounded-2xl shadow-lg")
  expect(tinted.style?.border).toEqual({ width: 1, color: "glassBorder" })
  expect(tinted.style?.radius).toBe(16)
  expect(tinted.style?.shadow?.length).toBeGreaterThan(0)
  expect(tinted.style?.backdropEffect).toEqual({
    name: "glass",
    params: {
      blur: 2,
      refraction: 20,
      vibrancy: 1.4,
      rim: 0.96,
      tint: "accent/20",
    },
  })

  const boundTint = compiler.style("rect", "backdrop-glass backdrop-tint-(--__tw0)", true)
  expect(boundTint.style?.backdropEffect?.params?.tint).toEqual({ binding: "--__tw0", type: "color" })

  // Backdrop presets are rejected only on <Image>, not on box hosts
  expect(() => compiler.style("image", "backdrop-glass")).toThrow(/<Image>/)
  expect(() => compiler.style("image", "backdrop-blur-md")).toThrow(/<Image>/)

  // Legacy surface-glass / glass / surface-blur / surface-frosted utilities are cleanly removed
  for (const legacy of ["surface-glass", "surface-blur", "surface-frosted", "glass", "glass-blur-4"]) {
    expect(() => compiler.style("rect", legacy)).toThrow(/unknown utility/i)
  }

  // Custom @utility binding --sunglint-paint and --sunglint-backdrop both work on any container/rect
  const shaderThemeCss = `
@theme static {
  --theme-base: zinc;
  --theme-accent: blue;
}
@utility surface-aura {
  @apply border border-border rounded-2xl;
  --sunglint-paint: "aura";
  --sunglint-effect-intensity: 0.85;
  --sunglint-effect-tint: var(--color-accent);
}
@utility backdrop-lens {
  --sunglint-backdrop: "lens";
  --sunglint-effect-zoom: var(--zoom);
}
`
  const shaderCompiler = await createCompiler(defaults, shaderThemeCss, 16)
  expect(shaderCompiler.style("stack", "surface-aura")).toEqual({
    style: {
      radius: 16,
      border: { width: 1, color: "border" },
      paintEffect: {
        name: "aura",
        params: { intensity: 0.85, tint: "accent" },
      },
    },
  })
  expect(shaderCompiler.style("stack", "backdrop-lens").style?.backdropEffect).toEqual({
    name: "lens",
    params: { zoom: { __sunglintVar: "--zoom", kind: "number" } },
  })
  expect(() => shaderCompiler.style("image", "backdrop-lens")).toThrow(/<Image>/)
})

test("app theme CSS can define custom @utility surface presets and override built-in ones", async () => {
  const customThemeCss = `
@theme static {
  --theme-base: zinc;
  --theme-accent: blue;
}
@utility surface-hero {
  @apply bg-s1 border border-accent/30 rounded-2xl shadow-lg;
  &:hover {
    @apply bg-s2;
  }
}
@utility surface-card {
  @apply bg-s2 rounded-2xl;
}
`
  const compiler = await createCompiler(defaults, customThemeCss, 16)

  // Custom @utility surface-hero compiles and allows inline overrides
  const hero = compiler.style("stack", "surface-hero rounded-3xl")
  expect(hero.style?.fill).toBe("s1")
  expect(hero.style?.radius).toBe(24)
  expect(hero.style?.border).toEqual({ width: 1, color: "accent/30" })
  expect(hero.style?.hover).toEqual({ fill: "s2" })
  expect(hero.style?.shadow?.length).toBeGreaterThan(0)

  // Replacing built-in surface-card cleanly drops the default border
  expect(compiler.style("stack", "surface-card")).toEqual({
    style: {
      fill: "s2",
      radius: 16,
    },
  })
})
