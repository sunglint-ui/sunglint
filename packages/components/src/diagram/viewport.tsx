/** @jsxImportSource @sunglint/ui */
/**
 * Shared GPU diagram viewport shell (`DiagramViewport`) and crisp vector/text
 * zoom proxy (`createScaledDrawCanvas`) used by standalone `<Flowchart>`,
 * `<SequenceDiagram>`, `<StateDiagram>`, and `<MermaidDiagram>`.
 */
import {
  Col, Row, ScrollView, Show, Spacer, Text,
  createScrollController, createSignal, interact, onCleanup, useClipboard,
  type Child, type ClassList, type ClassValue, type Clipboard, type ContainerProps,
  type DrawCanvas, type StyleVars, type TextPaint,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { Check, Code2, Copy, Eye, GitBranch, ZoomIn, ZoomOut } from "lucide"
import { Icon } from "../icon"
import { PrimitiveButton } from "../primitive/button"

const timerHost = globalThis as {
  setTimeout?: (callback: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

const DIAGRAM_ZOOM_MIN = 0.5
const DIAGRAM_ZOOM_MAX = 2.0
const DIAGRAM_ZOOM_STEP = 0.25

function clampDiagramZoom(value: number): number {
  return Math.round(Math.min(DIAGRAM_ZOOM_MAX, Math.max(DIAGRAM_ZOOM_MIN, value)) * 100) / 100
}

function scaleFontSpec(fontSpec: string | undefined, zoom: number): string | undefined {
  if (!fontSpec || zoom === 1) return fontSpec
  return fontSpec.replace(/(\d+(?:\.\d+)?)px/, (_, n) => {
    const scaled = Math.max(6, Math.round(Number.parseFloat(n) * zoom * 10) / 10)
    return `${scaled}px`
  })
}

/** Crisp GPU-scaled proxy around `DrawCanvas` (scales vector paths via `v.scale(z, z)` and text fonts directly). */
export function createScaledDrawCanvas(canvas: DrawCanvas, zoom: number): DrawCanvas {
  if (zoom === 1) return canvas
  return {
    get textRevision() { return canvas.textRevision },
    get theme() { return canvas.theme },
    get text() { return canvas.text },
    resolveColor: color => canvas.resolveColor(color),
    fillRect(x, y, width, height, fill, radius, rotation) {
      canvas.fillRect(
        x * zoom,
        y * zoom,
        width * zoom,
        height * zoom,
        fill,
        radius !== undefined ? radius * zoom : undefined,
        rotation,
      )
    },
    fillText(text, x, y, paint?: TextPaint) {
      const scaledPaint: TextPaint | undefined = paint
        ? {
          ...paint,
          font: scaleFontSpec(paint.font, zoom),
          lineHeight: paint.lineHeight !== undefined ? paint.lineHeight * zoom : undefined,
          maxWidth: paint.maxWidth !== undefined ? paint.maxWidth * zoom : undefined,
        }
        : undefined
      canvas.fillText(text, x * zoom, y * zoom, scaledPaint)
    },
    drawImage(source, x, y, width, height, fit, options) {
      return canvas.drawImage(source, x * zoom, y * zoom, width * zoom, height * zoom, fit, options)
    },
    drawVideo(player, x, y, width, height, fit) {
      return canvas.drawVideo(player, x * zoom, y * zoom, width * zoom, height * zoom, fit)
    },
    drawSvg(markup, x, y, width, height, fit) {
      return canvas.drawSvg(markup, x * zoom, y * zoom, width * zoom, height * zoom, fit)
    },
    drawVector(x, y, width, height, draw) {
      return canvas.drawVector(x * zoom, y * zoom, width * zoom, height * zoom, v => {
        v.save()
        v.scale(zoom, zoom)
        draw(v)
        v.restore()
      })
    },
    drawCustom: canvas.drawCustom
      ? (x, y, width, height, pass) => canvas.drawCustom!(x * zoom, y * zoom, width * zoom, height * zoom, pass)
      : undefined,
    animated: (key, target, options) => canvas.animated(key, target, options),
  }
}

/** Reusable diagram outer card variants compiled via `cva`. */
const diagramCardVariants = cva("rounded-lg bg-s2/40 dark:bg-s0 border border-border items-stretch")

/** Reusable diagram header bar variants compiled via `cva`. */
const diagramHeaderVariants = cva("items-center gap-2 bg-s1 border-b border-border pl-3 pr-2.5 py-1.5")

/** Reusable diagram toolbar button variants compiled via `cva`. */
const diagramActionButtonVariants = cva(
  "px-2 py-0.5 gap-1 items-center rounded-[5px] cursor-pointer transition-colors duration-100 hover:bg-state-hover active:bg-state-active focus-visible:ring-2 focus-visible:ring-focus-ring",
  {
    variants: {
      active: {
        true: "bg-accent/15 border border-accent/40",
        false: "border border-border",
      },
      copied: {
        true: "bg-success/15 border border-success/40",
        false: "",
      },
    },
    defaultVariants: {
      active: false,
      copied: false,
    },
  },
)

export interface DiagramViewportProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  /** Toolbar badge text (e.g., `"flowchart (LR)"`, `"mermaid · sequence"`). */
  readonly badge: string
  /** Accessibility subject prefix for toolbar controls (defaults to `"diagram"`). */
  readonly ariaSubject?: string
  /** Show top toolbar header (defaults to `true`). */
  readonly showHeader?: boolean
  /** Enable interactive zoom controls (`50%`–`200%`, defaults to `true`). */
  readonly zoomable?: boolean
  /** Enable drag-panning inside the scroll viewport (defaults to `true`). */
  readonly pannable?: boolean
  /** Optional raw source string enabling the Copy button. */
  readonly copyText?: string
  /** Optional Source toggle state (shown when `renderSource` is provided). */
  readonly canShowSource?: boolean
  /** Render the source/fallback view when Source toggle is active or diagram is invalid. */
  readonly renderSource?: () => Child
  /** Force showing `renderSource()` instead of the interactive canvas (e.g., parse error). */
  readonly forceSource?: boolean
  /** Render the diagram body with the active zoom factor (`0.5`–`2.0`). */
  readonly children: (zoom: number) => Child
  /** Render children without ScrollView wrapper (for self-sizing chart roots). */
  readonly bareBody?: boolean
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
}

export function DiagramViewport(props: DiagramViewportProps): Child {
  let clipboard: Clipboard | undefined
  try {
    clipboard = useClipboard()
  } catch {
    clipboard = undefined
  }

  const [showSource, setShowSource] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  const [zoom, setZoom] = createSignal(1)
  const [panning, setPanning] = createSignal(false)
  const scrollController = createScrollController()
  let copyTimer: unknown
  onCleanup(() => {
    if (copyTimer !== undefined) timerHost.clearTimeout?.(copyTimer)
  })

  const subject = () => props.ariaSubject ?? "diagram"
  const showHeader = () => props.showHeader ?? true
  const zoomable = () => props.zoomable ?? true
  const pannable = () => props.pannable ?? true
  const showingSource = () => Boolean(props.forceSource || (showSource() && props.renderSource))
  const zoomLabel = () => `${Math.round(zoom() * 100)}%`

  const zoomIn = () => setZoom(prev => clampDiagramZoom(prev + DIAGRAM_ZOOM_STEP))
  const zoomOut = () => setZoom(prev => clampDiagramZoom(prev - DIAGRAM_ZOOM_STEP))
  const resetZoom = () => {
    setZoom(1)
    scrollController.scrollToOffset({ x: 0, y: 0 })
  }

  const panInteract = interact(target => {
    let cleanup: (() => void) | undefined
    const clear = () => {
      if (cleanup) {
        const fn = cleanup
        cleanup = undefined
        fn()
      }
      setPanning(false)
    }
    return [
      () => clear(),
      target.on("pointerdown", event => {
        if (!pannable() || event.button !== 0) return
        clear()
        const startX = scrollController.horizontalMetrics.get().offset
        const startY = scrollController.metrics.get().offset
        setPanning(true)
        const offMove = target.on("pointermove", mv => {
          scrollController.scrollToOffset({
            x: startX - mv.translation.x,
            y: startY - mv.translation.y,
          })
        })
        const offUp = target.on("pointerup", clear)
        const offCancel = target.on("pointercancel", clear)
        cleanup = () => { offMove(); offUp(); offCancel() }
      }),
    ]
  })

  const handleCopy = () => {
    if (props.copyText === undefined) return
    clipboard?.writeText(props.copyText)
    setCopied(true)
    if (copyTimer !== undefined) timerHost.clearTimeout?.(copyTimer)
    copyTimer = timerHost.setTimeout?.(() => {
      copyTimer = undefined
      setCopied(false)
    }, 1500)
  }

  const scrollAxis = () => (props.height !== undefined ? "both" : "horizontal")

  return (
    <Col
      id={props.id}
      width={props.width}
      height={props.height}
      grow={props.grow}
      class={diagramCardVariants({ class: props.class })}
      vars={props.vars}
      style={props.style}
      clip
    >
      <Show when={showHeader()}>
        <Row shrink={0} class={diagramHeaderVariants()}>
          <Icon icon={GitBranch} size={13} color="mutedText" />
          <Text text={props.badge} class="text-xs font-mono text-muted-text" />
          <Spacer />
          <Show when={zoomable() && !showingSource()}>
            <Row gap={3} align="center">
              <PrimitiveButton
                ariaLabel={`Zoom out ${subject()}`}
                disabled={zoom() <= DIAGRAM_ZOOM_MIN}
                class={diagramActionButtonVariants({ active: false })}
                onPress={zoomOut}
              >
                <Icon icon={ZoomOut} size={12} color="mutedText" />
              </PrimitiveButton>
              <PrimitiveButton
                ariaLabel={`Reset ${subject()} zoom (${zoomLabel()})`}
                class={diagramActionButtonVariants({ active: zoom() !== 1 })}
                onPress={resetZoom}
              >
                <Text
                  text={zoomLabel()}
                  class={zoom() !== 1 ? "text-xs font-mono text-accent leading-tight" : "text-xs font-mono text-muted-text leading-tight"}
                />
              </PrimitiveButton>
              <PrimitiveButton
                ariaLabel={`Zoom in ${subject()}`}
                disabled={zoom() >= DIAGRAM_ZOOM_MAX}
                class={diagramActionButtonVariants({ active: false })}
                onPress={zoomIn}
              >
                <Icon icon={ZoomIn} size={12} color="mutedText" />
              </PrimitiveButton>
            </Row>
          </Show>
          <Show when={Boolean(props.canShowSource && props.renderSource)}>
            <PrimitiveButton
              ariaLabel={showSource() ? `View ${subject()}` : `View ${subject()} source`}
              class={diagramActionButtonVariants({ active: showSource() })}
              onPress={() => setShowSource(prev => !prev)}
            >
              <Icon icon={showSource() ? Eye : Code2} size={12} color={showSource() ? "accent" : "mutedText"} />
              <Text
                text={showSource() ? "Diagram" : "Source"}
                class={showSource() ? "text-xs font-medium text-accent leading-tight" : "text-xs font-medium text-muted-text leading-tight"}
              />
            </PrimitiveButton>
          </Show>
          <Show when={props.copyText !== undefined}>
            <PrimitiveButton
              ariaLabel={copied() ? `Copied ${subject()} source` : `Copy ${subject()} source`}
              class={diagramActionButtonVariants({ copied: copied() })}
              onPress={handleCopy}
            >
              <Icon icon={copied() ? Check : Copy} size={12} color={copied() ? "success" : "mutedText"} />
              <Text
                text={copied() ? "Copied" : "Copy"}
                class={copied() ? "text-xs font-medium text-success leading-tight" : "text-xs font-medium text-muted-text leading-tight"}
              />
            </PrimitiveButton>
          </Show>
        </Row>
      </Show>

      <Show
        when={!showingSource()}
        fallback={props.renderSource?.()}
      >
        <Show
          when={!props.bareBody}
          fallback={props.children(zoom())}
        >
          <ScrollView
            controller={scrollController}
            axis={scrollAxis()}
            width="100%"
            grow={props.height !== undefined ? 1 : undefined}
          >
            <Row
              padding={12}
              justify="center"
              align="center"
              cursor={pannable() ? (panning() ? "grabbing" : "grab") : undefined}
              interact={pannable() ? panInteract : undefined}
            >
              {props.children(zoom())}
            </Row>
          </ScrollView>
        </Show>
      </Show>
    </Col>
  )
}
