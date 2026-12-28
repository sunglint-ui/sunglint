/** @jsxImportSource @sunglint/ui */
/**
 * Standalone GPU-rendered `<StateDiagram>` component backed by Sugiyama layout
 * via `stateDiagramToFlowchart` and `DiagramViewport`.
 */
import {
  ThemeContext, createMemo, useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps, type StyleVars,
} from "@sunglint/ui"
import { defaultFontFamily, type DesignTheme } from "@sunglint/tailwind"
import type { FlowchartDirection } from "./mermaid-parser"
import { FlowchartCanvas } from "./flowchart"
import {
  stateDiagramToFlowchart,
  type MermaidCompositeState,
  type MermaidStateDiagram,
  type MermaidStateNode,
  type MermaidStateTransition,
} from "./state-engine"
import { DiagramViewport } from "./viewport"

export interface StateDiagramProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly states: readonly MermaidStateNode[]
  readonly transitions: readonly MermaidStateTransition[]
  readonly composites?: readonly MermaidCompositeState[]
  readonly direction?: FlowchartDirection
  readonly title?: string
  readonly fontFamily?: string
  readonly fontSize?: number
  readonly showHeader?: boolean
  readonly zoomable?: boolean
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
}

/**
 * Standalone structured GPU `<StateDiagram>` component driven directly by TypeScript
 * `states`, `transitions`, and `composites` data.
 */
export function StateDiagram(props: StateDiagramProps): Child {
  const theme = useContext(ThemeContext)
  const typography = () => (theme.get() as DesignTheme).typography
  const fontFamily = () => props.fontFamily ?? typography()?.family ?? defaultFontFamily
  const fontSize = () => Math.max(11, Math.round((props.fontSize ?? 13) * (typography()?.scale ?? 1)))
  const direction = (): FlowchartDirection => props.direction ?? "TD"

  const projected = createMemo(() => {
    const ast: MermaidStateDiagram = {
      kind: "state",
      direction: direction(),
      states: props.states,
      transitions: props.transitions,
      composites: props.composites ?? [],
      classDefs: {},
    }
    return stateDiagramToFlowchart(ast)
  })

  return (
    <DiagramViewport
      id={props.id}
      width={props.width}
      height={props.height}
      grow={props.grow}
      style={props.style}
      class={props.class}
      vars={props.vars}
      badge={props.title ? `${props.title} (${direction()})` : `state (${direction()})`}
      ariaSubject="state diagram"
      showHeader={props.showHeader}
      zoomable={props.zoomable}
    >
      {zoom => (
        <FlowchartCanvas
          diagram={projected()}
          fontSize={fontSize()}
          fontFamily={fontFamily()}
          zoom={zoom}
          ariaLabel={`State diagram (${props.states.length} states)`}
        />
      )}
    </DiagramViewport>
  )
}
