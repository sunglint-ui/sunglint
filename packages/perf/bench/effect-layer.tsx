/** @jsxImportSource @sunglint/ui */
import {
  Layers, Rect, Row, createAnimatedValue, createSignal,
  defineBackdropShader, registerEffect, signal,
} from "@sunglint/ui"
import { isBackdrop } from "@sunglint/ui/host"
import { createHeadlessRunner } from "./headless-scene"
import SelectionGrid from "./selection-grid"

const magnifierShader = defineBackdropShader({
  name: "bench:magnifier",
  uniformWords: 1,
  usesTime: false,
  maxDisplacement: 12,
  needsBlur: false,
  fields: [{ name: "zoom", kind: "f32", offset: 0 }] as const,
  wgsl: `
    var<private> _zoom: f32;
    fn preparePaint(offset: u32, _size: vec2f, _scale: f32) { _zoom = bitcast<f32>(sunglintPaintWord(offset)); }
    fn shadeBackdrop(_uv: vec2f) -> vec4f { return sunglintSampleOriginal(vec2f(0.0)); }
  `,
})
registerEffect("bench-magnifier", { stage: "backdrop", shader: magnifierShader, defaults: { zoom: 1.4 } })

function bench(name: string, fn: () => Record<string, number | string>) {
  const result = fn()
  console.log(`\n[${name}]`)
  for (const [k, v] of Object.entries(result)) {
    console.log(`  ${k}: ${typeof v === "number" ? v.toFixed(3) : v}`)
  }
}

// Scenario 1: 4,000-element dashboard + 12 backdrop-glass cards + 100 incremental state updates
bench("Scenario 1: 4,000 elements + 12 backdrop-glass cards (mount + 100 frames)", () => {
  let setActiveIdx!: (index: number) => void
  const items = Array.from({ length: 4000 }, (_, i) => i)
  const glassCards = Array.from({ length: 12 }, (_, i) => i)

  const t0 = performance.now()
  const run = createHeadlessRunner(() => (
    <SelectionGrid items={items} glassCards={glassCards} connect={set => { setActiveIdx = set }} />
  ))
  const mountMs = performance.now() - t0
  const backdropCount = run.initialPlan.commands.filter(isBackdrop).length

  const t1 = performance.now()
  for (let frame = 1; frame <= 100; frame++) {
    setActiveIdx(frame % 4000)
    run.flush()
  }
  const updateMs = performance.now() - t1
  const totalBatches = run.frame.batches.length
  run.dispose()
  return {
    mountMs,
    avgFrameMs: updateMs / 100,
    totalBatches,
    backdropPasses: backdropCount,
  }
})

// Scenario 2: 50 idle hidden glass boxes (opacity: 0)
bench("Scenario 2: 50 hidden backdrop-glass boxes (opacity: 0)", () => {
  const cards = Array.from({ length: 50 }, (_, i) => i)
  const t0 = performance.now()
  const run = createHeadlessRunner(() => (
    <Layers width={1280} height={800}>
      <Rect width={1280} height={800} class="bg-s0" />
      <Row sizing="overlay" wrap width={1280} class="gap-2 p-2">
        {cards.map(() => (
          <Rect width={100} height={60} opacity={0} class="backdrop-glass border border-glass-border rounded-2xl" />
        ))}
      </Row>
    </Layers>
  ))
  const mountMs = performance.now() - t0
  const backdropCount = run.initialPlan.commands.filter(isBackdrop).length
  const totalBatches = run.frame.batches.length
  run.dispose()
  return {
    mountMs,
    backdropPasses: backdropCount,
    totalBatches,
  }
})

// Scenario 3: 200 frames of animated Solid <-> Glass cross-fade + vars AnimatedValue refraction/spotlight
bench("Scenario 3: Solid <-> Glass cross-fade + 60fps vars uniform (200 frames)", () => {
  const [lifted, setLifted] = createSignal(false)
  const scale = createAnimatedValue(1)
  const spotX = createAnimatedValue(0.2)
  const run = createHeadlessRunner(() => (
    <Layers width={400} height={240}>
      <Rect width={400} height={240} class="bg-s0" />
      <Layers sizing="overlay" width={180} height={80} transform={{ scale }}>
        <Rect
          sizing="matchParent"
          pointerEvents="none"
          accessibility={false}
          class="backdrop-glass border border-glass-border rounded-2xl backdrop-spot-x-[var(--sx)] backdrop-spot-intensity-80"
          vars={{ "--sx": spotX }}
          opacity={lifted() ? 1 : 0}
        />
        <Rect sizing="matchParent" class="surface-card" opacity={lifted() ? 0 : 1} />
      </Layers>
    </Layers>
  ), 400, 240)

  const t0 = performance.now()
  let totalBackdropPasses = 0
  for (let f = 0; f < 200; f++) {
    if (f % 20 === 0) {
      setLifted(v => !v)
      scale.set(f % 40 === 0 ? 1.08 : 1.0)
    }
    spotX.set((f % 100) / 100)
    const plan = run.flush()
    totalBackdropPasses += plan.commands.filter(isBackdrop).length
  }
  const elapsedMs = performance.now() - t0
  run.dispose()
  return {
    totalMs: elapsedMs,
    avgFrameMs: elapsedMs / 200,
    totalBackdropPasses,
  }
})

// Scenario 4: Pure blur vs Glass vs non-blur custom BackdropShader sample footprint
bench("Scenario 4: Blur vs Glass vs Non-Blur Custom Backdrop footprint", () => {
  const run = createHeadlessRunner(() => (
    <Layers width={800} height={600}>
      <Rect width={800} height={600} class="bg-s0" />
      <Rect sizing="overlay" width={200} height={100} class="backdrop-blur-[6px]" />
      <Rect sizing="overlay" width={200} height={100} class="backdrop-glass backdrop-blur-[6px] border border-glass-border rounded-2xl" />
      <Rect sizing="overlay" width={200} height={100} style={{ backdropEffect: { name: "bench-magnifier" } }} />
    </Layers>
  ), 800, 600)
  const backdrops = run.initialPlan.commands.filter(isBackdrop)
  const [b0, b1, b2] = backdrops
  run.dispose()
  return {
    blurBounds: b0 ? `${b0.bounds.width}x${b0.bounds.height} (sigma=${b0.sigma}, needsBlur=${b0.needsBlur}, disp=${b0.maxDisplacement})` : "none",
    glassBounds: b1 ? `${b1.bounds.width}x${b1.bounds.height} (sigma=${b1.sigma}, needsBlur=${b1.needsBlur}, disp=${b1.maxDisplacement})` : "none",
    magnifierBounds: b2 ? `${b2.bounds.width}x${b2.bounds.height} (sigma=${b2.sigma}, needsBlur=${b2.needsBlur}, disp=${b2.maxDisplacement})` : "none",
  }
})

// Compare two equivalent reactive inputs. Include scene updates and planning, exclude mount and GPU work.
bench("Scenario 5: 256 changing blur radii, median CPU ms/frame over 7 paired rounds", () => {
  const sources = [signal(0), signal(0)]
  const runners = sources.map((blur, index) => createHeadlessRunner(() => (
    <Layers width={800} height={600}>
      {Array.from({ length: 256 }, () => (
        <Rect width={80} height={30}
          style={{ backdropEffect: { name: "blur", params: { blur: index === 0 ? blur.get() : blur } } }} />
      ))}
    </Layers>
  ), 800, 600))
  const samples: number[][] = [[], []]
  try {
    for (let round = 0; round < 8; round++) {
      const times = [0, 0]
      for (let frame = 0; frame < 40; frame++) {
        const value = (frame % 8) * 0.75
        for (const index of round % 2 ? [0, 1] : [1, 0]) {
          const start = performance.now()
          sources[index].set(value)
          const plan = runners[index].flush()
          plan.commit()
          times[index] += performance.now() - start
          if (plan.commands.length !== 256 || !plan.commands.every(c => isBackdrop(c) && c.sigma === 2 * value)) {
            throw new Error("Expected all 256 blur radii to match this frame")
          }
        }
      }
      if (round) times.forEach((time, i) => samples[i].push(time / 40))
    }
    const [styleMs, bindingMs] = samples.map(times => times.sort((a, b) => a - b)[3])
    return { styleMs, bindingMs, speedup: styleMs / bindingMs }
  } finally { runners.forEach(runner => runner.dispose()) }
})
