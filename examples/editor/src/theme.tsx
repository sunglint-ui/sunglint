/** @jsxImportSource @sunglint/ui */
import { ThemeContext, useContext, type Child, type ReadonlySignal, type Theme } from "@sunglint/ui"
import { createTheme, type ThemeConfig } from "@sunglint/tailwind"

/** Water for everything at rest, and the gold of the reflected sun for what the user has changed. */
const shared: ThemeConfig = {
  base: "sea",
  accent: "tide",
  warning: "glint",
  scales: {
    sea: {
      50: "#e9f0f2", 100: "#dde7ea", 200: "#cddade", 300: "#b1c3ca", 400: "#8aa1ab", 500: "#536c77",
      600: "#425a65", 700: "#2d4450", 800: "#1e3541", 900: "#11232d", 950: "#0a1820",
    },
    tide: {
      50: "#e6f4f7", 100: "#aed9e3", 200: "#9dd3de", 300: "#6fc0d0", 400: "#58b5c8", 500: "#45a9be",
      600: "#10708a", 700: "#0d5b71", 800: "#0c4a5c", 900: "#123f4e", 950: "#0c2c38",
    },
    glint: { 500: "#f2c14e", 600: "#a16a00" },
  },
}

// `s1` is the header of a diff, which belongs to the open file.
const light = createTheme({
  ...shared,
  links: {
    s1: "white", selection: "tide-300", codeComment: "base-500",
    codeKeyword: "#2f5bb7", codeString: "#8a5a00", codeNumber: "#b4491f", codeTag: "#0d6a83",
  },
}, "light")

const dark = createTheme({
  ...shared,
  links: {
    selection: "tide-700", codeComment: "#7893a0",
    codeKeyword: "#93b8f2", codeString: "#e8c98a", codeNumber: "#f0a07c", codeTag: "#6fd0df",
  },
}, "dark")

/** Give the editor its own colours, in the light or dark mode of the window around it. */
export function EditorTheme(props: { children: Child }): Child {
  const window = useContext(ThemeContext)
  const theme: ReadonlySignal<Theme> = { get: () => window.get().mode === "light" ? light : dark }
  return <ThemeContext.Provider value={theme}>{props.children}</ThemeContext.Provider>
}
