/** @jsxImportSource @sunglint/ui */
import {
  Canvas, CanvasLayer, Col, Layers, Rect, Row, ScrollView, Show, Text, ThemeContext, TitleBar,
  createEffect, createSignal, interact, onCleanup, rawColor, untracked, useContext, useCustomPassHost, withAlpha,
  type Child, type CustomPassHandle, type PaintColor,
} from "@sunglint/ui"
import { Button, Code, Slider } from "@sunglint/components"
import {
  AURORA_PREVIEW_WGSL, MAX_PARTICLES, RIPPLE_PREVIEW_WGSL, auroraShader, buildInitialParticles,
  particleFieldPass, rippleShader,
} from "./shaders"

export type ShaderStudioTab = "paint" | "compute"
export type ShaderPaintPreset = "aurora" | "ripple"

export interface ShaderStudioController {
  setTab(tab: ShaderStudioTab): void
  setPaintPreset(preset: ShaderPaintPreset): void
  togglePaused(): void
  toggleSource(): void
  resetParticles(): void
}

export interface ShaderStudioAppProps {
  readonly defaultTab?: ShaderStudioTab
  readonly translucent?: boolean
  readonly onController?: (controller: ShaderStudioController) => void
}

interface ColorPaletteOption {
  readonly id: string
  readonly label: string
  readonly a: `#${string}`
  readonly b: `#${string}`
}

const PALETTES: readonly ColorPaletteOption[] = [
  { id: "aurora", label: "Aurora", a: "#22d3ee", b: "#a855f7" },
  { id: "sunset", label: "Solar", a: "#fb923c", b: "#ec4899" },
  { id: "emerald", label: "Emerald", a: "#34d399", b: "#3b82f6" },
  { id: "crimson", label: "Neon", a: "#f43f5e", b: "#6366f1" },
]

export function ShaderStudioApp(props: ShaderStudioAppProps): Child {
  const themeSignal = useContext(ThemeContext)
  const customPassHostSignal = useCustomPassHost()
  const isDark = () => themeSignal.get().mode !== "light"

  const [tab, setTab] = createSignal<ShaderStudioTab>(props.defaultTab ?? "paint")
  const [paintPreset, setPaintPreset] = createSignal<ShaderPaintPreset>("aurora")
  const [paused, setPaused] = createSignal(false)
  const [showSource, setShowSource] = createSignal(true)

  // Shader Paint reactive uniforms
  const [paletteIdx, setPaletteIdx] = createSignal(0)
  const [speed, setSpeed] = createSignal(1.1)
  const [frequency, setFrequency] = createSignal(3.2)
  const [intensity, setIntensity] = createSignal(0.92)
  const [warp, setWarp] = createSignal(1.0)
  const [rippleCenter, setRippleCenter] = createSignal<readonly [number, number]>([0.5, 0.5])

  // Compute Custom Pass reactive tuning
  const [particleCount, setParticleCount] = createSignal(16_384)
  const [swirl, setSwirl] = createSignal(1.15)
  const [damping, setDamping] = createSignal(0.985)
  const [particleSize, setParticleSize] = createSignal(2.4)
  const [repelMode, setRepelMode] = createSignal(false)
  const [pointerActive, setPointerActive] = createSignal(false)
  const [pointerPressed, setPointerPressed] = createSignal(false)
  const [pointerPx, setPointerPx] = createSignal<readonly [number, number]>([0, 0])
  const [pointerNdc, setPointerNdc] = createSignal<readonly [number, number]>([0, 0])
  const [simResetTick, setSimResetTick] = createSignal(0)

  const titleBarFill = (): PaintColor =>
    props.translucent ? (isDark() ? rawColor("#121319b0") : rawColor("#ffffffba")) : "surface"
  const panelFill = (): PaintColor =>
    props.translucent ? (isDark() ? rawColor("#0e1017a8") : rawColor("#f4f5f9b8")) : "panel"
  const hairline = (): PaintColor =>
    isDark() ? rawColor("#ffffff16") : rawColor("#00000014")

  // Bind reactive `ShaderPaint` instances once (uniforms read signals reactively with zero re-allocation)
  const activePalette = () => PALETTES[paletteIdx()] ?? PALETTES[0]
  const auroraFill = auroraShader.bind(
    {
      colorA: { get: () => activePalette().a },
      colorB: { get: () => activePalette().b },
      speed: { get: () => speed() },
      frequency: { get: () => frequency() },
      intensity: { get: () => intensity() },
      warp: { get: () => warp() },
    },
    { paused: { get: () => paused() } },
  )

  const rippleFill = rippleShader.bind(
    {
      accent: { get: () => activePalette().a },
      base: { get: () => (isDark() ? "#090b14" : "#1e1b4b") },
      rings: { get: () => frequency() * 2.2 },
      speed: { get: () => speed() },
      center: { get: () => rippleCenter() },
    },
    { paused: { get: () => paused() } },
  )

  // Allocate GPU storage buffers & portable custom pass reactively when a CustomPassHost attaches
  let particleBufferId: number | undefined
  let uniformBufferId: number | undefined
  let passHandle: CustomPassHandle | undefined
  let lastPassCount = 0
  let lastFrameAt = 0
  let clockTarget = 1
  const uniformScratch = new Float32Array(8)
  const uniformBytes = new Uint8Array(uniformScratch.buffer)

  createEffect(() => {
    const host = customPassHostSignal.get()
    if (!host) return
    const initial = buildInitialParticles(MAX_PARTICLES)
    const pBuf = host.createStorageBuffer(initial.byteLength)
    host.writeStorageBuffer(pBuf, 0, new Uint8Array(initial.buffer, initial.byteOffset, initial.byteLength))
    const uBuf = host.createStorageBuffer(uniformScratch.byteLength)
    const count = untracked(particleCount)
    const handle = host.createCustomPass(particleFieldPass, {
      vertexCount: 6,
      instanceCount: count,
      uniformBuffer: uBuf,
      data0: pBuf,
      rwData: pBuf,
      workgroups: [Math.ceil(count / 64), 1, 1],
    })
    particleBufferId = pBuf
    uniformBufferId = uBuf
    passHandle = handle
    lastPassCount = count
    // The layer may have drawn its placeholder already.
    setSimResetTick(n => n + 1)

    onCleanup(() => {
      host.releaseCustomPass(handle)
      host.releaseStorageBuffer(pBuf)
      host.releaseStorageBuffer(uBuf)
      if (passHandle === handle) passHandle = undefined
      if (particleBufferId === pBuf) particleBufferId = undefined
      if (uniformBufferId === uBuf) uniformBufferId = undefined
    })
  })

  function resetParticles(): void {
    const host = customPassHostSignal.get()
    if (host && particleBufferId !== undefined) {
      const fresh = buildInitialParticles(MAX_PARTICLES)
      host.writeStorageBuffer(particleBufferId, 0, new Uint8Array(fresh.buffer, fresh.byteOffset, fresh.byteLength))
      host.requestPresent()
    }
    setSimResetTick(n => n + 1)
  }

  props.onController?.({
    setTab,
    setPaintPreset,
    togglePaused: () => setPaused(v => !v),
    toggleSource: () => setShowSource(v => !v),
    resetParticles,
  })

  const activeSourceCode = () => {
    if (tab() === "compute") return particleFieldPass.wgsl.trim()
    return paintPreset() === "aurora" ? AURORA_PREVIEW_WGSL : RIPPLE_PREVIEW_WGSL
  }

  const activeSourceFilename = () => {
    if (tab() === "compute") return "particle-field.custom-pass.wgsl"
    return paintPreset() === "aurora" ? "aurora.paint.wgsl" : "ripple.paint.wgsl"
  }

  return (
    <Col width="100%" height="100%" align="stretch" style={{ fill: props.translucent ? "transparent" : "background" }}>
      <TitleBar
        height={44}
        controlsSpacing={10}
        gap={10}
        align="center"
        style={{ fill: titleBarFill(), borderBottom: { width: 1, color: hairline() } }}
        leading={
          <Row align="center" gap={8}>
            <Text text="GPU Shader Studio" class="text-xs font-semibold text-text" />
            <Row align="center" class="h-5 px-2 rounded-full bg-panel border border-border">
              <Text
                text={tab() === "compute" ? "WGSL Compute + Render" : "defineShaderPaint"}
                class="text-xs font-medium leading-none text-text"
              />
            </Row>
          </Row>
        }
        trailing={
          <Row align="center" gap={6}>
            <Row
              gap={2}
              padding={2}
              style={{ fill: "panel", radius: 7, border: { width: 1, color: "border" } }}
            >
              {([
                { id: "paint", label: "Shader Paint" },
                { id: "compute", label: "Compute Pass" },
              ] as const).map(item => (
                <Row
                  padding={{ top: 3, bottom: 3, left: 9, right: 9 }}
                  cursor="pointer"
                  style={{
                    fill: tab() === item.id ? "surface" : "transparent",
                    radius: 5,
                  }}
                  accessibility={() => ({
                    role: "tab",
                    label: item.label,
                    selected: tab() === item.id,
                    onPress: () => setTab(item.id),
                  })}
                  onClick={() => setTab(item.id)}
                >
                  <Text
                    text={item.label}
                    accessibility={false}
                    class={tab() === item.id ? "text-xs font-medium text-text" : "text-xs font-medium text-muted-text"}
                  />
                </Row>
              ))}
            </Row>

            <Button size="sm" variant="outline" onPress={() => setPaused(v => !v)}>{paused() ? "Resume" : "Pause"}</Button>
            <Button size="sm" variant={showSource() ? "secondary" : "ghost"} onPress={() => setShowSource(v => !v)}>WGSL</Button>
          </Row>
        }
      />

      <Row grow={1} align="stretch">
        {/* Main Interactive GPU Stage */}
        <Col grow={1} align="stretch" padding={14} gap={12}>
          <Show
            when={tab() === "compute"}
            fallback={
              <Col grow={1} align="stretch" gap={12}>
                {/* Interactive Shader Paint hero stage */}
                <Layers
                  grow={1}
                  clip
                  style={{
                    fill: paintPreset() === "aurora" ? auroraFill : rippleFill,
                    radius: 14,
                    border: { width: 1, color: hairline() },
                  }}
                  interact={interact(target => target.on("pointermove", e => {
                    if (e.size.width > 0 && e.size.height > 0) {
                      setRippleCenter([
                        Math.max(0, Math.min(1, e.position.x / e.size.width)),
                        Math.max(0, Math.min(1, e.position.y / e.size.height)),
                      ])
                    }
                  }))}
                >
                  <Col width="100%" height="100%" padding={18} justify="between" pointerEvents="none">
                    <Row align="center" justify="between">
                      <Row
                        padding={{ top: 5, bottom: 5, left: 10, right: 10 }}
                        gap={6}
                        align="center"
                        style={{
                          fill: rawColor("#090b14aa"),
                          radius: 999,
                          border: { width: 1, color: rawColor("#ffffff28") },
                        }}
                      >
                        <Text
                          text={paintPreset() === "aurora" ? "Aurora Ribbon · defineShaderPaint()" : "Wave Interference · Move Pointer"}
                          color={rawColor("#f8fafc")}
                          class="text-xs font-medium"
                        />
                      </Row>
                      <Row
                        padding={{ top: 4, bottom: 4, left: 9, right: 9 }}
                        style={{
                          fill: rawColor("#090b14aa"),
                          radius: 999,
                          border: { width: 1, color: rawColor("#ffffff24") },
                        }}
                      >
                        <Text
                          text={paused() ? "Clock Paused" : "60/120 Hz GPU Clock"}
                          color={rawColor("#cbd5e1")}
                          class="text-xs font-mono"
                        />
                      </Row>
                    </Row>

                    {/* Demonstrate ShaderPaint clipped inside rounded UI cards & pills */}
                    <Row gap={10} align="end" justify="between">
                      <Col
                        padding={{ top: 10, bottom: 10, left: 14, right: 14 }}
                        gap={2}
                        style={{
                          fill: rawColor("#090b14b8"),
                          radius: 10,
                          border: { width: 1, color: rawColor("#ffffff22") },
                        }}
                      >
                        <Text text="SDF-Clipped Shader Paint" color={rawColor("#ffffff")} class="text-sm font-semibold" />
                        <Text
                          text="Bound directly to style.fill — shares border-radius, shadows, and reactive signal uniforms."
                          color={rawColor("#cbd5e1")}
                          class="text-xs"
                        />
                      </Col>

                      <Row
                        padding={{ top: 8, bottom: 8, left: 14, right: 14 }}
                        style={{
                          fill: paintPreset() === "aurora" ? rippleFill : auroraFill,
                          radius: 999,
                          border: { width: 1.5, color: rawColor("#ffffff66") },
                        }}
                      >
                        <Text text="Nested Shader Pill" color={rawColor("#ffffff")} class="text-xs font-semibold" />
                      </Row>
                    </Row>
                  </Col>
                </Layers>

                {/* Live WGSL Source Drawer */}
                <Show when={showSource()}>
                  <Code
                    code={activeSourceCode()}
                    language="wgsl"
                    filename={activeSourceFilename()}
                    lineNumbers
                    copyable
                    height={165}
                  />
                </Show>
              </Col>
            }
          >
            {/* Compute + Vertex + Fragment Custom Pass Stage */}
            <Col grow={1} align="stretch" gap={12}>
              <Canvas
                grow={1}
                clip
                style={{
                  fill: rawColor("#060812"),
                  radius: 14,
                  border: { width: 1, color: hairline() },
                }}
                onPointerLeave={() => {
                  setPointerActive(false)
                  setPointerPressed(false)
                }}
                interact={interact(target => [
                  target.on("pointermove", e => {
                    if (e.size.width <= 0 || e.size.height <= 0) return
                    const ndcX = (e.position.x / e.size.width) * 2 - 1
                    const ndcY = 1 - (e.position.y / e.size.height) * 2
                    setPointerActive(true)
                    setPointerPx([e.position.x, e.position.y])
                    setPointerNdc([ndcX, ndcY])
                  }),
                  target.on("pointerdown", down => {
                    if (down.size.width > 0 && down.size.height > 0) {
                      setPointerPx([down.position.x, down.position.y])
                      setPointerNdc([
                        (down.position.x / down.size.width) * 2 - 1,
                        1 - (down.position.y / down.size.height) * 2,
                      ])
                    }
                    setPointerActive(true)
                    setPointerPressed(true)
                    const offMove = target.on("pointermove", mv => {
                      if (mv.size.width > 0 && mv.size.height > 0) {
                        setPointerPx([mv.position.x, mv.position.y])
                        setPointerNdc([
                          (mv.position.x / mv.size.width) * 2 - 1,
                          1 - (mv.position.y / mv.size.height) * 2,
                        ])
                      }
                    })
                    const finish = () => {
                      offMove()
                      offUp()
                      offCancel()
                      setPointerPressed(false)
                    }
                    const offUp = target.on("pointerup", finish)
                    const offCancel = target.on("pointercancel", finish)
                  }),
                ])}
              >
                {/* Layer 1: GPU Compute + Instanced Vertex-Pulling Custom Pass */}
                <CanvasLayer
                  draw={(ctx, size) => {
                    const host = customPassHostSignal.get()
                    void simResetTick()

                    if (!host || !passHandle || uniformBufferId === undefined || particleBufferId === undefined) {
                      ctx.fillText(
                        "Portable WGSL Custom Pass runs live on WebGPU, Metal, and Direct3D 12.",
                        18,
                        20,
                        { color: rawColor("#94a3b8"), font: "500 12px system-ui" },
                      )
                      return
                    }

                    // Keep demand-driven VSync ticking smoothly while running; stops at 0% GPU when paused.
                    // Note: `ctx.animated(key, target)` initializes at `target` (done=true) on a fresh chunk,
                    // so flipping `clockTarget` whenever it reaches its endpoint guarantees an active track
                    // across initial mount, tab switches, Pause/Resume, and long-running sessions.
                    if (!paused()) {
                      const clockOpts = { durationMs: 60_000, easing: "linear" } as const
                      const cur = ctx.animated("compute-clock", clockTarget, clockOpts)
                      if (cur === clockTarget) {
                        clockTarget = clockTarget === 0 ? 1 : 0
                        ctx.animated("compute-clock", clockTarget, clockOpts)
                      }
                    }

                    const activeCount = particleCount()
                    if (activeCount !== lastPassCount) {
                      lastPassCount = activeCount
                      host.updateCustomPass(passHandle, {
                        vertexCount: 6,
                        instanceCount: activeCount,
                        uniformBuffer: uniformBufferId,
                        data0: particleBufferId,
                        rwData: particleBufferId,
                        workgroups: [Math.ceil(activeCount / 64), 1, 1],
                      })
                    }

                    const now = typeof performance !== "undefined" ? performance.now() : 0
                    const dt = paused()
                      ? 0
                      : lastFrameAt > 0
                        ? Math.min(0.032, Math.max(0.004, (now - lastFrameAt) / 1000))
                        : 0.016
                    lastFrameAt = paused() ? 0 : now

                    const [nx, ny] = pointerNdc()
                    const activeForce = pointerActive()
                      ? (pointerPressed() ? (repelMode() ? 1.4 : -1.4) : (repelMode() ? -1.0 : 1.0))
                      : 0

                    uniformScratch[0] = nx
                    uniformScratch[1] = ny
                    uniformScratch[2] = activeForce
                    uniformScratch[3] = dt
                    uniformScratch[4] = damping()
                    uniformScratch[5] = swirl()
                    uniformScratch[6] = particleSize()
                    uniformScratch[7] = activeCount
                    host.writeStorageBuffer(uniformBufferId, 0, uniformBytes)

                    ctx.drawCustom?.(0, 0, size.width, size.height, passHandle)
                  }}
                />

                {/* Layer 2: Strict Z-Order 2D Vector HUD overlaid directly above the Custom GPU Pass */}
                <CanvasLayer
                  pointerEvents="none"
                  draw={(ctx, { width, height }) => {
                    // Subtle corner crosshair grid ticks
                    const tickColor = rawColor("#ffffff1c")
                    ctx.drawLine(14, 14, 28, 14, tickColor, 1)
                    ctx.drawLine(14, 14, 14, 28, tickColor, 1)
                    ctx.drawLine(width - 28, height - 14, width - 14, height - 14, tickColor, 1)
                    ctx.drawLine(width - 14, height - 28, width - 14, height - 14, tickColor, 1)

                    // Live pointer gravity/vortex reticle
                    if (pointerActive()) {
                      const [px, py] = pointerPx()
                      const repelling = pointerPressed() ? !repelMode() : repelMode()
                      const ringColor = repelling ? rawColor("#f43f5ecc") : rawColor("#38bdf8cc")
                      const haloColor = repelling ? rawColor("#f43f5e24") : rawColor("#38bdf824")
                      ctx.fillCircle(px, py, pointerPressed() ? 30 : 22, haloColor)
                      ctx.strokeCircle(px, py, pointerPressed() ? 30 : 22, ringColor, 1.25)
                      ctx.fillCircle(px, py, 3, ringColor)
                    }

                    // Bottom-left telemetry pill rendered in 2D HUD layer
                    const wg = Math.ceil(particleCount() / 64)
                    const label = `${particleCount().toLocaleString()} particles · ${wg} workgroups (@workgroup_size(64)) · ${
                      repelMode() ? "Repel" : "Attract"
                    } (hold click to invert)`
                    ctx.fillRect(14, height - 36, Math.min(width - 28, 430), 24, rawColor("#090b14b8"), 999)
                    ctx.strokeRect(14, height - 36, Math.min(width - 28, 430), 24, rawColor("#ffffff22"), 1, 999)
                    ctx.fillText(label, 24, height - 31, {
                      font: "500 11px ui-monospace, SFMono-Regular, Menlo, monospace",
                      lineHeight: 14,
                      color: rawColor("#e2e8f0"),
                    })
                  }}
                />
              </Canvas>

              <Show when={showSource()}>
                <Code
                  code={activeSourceCode()}
                  language="wgsl"
                  filename={activeSourceFilename()}
                  lineNumbers
                  copyable
                  height={155}
                />
              </Show>
            </Col>
          </Show>
        </Col>

        {/* Right Inspector Sidebar */}
        <Col
          width={256}
          align="stretch"
          style={{ fill: panelFill(), borderLeft: { width: 1, color: hairline() } }}
        >
          <ScrollView grow={1} axis="vertical" padding={14}>
            <Show
              when={tab() === "compute"}
              fallback={
                <Col gap={14}>
                  <Col gap={6}>
                    <Text text="Shader Material" class="text-xs font-semibold text-text" />
                    <Row gap={6}>
                      <Button grow={1} size="sm" variant={paintPreset() === "aurora" ? "default" : "outline"} onPress={() => setPaintPreset("aurora")}>Aurora</Button>
                      <Button grow={1} size="sm" variant={paintPreset() === "ripple" ? "default" : "outline"} onPress={() => setPaintPreset("ripple")}>Ripple</Button>
                    </Row>
                  </Col>

                  <Col gap={6}>
                    <Text text="Color Palette" class="text-xs font-semibold text-text" />
                    <Row gap={6} wrap>
                      {PALETTES.map((pal, idx) => (
                        <Row
                          padding={{ top: 4, bottom: 4, left: 8, right: 8 }}
                          gap={5}
                          align="center"
                          cursor="pointer"
                          style={{
                            fill: paletteIdx() === idx ? "surface" : "transparent",
                            radius: 6,
                            border: { width: 1, color: paletteIdx() === idx ? "accent" : "border" },
                          }}
                          accessibility={() => ({
                            role: "button",
                            label: `${pal.label} palette`,
                            selected: paletteIdx() === idx,
                            onPress: () => setPaletteIdx(idx),
                          })}
                          onClick={() => setPaletteIdx(idx)}
                        >
                          <Rect width={10} height={10} style={{ fill: rawColor(pal.a), radius: 99 }} />
                          <Text text={pal.label} accessibility={false} class="text-xs text-text" />
                        </Row>
                      ))}
                    </Row>
                  </Col>

                  <Col gap={4}>
                    <Row justify="between">
                      <Text text="Speed" class="text-xs text-muted-text" />
                      <Text text={`${speed().toFixed(2)}×`} class="text-xs font-mono text-text" />
                    </Row>
                    <Slider min={0.1} max={3.0} step={0.05} value={speed()} onChange={setSpeed} />
                  </Col>

                  <Col gap={4}>
                    <Row justify="between">
                      <Text text={paintPreset() === "aurora" ? "Frequency" : "Ring Density"} class="text-xs text-muted-text" />
                      <Text text={frequency().toFixed(1)} class="text-xs font-mono text-text" />
                    </Row>
                    <Slider min={1.0} max={7.0} step={0.1} value={frequency()} onChange={setFrequency} />
                  </Col>

                  <Show when={paintPreset() === "aurora"}>
                    <Col gap={12}>
                      <Col gap={4}>
                        <Row justify="between">
                          <Text text="Intensity" class="text-xs text-muted-text" />
                          <Text text={`${Math.round(intensity() * 100)}%`} class="text-xs font-mono text-text" />
                        </Row>
                        <Slider min={0.25} max={1.25} step={0.05} value={intensity()} onChange={setIntensity} />
                      </Col>

                      <Col gap={4}>
                        <Row justify="between">
                          <Text text="Domain Warp" class="text-xs text-muted-text" />
                          <Text text={warp().toFixed(2)} class="text-xs font-mono text-text" />
                        </Row>
                        <Slider min={0.0} max={2.0} step={0.05} value={warp()} onChange={setWarp} />
                      </Col>
                    </Col>
                  </Show>

                  <Col
                    padding={10}
                    gap={4}
                    style={{
                      fill: withAlpha(themeSignal.get().colors.accent, isDark() ? 0.1 : 0.08),
                      radius: 8,
                      border: { width: 1, color: "accent/30" },
                    }}
                  >
                    <Text text="How it works" class="text-xs font-semibold text-text" />
                    <Text
                      text="defineShaderPaint() packs reactive signals directly into the GPU paintUniforms buffer and composites with SDF border-radius & shadows."
                      class="text-xs text-muted-text"
                    />
                  </Col>
                </Col>
              }
            >
              <Col gap={14}>
                <Col gap={6}>
                  <Text text="Particle Count" class="text-xs font-semibold text-text" />
                  <Row gap={6}>
                    {([4096, 8192, 16384] as const).map(n => (
                      <Button grow={1} size="sm" variant={particleCount() === n ? "default" : "outline"} onPress={() => setParticleCount(n)}>{`${n / 1024}k`}</Button>
                    ))}
                  </Row>
                </Col>

                <Col gap={6}>
                  <Text text="Pointer Field Mode" class="text-xs font-semibold text-text" />
                  <Row gap={6}>
                    <Button grow={1} size="sm" variant={!repelMode() ? "default" : "outline"} onPress={() => setRepelMode(false)}>Attract</Button>
                    <Button grow={1} size="sm" variant={repelMode() ? "default" : "outline"} onPress={() => setRepelMode(true)}>Repel</Button>
                  </Row>
                </Col>

                <Col gap={4}>
                  <Row justify="between">
                    <Text text="Swirl Force" class="text-xs text-muted-text" />
                    <Text text={swirl().toFixed(2)} class="text-xs font-mono text-text" />
                  </Row>
                  <Slider min={0.0} max={2.5} step={0.05} value={swirl()} onChange={setSwirl} />
                </Col>

                <Col gap={4}>
                  <Row justify="between">
                    <Text text="Velocity Damping" class="text-xs text-muted-text" />
                    <Text text={damping().toFixed(3)} class="text-xs font-mono text-text" />
                  </Row>
                  <Slider min={0.94} max={0.996} step={0.002} value={damping()} onChange={setDamping} />
                </Col>

                <Col gap={4}>
                  <Row justify="between">
                    <Text text="Particle Size" class="text-xs text-muted-text" />
                    <Text text={`${particleSize().toFixed(1)}px`} class="text-xs font-mono text-text" />
                  </Row>
                  <Slider min={1.2} max={5.0} step={0.2} value={particleSize()} onChange={setParticleSize} />
                </Col>

                <Button size="sm" variant="outline" onPress={resetParticles}>Reset Particles</Button>

                <Col
                  padding={10}
                  gap={4}
                  style={{
                    fill: withAlpha(themeSignal.get().colors.accent, isDark() ? 0.1 : 0.08),
                    radius: 8,
                    border: { width: 1, color: "accent/30" },
                  }}
                >
                  <Text text="Zero-Copy GPU Loop" class="text-xs font-semibold text-text" />
                  <Text
                    text="defineCustomPass() runs @compute fn cs on rwData every frame, then draws 16k instanced quads via vertex pulling under a 2D CanvasLayer HUD."
                    class="text-xs text-muted-text"
                  />
                </Col>
              </Col>
            </Show>
          </ScrollView>
        </Col>
      </Row>
    </Col>
  )
}
