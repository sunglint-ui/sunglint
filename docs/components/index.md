---
title: Components
description: Accessible, GPU-rendered components in @sunglint/components styled with @sunglint/tailwind.
---

Ready-made, styled components, grouped by what you use them for. To build your own look on the same behaviour and accessibility, see [Headless Primitives](/docs/primitives/guide/). The solid fills the presets use are described in [Surfaces & Regions](/docs/styling/surfaces/).

## Basic

- [Accordion](/docs/components/basic/accordion/) — Collapsible sections.
- [Button](/docs/components/basic/button/) — Action and toggle buttons.
- [Checkbox](/docs/components/basic/checkbox/) — Two-state and mixed checkbox.
- [Heading](/docs/components/basic/heading/) — Semantic headings.
- [Progress](/docs/components/basic/progress/) — Determinate and indeterminate progress bar.
- [Radio Group](/docs/components/basic/radio-group/) — Single choice among options.
- [Slider](/docs/components/basic/slider/) — Single, range and vertical sliders.
- [Switch](/docs/components/basic/switch/) — On/off toggle.

## Input

- [Text Input](/docs/components/input/text-input/) — Single-line text input.
- [Textarea](/docs/components/input/textarea/) — Multi-line text input.
- [Number Input](/docs/components/input/number-input/) — Numeric spinbutton.
- [File Input](/docs/components/input/file-input/) — File picker and dropzone.
- [Date Picker](/docs/components/input/date-picker/) — Calendar date picker.
- [Color Picker](/docs/components/input/color-picker/) — HSVA color picker.
- [Select](/docs/components/input/select/) — Dropdown single choice.
- [Field](/docs/components/input/field/) — Labels, descriptions and field groups.

## Navigation

- [Breadcrumb](/docs/components/navigation/breadcrumb/) — Hierarchical path.
- [Pagination](/docs/components/navigation/pagination/) — Page strip.
- [Tabs](/docs/components/navigation/tabs/) — Tab list and panels.

## Overlays

- [Dialog](/docs/components/overlays/dialog/) — Modal dialog and alert confirmation.
- [Drawer](/docs/components/overlays/drawer/) — Viewport-docked GPU slide-over sheet (`role="dialog"`) built on `Modal` supporting left, right, top, and bottom edges with frosted backdrop blur and `class` / `classList` overrides.
- [Dropdown Menu](/docs/components/overlays/dropdown-menu/) — Anchored action menu.
- [Context Menu](/docs/components/overlays/context-menu/) — Pointer-anchored GPU right-click menu (`OverlayPanel` + `role="menu"`, see also `Primitive.Menu` with `triggerMode="contextmenu"`) with automatic edge flipping, checkbox items, keyboard navigation, and `class` / `classList` overrides.
- [Command](/docs/components/overlays/command/) — Fast GPU command palette (`Command` and `CommandDialog` backed by shared `Modal`) with grouped search filtering, shortcut keycaps, keyboard navigation, and `class` / `classList` overrides.
- [Tooltip](/docs/components/overlays/tooltip/) — Anchored GPU hover/focus tooltip (`OverlayPanel`) with configurable open delay, keyboard shortcut hint pill, and `class` / `classList` overrides.
- [Toast](/docs/components/overlays/toast/) — Non-blocking GPU notification toasts (`Toaster`, `createToaster`, `defaultToaster`) with `default`/`success`/`warning`/`danger` variants, hover pause, action buttons, and 6 viewport positions.

## Data & Display

- [Table](/docs/components/data-display/table/) — Virtualized GPU data table built on Sunglint's custom layout protocol with 10k+ row support, zero-tear sticky horizontal-synced headers, drag-resizable columns, sorting, row selection, and modular subcomponents (`TableHeader`, `TableBody`, `TableFooter`, `TableRow`, `TableHead`, `TableCell`, `TableCaption`) with `cva` and `class` / `classList` overrides.
- [Tree View](/docs/components/data-display/tree-view/) — Virtualized hierarchical tree with checkable multi-select.
- [Chart](/docs/components/data-display/chart/) — Composable GPU-accelerated charting system with synchronized multi-subplot layouts, dual Y-axes, styled curves, polar `<PieChart>` / `<RadarChart>`, `<ChartStackedAreaSeries>`, `<ChartHeatmapSeries>` + `<ChartColorBar>`, `<ChartIntervalSeries>`, `<ChartBoxPlotSeries>`, 8 declarative presets (`<Sparkline>`, `<LineChart>`, `<BarChart>`, `<AreaChart>`, `<GanttChart>`, `<HeatmapChart>`, `<ScatterChart>`, `<BoxPlotChart>`), keyboard navigation, and zero-DOM CSV/SVG export.
- [Code & Diff](/docs/components/data-display/code/) — Syntax-highlighted `<Code>` blocks, interactive `<CodeEditor>`, and Myers `<CodeDiff>` viewer with `default` / `flush` variants and `class` / `classList` overrides.
- [Icon](/docs/components/data-display/icon/) — Vector-first GPU `<Icon>` primitive (`iconVariants`, `IconContext`) with adapters for `lucide` `IconNode` arrays, Iconify objects, inline SVG markup, and `VectorCanvas` callbacks.
- [Kbd](/docs/components/data-display/kbd/) — Sculpted keyboard shortcut keycap pills (`Kbd`, `kbdVariants`, `class` / `classList`).
- [Separator](/docs/components/data-display/separator/) — Crisp 1 px horizontal, vertical, seam, and labeled divider rules (`separatorVariants`, `class` / `classList`).
- [Skeleton](/docs/components/data-display/skeleton/) — Zero-repaint GPU opacity-pulsing placeholders (`skeletonVariants`, `class` / `classList`) with reduced-motion support.
- [Spinner](/docs/components/data-display/spinner/) — GPU-rotated vector loading indicator (`spinnerVariants`, `spinnerRingVariants`, `spinnerLabelVariants`, `class` / `classList`).
- [Diagrams & Mermaid](/docs/components/data-display/diagram/) — Pure-TypeScript GPU vector `<Flowchart>`, `<SequenceDiagram>`, `<StateDiagram>`, `<DiagramViewport>`, and `<MermaidDiagram>` delegating `xychart-beta`, `pie`, `gantt`, and `quadrantChart` directly to `chart/` primitives.
- [Markdown & LaTeX Math](/docs/components/data-display/markdown/) — GPU-native `<Markdown>` and virtualized `<LazyMarkdown>` with GFM extensions, plugins for Mermaid diagrams and LaTeX, and pure-TS 2D TeX `<MathBlock>` / `<MathView>` typography.
