---
title: Diagrams & Mermaid
description: Pure-TypeScript GPU vector diagram components (Flowchart, SequenceDiagram, StateDiagram) and a unified MermaidDiagram adapter delegating quantitative charts directly to Chart primitives.
sidebar: { order: 10 }
---

[Diagrams — Standalone Flowchart, SequenceDiagram & StateDiagram](./_demos/diagram-flowchart-and-sequence.tsx "live group=diagram-demo tab='Standalone Diagrams' mode=split")

[Diagrams — Unified MermaidDiagram (Flowchart, XYChart, Gantt & Quadrant)](./_demos/diagram-mermaid.tsx "live group=diagram-demo tab='Mermaid Adapter' mode=split")

## Architecture

Sunglint keeps topological diagrams and quantitative charts cleanly separated while sharing one interactive viewport chrome:

- **Topological Diagrams (`diagram/`)**: [Flowchart](sym:@sunglint/components#Flowchart) (Sugiyama layered layout with 14 node shapes, subgraphs, cycle-safe DFS back-edge reversal, and boundary-clipped arrows), [SequenceDiagram](sym:@sunglint/components#SequenceDiagram) (lifelines, activation bars, `alt`/`opt`/`loop`/`par` blocks, notes), and [StateDiagram](sym:@sunglint/components#StateDiagram) (start/end/fork states and composite subgraphs).
- **Interactive Viewport**: [DiagramViewport](sym:@sunglint/components#DiagramViewport) wraps every diagram with crisp GPU zoom (`50%`–`200%`), drag-to-pan, source toggle, and one-click clipboard copy.
- **Mermaid Adapter**: [MermaidDiagram](sym:@sunglint/components#MermaidDiagram) parses Mermaid DSL via a parser that accepts any input, so a diagram can stream in, and delegates:
  - `flowchart` / `graph` → `<Flowchart>`
  - `sequenceDiagram` → `<SequenceDiagram>`
  - `stateDiagram` / `stateDiagram-v2` → `<StateDiagram>`
  - `xychart-beta` (vertical & `horizontal`) → `<ChartRoot>` + `<ChartBarSeries>` + `<ChartSeriesLayer>`
  - `pie` (`showData`) → `<PieChart>`
  - `gantt` → `<GanttChart>` / `<ChartIntervalSeries>`
  - `quadrantChart` → `<ChartRoot>` + `<ChartReferenceArea>` + `<ChartScatterSeries>` + `<ChartMarker>`

## API Reference

```api-props @sunglint/components#FlowchartProps @sunglint/components#SequenceDiagramProps @sunglint/components#StateDiagramProps @sunglint/components#MermaidDiagramProps @sunglint/components#DiagramViewportProps
```

See [Flowchart](sym:@sunglint/components#Flowchart), [SequenceDiagram](sym:@sunglint/components#SequenceDiagram), [StateDiagram](sym:@sunglint/components#StateDiagram), [MermaidDiagram](sym:@sunglint/components#MermaidDiagram), and [DiagramViewport](sym:@sunglint/components#DiagramViewport) in source.
