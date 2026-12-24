---
title: Chart
description: Composable GPU-accelerated charting system with synchronized multi-subplot layouts, custom Layout data-region projection, interactive Brush / ReferenceLine / ReferenceArea / Marker overlays, and Line, Band, Bar, Scatter, and Candlestick renderers.
sidebar: { order: 3 }
---

[Chart — Synchronized Multi-Subplot & Interactive Data Regions](./_demos/chart-multi-subplot.tsx "live group=chart-demo tab=Multi-Subplot mode=split")

[Chart — Financial OHLC Candlestick & Synchronized Volume Subplot](./_demos/chart-candlestick-volume.tsx "live group=chart-demo tab='Candlestick + Volume' mode=split")

[Chart — Categorical Band Scale & Grouped / Stacked Bars](./_demos/chart-bar-grouped-stacked.tsx "live group=chart-demo tab='Bar (Grouped / Stacked)' mode=split")

[Chart — 2D Bubble Scatter & ChartRangeSelect Drag-to-Zoom](./_demos/chart-scatter-and-drag-zoom.tsx "live group=chart-demo tab='Scatter & Drag-Zoom' mode=split")

## Architecture

Sunglint's Chart system uses a **dual-layer hybrid architecture**:

1. **GPU `CustomPass` Layer** (`<Chart>` / `<ChartSeriesLayer>`) — Streams columnar `Float64Array` / `Float32Array` series to portable GPU storage buffers with optional GPU M4 min-max viewport reduction, keeping 100k+ point pan and zoom at 60+ fps with zero data re-uploads.
2. **Custom `LayoutProtocol` Layer** (`<ChartRoot>` / `<ChartSubplot>` / `<ChartDataLayout>`) — Built directly on `defineLayoutProtocol`, aligning Y-axis gutters across arbitrary subplots and projecting data intervals (`rangeX`, `rangeY`, `rect`, `lineX`, `lineY`, `point`) into real interactive Sunglint views with full hit-testing, focus, keyboard, and accessibility support.

## Composable Primitives

- **Layout & Coordination**: [ChartRoot](sym:@sunglint/components#ChartRoot) (coordinates shared `xDomain`, `xBounds`, `xScale`, synchronized `hover`, series visibility, and aligned Y gutters), [ChartSubplot](sym:@sunglint/components#ChartSubplot) (weighted/fixed sizing, independent `yDomain`/`yScale`, drag-to-pan, wheel zoom, double-click reset), [ChartGrid](sym:@sunglint/components#ChartGrid), [ChartYAxis](sym:@sunglint/components#ChartYAxis), [ChartXAxis](sym:@sunglint/components#ChartXAxis), and [ChartDataLayout](sym:@sunglint/components#ChartDataLayout) (projects `layoutData: ChartDataRegion` declarations to clipped interactive nodes).
- **Series Renderers**: [ChartSeriesLayer](sym:@sunglint/components#ChartSeriesLayer) (GPU `line`/`area`/`band` series), [ChartBarSeries](sym:@sunglint/components#ChartBarSeries) (grouped/stacked categorical and numeric bars), [ChartCandlestickSeries](sym:@sunglint/components#ChartCandlestickSeries) (financial OHLC candlesticks with O(log N) visible slice clipping), and [ChartScatterSeries](sym:@sunglint/components#ChartScatterSeries) (2D scatter & bubble plots with nearest-point hover rings).
- **Interactive Overlays & Chrome**: [ChartReferenceArea](sym:@sunglint/components#ChartReferenceArea), [ChartReferenceLine](sym:@sunglint/components#ChartReferenceLine), [ChartBrush](sym:@sunglint/components#ChartBrush) (draggable/resizable X-interval selector), [ChartMarker](sym:@sunglint/components#ChartMarker), [ChartRangeSelect](sym:@sunglint/components#ChartRangeSelect) (drag-to-zoom selection), [ChartCrosshair](sym:@sunglint/components#ChartCrosshair), [ChartTooltip](sym:@sunglint/components#ChartTooltip), and [ChartLegend](sym:@sunglint/components#ChartLegend).

> **Tailwind & `cva` Styling**: `<Chart>`, `<ChartRoot>`, `<ChartSubplot>`, `<ChartReferenceArea>`, `<ChartBrush>`, `<ChartTooltip>`, and `<ChartLegend>` all support `class` and `classList` with exported `cva` variant helpers (`chartVariants`, `chartRootVariants`, `chartSubplotPlotVariants`, `chartTooltipVariants`, `chartLegendVariants`, etc.).

## API Reference

```api-props @sunglint/components#ChartProps @sunglint/components#ChartRootProps @sunglint/components#ChartSubplotProps
```

See [Chart](sym:@sunglint/components#Chart), [ChartRoot](sym:@sunglint/components#ChartRoot), [ChartSubplot](sym:@sunglint/components#ChartSubplot), and [ChartDataLayout](sym:@sunglint/components#ChartDataLayout) in source.
