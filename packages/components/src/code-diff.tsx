/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, LazyList, Paragraph, Rect, Row, Show, Spacer, Text, ThemeContext, createMemo, createSignal,
  useContext,
  type Child, type ClassList, type ClassValue, type ContainerProps, type PaintColor, type StyleVars,
  type TextRun, type ViewId,
} from "@sunglint/ui"
import { cva, defaultMonoFamily, type DesignTheme } from "@sunglint/tailwind"
import { UnfoldVertical } from "lucide"
import {
  buildSplitDiffRows, collapseDiffRows, computeLineDiff,
  type CollapsedDiffEntry, type DiffInlineRange, type DiffLine, type SplitDiffRow,
} from "./code-diff-engine"
import { codeRuns, resolveCodeLanguage, type CodeLanguage } from "./code-tokens"
import { Icon } from "./icon"
import { slidingHighlightTransition, useReducedMotion } from "./motion"
import { PrimitiveButton } from "./primitive/button"

export type CodeDiffViewMode = "unified" | "split"
export type CodeDiffVariant = "default" | "flush"

/** Reusable `<CodeDiff>` container variants compiled at build time via `cva`. */
export const codeDiffVariants = cva("", {
  variants: {
    variant: {
      default: "surface-card rounded-lg",
      flush: "",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

/** Reusable `<CodeDiff>` header bar variants compiled via `cva`. */
export const codeDiffHeaderVariants = cva("items-center gap-2 bg-s1 border-b border-border pl-3 pr-2.5 py-1.5")

/** Reusable `<CodeDiff>` filename label variants compiled via `cva`. */
export const codeDiffFilenameVariants = cva("text-xs font-mono font-medium text-text")

/** Reusable `<CodeDiff>` language badge variants compiled via `cva`. */
export const codeDiffLanguageVariants = cva("text-xs font-mono text-muted-text")

/** Reusable `<CodeDiff>` stat badge variants compiled via `cva`. */
export const codeDiffStatVariants = cva("text-xs font-mono", {
  variants: {
    kind: {
      additions: "font-semibold text-success",
      deletions: "font-semibold text-danger",
      empty: "text-muted-text",
    },
  },
  defaultVariants: {
    kind: "empty",
  },
})

/** Reusable `<CodeDiff>` Unified / Split toggle group container variants compiled via `cva`. */
export const codeDiffToggleGroupVariants = cva("surface-recessed gap-0 p-0.5 rounded-md")

/** Reusable `<CodeDiff>` Unified / Split toggle button container variants compiled via `cva`. */
export const codeDiffToggleButtonVariants = cva(
  "px-2 py-0.5 rounded-[4px] cursor-pointer transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-focus-ring",
  {
    variants: {
      active: {
        true: "",
        false: "hover:bg-state-hover",
      },
    },
    defaultVariants: {
      active: false,
    },
  },
)

/** Reusable `<CodeDiff>` Unified / Split toggle label typography variants (isolated text channel) compiled via `cva`. */
export const codeDiffToggleButtonLabelVariants = cva("text-xs font-medium leading-tight", {
  variants: {
    active: {
      true: "text-text",
      false: "text-muted-text",
    },
  },
  defaultVariants: {
    active: false,
  },
})

/** Reusable `<CodeDiff>` collapsed unchanged hunk banner variants compiled via `cva`. */
export const codeDiffFoldVariants = cva(
  "h-[26px] px-3.5 gap-1.5 items-center cursor-pointer bg-accent/8 border-t border-b border-border hover:bg-accent/15 focus-visible:ring-2 focus-visible:ring-focus-ring transition-colors duration-100",
)

/** Reusable `<CodeDiff>` split-view subheader bar variants compiled via `cva`. */
export const codeDiffSplitHeaderVariants = cva("h-6 items-center bg-s1 border-b border-border")

/** Reusable `<CodeDiff>` split-view pane title cell container variants compiled via `cva`. */
export const codeDiffSplitPaneLabelVariants = cva("px-3 items-center", {
  variants: {
    side: {
      left: "border-r border-border",
      right: "",
    },
  },
  defaultVariants: {
    side: "right",
  },
})

/** Reusable `<CodeDiff>` empty state container variants compiled via `cva`. */
export const codeDiffEmptyVariants = cva("p-6 items-center justify-center")

export interface CodeDiffProps extends Pick<ContainerProps, "width" | "height" | "grow" | "style"> {
  id?: ViewId
  /** Original (left / before) source text. */
  original: string
  /** Modified (right / after) source text. */
  modified: string
  /** Language used for syntax highlighting inside diff lines. Defaults to `"text"`. */
  language?: CodeLanguage | (string & {})
  /** Diff layout mode (`"unified"` or `"split"`). Leave unset to let the header toggle control it. */
  view?: CodeDiffViewMode
  /** Default view mode when uncontrolled. Defaults to `"unified"`. */
  defaultView?: CodeDiffViewMode
  /** Called when the user switches between Unified and Split views. */
  onViewChange?: (view: CodeDiffViewMode) => void
  /** Optional filename or header title. */
  filename?: string
  /** Optional left-column title in split view. */
  originalTitle?: string
  /** Optional right-column title in split view. */
  modifiedTitle?: string
  /** Show the header bar with diff stats (`+N / -M`) and Unified/Split switcher. Defaults to `true`. */
  showHeader?: boolean
  /** Show 1-based line numbers in the gutter. Defaults to `true`. */
  lineNumbers?: boolean
  /** Highlight word-level inline changes inside paired modified lines. Defaults to `true`. */
  inlineDiff?: boolean
  /** Unchanged context lines kept around each change hunk. Set `Infinity` to disable folding. Defaults to `3`. */
  contextLines?: number
  /** Monospace font size in pixels. Defaults to `13`. */
  fontSize?: number
  /** Row height in pixels. Defaults to `22`. */
  lineHeight?: number
  /** Visual chrome style (`"default"`, or `"flush"` for full-bleed panes). Defaults to `"default"`. */
  variant?: CodeDiffVariant
  /** Optional surface background fill. */
  background?: PaintColor
  /** Compile-time Tailwind classes overriding the diff container. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
}

/** Cut runs at the edges of `ranges`, so that every run lies either inside or outside of them. */
function splitRuns(runs: readonly TextRun[], ranges: readonly DiffInlineRange[]): readonly TextRun[] {
  const edges = ranges.flatMap(range => [range.start, range.end])
  const parts: TextRun[] = []
  let start = 0
  for (const run of runs) {
    const end = start + run.text.length
    const cuts = [start, ...edges.filter(edge => edge > start && edge < end), end]
    for (let i = 1; i < cuts.length; i++) parts.push({ ...run, text: run.text.slice(cuts[i - 1] - start, cuts[i] - start) })
    start = end
  }
  return parts
}

let nextCodeDiffToggleSeq = 0

export function CodeDiff(props: CodeDiffProps): Child {
  const theme = useContext(ThemeContext)
  const reduced = useReducedMotion()
  const toggleIndicatorId = `sunglint-codediff-toggle-${++nextCodeDiffToggleSeq}`
  const [internalView, setInternalView] = createSignal<CodeDiffViewMode>(props.defaultView ?? "unified")
  const [expandedFolds, setExpandedFolds] = createSignal<ReadonlySet<number>>(new Set())

  const activeView = (): CodeDiffViewMode => props.view ?? internalView()
  const setView = (next: CodeDiffViewMode): void => {
    if (props.view === undefined) setInternalView(next)
    props.onViewChange?.(next)
  }

  const language = () => resolveCodeLanguage(props.language)
  const showHeader = () => props.showHeader ?? true
  const showLineNumbers = () => props.lineNumbers ?? true
  const inlineDiff = () => props.inlineDiff ?? true
  const contextLines = () => props.contextLines ?? 3
  const variant = (): CodeDiffVariant => props.variant ?? "default"
  const typography = () => (theme.get() as DesignTheme).typography
  const fontSize = () => Math.round((props.fontSize ?? 13) * (typography()?.scale ?? 1))
  const rowHeight = () => props.lineHeight ?? Math.max(20, Math.round(fontSize() * 1.68))
  const font = () => `400 ${fontSize()}px ${typography()?.monoFamily ?? defaultMonoFamily}`

  const resolvedClass = (): ClassValue =>
    codeDiffVariants({
      variant: variant(),
      class: props.class,
    })

  const resolvedHeaderClass = (): ClassValue => codeDiffHeaderVariants()

  const explicitStyle = () => {
    if (props.style) return props.style
    if (props.background) return { fill: props.background } as const
    return undefined
  }

  const diff = createMemo(() => computeLineDiff(props.original, props.modified, inlineDiff()))
  const splitRows = createMemo(() => activeView() === "split" ? buildSplitDiffRows(diff().lines) : [])

  const unifiedEntries = createMemo<readonly CollapsedDiffEntry<DiffLine>[]>(() =>
    collapseDiffRows(diff().lines, line => line.kind !== "context", contextLines(), expandedFolds()),
  )
  const splitEntries = createMemo<readonly CollapsedDiffEntry<SplitDiffRow>[]>(() =>
    collapseDiffRows(
      splitRows(),
      row => row.left?.kind !== "context" || row.right?.kind !== "context",
      contextLines(),
      expandedFolds(),
    ),
  )

  const maxLineDigits = createMemo(() => {
    const lines = diff().lines
    let maxNo = 1
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      if (l.oldLine && l.oldLine > maxNo) maxNo = l.oldLine
      if (l.newLine && l.newLine > maxNo) maxNo = l.newLine
    }
    return Math.max(2, String(maxNo).length)
  })

  // Lightweight per-line syntax run cache scoped to current language
  let tokenCacheLang: CodeLanguage | undefined
  const tokenCache = new Map<string, readonly TextRun[]>()
  function lineRuns(text: string): readonly TextRun[] {
    const lang = language()
    if (tokenCacheLang !== lang) {
      tokenCacheLang = lang
      tokenCache.clear()
    }
    let cached = tokenCache.get(text)
    if (!cached) {
      cached = codeRuns(text, lang)
      if (tokenCache.size > 4000) tokenCache.clear()
      tokenCache.set(text, cached)
    }
    return cached
  }

  const expandFold = (id: number): void => {
    setExpandedFolds(prev => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  const renderFoldBanner = (foldId: number, hiddenCount: number): Child => (
    <PrimitiveButton
      as={Row}
      ariaLabel={`Expand ${hiddenCount} unchanged lines`}
      onPress={() => expandFold(foldId)}
      class={codeDiffFoldVariants()}
    >
      <Icon icon={UnfoldVertical} size="xs" color="accent" />
      <Text
        text={`Expand ${hiddenCount} unchanged ${hiddenCount === 1 ? "line" : "lines"}`}
        accessibility={false}
        class="text-xs font-mono text-accent"
      />
    </PrimitiveButton>
  )

  const numberWidth = () => Math.ceil(maxLineDigits() * fontSize() * 0.65) + 12

  /** One line with its numbers and sign. Long lines wrap, and the colors fill the taller side of a split row. */
  const renderLine = (line: DiffLine | undefined, side: "unified" | "left" | "right"): Child => {
    const numbers = !line ? [] : side === "unified" ? [line.oldLine, line.newLine] : [side === "left" ? line.oldLine : line.newLine]
    const columns = side === "unified" ? 2 : 1
    const gutterWidth = () => (showLineNumbers() ? numberWidth() * columns : 0) + 22
    const changed = line && line.kind !== "context" ? line.kind === "added" ? "success" : "danger" : undefined
    const tint = (light: number, dark: number): PaintColor | undefined =>
      changed && `${changed}/${theme.get().mode === "light" ? light : dark}`
    const highlights = line?.highlights ?? []

    return (
      <Col
        width={side === "unified" ? "100%" : "50%"} minHeight={rowHeight()} align="stretch" padding={{ right: 10 }}
        style={{ fill: line ? tint(12, 15) : "text/3" }}
      >
        <Paragraph
          grow={1}
          runs={line ? splitRuns(lineRuns(line.text), highlights) : []}
          font={font()} lineHeight={rowHeight()} whiteSpace="pre-wrap" direction="ltr" align="left" selectable={false}
          accessibility={line ? { role: "text", label: changed ? `${line.kind}: ${line.text}` : line.text } : false}
          measureInsetLeft={() => gutterWidth() + 10}
          drawBackground={(canvas, { height }, visualLines, insetLeft) => {
            const gutter = gutterWidth()
            const gutterFill = tint(18, 22)
            if (gutterFill) canvas.fillRect(0, 0, gutter, height, gutterFill)
            canvas.fillRect(gutter - 1, 0, 1, height, "border/55")
            const paint = { font: font(), lineHeight: rowHeight() }
            if (showLineNumbers()) numbers.forEach((number, column) => {
              if (number === undefined) return
              canvas.fillText(String(number), numberWidth() * (column + 1) - 6, 0, { ...paint, color: "mutedText/72", align: "end" })
            })
            if (changed) canvas.fillText(changed === "success" ? "+" : "−", gutter - 14, 0, { ...paint, color: changed })

            const highlightFill = tint(28, 34)
            if (!highlightFill || highlights.length === 0) return
            for (const { y, height: lineHeight, fragments } of visualLines) for (const { x, advance, source } of fragments) {
              if (!source || !highlights.some(range => source.start < range.end && source.end > range.start)) continue
              canvas.fillRect(insetLeft + x, y + 2, advance, lineHeight - 4, highlightFill, 3)
            }
          }}
        />
      </Col>
    )
  }

  const renderUnifiedEntry = (entry: CollapsedDiffEntry<DiffLine>): Child =>
    entry.kind === "fold" ? renderFoldBanner(entry.id, entry.hiddenCount) : renderLine(entry.row, "unified")

  const renderSplitEntry = (entry: CollapsedDiffEntry<SplitDiffRow>): Child => {
    if (entry.kind === "fold") return renderFoldBanner(entry.id, entry.hiddenCount)
    return (
      <Layers width="100%" alignment="topCenter">
        <Row width="100%" align="stretch">
          {renderLine(entry.row.left, "left")}
          {renderLine(entry.row.right, "right")}
        </Row>
        <Rect sizing="matchParent" pointerEvents="none" accessibility={false} draw={(canvas, { width, height }) => {
          canvas.fillRect(Math.floor(width / 2), 0, 1, height, "border/65")
        }} />
      </Layers>
    )
  }

  const isScrollable = () => props.height !== undefined || props.grow !== undefined

  const renderUnifiedBody = (): Child => (
    <Show
      when={isScrollable()}
      fallback={
        <Col align="stretch">
          <For each={unifiedEntries()}>{entry => renderUnifiedEntry(entry)}</For>
        </Col>
      }
    >
      <LazyList
        grow={1}
        items={unifiedEntries()}
        itemKey={entry => entry.kind === "fold" ? `ufold:${entry.id}` : `urow:${entry.index}`}
        estimatedItemHeight={rowHeight()}
        overscan={8}
        renderItem={entry => renderUnifiedEntry(entry)}
      />
    </Show>
  )

  const renderSplitBody = (): Child => {
    const leftPaneClass = codeDiffSplitPaneLabelVariants({ side: "left" })
    const rightPaneClass = codeDiffSplitPaneLabelVariants({ side: "right" })
    return (
      <Col grow={isScrollable() ? 1 : undefined} align="stretch">
        <Show when={Boolean(props.originalTitle || props.modifiedTitle)}>
          <Row shrink={0} class={codeDiffSplitHeaderVariants()}>
            <Row grow={1} class={leftPaneClass}>
              <Text text={props.originalTitle ?? "Original"} class="text-xs font-mono text-muted-text" maxLines={1} overflow="ellipsis" />
            </Row>
            <Row grow={1} class={rightPaneClass}>
              <Text text={props.modifiedTitle ?? "Modified"} class="text-xs font-mono text-muted-text" maxLines={1} overflow="ellipsis" />
            </Row>
          </Row>
        </Show>
        <Show
          when={isScrollable()}
          fallback={
            <Col align="stretch" width="100%">
              <For each={splitEntries()}>{entry => renderSplitEntry(entry)}</For>
            </Col>
          }
        >
          <LazyList
            grow={1}
            items={splitEntries()}
            itemKey={entry => entry.kind === "fold" ? `sfold:${entry.id}` : `srow:${entry.index}`}
            estimatedItemHeight={rowHeight()}
            overscan={8}
            renderItem={entry => renderSplitEntry(entry)}
          />
        </Show>
      </Col>
    )
  }

  const stats = () => diff().stats

  return (
    <Col
      id={props.id}
      width={props.width}
      height={props.height}
      grow={props.grow}
      align="stretch"
      clip
      class={resolvedClass()}
      vars={props.vars}
      style={explicitStyle()}
    >
      <Show when={showHeader()}>
        <Row shrink={0} class={resolvedHeaderClass()}>
          <Show when={Boolean(props.filename)}>
            <Text
              text={props.filename ?? ""}
              class={codeDiffFilenameVariants()}
              maxLines={1}
              overflow="ellipsis"
            />
          </Show>
          <Show when={language() !== "text"}>
            <Text
              text={language()}
              class={codeDiffLanguageVariants()}
            />
          </Show>
          <Row gap={6} align="center">
            <Show when={stats().additions > 0 || stats().deletions > 0} fallback={
              <Text text="No changes" class={codeDiffStatVariants({ kind: "empty" })} />
            }>
              <Text text={`+${stats().additions}`} class={codeDiffStatVariants({ kind: "additions" })} />
              <Text text={`-${stats().deletions}`} class={codeDiffStatVariants({ kind: "deletions" })} />
            </Show>
          </Row>
          <Spacer />
          <Row class={codeDiffToggleGroupVariants()}>
            {(["unified", "split"] as const).map(mode => {
              const isActive = () => activeView() === mode
              return (
                <Layers>
                  <Show when={isActive()}>
                    <Rect
                      sizing="matchParent"
                      pointerEvents="none"
                      layoutId={toggleIndicatorId}
                      layoutTransition={slidingHighlightTransition(reduced())}
                      class="rounded-[4px] bg-indicator border border-indicator-border shadow-xs"
                    />
                  </Show>
                  <PrimitiveButton
                    as={Row}
                    ariaLabel={mode === "unified" ? "Unified diff" : "Split diff"}
                    selected={isActive()}
                    onPress={() => setView(mode)}
                    class={codeDiffToggleButtonVariants({ active: isActive() })}
                  >
                    <Text
                      text={mode === "unified" ? "Unified" : "Split"}
                      accessibility={false}
                      class={codeDiffToggleButtonLabelVariants({ active: isActive() })}
                    />
                  </PrimitiveButton>
                </Layers>
              )
            })}
          </Row>
        </Row>
      </Show>

      <Show
        when={diff().lines.length > 0}
        fallback={
          <Col grow={isScrollable() ? 1 : undefined} class={codeDiffEmptyVariants()}>
            <Text text="Both inputs are empty." class="text-xs text-muted-text" />
          </Col>
        }
      >
        <Show when={activeView() === "split"} fallback={renderUnifiedBody()}>
          {renderSplitBody()}
        </Show>
      </Show>
    </Col>
  )
}
