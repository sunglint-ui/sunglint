/** @jsxImportSource @sunglint/ui */
import {
  Col, Rect, Row, Spacer, Text, ThemeContext, TitleBar,
  clampInterval, createMemo, createSignal, onCleanup, rawColor,
  useContext, useCustomPassHost,
  type Child,
} from "@sunglint/ui"
import {
  Button,
  ChartBrush, ChartCrosshair, ChartDataLayout, ChartGrid, ChartMarker,
  ChartReferenceArea, ChartReferenceLine, ChartRoot, ChartSeriesLayer,
  ChartSubplot, ChartTooltip, ChartXAxis, ChartYAxis,
  shouldReduceViewport,
  type ChartDomain, type ChartHoverState, type ChartReductionMode, type ChartSeries,
} from "@sunglint/components"
import { defaultFontFamily, defaultMonoFamily } from "@sunglint/tailwind"
import {
  EPOCH_START, GAP_END_INDEX, GAP_START_INDEX, LOAD_DOMAIN, MAX_BINS,
  SAMPLE_COUNT, SPIKE_INDEX, STEP_MS, Y_DOMAIN,
  formatElapsedSeconds, getTelemetryDataset,
} from "./dataset"

export interface TimeSeriesNotification {
  readonly title: string
  readonly body: string
  readonly subtitle?: string
}

export interface TimeSeriesController {
  resetZoom(): void
  zoomSpike(): void
  zoomGap(): void
  setReduction(mode: ChartReductionMode): void
  toggleBand(): void
  toggleArea(): void
  toggleLive(): void
}

export interface TimeSeriesChartAppProps {
  readonly onNotify?: (notification: TimeSeriesNotification) => void
  readonly onController?: (controller: TimeSeriesController) => void
}

const MIN_SPAN = STEP_MS * 40 // 40 samples (0.4s)

const PRIMARY_LINE = rawColor("#38bdf8")
const PRIMARY_LINE_LIGHT = rawColor("#0284c7")
const SECONDARY_LINE = rawColor("#f97316")
const SECONDARY_LINE_LIGHT = rawColor("#ea580c")
const BAND_DARK = rawColor("#38bdf8")
const BAND_LIGHT = rawColor("#0ea5e9")
const LOAD_DARK = rawColor("#a78bfa")
const LOAD_LIGHT = rawColor("#7c3aed")
const ALERT_COLOR = rawColor("#f59e0b")
const ALERT_COLOR_LIGHT = rawColor("#d97706")
const GAP_FILL = rawColor("#ef444424")
const GAP_HOVER_FILL = rawColor("#ef44443c")
const GAP_BORDER = rawColor("#ef444499")

const reductionOptions: readonly { readonly value: ChartReductionMode; readonly label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "gpu", label: "GPU M4" },
  { value: "off", label: "Direct" },
]

function TelemetryIcon(): Child {
  return (
    <Rect
      class="size-4"
      accessibility={false}
      draw={(canvas, { width, height }) => {
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.moveTo(1.75, 11.5)
          v.lineTo(5, 8)
          v.lineTo(7.75, 10.25)
          v.lineTo(11, 4.25)
          v.lineTo(14.25, 7)
          v.stroke("accent", { width: 1.5, cap: "round", join: "round" })
        })
      }}
    />
  )
}

export function TimeSeriesChartApp(props: TimeSeriesChartAppProps): Child {
  const dataset = getTelemetryDataset()
  const themeSignal = useContext(ThemeContext)
  const gpuHost = useCustomPassHost()

  const [xDomain, setXDomain] = createSignal<ChartDomain>(dataset.fullDomain)
  const [reduction, setReduction] = createSignal<ChartReductionMode>("auto")
  const [showBand, setShowBand] = createSignal(true)
  const [showArea, setShowArea] = createSignal(true)
  const [showSecondary, setShowSecondary] = createSignal(true)
  const [livePlay, setLivePlay] = createSignal(false)
  const [alertLevel, setAlertLevel] = createSignal(0.85)
  const [hover, setHover] = createSignal<ChartHoverState | undefined>(undefined)
  const [alignedLeftGutter, setAlignedLeftGutter] = createSignal(48)

  let liveTimer: ReturnType<typeof setInterval> | undefined

  function stopLive(): void {
    if (liveTimer !== undefined) {
      clearInterval(liveTimer)
      liveTimer = undefined
    }
    setLivePlay(false)
  }

  function startLive(): void {
    if (liveTimer !== undefined) return
    const [lo, hi] = xDomain()
    const fullSpan = dataset.fullDomain[1] - dataset.fullDomain[0]
    const currentSpan = hi - lo
    if (currentSpan > fullSpan * 0.4) {
      setXDomain([dataset.fullDomain[0], dataset.fullDomain[0] + 40_000])
    }
    setLivePlay(true)
    liveTimer = setInterval(() => {
      setXDomain(prev => {
        const span = prev[1] - prev[0]
        const step = Math.max(STEP_MS * 4, Math.round(span * 0.008))
        let nextLo = prev[0] + step
        let nextHi = prev[1] + step
        if (nextHi >= dataset.fullDomain[1]) {
          nextLo = dataset.fullDomain[0]
          nextHi = dataset.fullDomain[0] + span
        }
        return [nextLo, nextHi]
      })
    }, 33)
  }

  function toggleLive(): void {
    if (livePlay()) stopLive()
    else startLive()
  }

  onCleanup(stopLive)

  const isLight = () => themeSignal.get().mode === "light"
  const primaryColor = () => (isLight() ? PRIMARY_LINE_LIGHT : PRIMARY_LINE)
  const secondaryColor = () => (isLight() ? SECONDARY_LINE_LIGHT : SECONDARY_LINE)
  const bandColor = () => (isLight() ? BAND_LIGHT : BAND_DARK)
  const loadColor = () => (isLight() ? LOAD_LIGHT : LOAD_DARK)
  const alertColor = () => (isLight() ? ALERT_COLOR_LIGHT : ALERT_COLOR)

  const spikeX = EPOCH_START + SPIKE_INDEX * STEP_MS
  const gapDomain: ChartDomain = [
    EPOCH_START + GAP_START_INDEX * STEP_MS,
    EPOCH_START + GAP_END_INDEX * STEP_MS,
  ]

  const signalSeries = createMemo<readonly ChartSeries[]>(() => {
    const list: ChartSeries[] = []
    if (showBand()) {
      list.push({
        kind: "band",
        id: "confidence",
        yMin: dataset.bandLo,
        yMax: dataset.bandHi,
        color: bandColor(),
        opacity: isLight() ? 0.16 : 0.18,
      })
    }
    list.push({
      kind: "line",
      id: "primary",
      y: dataset.primary,
      color: primaryColor(),
      width: 1.5,
      ...(showArea() ? { fill: primaryColor(), fillOpacity: isLight() ? 0.12 : 0.14, baseline: Y_DOMAIN[0] } : {}),
    })
    if (showSecondary()) {
      list.push({
        kind: "line",
        id: "secondary",
        y: dataset.secondary,
        color: secondaryColor(),
        width: 1.5,
      })
    }
    return list
  })

  const loadSeries = createMemo<readonly ChartSeries[]>(() => [
    {
      kind: "line",
      id: "load",
      y: dataset.load,
      color: loadColor(),
      width: 1.5,
      fill: loadColor(),
      fillOpacity: isLight() ? 0.14 : 0.18,
      baseline: LOAD_DOMAIN[0],
    },
  ])

  const overviewSeries = createMemo<readonly ChartSeries[]>(() => [
    {
      kind: "line",
      id: "overview-primary",
      y: dataset.primary,
      color: primaryColor(),
      width: 1,
      fill: primaryColor(),
      fillOpacity: 0.1,
      baseline: Y_DOMAIN[0],
    },
  ])

  const sliceInfo = createMemo(() => {
    const [lo, hi] = xDomain()
    const count = Math.max(1, Math.min(SAMPLE_COUNT, Math.round((hi - lo) / STEP_MS) + 1))
    const spanSec = Math.max(0, (hi - lo) / 1000)
    const reduced = shouldReduceViewport(count, reduction(), MAX_BINS)
    return { count, spanSec, reduced }
  })

  const hoveredSample = createMemo(() => {
    const h = hover()
    if (!h || h.sampleIndex < 0 || h.sampleIndex >= SAMPLE_COUNT) return undefined
    const i = h.sampleIndex
    return {
      index: i,
      x: dataset.x[i]!,
      y1: dataset.primary[i]!,
      y2: dataset.secondary[i]!,
      load: dataset.load[i]!,
    }
  })

  function zoomToSample(centerIndex: number, visibleSamples: number): void {
    stopLive()
    const center = EPOCH_START + centerIndex * STEP_MS
    const half = (visibleSamples * STEP_MS) / 2
    setXDomain(clampInterval([center - half, center + half], dataset.fullDomain))
  }

  function resetZoom(): void {
    stopLive()
    setXDomain(dataset.fullDomain)
  }

  function zoomSpike(): void {
    zoomToSample(SPIKE_INDEX, 600)
    props.onNotify?.({
      title: "Anomaly Spike Inspected",
      subtitle: "GPU M4 Compute",
      body: `Sample #${SPIKE_INDEX.toLocaleString()} peaked at +1.320 (preserved across 100k-point decimation).`,
    })
  }

  function zoomGap(): void {
    zoomToSample(Math.round((GAP_START_INDEX + GAP_END_INDEX) / 2), 1200)
    props.onNotify?.({
      title: "Telemetry Dropout Gap",
      subtitle: "NaN Break",
      body: `Samples #${GAP_START_INDEX.toLocaleString()}–#${GAP_END_INDEX.toLocaleString()} contain NaN values rendered as clean breaks.`,
    })
  }

  props.onController?.({
    resetZoom,
    zoomSpike,
    zoomGap,
    setReduction,
    toggleBand: () => setShowBand(v => !v),
    toggleArea: () => setShowArea(v => !v),
    toggleLive,
  })

  const pipelineLabel = () => {
    if (!gpuHost.get()) return "CPU Fallback"
    return sliceInfo().reduced ? "GPU M4 Compute" : "GPU Direct"
  }

  const formatTooltipValue = (value: number, sample: { readonly paneId: string }): string =>
    sample.paneId === "load" ? `${value.toFixed(1)}%` : value.toFixed(3)

  return (
    <Col grow={1} width="100%" align="stretch" class="bg-surface">
      {/* Native TitleBar with automatic SafeArea reservation */}
      <TitleBar
        height={44}
        controlsSpacing={10}
        gap={8}
        align="center"
        style={{ fill: "panel", borderBottom: { width: 1, color: "border" } }}
        leading={
          <Row class="items-center gap-2">
            <Row class="size-6 rounded-md bg-surface border border-border items-center justify-center">
              <TelemetryIcon />
            </Row>
            <Text text="Time Series" class="text-sm font-semibold text-text" />
            <Row
              class="h-5 px-2 items-center rounded-full"
              classList={{
                "bg-accent": Boolean(gpuHost.get()),
                "bg-surface border border-border": !gpuHost.get(),
              }}
            >
              <Text
                text={pipelineLabel()}
                class="text-xs font-medium leading-none"
                classList={{
                  "text-on-accent": Boolean(gpuHost.get()),
                  "text-text": !gpuHost.get(),
                }}
              />
            </Row>
          </Row>
        }
        center={
          <Row class="items-center gap-1 px-1 py-0.5 rounded-lg bg-surface border border-border">
            {reductionOptions.map(opt => {
              const selected = () => reduction() === opt.value
              return (
                <Row
                  class={selected()
                    ? "px-2.5 py-1 rounded-md cursor-pointer transition-colors duration-100 bg-accent"
                    : "px-2.5 py-1 rounded-md cursor-pointer transition-colors duration-100 hover:bg-panel"}
                  accessibility={() => ({
                    role: "tab",
                    label: opt.label,
                    selected: selected(),
                    onPress: () => setReduction(opt.value),
                  })}
                  onClick={() => setReduction(opt.value)}
                >
                  <Text
                    text={opt.label}
                    accessibility={false}
                    class={selected() ? "text-xs font-medium text-on-accent" : "text-xs font-medium text-muted-text"}
                  />
                </Row>
              )
            })}
          </Row>
        }
        trailing={
          <Row class="items-center gap-1.5">
            <Button size="sm" variant="ghost" onPress={resetZoom}>100k All</Button>
            <Button size="sm" variant="ghost" onPress={zoomSpike}>Spike</Button>
            <Button size="sm" variant="ghost" onPress={zoomGap}>NaN Gap</Button>
            <Button size="sm" variant={livePlay() ? "default" : "outline"} onPress={toggleLive}>{livePlay() ? "Pause" : "Live"}</Button>
          </Row>
        }
      />

      {/* Telemetry Series Toggles & Synchronized Crosshair Readout */}
      <Row class="px-4 py-2 items-center gap-3 bg-surface border-b border-border">
        <Row class="items-center gap-1.5">
          <Row
            class={showBand()
              ? "px-2 py-1 rounded-md items-center gap-1.5 cursor-pointer transition-colors duration-100 bg-panel border border-border"
              : "px-2 py-1 rounded-md items-center gap-1.5 cursor-pointer transition-colors duration-100 border border-border opacity-50"}
            accessibility={() => ({
              role: "switch",
              label: "Confidence Band",
              checked: showBand(),
              onPress: () => setShowBand(v => !v),
            })}
            onClick={() => setShowBand(v => !v)}
          >
            <Rect width={8} height={8} style={{ fill: bandColor(), radius: 2 }} />
            <Text text="Band" accessibility={false} class="text-xs text-text" />
          </Row>

          <Row
            class={showArea()
              ? "px-2 py-1 rounded-md items-center gap-1.5 cursor-pointer transition-colors duration-100 bg-panel border border-border"
              : "px-2 py-1 rounded-md items-center gap-1.5 cursor-pointer transition-colors duration-100 border border-border opacity-50"}
            accessibility={() => ({
              role: "switch",
              label: "Area Fill",
              checked: showArea(),
              onPress: () => setShowArea(v => !v),
            })}
            onClick={() => setShowArea(v => !v)}
          >
            <Rect width={8} height={8} style={{ fill: primaryColor(), radius: 2 }} />
            <Text text="Area" accessibility={false} class="text-xs text-text" />
          </Row>

          <Row
            class={showSecondary()
              ? "px-2 py-1 rounded-md items-center gap-1.5 cursor-pointer transition-colors duration-100 bg-panel border border-border"
              : "px-2 py-1 rounded-md items-center gap-1.5 cursor-pointer transition-colors duration-100 border border-border opacity-50"}
            accessibility={() => ({
              role: "switch",
              label: "Secondary Series",
              checked: showSecondary(),
              onPress: () => setShowSecondary(v => !v),
            })}
            onClick={() => setShowSecondary(v => !v)}
          >
            <Rect width={8} height={8} style={{ fill: secondaryColor(), radius: 2 }} />
            <Text text="S2" accessibility={false} class="text-xs text-text" />
          </Row>
        </Row>

        <Spacer />

        <Text
          text={(() => {
            const h = hoveredSample()
            if (!h) {
              return `${sliceInfo().count.toLocaleString()} pts · ${sliceInfo().spanSec.toFixed(2)}s · Alert ${alertLevel().toFixed(2)}V · Drag to pan · Wheel to zoom`
            }
            const y1 = Number.isFinite(h.y1) ? h.y1.toFixed(3) : "NaN"
            const load = Number.isFinite(h.load) ? `${h.load.toFixed(1)}%` : "NaN"
            return `t=${formatElapsedSeconds(h.x)} (#${h.index.toLocaleString()})  S1=${y1}  S2=${h.y2.toFixed(3)}  Load=${load}`
          })()}
          maxLines={1}
          overflow="ellipsis"
          class="text-xs font-mono tabular-nums text-text"
        />
      </Row>

      {/* Multi-Subplot Synchronized Telemetry Workspace */}
      <Col grow={1} align="stretch" padding={12} gap={8} class="bg-background">
        <ChartRoot
          grow={1}
          x={dataset.x}
          xDomain={xDomain()}
          xBounds={dataset.fullDomain}
          minXSpan={MIN_SPAN}
          paneGap={8}
          chromeGap={4}
          hover={hover()}
          onHoverChange={setHover}
          onXDomainChange={next => {
            stopLive()
            setXDomain(next)
          }}
        >
          {/* Subplot 1: Primary & Secondary Signal + Confidence Band + Interactive Data Regions */}
          <ChartSubplot
            id="signal"
            title="Signal Amplitude (V)"
            weight={2.1}
            minHeight={130}
            yDomain={Y_DOMAIN}
            accessibility={{ role: "img", label: "Time series telemetry chart" }}
            onLayout={res => {
              const left = Math.round(res.plotBounds.x)
              if (left > 0 && left !== alignedLeftGutter()) setAlignedLeftGutter(left)
            }}
          >
            <ChartGrid yTicks={4} xTicks={6} />
            <ChartYAxis tickCount={4} format={v => v.toFixed(1)} />
            <ChartSeriesLayer
              series={signalSeries()}
              labels={{
                confidence: "Confidence",
                primary: "Signal S1",
                secondary: "Signal S2",
              }}
              reduction={{ mode: reduction(), maxBins: MAX_BINS }}
            />
            <ChartDataLayout>
              <ChartReferenceArea
                x={gapDomain}
                label="NaN Gap"
                fill={GAP_FILL}
                hoverFill={GAP_HOVER_FILL}
                borderColor={GAP_BORDER}
                onClick={zoomGap}
                accessibilityLabel="Inspect NaN Gap"
              />
              <ChartReferenceLine
                y={alertLevel()}
                label={`Alert ${alertLevel().toFixed(2)}V`}
                color={alertColor()}
                draggable
                bounds={Y_DOMAIN}
                onChange={setAlertLevel}
                ariaLabel="Alert threshold"
              />
              <ChartMarker
                x={spikeX}
                y={1.32}
                anchor="left"
                offsetX={6}
                label="Inspect Spike"
                onClick={zoomSpike}
              >
                <Row
                  padding={{ left: 6, right: 6, top: 2, bottom: 2 }}
                  gap={4}
                  align="center"
                  style={{
                    fill: primaryColor(),
                    radius: 999,
                    border: { width: 1, color: "surface" },
                  }}
                >
                  <Text
                    text="Spike +1.32"
                    accessibility={false}
                    color={rawColor("#ffffff")}
                    font="600 10px system-ui, -apple-system, sans-serif"
                  />
                </Row>
              </ChartMarker>
            </ChartDataLayout>
            <ChartCrosshair />
            <ChartTooltip formatX={formatElapsedSeconds} formatY={formatTooltipValue} />
          </ChartSubplot>

          {/* Subplot 2: Correlated Compute Load (%) with Aligned Y Gutter & Synchronized Crosshair */}
          <ChartSubplot
            id="load"
            title="Compute Load (%)"
            weight={1}
            minHeight={84}
            yDomain={LOAD_DOMAIN}
          >
            <ChartGrid yTicks={3} xTicks={6} />
            <ChartYAxis tickCount={3} format={v => `${Math.round(v)}%`} />
            <ChartSeriesLayer
              series={loadSeries()}
              labels={{ load: "Load" }}
              reduction={{ mode: reduction(), maxBins: MAX_BINS }}
            />
            <ChartDataLayout>
              <ChartReferenceArea
                x={gapDomain}
                fill={GAP_FILL}
                borderColor={GAP_BORDER}
              />
              <ChartReferenceLine
                y={80}
                label="80%"
                color={rawColor("#ef4444")}
              />
            </ChartDataLayout>
            <ChartCrosshair />
            <ChartTooltip formatX={formatElapsedSeconds} formatY={formatTooltipValue} />
          </ChartSubplot>

          {/* Shared X-Axis aligned cleanly with both subplots' left/right gutters */}
          <ChartXAxis position="bottom" tickCount={6} format={formatElapsedSeconds} />
        </ChartRoot>

        {/* Overview Minimap + Interactive Data-Interval ChartBrush */}
        <ChartRoot
          height={34}
          x={dataset.x}
          xDomain={dataset.fullDomain}
          xBounds={dataset.fullDomain}
          minLeftGutter={alignedLeftGutter()}
        >
          <ChartSubplot
            id="overview"
            minHeight={28}
            plotTopInset={2}
            plotBottomInset={2}
            yDomain={Y_DOMAIN}
            pan={false}
            zoom={false}
            doubleClickReset={false}
          >
            <ChartSeriesLayer
              series={overviewSeries()}
              reduction={{ mode: "gpu", maxBins: 256 }}
            />
            <ChartDataLayout>
              <ChartReferenceArea
                x={gapDomain}
                fill={GAP_FILL}
                borderColor={GAP_BORDER}
              />
              <ChartBrush
                domain={xDomain()}
                bounds={dataset.fullDomain}
                minSpan={MIN_SPAN}
                ariaLabel="Time window brush"
                onChange={next => {
                  stopLive()
                  setXDomain(next)
                }}
              />
            </ChartDataLayout>
          </ChartSubplot>
        </ChartRoot>
      </Col>
    </Col>
  )
}
