import { describe, expect, test } from "bun:test"
import * as ui from "../src/index"
import { hostPrimitives } from "../src/host-primitives"

describe("@sunglint/ui namespace exports", () => {
  test("exposes all 11 cohesive namespaces alongside flat compatibility exports", () => {
    expect(ui.Views.hostPrimitives).toBe(hostPrimitives)
    expect(ui.Views.Col).toBe(ui.Col)
    expect(ui.Views.Rect).toBe(ui.Rect)
    expect(ui.Views.Overlay).toBe(ui.Overlay)

    expect(ui.ControlFlow.Show).toBe(ui.Show)
    expect(ui.ControlFlow.For).toBe(ui.For)

    expect(ui.Reactive.createSignal).toBe(ui.createSignal)
    expect(ui.Reactive.createContext).toBe(ui.createContext)

    expect(ui.Layouts.Resizer).toBe(ui.Resizer)
    expect(ui.Layouts.createScrollController).toBe(ui.createScrollController)

    expect(ui.Interaction.createFocusHandle).toBe(ui.createFocusHandle)
    expect(ui.Interaction.createRovingFocus).toBe(ui.createRovingFocus)
    expect(ui.Interaction.interact).toBe(ui.interact)

    expect(ui.A11y.useAnnouncer).toBe(ui.useAnnouncer)
    expect(ui.Animation.spring).toBe(ui.spring)
    expect(ui.Rendering.Canvas).toBe(ui.Canvas)
    expect(ui.Rendering.ThemeContext).toBe(ui.ThemeContext)
    expect(ui.TextEngine.EditorTextLayout).toBe(ui.EditorTextLayout)
    expect(ui.App.TitleBar).toBe(ui.TitleBar)
    expect(ui.App.createRouter).toBe(ui.createRouter)
    expect(typeof ui.Host).toBe("object")
  })
})
