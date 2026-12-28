---
title: Chart
description: Composable GPU-accelerated charting system with synchronized multi-subplot layouts, dual Y-axes, styled curves, polar Pie & Radar charts, statistical BoxPlot/Heatmap/Gantt series, high-level declarative presets, keyboard navigation, and zero-DOM CSV/SVG export.
sidebar: { order: 3 }
---

[Chart — High-Level Presets, Dual Y-Axis, Percent Area & BoxPlot](./_demos/chart-presets-and-dual-axis.tsx "live group=chart-demo tab='Presets & Dual Axis' mode=split")

[Chart — Interactive Pie, Radar & Heatmap with ColorBar](./_demos/chart-polar-and-heatmap.tsx "live group=chart-demo tab='Pie, Radar & Heatmap' mode=split")

[Chart — Synchronized Multi-Subplot & Interactive Data Regions](./_demos/chart-multi-subplot.tsx "live group=chart-demo tab=Multi-Subplot mode=split")

[Chart — Financial OHLC Candlestick & Synchronized Volume Subplot](./_demos/chart-candlestick-volume.tsx "live group=chart-demo tab='Candlestick + Volume' mode=split")

[Chart — Categorical Band Scale & Grouped / Stacked Bars](./_demos/chart-bar-grouped-stacked.tsx "live group=chart-demo tab='Bar (Grouped / Stacked)' mode=split")

[Chart — 2D Bubble Scatter & ChartRangeSelect Drag-to-Zoom](./_demos/chart-scatter-and-drag-zoom.tsx "live group=chart-demo tab='Scatter & Drag-Zoom' mode=split")

## Architecture

Sunglint's Chart system uses a **dual-layer hybrid architecture**:

1. **GPU `CustomPass` Layer** (`<Chart>` / `<ChartSeriesLayer>`) — Streams columnar `Float64Array` / `Float32Array` series to portable GPU storage buffers with optional GPU M4 min-max viewport reduction and scale-exact `band` / `log` projection, keeping 100k+ point pan and zoom at 60+ fps with zero data re-uploads.
2. **Custom `LayoutProtocol` Layer** (`<ChartRoot>` / `<ChartSubplot>` / `<ChartDataLayout>`) — Built directly on `defineLayoutProtocol`, aligning left and right Y-axis gutters across arbitrary subplots and projecting data intervals (`rangeX`, `rangeY`, `rect`, `lineX`, `lineY`, `point`) into real interactive Sunglint views with full hit-testing, focus, keyboard, and accessibility support.

## Declarative High-Level Presets

For common charts without manual subplot wiring, compose directly with the built-in presets (each delegates to `ChartRoot`/`ChartSubplot` with zero duplicated scale code):

- [Sparkline](sym:@sunglint/components#Sparkline) — Compact inline trendline/area for tables and KPI cards.
- [LineChart](sym:@sunglint/components#LineChart) — Single or independent dual Y-axis (`yAxis: "right"`) line chart with `curve` (`"linear" | "smooth" | "stepAfter" | "stepBefore"`), `dash`, `showPoints`, and optional area fill.
- [BarChart](sym:@sunglint/components#BarChart) — Vertical or `orientation="horizontal"` grouped/stacked bar chart with `showLabels`.
- [AreaChart](sym:@sunglint/components#AreaChart) — Cumulative `"stacked"` or 100%-normalized `"percent"` stacked area chart with legend restacking.
- [GanttChart](sym:@sunglint/components#GanttChart) — Horizontal timeline / Gantt interval bar chart with completion progress overlays.
- [HeatmapChart](sym:@sunglint/components#HeatmapChart) — 2D matrix heatmap paired with a continuous [ChartColorBar](sym:@sunglint/components#ChartColorBar) legend.
- [ScatterChart](sym:@sunglint/components#ScatterChart) — Multi-series 2D scatter & bubble plot with nearest-point hover and click.
- [BoxPlotChart](sym:@sunglint/components#BoxPlotChart) — Vertical or horizontal 5-number summary (`min`, `q1`, `median`, `q3`, `max`, `outliers`) distribution chart.
- [PieChart](sym:@sunglint/components#PieChart) & [RadarChart](sym:@sunglint/components#RadarChart) — Interactive polar donut/pie and multi-axis radar spider charts with hover emphasis, click hit-testing, and legend series toggles.

## Composable Primitives

- **Layout & Coordination**: [ChartRoot](sym:@sunglint/components#ChartRoot) (shared `xDomain`, `xBounds`, `xScale`, synchronized `hover`, series visibility, aligned gutters), [ChartSubplot](sym:@sunglint/components#ChartSubplot) (weighted/fixed sizing, independent left & right Y domains/scales via `yDomain`/`yScale` and `rightYDomain`/`rightYScale`, drag-to-pan, wheel zoom, double-click reset, keyboard navigation), [ChartGrid](sym:@sunglint/components#ChartGrid), [ChartYAxis](sym:@sunglint/components#ChartYAxis) (`side="left" | "right"`, `label`), [ChartXAxis](sym:@sunglint/components#ChartXAxis) (`label`, automatic measured-width tick collision thinning), and [ChartDataLayout](sym:@sunglint/components#ChartDataLayout).
- **Series Renderers**: [ChartSeriesLayer](sym:@sunglint/components#ChartSeriesLayer) (GPU `line`/`area`/`band` with monotone cubic `smooth`, step curves, dashes, point markers, and band `[yMin, yMax]` tooltip sampling), [ChartBarSeries](sym:@sunglint/components#ChartBarSeries) (`vertical`/`horizontal`, grouped/stacked, value labels), [ChartStackedAreaSeries](sym:@sunglint/components#ChartStackedAreaSeries), [ChartHeatmapSeries](sym:@sunglint/components#ChartHeatmapSeries), [ChartIntervalSeries](sym:@sunglint/components#ChartIntervalSeries), [ChartBoxPlotSeries](sym:@sunglint/components#ChartBoxPlotSeries), [ChartCandlestickSeries](sym:@sunglint/components#ChartCandlestickSeries), and [ChartScatterSeries](sym:@sunglint/components#ChartScatterSeries).
- **Interactive Overlays & Chrome**: [ChartReferenceArea](sym:@sunglint/components#ChartReferenceArea), [ChartReferenceLine](sym:@sunglint/components#ChartReferenceLine), [ChartBrush](sym:@sunglint/components#ChartBrush), [ChartMarker](sym:@sunglint/components#ChartMarker), [ChartRangeSelect](sym:@sunglint/components#ChartRangeSelect), [ChartCrosshair](sym:@sunglint/components#ChartCrosshair), [ChartTooltip](sym:@sunglint/components#ChartTooltip), [ChartLegend](sym:@sunglint/components#ChartLegend), and [ChartColorBar](sym:@sunglint/components#ChartColorBar).

## Keyboard Accessibility & Export

- **Subplot Keyboard Control**: Focused `<ChartSubplot>` regions (`keyboard !== false`) support `ArrowLeft` / `ArrowRight` (hold `Shift` for 10× step), `Home` / `End` to inspect samples, `+` / `-` to zoom around the active point, `0` to reset to `xBounds`, and `Escape` to clear hover.
- **Zero-DOM Export Utilities**: [exportChartCsv](sym:@sunglint/components#exportChartCsv) serializes columnar datasets to RFC 4180 CSV with safe quoting and custom `nullValue` handling; [exportSeriesSvg](sym:@sunglint/components#exportSeriesSvg) generates deterministic standalone SVG 1.1 snapshots for line, area, bar, and scatter charts with zero DOM dependencies.

> **Tailwind & `cva` Styling**: `<Chart>`, `<ChartRoot>`, `<ChartSubplot>`, `<ChartReferenceArea>`, `<ChartBrush>`, `<ChartTooltip>`, and `<ChartLegend>` all support `class` and `classList` with exported `cva` variant helpers (`chartVariants`, `chartRootVariants`, `chartSubplotPlotVariants`, `chartTooltipVariants`, `chartLegendVariants`, etc.).

## API Reference

```api-props @sunglint/components#ChartProps @sunglint/components#ChartRootProps @sunglint/components#ChartSubplotProps @sunglint/components#LineChartProps @sunglint/components#BarChartProps @sunglint/components#PieChartProps @sunglint/components#RadarChartProps
```

See [Chart](sym:@sunglint/components#Chart), [ChartRoot](sym:@sunglint/components#ChartRoot), [ChartSubplot](sym:@sunglint/components#ChartSubplot), [ChartDataLayout](sym:@sunglint/components#ChartDataLayout), [PieChart](sym:@sunglint/components#PieChart), [RadarChart](sym:@sunglint/components#RadarChart), [exportChartCsv](sym:@sunglint/components#exportChartCsv), and [exportSeriesSvg](sym:@sunglint/components#exportSeriesSvg) in source.
