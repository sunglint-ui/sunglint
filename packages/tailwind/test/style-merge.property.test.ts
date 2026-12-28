import { describe, expect, test } from "bun:test"
import { getDefaultTailwindCompiler, transformTailwindTsx } from "../src/browser"
import { cn, cva, resolveClassProps } from "../src/runtime"
import type { ClassValue } from "@sunglint/ui"

/** Deterministic PRNG (Mulberry32) so property tests are 100% reproducible. */
function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)]!
}

const compiler = await getDefaultTailwindCompiler()

function compileToken(classes: string): ClassValue {
  const compiled = compiler.componentStyle(classes)
  return {
    __sunglintTw: true,
    ...(compiled.box ? { box: compiled.box } : {}),
    ...(compiled.text ? { text: compiled.text } : {}),
  } as unknown as ClassValue
}

function compileStaticFastPath(classes: string): Record<string, unknown> {
  return compiler.style("stack", classes) as Record<string, unknown>
}

const borderWidths = ["border", "border-2", "border-4"] as const
const borderColors = ["border-border", "border-accent", "border-danger", "border-success"] as const
const shadowSizes = ["shadow-xs", "shadow-sm", "shadow-md", "shadow-lg"] as const
const shadowColors = ["shadow-accent/30", "shadow-danger/25", "shadow-border/50"] as const
const insetShadowSizes = ["inset-shadow-xs", "inset-shadow-sm"] as const
const insetShadowColors = ["inset-shadow-accent/40", "inset-shadow-danger/30"] as const
const transitionChannels = ["transition-colors", "transition-transform", "transition-opacity", "transition-all"] as const
const durations = ["duration-100", "duration-150", "duration-300", "duration-500"] as const
const delays = ["delay-0", "delay-75", "delay-150"] as const
const easings = ["ease-linear", "ease-in", "ease-out", "ease-in-out"] as const
const paddings = ["p-2", "p-4", "px-3", "py-5", "pt-1", "pr-6", "pb-2", "pl-4"] as const
const sizes = ["size-full", "w-full", "h-full", "w-32", "w-64", "h-8", "h-12"] as const
const fills = ["bg-surface", "bg-panel", "bg-accent", "bg-s1", "bg-s2", "region-focal", "backdrop-glass"] as const
const radii = ["rounded-md", "rounded-xl", "rounded-full"] as const

const ringWidths = ["ring-1", "ring-2", "ring-4"] as const
const ringColors = ["ring-accent", "ring-danger"] as const
const ringOffsets = ["ring-offset-1", "ring-offset-2"] as const
const ringOffsetColors = ["ring-offset-surface", "ring-offset-panel"] as const
const transforms = ["translate-x-2", "translate-y-4", "scale-105", "rotate-45", "rotate-x-45", "rotate-y-12"] as const

const allAtomPools = [
  borderWidths, borderColors, shadowSizes, shadowColors, insetShadowSizes, insetShadowColors,
  transitionChannels, durations, delays, easings, paddings, sizes, fills, radii,
  ringWidths, ringColors, ringOffsets, ringOffsetColors, transforms,
] as const

function randomPatchString(next: () => number, count: number): string {
  const chosen: string[] = []
  const usedPools = new Set<number>()
  for (let i = 0; i < count; i++) {
    const poolIdx = Math.floor(next() * allAtomPools.length)
    if (usedPools.has(poolIdx)) continue
    usedPools.add(poolIdx)
    chosen.push(pick(next, allAtomPools[poolIdx]!))
  }
  return chosen.join(" ")
}

describe("Property tests: compositional Tailwind style merging", () => {
  test("Property 1 (Associativity): cn(cn(A, B), C) === cn(A, cn(B, C)) === cn(A, B, C) across 150 random triples", () => {
    const next = rng(0x51a1e001)
    for (let trial = 0; trial < 150; trial++) {
      const a = compileToken(randomPatchString(next, 1 + Math.floor(next() * 4)))
      const b = compileToken(randomPatchString(next, 1 + Math.floor(next() * 4)))
      const c = compileToken(randomPatchString(next, 1 + Math.floor(next() * 4)))

      const leftAssoc = resolveClassProps(cn(cn(a, b), c), "box")
      const rightAssoc = resolveClassProps(cn(a, cn(b, c)), "box")
      const flat = resolveClassProps(cn(a, b, c), "box")

      expect(leftAssoc).toEqual(flat)
      expect(rightAssoc).toEqual(flat)
    }
  })

  test("Property 2 (Idempotence): cn(T, T) === T across 100 random style patches", () => {
    const next = rng(0x51a1e002)
    for (let trial = 0; trial < 100; trial++) {
      const t = compileToken(randomPatchString(next, 1 + Math.floor(next() * 6)))
      expect(resolveClassProps(cn(t, t), "box")).toEqual(resolveClassProps(t, "box"))
    }
  })

  test("Property 3 (Commutativity of orthogonal partial patches): border, shadow, inset-shadow, transition, and width/height", () => {
    // Border width x border color
    for (const w of borderWidths) {
      for (const c of borderColors) {
        const tw = compileToken(w)
        const tc = compileToken(c)
        const expected = compileStaticFastPath(`${w} ${c}`)
        expect(resolveClassProps(cn(tw, tc), "box")).toEqual(expected)
        expect(resolveClassProps(cn(tc, tw), "box")).toEqual(expected)
      }
    }

    // Shadow size x shadow color
    for (const s of shadowSizes) {
      for (const c of shadowColors) {
        const ts = compileToken(s)
        const tc = compileToken(c)
        const expected = compileStaticFastPath(`${s} ${c}`)
        expect(resolveClassProps(cn(ts, tc), "box")).toEqual(expected)
        expect(resolveClassProps(cn(tc, ts), "box")).toEqual(expected)
      }
    }

    // Inset shadow size x inset shadow color
    for (const s of insetShadowSizes) {
      for (const c of insetShadowColors) {
        const ts = compileToken(s)
        const tc = compileToken(c)
        const expected = compileStaticFastPath(`${s} ${c}`)
        expect(resolveClassProps(cn(ts, tc), "box")).toEqual(expected)
        expect(resolveClassProps(cn(tc, ts), "box")).toEqual(expected)
      }
    }

    // Transition channel x duration x delay x easing (all 24 permutations for sampled combinations)
    const next = rng(0x51a1e003)
    for (let trial = 0; trial < 40; trial++) {
      const ch = pick(next, transitionChannels)
      const dur = pick(next, durations)
      const del = pick(next, delays)
      const ease = pick(next, easings)
      const parts = [ch, dur, del, ease]
      const expected = compileStaticFastPath(parts.join(" "))
      // Test forward, reverse, and shuffled orderings
      const reversed = [...parts].reverse()
      const shuffled = [...parts].sort(() => next() - 0.5)
      expect(resolveClassProps(cn(...parts.map(compileToken)), "box")).toEqual(expected)
      expect(resolveClassProps(cn(...reversed.map(compileToken)), "box")).toEqual(expected)
      expect(resolveClassProps(cn(...shuffled.map(compileToken)), "box")).toEqual(expected)
    }

    // size-full overridden cleanly by partial width or height
    for (const override of ["w-64", "h-12", "w-32", "h-8"] as const) {
      const merged = resolveClassProps(cn(compileToken("size-full"), compileToken(override)), "box")
      expect(merged.sizing).toBeUndefined()
      if (override.startsWith("w-")) {
        expect(merged.height).toBe("100%")
        expect(typeof merged.width).toBe("number")
      } else {
        expect(merged.width).toBe("100%")
        expect(typeof merged.height).toBe("number")
      }
    }
  })

  test("Property 4 (Static vs Dynamic Split Parity): arbitrary partition of disjoint utilities matches single static compilation", () => {
    const disjointGroups = [
      borderWidths,
      borderColors,
      shadowSizes,
      shadowColors,
      transitionChannels,
      durations,
      easings,
      radii,
      ["bg-surface", "bg-panel", "bg-accent"] as const,
      ["w-32", "w-64", "w-full"] as const,
      ["h-8", "h-12", "h-full"] as const,
      ["pt-1", "pt-3"] as const,
      ["pr-2", "pr-4"] as const,
      ["pb-1", "pb-3"] as const,
      ["pl-2", "pl-4"] as const,
    ] as const

    const next = rng(0x51a1e004)
    for (let trial = 0; trial < 120; trial++) {
      // Pick 2..7 disjoint utilities
      const k = 2 + Math.floor(next() * 6)
      const indices = new Set<number>()
      while (indices.size < k) indices.add(Math.floor(next() * disjointGroups.length))
      const utils = [...indices].map(idx => pick(next, disjointGroups[idx]!))

      // Partition into 2 or 3 chunks (simulating base class + cva variant + classList patch)
      const split1 = 1 + Math.floor(next() * (utils.length - 1))
      const chunkA = utils.slice(0, split1).join(" ")
      const rest = utils.slice(split1)
      const chunks = rest.length >= 2 && next() > 0.5
        ? [chunkA, rest.slice(0, Math.floor(rest.length / 2)).join(" "), rest.slice(Math.floor(rest.length / 2)).join(" ")]
        : [chunkA, rest.join(" ")]

      const staticProps = compileStaticFastPath(utils.join(" "))
      const dynamicProps = resolveClassProps(cn(...chunks.map(compileToken)), "box")
      expect(dynamicProps).toEqual(staticProps)
    }
  })

  test("Property 5 (Padding axis precedence): p-* -> px-* -> pl-* matches Tailwind cascade across all orderings", () => {
    const cases: Array<[string[], Record<string, number> | number]> = [
      [["p-4", "px-2"], { top: 16, right: 8, bottom: 16, left: 8 }],
      [["px-2", "p-4"], 16],
      [["p-4", "py-2", "pt-1"], { top: 4, right: 16, bottom: 8, left: 16 }],
      [["px-3", "py-6"], { top: 24, right: 12, bottom: 24, left: 12 }],
      [["pt-2", "pr-4", "pb-6", "pl-8"], { top: 8, right: 16, bottom: 24, left: 32 }],
      [["p-2", "pt-4", "p-6"], 24],
    ]
    for (const [parts, expectedPadding] of cases) {
      const merged = resolveClassProps(cn(...parts.map(compileToken)), "box")
      expect(merged.padding).toEqual(expectedPadding)
    }
  })

  test("Property 6 (cva pre-fold & conditional static split parity): cached cva tokens preserve cn() composition and single-varying conditional classes eliminate mergeTwHostProps", () => {
    const baseTok = compileToken("p-2 rounded-md border border-border transition-colors shadow-xs text-xs font-medium")
    const vActive = compileToken("bg-accent text-on-accent")
    const vIdle = compileToken("bg-s1 text-text")
    const sSm = compileToken("px-3 py-1")
    const sLg = compileToken("px-6 py-3")
    const compoundTok = compileToken("border-2")
    const recipe = cva(baseTok, {
      variants: {
        active: { true: vActive, false: vIdle },
        size: { sm: sSm, lg: sLg },
      },
      compoundVariants: [{ active: true, size: "lg", class: compoundTok }],
      defaultVariants: { active: false, size: "sm" },
    })

    const priors = [compileToken("p-4 bg-panel shadow-sm"), compileToken("px-1 border-accent")]
    const afters = [compileToken("py-4 border-4 duration-300 shadow-accent/30"), compileToken("shadow-none font-bold")]
    for (const active of [false, true] as const) {
      for (const size of ["sm", "lg"] as const) {
        const a = recipe({ active, size })
        const b = recipe({ active, size })
        expect(a).toBe(b)
        const refParts = [baseTok, active ? vActive : vIdle, size === "sm" ? sSm : sLg, ...(active && size === "lg" ? [compoundTok] : [])]
        const ref = cn(...refParts)
        expect(resolveClassProps(a, "box")).toEqual(resolveClassProps(ref, "box"))
        expect(resolveClassProps(a, "text")).toEqual(resolveClassProps(ref, "text"))
        for (const prior of priors) {
          expect(resolveClassProps(cn(prior, a), "box")).toEqual(resolveClassProps(cn(prior, ref), "box"))
          expect(resolveClassProps(cn(prior, a), "text")).toEqual(resolveClassProps(cn(prior, ref), "text"))
        }
        for (const after of afters) {
          expect(resolveClassProps(cn(a, after), "box")).toEqual(resolveClassProps(cn(ref, after), "box"))
          expect(resolveClassProps(cn(a, after), "text")).toEqual(resolveClassProps(cn(ref, after), "text"))
        }
      }
    }

    const ternarySrc = `
      import { Rect } from "@sunglint/ui"
      export const Box = (on: boolean) => <Rect width={14} height={14} class={on ? "bg-accent rounded-sm" : "bg-s1 rounded-sm"} />
    `
    const ternaryOut = transformTailwindTsx(ternarySrc, { compiler })!
    expect(ternaryOut).not.toContain("mergeTwHostProps")
    expect(ternaryOut).toContain('"radius":4')
    expect(ternaryOut).toContain('"fill":((on)?("accent"):("s1"))')

    const andSrc = `
      import { Rect } from "@sunglint/ui"
      export const Box = (on: boolean) => <Rect class={on && "bg-accent"} />
    `
    const andOut = transformTailwindTsx(andSrc, { compiler })!
    expect(andOut).not.toContain("mergeTwHostProps")
    expect(andOut).toContain('"fill":((on)?("accent"):(undefined))')
  })

  test("Property 7 (No field is lost): composing classes one by one equals the class string that names them all, also in states", () => {
    const next = rng(0x51a1e007)
    // What a state can change, and what only the base style has. No two pools write the same field.
    const statePools = [
      borderColors, shadowSizes, shadowColors, insetShadowSizes, insetShadowColors, ["bg-accent", "bg-s1"],
      ringWidths, ringColors, ringOffsets, ringOffsetColors, ["opacity-50", "opacity-80"],
      ["translate-x-1", "translate-x-2"], ["translate-y-4"], ["scale-105"], ["rotate-45"], ["rotate-x-45"], ["rotate-y-12"],
    ] as const
    const basePools = [...statePools, borderWidths, radii] as const
    for (let trial = 0; trial < 300; trial++) {
      const state = pick(next, ["", "hover:", "active:", "focus:", "focus-visible:", "disabled:", "group-hover:"])
      const chosen = (state ? statePools : basePools).filter(() => next() < 0.4).map(pool => state + pick<string>(next, pool))
      const composed = resolveClassProps(cn(...chosen.map(compileToken)), "box")
      expect(composed, chosen.join(" ")).toEqual(compileStaticFastPath(chosen.join(" ")))
    }
  })
})
