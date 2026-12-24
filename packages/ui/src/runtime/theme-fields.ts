import {
  constantPaintColor, fallbackTheme, resolveThemeColor, type Color, type PaintColor, type RawColor, type Theme,
} from "../render/theme"
import { readScoped, scopedSignal, ThemeContext, type ContextScope, type ScopedSignal } from "./context"
import { createKeyedProjection, type Accessor, type ReadonlySignal } from "./reactive"

export type ThemeSource = ScopedSignal<Theme>

/** Hosts retain the same Provider accessor as the component that created them. */
export function themeSource(scope: ContextScope | undefined, root: ReadonlySignal<Theme>): ThemeSource {
  return scope ? scope.value.get as Accessor<ReadonlySignal<Theme>> : root
}

const dark = Symbol()
const motion = Symbol()
const background = Symbol()
type Field = PaintColor | typeof dark | typeof motion | typeof background

const field = createKeyedProjection(readScoped<Theme>, (theme, key: Field) => {
  switch (key) {
    case dark: return theme.mode === "dark"
    case motion: return theme.motion?.reduce === true
    case background: return theme.colors.background ?? fallbackTheme.colors.background!
    default: return resolveThemeColor(theme, key)
  }
})

export function readDarkMode(): boolean {
  return field(scopedSignal(ThemeContext), dark) === true
}

export function readReducedMotion(source: ThemeSource): boolean {
  return field(source, motion) === true
}

export function readBackground(source: ThemeSource): Color {
  return field(source, background) as Color
}

export function readPaintColor(source: ThemeSource, color: PaintColor): RawColor {
  return constantPaintColor(color) ?? field(source, color) as RawColor
}
