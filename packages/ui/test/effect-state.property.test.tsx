/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import {
  FrameDegradationController, Layers, Overlay, Rect, ThemeContext, createAnimatedValue, defineBackdropShader, defineShaderPaint,
  fallbackTheme, registerEffect, signal, type Theme,
} from "@sunglint/ui"
import {
  Compositor, createScene, isBackdrop, resolveBackdropEffectBinding, type Batch,
} from "@sunglint/ui/host"
import { PaintUniforms } from "../src/render/paint-uniforms"
import { manualFrames, mountScene, noInput, noResources, tablePresenter } from "./harness"

const viewport = { width: 480, height: 240, pixelWidth: 600, pixelHeight: 300 }
// Exercise the host's compiled class protocol without a runtime dependency on Tailwind.
const glass = {
  __sunglintTw: true,
  box: { style: { backdropEffect: { name: "glass", params: {
    blur: { __sunglintVar: "--b", kind: "number" }, spotX: { __sunglintVar: "--x", kind: "number" },
  } } } },
} as const

function snapshot(batches: readonly Batch[]) {
  const cmd = new Compositor().plan(batches, viewport).commands.find(isBackdrop)!
  return [cmd.sigma, cmd.needsBlur, cmd.maxDisplacement, cmd.bounds, cmd.filterSize]
}

test("retained effect inputs match a fresh mount through zero and the half-resolution threshold", () => {
  for (const path of ["style", "vars", "getter"] as const) {
    for (const animated of [false, true]) {
      if (animated && path === "getter") continue
      const blur = animated ? createAnimatedValue(0) : signal(0)
      const spot = createAnimatedValue(0)
      const app = mountScene(() => (
        <Layers width={480} height={240}>
          {path === "vars" ? (
            Rect({ width: 80, height: 30, class: glass, vars: { "--b": blur, "--x": spot } })
          ) : (
            <Rect width={80} height={30} style={{ backdropEffect: { name: "glass",
              params: { blur: path === "getter" && "get" in blur ? blur.get() : blur, spotX: spot } } }} />
          )}
        </Layers>
      ))
      try {
        app.tick()
        const first = app.lastFrame!.batches
        for (const value of [8, 1.5, 1.6, 12, 0, 3, -1, 2]) {
          blur.set(value)
          expect(app.tick()?.layoutPasses).toBe(0)
          const cold = mountScene(() => (
            <Layers width={480} height={240}>
              <Rect width={80} height={30} style={{ backdropEffect: { name: "glass", params: { blur: value } } }} />
            </Layers>
          ))
          try {
            cold.tick()
            const expected = snapshot(cold.lastFrame!.batches)
            expect(expected[0]).toBe(Math.fround(Math.max(0, value) * 1.25))
            expect(snapshot(app.lastFrame!.batches)).toEqual(expected)
            spot.set(1 - spot.peek())
            expect(app.tick()?.layoutPasses).toBe(0)
            expect(snapshot(app.lastFrame!.batches)).toEqual(expected)
            if (path !== "getter") expect(app.lastFrame!.batches).toBe(first)
          } finally { cold.dispose() }
        }
      } finally { app.dispose() }
    }
  }
})

test("filter and uniform share one animation clock, suspend, resume, and drop old dependencies", () => {
  const value = createAnimatedValue(0)
  const mapped = { source: value, map: (v: number) => 8 * v }
  const changed: number[] = [], activityOnly: number[] = []
  const effect = resolveBackdropEffectBinding({ name: "glass", params: { blur: mapped, spotX: value } }, () => "#00000000")
  const uniforms = new PaintUniforms(() => {})
  const binding = uniforms.retain(effect.paint)
  const tick = (now: number) => {
    uniforms.update(now, (_, reason) => {
      if (reason === "values") changed.push(now)
      else activityOnly.push(now)
    })
    expect(effect.sigma).toBeCloseTo(binding.floats[7] * 8, 5)
  }
  tick(0)
  const motion = value.animateTo(1, { durationMs: 100, easing: "linear" })
  tick(10)
  tick(35)
  expect(effect.sigma).toBe(2)
  motion.pause()
  tick(65)
  expect(uniforms.hasWork).toBe(false)
  motion.resume()
  tick(105)
  tick(180)
  expect(effect.sigma).toBe(8)
  expect(changed).toEqual([0, 35, 180])
  expect(activityOnly).toEqual([10, 65, 105])
  uniforms.release(binding)
  value.set(0)
  expect(uniforms.hasWork).toBe(false)
})

test("dirty, clock-only and idle transitions preserve dependencies and skip unchanged GPU words", () => {
  const a = signal(4), b = signal(7), paused = signal(false), first = signal(true)
  let reads = 0, changes = 0
  const name = "test-clock-filter"
  registerEffect(name, {
    stage: "backdrop", shader: defineBackdropShader({ name, wgsl: "", uniformWords: 0, fields: [], usesTime: true }),
    sigma() { reads++; return first.get() ? a : b },
  })
  const effect = resolveBackdropEffectBinding({ name }, () => "#00000000")
  const uniforms = new PaintUniforms(() => {})
  const binding = uniforms.retain({ ...effect.paint, paused })
  const tick = (now: number) => {
    uniforms.update(now, () => { changes++ })
    return uniforms.table.flush(() => {})
  }
  tick(0)
  expect(tick(16)).toBe(1)
  expect(reads).toBe(1)
  paused.set(true)
  tick(32)
  expect(uniforms.hasWork).toBe(false)
  const previous = changes
  first.set(false)
  expect(tick(48)).toBe(0)
  expect(effect.sigma).toBe(7)
  expect(changes).toBe(previous + 1)
  a.set(3)
  expect(uniforms.hasWork).toBe(false)
  b.set(0)
  paused.set(false)
  tick(64)
  expect(effect.needsBlur).toBe(false)
  expect(reads).toBe(4)
  uniforms.release(binding)
  b.set(1)
  expect(uniforms.hasWork).toBe(false)
})

test("deferred tint reads stay in the binding's theme even after another scope records", () => {
  const tint = signal<"accent" | "text">("accent")
  const theme = signal<Theme>({ ...fallbackTheme, colors: { ...fallbackTheme.colors, accent: "#ff0000", text: "#00ff00" } })
  const app = mountScene(() => [
    ThemeContext.Provider({ value: theme, get children() {
      return Rect({ width: 32, height: 24, style: { backdropEffect: { name: "blur", params: { tint } } } })
    } }),
    Rect({ width: 32, height: 24, style: { backdropEffect: { name: "blur" } } }),
  ])
  try {
    for (const token of ["accent", "text", "accent"] as const) {
      tint.set(token)
      app.tick()
      const channels: number[] = []
      app.lastFrame!.tables.uniforms!.flush((bytes, start, length) => {
        channels.push(...new Float32Array(bytes, start, length / 4))
      }, true)
      expect(channels.slice(0, 4)).toEqual(token === "accent" ? [1, 0, 0, 1] : [0, 1, 0, 1])
    }
  } finally { app.dispose() }
})

test("a shared overlay composition drops and restores both draw roots at every visibility boundary", () => {
  const opacity = signal(0)
  const app = mountScene(() => Overlay({
    open: true, modal: true, opacity, placement: { kind: "center" }, width: 64,
    backdropClass: glass, vars: { "--b": 4, "--x": 0.5 }, style: { fill: "accent" },
    children: <Layers width={64} height={30} />,
  }))
  const compositor = new Compositor()
  try {
    for (const alpha of [0, 0.25, 1, 0.5, 0, 1, 0, 0.75]) {
      opacity.set(alpha)
      app.tick()
      const batches = app.lastFrame!.batches
      const plan = compositor.plan(batches, viewport)
      if (!alpha) expect(plan.commands).toHaveLength(0)
      else {
        expect(plan.commands.find(isBackdrop)?.opacity).toBe(alpha)
        expect(batches.some(b => !b.backdrop)).toBe(true)
      }
      plan.commit()
    }
  } finally { app.dispose() }
})

test("degraded effects observe only their fallback and resume from current filter inputs", () => {
  let slow = true
  class Budget extends FrameDegradationController {
    override recordFrame() { return super.recordFrame(slow ? 100 : 0) }
  }
  const clock = manualFrames()
  const blur = signal(4)
  const tint = signal<"#00000000" | "#ffffff">("#00000000")
  const states: (number | string)[] = []
  const scene = createScene({
    ...noResources, requestFrame: clock.requestFrame, connectInput: noInput,
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    degradation: new Budget({ enterFrames: 1, recoverFrames: 1 }),
    presenter: tablePresenter(({ batches }) => {
      states.push(batches[0]?.backdrop?.sigma ?? (batches.length ? "fill" : "empty"))
    }),
    onError(error) { throw error },
  })
  try {
    scene.update(() => <Rect width={80} height={30} style={{ backdropEffect: { name: "blur", params: { blur, tint } } }} />)
    clock.run(0)
    clock.run(16)
    blur.set(9)
    expect(clock.pending).toBe(false)
    tint.set("#ffffff")
    slow = false
    clock.run(32)
    clock.run(48)
    expect(states).toEqual([4, "empty", "fill", 9])
  } finally { scene.dispose() }
})

test("releasing a uniform binding clears cached filter sigma so detached reads stay live", () => {
  const blur = signal(12)
  const effect = resolveBackdropEffectBinding({ name: "blur", params: { blur } }, () => "#00000000")
  const uniforms = new PaintUniforms(() => {})
  const binding = uniforms.retain(effect.paint)
  uniforms.update(0)
  expect(effect.sigma).toBe(12)
  expect(effect.needsBlur).toBe(true)

  uniforms.release(binding)
  blur.set(0)
  expect(effect.sigma).toBe(0)
  expect(effect.needsBlur).toBe(false)
  blur.set(24)
  expect(effect.sigma).toBe(24)

  const reattached = uniforms.retain(effect.paint)
  expect(effect.sigma).toBe(24)
  uniforms.update(16)
  expect(effect.sigma).toBe(24)
  uniforms.release(reattached)
})

test("effect bindings survive fresh theme snapshots and still publish live palette changes", () => {
  const name = "test-retained-tint"
  registerEffect(name, {
    stage: "paint", shader: defineShaderPaint({ name, wgsl: "", uniformWords: 4, usesTime: false,
      fields: [{ name: "color", kind: "vec4f", offset: 0 }] }),
  })
  const clock = manualFrames()
  const accent = signal<"#ff0000" | "#00ff00">("#ff0000")
  const fill = signal<"#123456" | "#abcdef">("#123456")
  const writes: number[] = []
  let backdrop: Batch["backdrop"]
  const scene = createScene({
    ...noResources, requestFrame: clock.requestFrame, connectInput: noInput,
    viewport: () => ({ width: 200, height: 100, scale: 1 }),
    theme: { get: () => ({ ...fallbackTheme, colors: { ...fallbackTheme.colors, accent: accent.get() } }) },
    presenter: tablePresenter(({ batches }) => { backdrop = batches.find(b => b.backdrop)?.backdrop }, true),
    onFrame(stats) { writes.push(stats.uniformWrites) },
    onError(error) { throw error },
  })
  try {
    scene.update(() => [
      Rect({ width: 32, height: 24, style: { backdropEffect: { name: "blur", params: { tint: "accent" } } } }),
      Rect({ width: 32, height: 24, style: { paintEffect: { name, params: { color: "accent" } } } }),
      Rect({ width: 32, height: 24, style: { fill } }),
    ])
    clock.run(0)
    const initial = backdrop
    expect(initial).toBeDefined()
    for (let i = 1; i <= 6; i++) {
      if (i % 2) fill.set(fill.get() === "#123456" ? "#abcdef" : "#123456")
      else accent.set(accent.get() === "#ff0000" ? "#00ff00" : "#ff0000")
      clock.run(i * 16)
      expect(backdrop).toBe(initial)
      // Switching red and green changes exactly two words in each effect.
      expect(writes[i]).toBe(i % 2 ? 0 : 4)
    }
  } finally { scene.dispose() }
})
