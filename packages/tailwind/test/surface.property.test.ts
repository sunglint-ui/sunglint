import { expect, test } from "bun:test"
import type { ThemeMode } from "@sunglint/ui"
import {
  checkTheme, chromaticFamilies, compositeOver, contrastRatio, createTheme, grayFamilies,
  relativeLuminance, surfaceStepRoles,
} from "../src"

const modes: readonly ThemeMode[] = ["light", "dark"]
const customSeeds = [
  "#64748b", "#6b7280", "#78716c", "#475569",
  "#3b82f6", "#10b981", "#f59e0b", "#ef4444",
  "#8b5cf6", "#06b6d4", "#ec4899", "#14b8a6",
] as const

function assertSurfaceInvariants(
  theme: ReturnType<typeof createTheme>,
  mode: ThemeMode,
) {
  // 1. S0..S9 monotonic luminance ladder across every step.
  const luminances = surfaceStepRoles.map(role => relativeLuminance(theme.colors[role]))
  for (let i = 1; i < luminances.length; i++) {
    if (mode === "light") expect(luminances[i]).toBeLessThan(luminances[i - 1])
    else expect(luminances[i]).toBeGreaterThan(luminances[i - 1])
  }

  // 2. Polarity-inverted state overlays deepen light surfaces and illuminate dark surfaces.
  if (mode === "light") {
    const baseLum = relativeLuminance(theme.colors.s0)
    const hoverLum = relativeLuminance(compositeOver(theme.colors.stateHover, theme.colors.s0))
    const activeLum = relativeLuminance(compositeOver(theme.colors.stateActive, theme.colors.s0))
    expect(activeLum).toBeLessThan(hoverLum)
    expect(hoverLum).toBeLessThan(baseLum)
  } else {
    const baseLum = relativeLuminance(theme.colors.s1)
    const hoverLum = relativeLuminance(compositeOver(theme.colors.stateHover, theme.colors.s1))
    const activeLum = relativeLuminance(compositeOver(theme.colors.stateActive, theme.colors.s1))
    expect(activeLum).toBeGreaterThan(hoverLum)
    expect(hoverLum).toBeGreaterThan(baseLum)
  }

  // 4. Primary text contrast baseline holds on background and surface.
  expect(contrastRatio(theme.colors.text, theme.colors.background)).toBeGreaterThanOrEqual(7)
  expect(contrastRatio(theme.colors.text, theme.colors.surface)).toBeGreaterThanOrEqual(7)
}

test("Property: every built-in grayFamily x mode preserves S0..S9 monotonicity and contrast invariants", () => {
  for (const base of grayFamilies) {
    for (const mode of modes) {
      const theme = createTheme({ base, accent: "blue" }, mode)
      assertSurfaceInvariants(theme, mode)
      const textIssues = checkTheme(theme).filter(issue => issue.colors.includes("text"))
      expect(textIssues).toEqual([])
    }
  }
})

test("Property: every chromaticFamily accent x mode satisfies readable text contrast and Surface Stack invariants", () => {
  for (const accent of chromaticFamilies) {
    for (const mode of modes) {
      const theme = createTheme({ base: "zinc", accent }, mode)
      assertSurfaceInvariants(theme, mode)
      const onAccentRatio = contrastRatio(theme.colors.onAccent, theme.colors.accent)
      expect(onAccentRatio).toBeGreaterThanOrEqual(4.5)
    }
  }
})

test("Property: generated custom scales preserve S0..S9 monotonicity and Surface Stack contrast baselines", () => {
  for (const seed of customSeeds) {
    for (const mode of modes) {
      const theme = createTheme({ base: "brand", accent: "brand", scales: { brand: seed } }, mode)
      assertSurfaceInvariants(theme, mode)
    }
  }
})
