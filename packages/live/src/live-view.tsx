/** @jsxImportSource @sunglint/ui */
import {
  Col, ErrorBoundary, Paragraph, Row, Show, Spacer, Text, createMemo, createRenderEffect, createSignal, getOwner, onCleanup, untracked,
  type Child, type ContainerProps,
} from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/compiler-runtime"
import { Button } from "@sunglint/components"
import { createSnippetGuard, formatLiveDiagnostics, type LiveDiagnostic, type SnippetGuard } from "@sunglint/compiler/browser"
import { ResourcePolicyContext } from "@sunglint/ui/host"

export interface LiveMarkdownCodeBlock {
  readonly code: string
  readonly lang?: string
  readonly meta?: string
}
import { getDefaultTailwindCompiler, getPreparedDefaultTailwindCompiler } from "./tailwind-loader.ts"
import {
  compileLiveSnippet,
  makeLiveRegistry,
  parseLiveFenceMeta,
  type LiveProfile,
  type LiveRegistry,
} from "./profiles.ts"
import { createLiveReport, errorMessage, type LiveReport } from "./report.ts"
import { createLiveResourcePolicy } from "./resource-policy.ts"

export interface LiveViewProps extends Pick<ContainerProps, "id" | "width" | "height" | "minHeight" | "maxHeight" | "grow" | "padding" | "style"> {
  /** Sunglint TSX source code to compile and render live. */
  code: string
  /** Capability profile (`"generative"` strips app/desktop APIs + strict sandbox; `"docs"` exposes full web UI). Defaults to `"generative"`. */
  profile?: LiveProfile
  /** Prebuilt capability registry (overrides `profile`/`hostModules`/`tailwind`). */
  registry?: LiveRegistry
  /** Host-injected virtual modules available via `import ... from "<name>"`. */
  hostModules?: Readonly<Record<string, Record<string, unknown>>>
  /** Enable synchronous Tailwind compilation. Defaults to `true`. */
  tailwind?: boolean
  /** Props passed into the compiled entry component. */
  componentProps?: Record<string, unknown>
  /** When true, keep the last valid rendered component while incoming code has incomplete/streaming syntax. */
  streaming?: boolean
  /** Custom fallback rendered when compilation fails (and not suppressed by streaming). */
  renderDiagnostic?: (diagnostics: readonly LiveDiagnostic[]) => Child
  /** Custom fallback rendered when the compiled component throws at runtime. */
  renderRuntimeError?: (error: unknown, reset: () => void) => Child
  /** Origins that images and videos may load from. Ignored when `registry` is set. Defaults to none. */
  resourceOrigins?: readonly string[]
  /** Receives link activations instead of the platform's browser. */
  onOpenLink?: (href: string) => void
  /** The code failed to compile or run. `report.feedback` is ready to send back to the model that wrote it. */
  onError?: (report: LiveReport) => void
  /** The code runs, but part of it was ignored or refused: an unknown prop, lost text, a blocked image. */
  onWarning?: (report: LiveReport) => void
}

function DefaultDiagnosticCard(props: { title: string; message: string; onRetry?: () => void }): Child {
  return (
    <Col
      gap={6}
      padding={12}
      style={{
        fill: "panel",
        radius: 8,
        border: { width: 1, color: "danger" },
      }}
    >
      <Row align="center" gap={8}>
        <Text text={props.title} color="danger" font="600 13px sans-serif" />
        <Spacer />
        <Show when={props.onRetry}>
          {retry => <Button size="sm" variant="outline" onPress={() => retry()()}>Retry</Button>}
        </Show>
      </Row>
      <Paragraph text={props.message} color="mutedText" font="400 12px monospace" whiteSpace="pre-wrap" selectable />
    </Col>
  )
}

/**
 * Compile and mount a Sunglint TSX snippet directly inside the active Scene (Web or Desktop).
 * Isolates both compilation errors and runtime component failures with `ErrorBoundary`.
 */
export function LiveView(props: LiveViewProps): Child {
  const registry = createMemo(() =>
    props.registry ?? makeLiveRegistry({
      profile: props.profile ?? "generative",
      hostModules: props.hostModules,
      tailwind: props.tailwind,
      resourceOrigins: props.resourceOrigins,
    }),
  )
  const [halted, setHalted] = createSignal<unknown>(undefined)
  const seen = new WeakSet<object>()

  /** Everything that goes wrong after compilation. An error can arrive both from its boundary and from the guard. */
  function reportRuntime(error: unknown): void {
    if (typeof error === "object" && error !== null) {
      if (seen.has(error)) return
      seen.add(error)
    }
    untracked(() => props.onError?.(createLiveReport(props.code, [{ stage: "runtime", message: errorMessage(error) }], error)))
  }

  const policy = createMemo(() => registry().sandbox === "strict" ? createLiveResourcePolicy({
    origins: registry().resourceOrigins,
    openLink: props.onOpenLink && (href => untracked(() => props.onOpenLink?.(href))),
    // The refusal is found while painting, where the host cannot be asked to change anything.
    onRefused: source => queueMicrotask(() => untracked(() => props.onWarning?.(createLiveReport(props.code, [{
      stage: "sandbox", severity: "warning",
      message: `Loading "${source.length > 80 ? `${source.slice(0, 77)}...` : source}" is not allowed here.`,
      hint: "Use a data: URL, or draw it with Svg or Canvas.",
    }])))),
  }) : undefined)
  const needsStockCompiler = createMemo(
    () => !props.registry && props.tailwind !== false &&
      (props.code.includes("@sunglint/tailwind") || /\bclass(?:List)?\s*=/.test(props.code)),
  )
  const [preparation, setPreparation] = createSignal<"pending" | "ready" | LiveDiagnostic>("pending")
  createRenderEffect(() => {
    if (!needsStockCompiler() || getPreparedDefaultTailwindCompiler()) return
    let active = true
    onCleanup(() => { active = false })
    setPreparation("pending")
    void getDefaultTailwindCompiler().then(() => {
      if (active) setPreparation("ready")
    }, error => {
      if (active) setPreparation({ stage: "compile", message: error instanceof Error ? error.message : String(error) })
    })
  })

  interface Mounted {
    readonly component: (p: Record<string, unknown>) => unknown
    readonly guard: SnippetGuard
    readonly key: number
    readonly warnings: readonly LiveDiagnostic[]
  }
  type RenderState =
    | { kind: "ready" } & Mounted
    | { kind: "loading" }
    | { kind: "streaming"; code: string }
    | { kind: "error"; diagnostics: readonly LiveDiagnostic[] }

  let lastGood: Mounted | undefined
  let version = 0

  const compiledState = createMemo<RenderState>(() => {
    const source = props.code
    if (needsStockCompiler() && !getPreparedDefaultTailwindCompiler()) {
      const current = preparation()
      if (current === "pending") return lastGood ? { kind: "ready", ...lastGood } : { kind: "loading" }
      if (current !== "ready") {
        return { kind: "error", diagnostics: [current] }
      }
    }
    const guard = createSnippetGuard({
      budgetMs: registry().budgetMs,
      inComputation: () => getOwner() !== undefined,
      onError: reportRuntime,
      onHalt(error) {
        reportRuntime(error)
        setHalted(error)
      },
    })
    const result = compileLiveSnippet(source, { registry: registry(), guard })
    if (result.ok) {
      lastGood?.guard.dispose()
      lastGood = { component: result.component, guard, key: ++version, warnings: result.warnings }
      setHalted(undefined)
      return { kind: "ready", ...lastGood }
    }
    if (props.streaming) {
      if (lastGood) return { kind: "ready", ...lastGood }
      return { kind: "streaming", code: source }
    }
    // The last good view leaves the screen, and may come back when streaming resumes.
    lastGood?.guard.restart()
    return { kind: "error", diagnostics: result.diagnostics }
  })
  onCleanup(() => lastGood?.guard.dispose())

  createRenderEffect(() => {
    const state = compiledState()
    if (state.kind === "error") untracked(() => props.onError?.(createLiveReport(props.code, state.diagnostics)))
    else if (state.kind === "ready" && state.warnings.length && !props.streaming) {
      untracked(() => props.onWarning?.(createLiveReport(props.code, state.warnings)))
    }
  })

  /** Brings a halt that began in an event handler or timer to the error boundary. */
  function HaltWatch(): Child {
    createRenderEffect(() => {
      const error = halted()
      if (error) throw error
    })
    return null
  }

  return (
    <Col
      id={props.id}
      width={props.width}
      height={props.height}
      minHeight={props.minHeight}
      maxHeight={props.maxHeight}
      grow={props.grow}
      padding={props.padding}
      style={props.style}
      align="stretch"
    >
      <Show
        when={compiledState().kind === "ready" ? (compiledState() as Extract<RenderState, { kind: "ready" }>) : undefined}
        keyed
        fallback={
          <Show
            when={compiledState().kind === "streaming"}
            fallback={
              (() => {
                const state = compiledState()
                if (state.kind !== "error") return null
                if (props.renderDiagnostic) return props.renderDiagnostic(state.diagnostics)
                return <DefaultDiagnosticCard title="Live compile error" message={formatLiveDiagnostics(untracked(() => props.code), state.diagnostics)} />
              })()
            }
          >
            <Col padding={10} style={{ fill: "panel", radius: 8 }}>
              <Text text={props.code} font="400 12px monospace" color="mutedText" whiteSpace="pre-wrap" />
            </Col>
          </Show>
        }
      >
        {ready => (
          <ErrorBoundary
            onError={reportRuntime}
            fallback={(err, reset) => {
              const retry = () => {
                ready().guard.restart()
                setHalted(undefined)
                reset()
              }
              return props.renderRuntimeError
                ? props.renderRuntimeError(err, retry)
                : <DefaultDiagnosticCard title="Live runtime error" message={errorMessage(err)} onRetry={retry} />
            }}
          >
            <HaltWatch />
            <ResourcePolicyContext.Provider value={policy()}>
              {createComponent(
                ready().component as (p: Record<string, unknown>) => Child,
                props.componentProps ?? {},
              )}
            </ResourcePolicyContext.Provider>
          </ErrorBoundary>
        )}
      </Show>
    </Col>
  )
}

export interface LiveMarkdownCodeOptions {
  /** Default profile when the fence meta does not specify one. Defaults to `"generative"`. */
  readonly profile?: LiveProfile
  /** Default display mode: `"preview"` renders only the live UI; `"split"` adds a toggleable source code drawer. Defaults to `"preview"`. */
  readonly defaultMode?: "preview" | "split"
  /** Optional shared registry (otherwise derived per block profile). */
  readonly registry?: LiveRegistry
  /** Host-provided virtual modules exposed to live blocks. */
  readonly hostModules?: Readonly<Record<string, Record<string, unknown>>>
  /** Props forwarded to each mounted live component. */
  readonly componentProps?: Record<string, unknown>
  /** Reactive or static streaming flag for LLM output. */
  readonly streaming?: boolean | (() => boolean)
  /** Enable Tailwind class compilation. Defaults to `true`. */
  readonly tailwind?: boolean
  readonly resourceOrigins?: readonly string[]
  readonly onOpenLink?: (href: string) => void
  readonly onError?: (report: LiveReport) => void
  readonly onWarning?: (report: LiveReport) => void
}

/**
 * Create a `renderCode` handler for `@sunglint/components` `Markdown` / `MarkdownView` / `LazyMarkdown`.
 * Renders live fences (`tsx live`, `jsx live`, `sunglint`) as interactive Sunglint subtrees in the same
 * Scene, while returning `undefined` for ordinary code fences so they fall back to syntax highlighting.
 */
export function createLiveMarkdownCodeRenderer(
  options: LiveMarkdownCodeOptions = {},
): (block: LiveMarkdownCodeBlock) => Child | undefined {
  const defaultProfile = options.profile ?? "generative"
  const defaultMode = options.defaultMode ?? "preview"
  const readStreaming = () => typeof options.streaming === "function" ? options.streaming() : (options.streaming ?? false)

  return (block: LiveMarkdownCodeBlock): Child | undefined => {
    const config = parseLiveFenceMeta(block.lang, block.meta)
    if (!config.live) return undefined

    const effectiveProfile = config.profile ?? defaultProfile
    const effectiveMode = config.mode ?? defaultMode
    const [showCode, setShowCode] = createSignal(effectiveMode === "code")
    const showHeader = Boolean(config.title || effectiveMode === "split" || effectiveMode === "code")

    return (
      <Col
        gap={10}
        padding={config.padding ?? 12}
        style={{
          fill: "surface",
          radius: 10,
          border: { width: 1, color: "border" },
        }}
        align="stretch"
      >
        <Show when={showHeader}>
          <Row align="center" gap={8}>
            <Text text={config.title ?? "Live Preview"} color="mutedText" font="600 12px sans-serif" />
            <Spacer />
            <Button
              size="sm"
              variant="outline"
              onPress={() => setShowCode(v => !v)}
            >
              {showCode() ? "Hide Code" : "Code"}
            </Button>
          </Row>
        </Show>

        <Show when={effectiveMode !== "code" || !showCode()}>
          <LiveView
            code={block.code}
            profile={effectiveProfile}
            registry={config.profile && config.profile !== options.registry?.profile ? undefined : options.registry}
            hostModules={options.hostModules}
            tailwind={options.tailwind}
            componentProps={options.componentProps}
            streaming={readStreaming()}
            height={config.height}
            minHeight={config.minHeight}
            maxHeight={config.maxHeight}
            resourceOrigins={options.resourceOrigins}
            onOpenLink={options.onOpenLink}
            onError={options.onError}
            onWarning={options.onWarning}
          />
        </Show>

        <Show when={showCode()}>
          <Col padding={10} style={{ fill: "panel", radius: 6 }}>
            <Text text={block.code} font="400 12px monospace" color="mutedText" whiteSpace="pre-wrap" />
          </Col>
        </Show>
      </Col>
    )
  }
}
