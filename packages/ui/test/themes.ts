import type { Theme } from "../src"

// ui has no design system of its own, so its tests paint with a small fixed table. These names extend the seven ui
// itself declares.
declare module "../src/render/theme" {
  interface ThemeColorNames {
    surface: true
    panel: true
    mutedText: true
    danger: true
    shadow: true
    red: true
    pink: true
  }
}

export const testLight: Theme = Object.freeze({
  mode: "light",
  colors: Object.freeze({
    background: "#fafafa", surface: "#ffffff", panel: "#f4f4f5", border: "#e4e4e7", text: "#18181b",
    mutedText: "#71717b", accent: "#155dfc", selection: "#dbeafe", highlight: "#eff6ff", backdrop: "#0000004d",
    danger: "#e7000b", shadow: "#000000", red: "#e7000b", pink: "#e60076",
  }),
})

export const testDark: Theme = Object.freeze({
  mode: "dark",
  colors: Object.freeze({
    background: "#09090b", surface: "#18181b", panel: "#18181b", border: "#27272a", text: "#fafafa",
    mutedText: "#9f9fa9", accent: "#2b7fff", selection: "#1c398e", highlight: "#162456", backdrop: "#0000008c",
    danger: "#fb2c36", shadow: "#000000", red: "#fb2c36", pink: "#f6339a",
  }),
})
