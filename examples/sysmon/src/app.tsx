/** @jsxImportSource @sunglint/ui */
import {
  Canvas, Col, Match, Rect, Row, Spacer, Switch, Text, ThemeContext,
  createMemo, createSignal, onCleanup, rawColor, useContext,
  type CanvasContext, type Child, type PaintColor, type RawColor,
} from "@sunglint/ui"
import { Button } from "@sunglint/components"
import {
  createMockSystemMetricsSource, formatUptime, hostProfileForPlatform,
  type DesktopPlatform, type SystemMetricsSource, type SystemSnapshot,
} from "./metrics"

export type SysmonTab = "all" | "cpu" | "gpu" | "mem" | "disk" | "net"

export interface SysmonNotification {
  readonly title: string
  readonly body: string
  readonly subtitle?: string
}

export interface SystemMonitorAppProps {
  /** Injected telemetry source. Defaults to the built-in simulated metrics stream. */
  readonly source?: SystemMetricsSource
  /** Optional OS platform accessor used for authentic hardware profile labels. */
  readonly platform?: () => DesktopPlatform
  /** Enable frosted translucent tray popover surface for vibrancy desktop hosts. */
  readonly translucent?: boolean
  readonly onNotify?: (notification: SysmonNotification) => void
}

const TABS: readonly { readonly id: SysmonTab; readonly label: string }[] = [
  { id: "all", label: "All" },
  { id: "cpu", label: "CPU" },
  { id: "gpu", label: "GPU" },
  { id: "mem", label: "Mem" },
  { id: "disk", label: "Disk" },
  { id: "net", label: "Net" },
]

const FONT_MONO_SM = "600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace"
const FONT_LABEL_SM = "500 10.5px ui-sans-serif, system-ui, -apple-system, sans-serif"

interface Palette {
  readonly cpu: RawColor
  readonly cpuSoft: RawColor
  readonly gpu: RawColor
  readonly gpuSoft: RawColor
  readonly mem: RawColor
  readonly memWired: RawColor
  readonly memComp: RawColor
  readonly diskRead: RawColor
  readonly diskWrite: RawColor
  readonly netDown: RawColor
  readonly netUp: RawColor
}

const DARK_PALETTE: Palette = {
  cpu: rawColor("#38bdf8"),
  cpuSoft: rawColor("#38bdf833"),
  gpu: rawColor("#a78bfa"),
  gpuSoft: rawColor("#a78bfa33"),
  mem: rawColor("#34d399"),
  memWired: rawColor("#fbbf24"),
  memComp: rawColor("#60a5fa"),
  diskRead: rawColor("#22d3ee"),
  diskWrite: rawColor("#fb923c"),
  netDown: rawColor("#4ade80"),
  netUp: rawColor("#f472b6"),
}

const LIGHT_PALETTE: Palette = {
  cpu: rawColor("#0284c7"),
  cpuSoft: rawColor("#0284c726"),
  gpu: rawColor("#7c3aed"),
  gpuSoft: rawColor("#7c3aed26"),
  mem: rawColor("#059669"),
  memWired: rawColor("#d97706"),
  memComp: rawColor("#2563eb"),
  diskRead: rawColor("#0891b2"),
  diskWrite: rawColor("#ea580c"),
  netDown: rawColor("#16a34a"),
  netUp: rawColor("#db2777"),
}

function PulseIcon(): Child {
  return (
    <Rect
      class="size-4"
      accessibility={false}
      draw={(canvas, { width, height }) => {
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.moveTo(1.2, 8.5)
          v.lineTo(4.4, 8.5)
          v.lineTo(6.3, 3.2)
          v.lineTo(9.4, 12.6)
          v.lineTo(11.4, 7.2)
          v.lineTo(14.8, 7.2)
          v.stroke("accent", { width: 1.5, cap: "round", join: "round" })
        })
      }}
    />
  )
}

function drawSparkline(
  canvas: CanvasContext,
  width: number,
  height: number,
  series: readonly { readonly values: readonly number[]; readonly color: PaintColor; readonly fill?: PaintColor }[],
  maxVal: number,
  showGrid = false,
): void {
  const padX = 2
  const padY = 3
  const plotW = Math.max(1, width - padX * 2)
  const plotH = Math.max(1, height - padY * 2)

  if (showGrid) {
    for (let i = 1; i <= 3; i++) {
      const gy = padY + (plotH * i) / 4
      canvas.fillRect(padX, gy, plotW, 1, "border/45")
    }
  }

  const safeMax = Math.max(1, maxVal)
  for (const s of series) {
    const n = s.values.length
    if (n < 2) continue
    const pts: [number, number][] = []
    for (let i = 0; i < n; i++) {
      const x = padX + (i / (n - 1)) * plotW
      const norm = Math.max(0, Math.min(1, s.values[i] / safeMax))
      const y = padY + (1 - norm) * plotH
      pts.push([x, y])
    }

    if (s.fill) {
      const barW = Math.max(2, plotW / n - 1)
      for (let i = 0; i < n; i++) {
        const [x, y] = pts[i]
        const h = Math.max(1, padY + plotH - y)
        canvas.fillRect(x - barW * 0.5, y, barW, h, s.fill, 1)
      }
    }

    canvas.drawPolyline(pts, s.color, 1.5, { cap: "round", join: "round" })
    const [lastX, lastY] = pts[n - 1]
    canvas.fillCircle(lastX, lastY, 2.2, s.color)
  }
}

function drawSegmentedBar(
  canvas: CanvasContext,
  width: number,
  height: number,
  segments: readonly { readonly ratio: number; readonly color: PaintColor }[],
): void {
  const radius = Math.min(4, height / 2)
  canvas.fillRect(0, 0, width, height, "border/55", radius)
  let cursor = 0
  for (const seg of segments) {
    const segW = Math.max(0, Math.min(width - cursor, seg.ratio * width))
    if (segW >= 1) {
      canvas.fillRect(cursor, 0, segW, height, seg.color, cursor === 0 ? radius : 1)
      cursor += segW
    }
  }
}

function MetricRow(props: { readonly label: string; readonly value: string; readonly dot?: PaintColor }): Child {
  return (
    <Row align="center" gap={6}>
      {props.dot ? <Rect width={6} height={6} accessibility={false} style={{ fill: props.dot, radius: 3 }} /> : null}
      <Text text={props.label} class="text-xs text-muted-text" />
      <Spacer />
      <Text text={props.value} class="text-xs font-semibold text-text" />
    </Row>
  )
}

export function SystemMonitorApp(props: SystemMonitorAppProps): Child {
  const themeSignal = useContext(ThemeContext)
  const ownedSource = props.source === undefined
  const source = props.source ?? createMockSystemMetricsSource()

  const [snap, setSnap] = createSignal<SystemSnapshot>(source.snapshot())
  const [tab, setTab] = createSignal<SysmonTab>("all")
  const [paused, setPaused] = createSignal(source.isPaused())

  const unsubscribe = source.subscribe(next => {
    setSnap(next)
  })

  onCleanup(() => {
    unsubscribe()
    if (ownedSource) source.dispose()
  })

  const palette = () => (themeSignal.get().mode === "light" ? LIGHT_PALETTE : DARK_PALETTE)
  const profile = () => hostProfileForPlatform(props.platform?.() ?? "macos")

  function togglePause(): void {
    const next = !paused()
    setPaused(next)
    source.setPaused(next)
  }

  function runBurst(): void {
    setPaused(false)
    source.triggerBurst()
    const current = source.snapshot()
    props.onNotify?.({
      title: "Synthetic Load Burst Active",
      subtitle: `CPU ${current.cpu.totalPct}% · GPU ${current.gpu.utilPct}%`,
      body: "Simulating 4s compute, storage, and network spike across all tray gauges.",
    })
  }

  const diskMaxScale = createMemo(() => {
    const d = snap().disk
    return Math.max(200, ...d.readHistory, ...d.writeHistory) * 1.15
  })

  const netMaxScale = createMemo(() => {
    const n = snap().net
    return Math.max(30, ...n.downHistory, ...n.upHistory) * 1.15
  })

  const isDarkTheme = () => themeSignal.get().mode !== "light"
  const popoverSurfaceFill = (): PaintColor =>
    props.translucent ? (isDarkTheme() ? rawColor("#11131bc2") : rawColor("#ffffffcc")) : "surface"
  const popoverHeaderFill = (): PaintColor =>
    props.translucent ? (isDarkTheme() ? rawColor("#181a2499") : rawColor("#f4f5f9a6")) : "panel"
  const popoverTabBarFill = (): PaintColor =>
    props.translucent ? (isDarkTheme() ? rawColor("#0c0e1488") : rawColor("#eceef499")) : "background"

  return (
    <Col grow={1} width="100%" align="stretch" style={{ fill: popoverSurfaceFill() }}>
      {/* Compact Tray Popover Header */}
      <Row
        height={46}
        padding={{ left: 10, right: 10 }}
        gap={6}
        align="center"
        style={{ fill: popoverHeaderFill(), borderBottom: { width: 1, color: "border" } }}
      >
        <Row class="size-6 rounded-md bg-surface border border-border items-center justify-center">
          <PulseIcon />
        </Row>
        <Col grow={1} minWidth={0} gap={1}>
          <Text
            text="System Monitor"
            maxLines={1}
            overflow="ellipsis"
            class="text-xs font-semibold text-text"
            lineHeight={15}
          />
          <Text
            text={`${profile().chip} · Up ${formatUptime(snap().uptimeSeconds)}`}
            maxLines={1}
            overflow="ellipsis"
            class="text-[11px] text-muted-text"
            lineHeight={14}
          />
        </Col>
        <Button size="sm" variant="ghost" onPress={togglePause}>{paused() ? "Live" : "Pause"}</Button>
        <Button size="sm" variant={snap().burstActive ? "default" : "outline"} onPress={runBurst}>{snap().burstActive ? "Spiking" : "Burst"}</Button>
      </Row>

      {/* Subsystem Tab Strip */}
      <Row
        height={34}
        padding={{ left: 10, right: 10 }}
        gap={4}
        align="center"
        style={{ fill: popoverTabBarFill(), borderBottom: { width: 1, color: "border" } }}
      >
        {TABS.map(item => {
          const selected = () => tab() === item.id
          return (
            <Row
              grow={1}
              justify="center"
              align="center"
              padding={{ top: 4, bottom: 4, left: 6, right: 6 }}
              cursor="pointer"
              style={{
                fill: selected() ? "accent" : "transparent",
                radius: 6,
              }}
              accessibility={() => ({
                role: "tab",
                label: item.label,
                selected: selected(),
                onPress: () => setTab(item.id),
              })}
              onClick={() => setTab(item.id)}
            >
              <Text
                text={item.label}
                accessibility={false}
                class={selected() ? "text-xs font-medium text-on-accent" : "text-xs font-medium text-muted-text"}
              />
            </Row>
          )
        })}
      </Row>

      {/* Main Telemetry Surface */}
      <Switch>
        {/* Overview: All 5 Subsystems */}
        <Match when={tab() === "all"}>
          <Col grow={1} padding={10} gap={7} align="stretch">
            {/* CPU Card */}
            <Col
              grow={1}
              padding={{ top: 7, bottom: 7, left: 10, right: 10 }}
              gap={4}
              cursor="pointer"
              style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}
              accessibility={() => ({
                role: "button",
                label: `CPU ${snap().cpu.totalPct}%`,
                onPress: () => setTab("cpu"),
              })}
              onClick={() => setTab("cpu")}
            >
              <Row align="center" gap={6}>
                <Rect width={7} height={7} accessibility={false} style={{ fill: palette().cpu, radius: 4 }} />
                <Text text="CPU" accessibility={false} class="text-xs font-semibold text-text" />
                <Text text={`${snap().cpu.tempC}°C · ${snap().cpu.freqGHz.toFixed(2)} GHz`} accessibility={false} class="text-xs text-muted-text" />
                <Spacer />
                <Text text={`${snap().cpu.totalPct}%`} accessibility={false} class="text-xs font-semibold text-text" />
              </Row>
              <Canvas
                grow={1}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(canvas, width, height, [{ values: snap().cpu.history, color: p.cpu, fill: p.cpuSoft }], 100)
                }}
              />
            </Col>

            {/* GPU Card */}
            <Col
              grow={1}
              padding={{ top: 7, bottom: 7, left: 10, right: 10 }}
              gap={4}
              cursor="pointer"
              style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}
              accessibility={() => ({
                role: "button",
                label: `GPU ${snap().gpu.utilPct}%`,
                onPress: () => setTab("gpu"),
              })}
              onClick={() => setTab("gpu")}
            >
              <Row align="center" gap={6}>
                <Rect width={7} height={7} accessibility={false} style={{ fill: palette().gpu, radius: 4 }} />
                <Text text="GPU" accessibility={false} class="text-xs font-semibold text-text" />
                <Text text={`VRAM ${snap().gpu.vramUsedGB}/${snap().gpu.vramTotalGB} GB · ${snap().gpu.powerW}W`} accessibility={false} class="text-xs text-muted-text" />
                <Spacer />
                <Text text={`${snap().gpu.utilPct}%`} accessibility={false} class="text-xs font-semibold text-text" />
              </Row>
              <Canvas
                grow={1}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(canvas, width, height, [{ values: snap().gpu.history, color: p.gpu, fill: p.gpuSoft }], 100)
                }}
              />
            </Col>

            {/* Memory Card */}
            <Col
              padding={{ top: 8, bottom: 8, left: 10, right: 10 }}
              gap={6}
              cursor="pointer"
              style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}
              accessibility={() => ({
                role: "button",
                label: `Memory ${snap().memory.usedGB} of ${snap().memory.totalGB} GB`,
                onPress: () => setTab("mem"),
              })}
              onClick={() => setTab("mem")}
            >
              <Row align="center" gap={6}>
                <Rect width={7} height={7} accessibility={false} style={{ fill: palette().mem, radius: 4 }} />
                <Text text="Memory" accessibility={false} class="text-xs font-semibold text-text" />
                <Text text={`Act ${snap().memory.activeGB} · Wire ${snap().memory.wiredGB} GB`} accessibility={false} class="text-xs text-muted-text" />
                <Spacer />
                <Text text={`${snap().memory.usedGB} / ${snap().memory.totalGB} GB`} accessibility={false} class="text-xs font-semibold text-text" />
              </Row>
              <Canvas
                height={10}
                draw={(canvas, { width, height }) => {
                  const m = snap().memory
                  const p = palette()
                  drawSegmentedBar(canvas, width, height, [
                    { ratio: m.activeGB / m.totalGB, color: p.mem },
                    { ratio: m.wiredGB / m.totalGB, color: p.memWired },
                    { ratio: m.compressedGB / m.totalGB, color: p.memComp },
                  ])
                }}
              />
            </Col>

            {/* Disk Card */}
            <Col
              grow={1}
              padding={{ top: 7, bottom: 7, left: 10, right: 10 }}
              gap={4}
              cursor="pointer"
              style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}
              accessibility={() => ({
                role: "button",
                label: `Disk Read ${snap().disk.readMBs} Write ${snap().disk.writeMBs} MB/s`,
                onPress: () => setTab("disk"),
              })}
              onClick={() => setTab("disk")}
            >
              <Row align="center" gap={6}>
                <Rect width={7} height={7} accessibility={false} style={{ fill: palette().diskRead, radius: 4 }} />
                <Text text="Disk" accessibility={false} class="text-xs font-semibold text-text" />
                <Text text={`${snap().disk.usedGB}/${snap().disk.totalGB} GB`} accessibility={false} class="text-xs text-muted-text" />
                <Spacer />
                <Text text={`R ${snap().disk.readMBs} · W ${snap().disk.writeMBs} MB/s`} accessibility={false} class="text-xs font-semibold text-text" />
              </Row>
              <Canvas
                grow={1}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(
                    canvas,
                    width,
                    height,
                    [
                      { values: snap().disk.readHistory, color: p.diskRead },
                      { values: snap().disk.writeHistory, color: p.diskWrite },
                    ],
                    diskMaxScale(),
                  )
                }}
              />
            </Col>

            {/* Network Card */}
            <Col
              grow={1}
              padding={{ top: 7, bottom: 7, left: 10, right: 10 }}
              gap={4}
              cursor="pointer"
              style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}
              accessibility={() => ({
                role: "button",
                label: `Network Down ${snap().net.downMBs} Up ${snap().net.upMBs} MB/s`,
                onPress: () => setTab("net"),
              })}
              onClick={() => setTab("net")}
            >
              <Row align="center" gap={6}>
                <Rect width={7} height={7} accessibility={false} style={{ fill: palette().netDown, radius: 4 }} />
                <Text text="Network" accessibility={false} class="text-xs font-semibold text-text" />
                <Text text={`${snap().net.latencyMs} ms`} accessibility={false} class="text-xs text-muted-text" />
                <Spacer />
                <Text text={`↓ ${snap().net.downMBs.toFixed(1)} · ↑ ${snap().net.upMBs.toFixed(1)} MB/s`} accessibility={false} class="text-xs font-semibold text-text" />
              </Row>
              <Canvas
                grow={1}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(
                    canvas,
                    width,
                    height,
                    [
                      { values: snap().net.downHistory, color: p.netDown },
                      { values: snap().net.upHistory, color: p.netUp },
                    ],
                    netMaxScale(),
                  )
                }}
              />
            </Col>
          </Col>
        </Match>

        {/* CPU Detail View */}
        <Match when={tab() === "cpu"}>
          <Col grow={1} padding={12} gap={10} align="stretch">
            <Row align="center">
              <Col gap={2}>
                <Text text="CPU Utilization" class="text-xs font-semibold text-muted-text" />
                <Text text={`${snap().cpu.totalPct}%`} class="text-2xl font-bold text-text" />
              </Col>
              <Spacer />
              <Col align="end" gap={2}>
                <Text text={`${snap().cpu.freqGHz.toFixed(2)} GHz`} class="text-xs font-semibold text-text" />
                <Text text={`Die ${snap().cpu.tempC}°C`} class="text-xs text-muted-text" />
              </Col>
            </Row>

            <Col padding={8} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Canvas
                height={104}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(canvas, width, height, [{ values: snap().cpu.history, color: p.cpu, fill: p.cpuSoft }], 100, true)
                }}
              />
            </Col>

            <Col padding={10} gap={6} grow={1} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Text text="Per-Core Load (6P + 2E)" class="text-xs font-semibold text-text" />
              <Canvas
                grow={1}
                draw={(canvas, { width, height }) => {
                  const cores = snap().cpu.cores
                  const p = palette()
                  const gap = 8
                  const labelH = 16
                  const barHMax = Math.max(12, height - labelH - 14)
                  const barW = Math.max(8, (width - gap * (cores.length - 1)) / cores.length)
                  for (let i = 0; i < cores.length; i++) {
                    const pct = cores[i]
                    const x = i * (barW + gap)
                    canvas.fillRect(x, 12, barW, barHMax, "border/45", 4)
                    const fillH = Math.max(3, (pct / 100) * barHMax)
                    canvas.fillRect(x, 12 + barHMax - fillH, barW, fillH, i < 6 ? p.cpu : p.mem, 4)
                    canvas.fillText(`${pct}%`, x + 1, 0, { font: FONT_MONO_SM, lineHeight: 11, color: "mutedText", maxWidth: barW + 4 })
                    const name = i < 6 ? `P${i}` : `E${i - 6}`
                    canvas.fillText(name, x + Math.max(0, barW / 2 - 7), 14 + barHMax, { font: FONT_LABEL_SM, lineHeight: 14, color: "mutedText" })
                  }
                }}
              />
            </Col>

            <Col padding={10} gap={5} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <MetricRow label="User Space" value={`${snap().cpu.userPct}%`} dot={palette().cpu} />
              <MetricRow label="Kernel / System" value={`${snap().cpu.sysPct}%`} dot={palette().diskWrite} />
              <MetricRow label="Idle Headroom" value={`${Math.max(0, 100 - snap().cpu.totalPct)}%`} />
            </Col>
          </Col>
        </Match>

        {/* GPU Detail View */}
        <Match when={tab() === "gpu"}>
          <Col grow={1} padding={12} gap={10} align="stretch">
            <Row align="center">
              <Col gap={2}>
                <Text text={profile().gpuName} class="text-xs font-semibold text-muted-text" />
                <Text text={`${snap().gpu.utilPct}%`} class="text-2xl font-bold text-text" />
              </Col>
              <Spacer />
              <Col align="end" gap={2}>
                <Text text={`${snap().gpu.clockMHz} MHz`} class="text-xs font-semibold text-text" />
                <Text text={`${snap().gpu.tempC}°C · ${snap().gpu.powerW} W`} class="text-xs text-muted-text" />
              </Col>
            </Row>

            <Col padding={8} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Canvas
                height={128}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(canvas, width, height, [{ values: snap().gpu.history, color: p.gpu, fill: p.gpuSoft }], 100, true)
                }}
              />
            </Col>

            <Col padding={10} gap={8} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Row align="center">
                <Text text="Unified / VRAM Allocation" class="text-xs font-semibold text-text" />
                <Spacer />
                <Text text={`${snap().gpu.vramUsedGB} / ${snap().gpu.vramTotalGB} GB`} class="text-xs font-semibold text-text" />
              </Row>
              <Canvas
                height={12}
                draw={(canvas, { width, height }) => {
                  drawSegmentedBar(canvas, width, height, [
                    { ratio: snap().gpu.vramUsedGB / snap().gpu.vramTotalGB, color: palette().gpu },
                  ])
                }}
              />
            </Col>

            <Col padding={10} gap={6} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <MetricRow label="Shader / Compute Core" value={`${snap().gpu.utilPct}%`} dot={palette().gpu} />
              <MetricRow label="Package Power" value={`${snap().gpu.powerW} W`} />
              <MetricRow label="Core Clock" value={`${snap().gpu.clockMHz} MHz`} />
              <MetricRow label="Thermal Sensor" value={`${snap().gpu.tempC}°C`} />
            </Col>
          </Col>
        </Match>

        {/* Memory Detail View */}
        <Match when={tab() === "mem"}>
          <Col grow={1} padding={12} gap={10} align="stretch">
            <Row align="center">
              <Col gap={2}>
                <Text text="Memory Pressure" class="text-xs font-semibold text-muted-text" />
                <Text text={`${snap().memory.usedGB} GB`} class="text-2xl font-bold text-text" />
              </Col>
              <Spacer />
              <Col align="end" gap={2}>
                <Text text={`${Math.round((snap().memory.usedGB / snap().memory.totalGB) * 100)}% used`} class="text-xs font-semibold text-text" />
                <Text text={`of ${snap().memory.totalGB} GB Unified`} class="text-xs text-muted-text" />
              </Col>
            </Row>

            <Col padding={8} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Canvas
                height={118}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(canvas, width, height, [{ values: snap().memory.history, color: p.mem }], 100, true)
                }}
              />
            </Col>

            <Col padding={10} gap={8} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Text text="Segment Breakdown" class="text-xs font-semibold text-text" />
              <Canvas
                height={12}
                draw={(canvas, { width, height }) => {
                  const m = snap().memory
                  const p = palette()
                  drawSegmentedBar(canvas, width, height, [
                    { ratio: m.activeGB / m.totalGB, color: p.mem },
                    { ratio: m.wiredGB / m.totalGB, color: p.memWired },
                    { ratio: m.compressedGB / m.totalGB, color: p.memComp },
                  ])
                }}
              />
              <MetricRow label="App / Active" value={`${snap().memory.activeGB} GB`} dot={palette().mem} />
              <MetricRow label="Wired Kernel" value={`${snap().memory.wiredGB} GB`} dot={palette().memWired} />
              <MetricRow label="Compressed" value={`${snap().memory.compressedGB} GB`} dot={palette().memComp} />
              <MetricRow label="Swap Used" value={`${snap().memory.swapUsedGB} GB`} />
            </Col>
          </Col>
        </Match>

        {/* Disk Detail View */}
        <Match when={tab() === "disk"}>
          <Col grow={1} padding={12} gap={10} align="stretch">
            <Row align="center">
              <Col gap={2}>
                <Text text={profile().diskName} class="text-xs font-semibold text-muted-text" />
                <Text text={`${snap().disk.readMBs + snap().disk.writeMBs} MB/s`} class="text-2xl font-bold text-text" />
              </Col>
              <Spacer />
              <Col align="end" gap={2}>
                <Text text={`${snap().disk.iops.toLocaleString()} IOPS`} class="text-xs font-semibold text-text" />
                <Text text={`${snap().disk.totalGB - snap().disk.usedGB} GB Free`} class="text-xs text-muted-text" />
              </Col>
            </Row>

            <Col padding={8} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Canvas
                height={128}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(
                    canvas,
                    width,
                    height,
                    [
                      { values: snap().disk.readHistory, color: p.diskRead },
                      { values: snap().disk.writeHistory, color: p.diskWrite },
                    ],
                    diskMaxScale(),
                    true,
                  )
                }}
              />
            </Col>

            <Col padding={10} gap={8} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Row align="center">
                <Text text="Volume Capacity" class="text-xs font-semibold text-text" />
                <Spacer />
                <Text text={`${snap().disk.usedGB} / ${snap().disk.totalGB} GB`} class="text-xs font-semibold text-text" />
              </Row>
              <Canvas
                height={12}
                draw={(canvas, { width, height }) => {
                  drawSegmentedBar(canvas, width, height, [
                    { ratio: snap().disk.usedGB / snap().disk.totalGB, color: palette().diskRead },
                  ])
                }}
              />
              <MetricRow label="Read Throughput" value={`${snap().disk.readMBs} MB/s`} dot={palette().diskRead} />
              <MetricRow label="Write Throughput" value={`${snap().disk.writeMBs} MB/s`} dot={palette().diskWrite} />
              <MetricRow label="Queue Operations" value={`${snap().disk.iops.toLocaleString()} IOPS`} />
            </Col>
          </Col>
        </Match>

        {/* Network Detail View */}
        <Match when={tab() === "net"}>
          <Col grow={1} padding={12} gap={10} align="stretch">
            <Row align="center">
              <Col gap={2}>
                <Text text={profile().iface} class="text-xs font-semibold text-muted-text" />
                <Text text={`↓ ${snap().net.downMBs.toFixed(1)} MB/s`} class="text-2xl font-bold text-text" />
              </Col>
              <Spacer />
              <Col align="end" gap={2}>
                <Text text={`↑ ${snap().net.upMBs.toFixed(1)} MB/s`} class="text-xs font-semibold text-text" />
                <Text text={`RTT ${snap().net.latencyMs} ms`} class="text-xs text-muted-text" />
              </Col>
            </Row>

            <Col padding={8} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <Canvas
                height={136}
                draw={(canvas, { width, height }) => {
                  const p = palette()
                  drawSparkline(
                    canvas,
                    width,
                    height,
                    [
                      { values: snap().net.downHistory, color: p.netDown },
                      { values: snap().net.upHistory, color: p.netUp },
                    ],
                    netMaxScale(),
                    true,
                  )
                }}
              />
            </Col>

            <Col padding={10} gap={6} style={{ fill: "panel", border: { width: 1, color: "border" }, radius: 8 }}>
              <MetricRow label="Download Rate" value={`${snap().net.downMBs.toFixed(1)} MB/s`} dot={palette().netDown} />
              <MetricRow label="Upload Rate" value={`${snap().net.upMBs.toFixed(1)} MB/s`} dot={palette().netUp} />
              <MetricRow label="Local Address" value={snap().net.ip} />
              <MetricRow label="Gateway Latency" value={`${snap().net.latencyMs} ms`} />
            </Col>
          </Col>
        </Match>
      </Switch>
    </Col>
  )
}
