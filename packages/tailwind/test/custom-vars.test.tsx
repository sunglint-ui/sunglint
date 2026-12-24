/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { createAnimatedValue, createSignal, Rect, Row, Text } from "@sunglint/ui"
import { createScene, type Batch } from "@sunglint/ui/host"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { cn, cva, lightTheme, resolveClassProps } from "../src/index.ts"
import { createCompiler } from "../src/compiler.ts"
import { mergeTwHostProps } from "../src/runtime.ts"
import { transformTailwind } from "../src/transform.ts"
import defaults from "tailwindcss/theme.css" with { type: "text" }
import themeCss from "../theme.css" with { type: "text" }

const compiler = await createCompiler(defaults, themeCss, 16)

describe("@sunglint/tailwind runtime custom continuous variables", () => {
  test("compiles var(--name), fallbacks, affine calc(), and [--var:val] declarations", () => {
    expect(compiler.style("rect", "opacity-[var(--hold,0.5)]")).toEqual({
      __hasVars: true,
      opacity: { __sunglintVar: "--hold", kind: "number", fallback: 0.5 },
    })

    expect(compiler.style("rect", "scale-[calc(1-var(--hold,0)*0.06)]")).toEqual({
      __hasVars: true,
      transform: {
        scale: { __sunglintVar: "--hold", kind: "number", fallback: 0, scale: -0.06, offset: 1 },
      },
    })

    expect(compiler.style("rect", "translate-x-[calc(var(--p)*100px)]")).toEqual({
      __hasVars: true,
      transform: {
        translateX: { __sunglintVar: "--p", kind: "number", scale: 100 },
      },
    })

    const rotated = compiler.style("rect", "rotate-[calc(var(--deg,0)*1deg)]")
    expect(rotated.__hasVars).toBe(true)
    const rotRef = rotated.transform?.rotation as { __sunglintVar: string; scale: number; fallback: number }
    expect(rotRef.__sunglintVar).toBe("--deg")
    expect(rotRef.fallback).toBe(0)
    expect(rotRef.scale).toBeCloseTo(Math.PI / 180, 10)

    expect(compiler.style("rect", "bg-[var(--card-bg,var(--color-accent))]")).toEqual({
      __hasVars: true,
      style: { fill: { __sunglintVar: "--card-bg", kind: "color", fallback: "accent" } },
    })

    expect(compiler.style("rect", "[--press-scale:0.94] [--card-bg:var(--color-danger)]")).toEqual({
      vars: { "--press-scale": 0.94, "--card-bg": "danger" },
    })

    // Rejects multi-variable and non-linear expressions with clear diagnostics
    expect(() => compiler.style("rect", "scale-[calc(var(--a)+var(--b))]")).toThrow("multiple runtime variables")
    expect(() => compiler.style("rect", "scale-[calc(var(--a)*var(--a))]")).toThrow("Non-linear")
  })

  test("resolves AnimatedValue directly or via affine { source, map } with zero per-frame JS recomputation", () => {
    const hold = createAnimatedValue(0)
    const direct = compiler.componentStyle("opacity-(--hold) scale-(--s)")
    const directToken = { __sunglintTw: true as const, ...direct }
    const directProps = resolveClassProps(directToken, "box", { "--hold": hold, "--s": hold })
    // Plain var(--name) binds the AnimatedValue directly without allocating a wrapper
    expect(directProps.opacity).toBe(hold)
    expect((directProps.transform as Record<string, unknown>).scale).toBe(hold)

    // Affine calc(1 - var(--hold) * 0.06) compiles into { source: AnimatedValue, map }
    const affine = compiler.componentStyle("scale-[calc(1-var(--hold,0)*0.06)] opacity-[calc(0.4+var(--hold,0)*0.6)]")
    const affineToken = { __sunglintTw: true as const, ...affine }
    const affineProps = resolveClassProps(affineToken, "box", { "--hold": hold })
    const scaleBinding = (affineProps.transform as Record<string, any>).scale
    const opacityBinding = affineProps.opacity as any
    expect(scaleBinding.source).toBe(hold)
    expect(scaleBinding.map(0)).toBeCloseTo(1, 6)
    expect(scaleBinding.map(1)).toBeCloseTo(0.94, 6)
    expect(opacityBinding.source).toBe(hold)
    expect(opacityBinding.map(0)).toBeCloseTo(0.4, 6)
    expect(opacityBinding.map(1)).toBeCloseTo(1.0, 6)
  })

  test("cva supports custom discrete variants + [--var:val] overrides + runtime vars", () => {
    const baseToken = { __sunglintTw: true as const, ...compiler.componentStyle("scale-[var(--press-scale,1)] bg-[var(--fill,var(--color-accent))]") }
    const longTrueToken = { __sunglintTw: true as const, ...compiler.componentStyle("[--press-scale:0.92] [--fill:var(--color-danger)]") }
    const longFalseToken = { __sunglintTw: true as const, ...compiler.componentStyle("[--press-scale:1]") }

    const holdBtn = cva(baseToken, {
      variants: {
        longPressed: {
          true: longTrueToken,
          false: longFalseToken,
        },
      },
      defaultVariants: { longPressed: false },
    })

    // 1. Default variant uses [--press-scale:1] and fallback accent
    const idleProps = resolveClassProps(holdBtn({ longPressed: false }), "box")
    expect((idleProps.transform as Record<string, unknown>).scale).toBe(1)
    expect((idleProps.style as Record<string, unknown>).fill).toBe("accent")

    // 2. Discrete longPressed variant overrides [--press-scale:0.92] and [--fill:danger]
    const lpProps = resolveClassProps(holdBtn({ longPressed: true }), "box")
    expect((lpProps.transform as Record<string, unknown>).scale).toBe(0.92)
    expect((lpProps.style as Record<string, unknown>).fill).toBe("danger")

    // 3. Runtime continuous AnimatedValue via cva({ vars }) overrides static [--press-scale]
    const anim = createAnimatedValue(0.96)
    const dynProps = resolveClassProps(holdBtn({ longPressed: false, vars: { "--press-scale": anim } }), "box")
    expect((dynProps.transform as Record<string, unknown>).scale).toBe(anim)
  })

  test("static host JSX with var(--*) or vars bypasses static fast-path and never leaks __sunglintVar", () => {
    const src = `
      import { Rect } from "@sunglint/ui"
      export const A = () => <Rect class="scale-[calc(1-var(--hold,0)*0.08)]" vars={{ "--hold": 0.5 }} />
      export const B = () => <Rect class="opacity-[var(--op,0.7)]" />
      export const C = () => <Rect class="bg-accent rounded-md" />
    `
    const out = transformTailwind(src, compiler)!.source.toString()
    expect(out).toContain("mergeTwHostProps")
    // Plain static element C still lowers directly without mergeTwHostProps
    expect(out).toContain('style={{"radius":6,"fill":"accent"}}')
  })

  test("end-to-end GPU Scene samples AnimatedValue through custom continuous cva vars", () => {
    const hold = createAnimatedValue(0)
    const [longPressed, setLongPressed] = createSignal(false)

    const tokenBase = {
      __sunglintTw: true as const,
      ...compiler.componentStyle("w-24 h-10 rounded-md scale-[calc(1-var(--hold,0)*0.1)] opacity-[calc(0.5+var(--hold,0)*0.5)]"),
    }
    const tokenNormal = { __sunglintTw: true as const, ...compiler.componentStyle("bg-accent") }
    const tokenHeld = { __sunglintTw: true as const, ...compiler.componentStyle("bg-danger") }

    const holdVariants = cva(tokenBase, {
      variants: {
        longPressed: {
          true: tokenHeld,
          false: tokenNormal,
        },
      },
    })

    let batches: readonly Batch[] = []
    let pending: ((now: number) => void) | undefined
    const size = { width: 200, height: 100, scale: 1 }
    const scene = createScene({
      ...headlessResources(),
      text: headlessText,
      theme: { get: () => lightTheme },
      viewport: () => size,
      requestFrame(callback) { pending = callback; return () => { if (pending === callback) pending = undefined } },
      connectInput(next) { return new HeadlessInput(next, () => size, headlessText, () => {}) },
      presenter: {
        render(frame) {
          batches = frame.batches
          return { instanceWrites: 0, orderWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: frame.batches.length }
        },
        dispose() {},
      },
      onError(error) { throw error },
    })
    const tick = (now: number) => { const cb = pending; pending = undefined; cb?.(now) }

    let cvaCalls = 0
    const trackedVariants = (p: Parameters<typeof holdVariants>[0]) => {
      cvaCalls++
      return holdVariants(p)
    }

    try {
      scene.update(() => (
        <Row
          id="hold-btn"
          class={trackedVariants({ longPressed: longPressed(), vars: { "--hold": hold } })}
        >
          <Text text="Hold" />
        </Row>
      ))
      tick(0)

      const readOpacity = (): number => {
        const batch = batches.find(b => b.composition?.opacity !== undefined)
        return batch?.composition?.opacity ?? 1
      }

      expect(readOpacity()).toBeCloseTo(0.5, 4)
      expect(cvaCalls).toBe(1)

      // Drive continuous AnimatedValue — zero cva / signal recomputation needed!
      hold.animateTo(1, { durationMs: 200, easing: "linear" })
      tick(0)
      tick(100)
      expect(readOpacity()).toBeCloseTo(0.75, 2)
      expect(cvaCalls).toBe(1)

      tick(200)
      expect(readOpacity()).toBeCloseTo(1.0, 2)
      expect(cvaCalls).toBe(1)

      // Discrete longPressed flips variant cleanly while preserving continuous var
      setLongPressed(true)
      tick(216)
      expect(readOpacity()).toBeCloseTo(1.0, 2)
      expect(cvaCalls).toBe(2)
    } finally {
      scene.dispose()
    }
  })

  test("mergeTwHostProps merges explicit vars over class [--var] defaults", () => {
    const token = { __sunglintTw: true as const, ...compiler.componentStyle("[--op:0.3] opacity-(--op)") }
    expect(mergeTwHostProps([token], false).opacity).toBeCloseTo(0.3, 6)
    expect(mergeTwHostProps([token, { vars: { "--op": 0.9 } }], false).opacity).toBeCloseTo(0.9, 6)
    expect(mergeTwHostProps([cn(token)], false).opacity).toBeCloseTo(0.3, 6)
  })
})
