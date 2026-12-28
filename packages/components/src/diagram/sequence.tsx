/** @jsxImportSource @sunglint/ui */
/**
 * Standalone GPU-rendered `<SequenceDiagram>` component and `SequenceCanvas`.
 */
import {
  Rect, ThemeContext, createMemo, useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps,
  type DrawCanvas, type StyleVars,
} from "@sunglint/ui"
import { defaultFontFamily, type DesignTheme } from "@sunglint/tailwind"
import {
  drawMermaidSequence,
  layoutMermaidSequence,
  type MermaidSequenceDiagram,
  type MermaidSequenceLayout,
  type SequenceParticipant,
  type SequenceStatement,
} from "./sequence-engine"
import { DiagramViewport, createScaledDrawCanvas } from "./viewport"

export function SequenceCanvas(props: {
  readonly diagram: MermaidSequenceDiagram
  readonly fontSize: number
  readonly fontFamily: string
  readonly zoom: number
  readonly ariaLabel?: string
}): Child {
  let cachedDiagram: MermaidSequenceDiagram | undefined
  let cachedFontSize = -1
  let cachedFontFamily = ""
  let cachedRevision = -1
  let cachedLayout: MermaidSequenceLayout | undefined

  const resolveLayout = (context: Pick<DrawCanvas, "text" | "textRevision">): MermaidSequenceLayout => {
    const d = props.diagram
    const fs = props.fontSize
    const ff = props.fontFamily
    if (
      cachedLayout &&
      cachedDiagram === d &&
      cachedFontSize === fs &&
      cachedFontFamily === ff &&
      cachedRevision === context.textRevision
    ) {
      return cachedLayout
    }
    cachedDiagram = d
    cachedFontSize = fs
    cachedFontFamily = ff
    cachedRevision = context.textRevision
    cachedLayout = layoutMermaidSequence(d, (f, t) => context.text.measureText(f, t), {
      fontSize: fs,
      fontFamily: ff,
    })
    return cachedLayout
  }

  return (
    <Rect
      measureWidth={ctx => Math.ceil(resolveLayout(ctx).width * props.zoom)}
      measureHeight={(_w, ctx) => Math.ceil(resolveLayout(ctx).height * props.zoom)}
      draw={canvas => {
        const layout = resolveLayout(canvas)
        const target = createScaledDrawCanvas(canvas, props.zoom)
        drawMermaidSequence(target, layout, props.fontSize, props.fontFamily)
      }}
      accessibility={{
        role: "img",
        label: props.ariaLabel ?? `Mermaid sequence diagram (${props.diagram.participants.length} participants)`,
      }}
    />
  )
}

export interface SequenceDiagramProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly participants: readonly SequenceParticipant[]
  readonly statements: readonly SequenceStatement[]
  readonly title?: string
  readonly autonumber?: boolean
  readonly fontFamily?: string
  readonly fontSize?: number
  readonly showHeader?: boolean
  readonly zoomable?: boolean
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
}

/**
 * Standalone structured GPU `<SequenceDiagram>` component driven directly by TypeScript
 * `participants` and `statements` data.
 */
export function SequenceDiagram(props: SequenceDiagramProps): Child {
  const theme = useContext(ThemeContext)
  const typography = () => (theme.get() as DesignTheme).typography
  const fontFamily = () => props.fontFamily ?? typography()?.family ?? defaultFontFamily
  const fontSize = () => Math.max(11, Math.round((props.fontSize ?? 13) * (typography()?.scale ?? 1)))

  const diagram = createMemo<MermaidSequenceDiagram>(() => ({
    kind: "sequence",
    title: props.title,
    autonumber: Boolean(props.autonumber),
    participants: props.participants,
    statements: props.statements,
  }))

  return (
    <DiagramViewport
      id={props.id}
      width={props.width}
      height={props.height}
      grow={props.grow}
      style={props.style}
      class={props.class}
      vars={props.vars}
      badge={props.title ?? "sequence"}
      ariaSubject="sequence diagram"
      showHeader={props.showHeader}
      zoomable={props.zoomable}
    >
      {zoom => (
        <SequenceCanvas
          diagram={diagram()}
          fontSize={fontSize()}
          fontFamily={fontFamily()}
          zoom={zoom}
          ariaLabel={`Sequence diagram (${props.participants.length} participants)`}
        />
      )}
    </DiagramViewport>
  )
}
