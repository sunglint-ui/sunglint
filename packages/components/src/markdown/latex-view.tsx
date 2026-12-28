/** @jsxImportSource @sunglint/ui */
import {
  Col, Rect, Row, ScrollView, Show, Spacer, Text, ThemeContext,
  createMemo, createSignal, onCleanup, useClipboard, useContext,
  type Child, type ClassList, type ClassValue, type Clipboard, type ContainerProps,
  type DrawCanvas, type PaintColor, type StyleVars,
} from "@sunglint/ui"
import { cva, defaultFontFamily, defaultMonoFamily, type DesignTheme } from "@sunglint/tailwind"
import { Check, Code2, Copy, Eye, Sigma } from "lucide"
import { Code } from "../code"
import { Icon } from "../icon"
import { PrimitiveButton } from "../primitive/button"
import { layoutMath, type MathBox } from "./latex-layout"
import { extractEquationTag, parseLatex, type MathNode } from "./latex-parser"

const timerHost = globalThis as {
  setTimeout?: (callback: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

/** Reusable `<MathBlock>` container variants compiled via `cva`. */
const mathBlockVariants = cva("rounded-lg bg-s2/35 dark:bg-s0 border border-border items-stretch")

/** Reusable `<MathBlock>` header strip variants compiled via `cva`. */
const mathHeaderVariants = cva("items-center gap-2 bg-s1 border-b border-border pl-3 pr-2.5 py-1.5")

/** Reusable `<MathBlock>` toolbar button variants compiled via `cva`. */
const mathActionButtonVariants = cva(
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

export interface MathViewProps {
  /** Raw LaTeX source string. */
  readonly tex: string
  /** Render in display mode (larger big operators & stacked limits). Defaults to `false`. */
  readonly display?: boolean
  readonly fontSize?: number
  readonly color?: PaintColor
  readonly sansFamily?: string
  readonly monoFamily?: string
}

export interface MathBlockProps extends Pick<ContainerProps, "id" | "width" | "height" | "grow" | "style"> {
  readonly tex: string
  readonly fontSize?: number
  readonly fontFamily?: string
  readonly codeFontFamily?: string
  readonly color?: PaintColor
  readonly selectable?: boolean
  /** Show the compact header strip with Source toggle and Copy button. Defaults to `true`. */
  readonly showHeader?: boolean
  readonly class?: ClassValue
  readonly classList?: ClassList
  readonly vars?: StyleVars
}

function MathCanvas(props: MathViewProps & { /** `tex`, already parsed. */ readonly ast?: MathNode }): Child {
  const theme = useContext(ThemeContext)
  const typography = () => (theme.get() as DesignTheme).typography
  const parsed = createMemo(() => props.ast ?? parseLatex(props.tex))
  const isDisplay = () => props.display ?? false
  const fontSize = () => {
    const base = props.fontSize ?? (isDisplay() ? 16 : 14)
    return Math.max(9, Math.round(base * (typography()?.scale ?? 1)))
  }
  const sansFamily = () => props.sansFamily ?? typography()?.family ?? defaultFontFamily
  const monoFamily = () => props.monoFamily ?? typography()?.monoFamily ?? defaultMonoFamily
  const color = (): PaintColor => props.color ?? "text"

  const padX = () => (isDisplay() ? 8 : 3)
  const padY = () => (isDisplay() ? 6 : 2)

  let cachedAst: MathNode | undefined
  let cachedSize = -1
  let cachedDisplay = false
  let cachedRevision = -1
  let cachedBox: MathBox | undefined

  const resolveBox = (context: Pick<DrawCanvas, "text" | "textRevision">): MathBox => {
    const ast = parsed()
    const fs = fontSize()
    const disp = isDisplay()
    if (
      cachedBox &&
      cachedAst === ast &&
      cachedSize === fs &&
      cachedDisplay === disp &&
      cachedRevision === context.textRevision
    ) {
      return cachedBox
    }
    cachedAst = ast
    cachedSize = fs
    cachedDisplay = disp
    cachedRevision = context.textRevision
    cachedBox = layoutMath(ast, (f, t) => context.text.measureText(f, t), {
      fontSize: fs,
      display: disp,
      sansFamily: sansFamily(),
      monoFamily: monoFamily(),
    })
    return cachedBox
  }

  return (
    <Rect
      measureWidth={ctx => Math.ceil(Math.max(4, resolveBox(ctx).width + padX() * 2))}
      measureHeight={(_w, ctx) => Math.ceil(Math.max(fontSize(), resolveBox(ctx).height + padY() * 2))}
      draw={canvas => {
        const box = resolveBox(canvas)
        box.paint(canvas, padX(), padY() + box.ascent, color())
      }}
      accessibility={{
        role: "img",
        label: props.tex.trim() || "Math expression",
      }}
    />
  )
}

/**
 * Pure-TS GPU-rendered LaTeX math view using Knuth/TeX 2D box layout.
 * Suitable for both inline 2D expressions (`\frac`, `\sqrt`, matrices) and display equations.
 */
export function MathView(props: MathViewProps): Child {
  return MathCanvas(props)
}

/**
 * Display LaTeX math block (`$$ ... $$` or ```` ```math ````) with horizontal scrolling,
 * Source/Render toggle, and Copy button.
 */
export function MathBlock(props: MathBlockProps): Child {
  const theme = useContext(ThemeContext)
  let clipboard: Clipboard | undefined
  try {
    clipboard = useClipboard()
  } catch {
    clipboard = undefined
  }

  const [showSource, setShowSource] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  let copyTimer: unknown
  onCleanup(() => {
    if (copyTimer !== undefined) timerHost.clearTimeout?.(copyTimer)
  })

  const typography = () => (theme.get() as DesignTheme).typography
  const fontFamily = () => props.fontFamily ?? typography()?.family ?? defaultFontFamily
  const codeFontFamily = () => props.codeFontFamily ?? typography()?.monoFamily ?? defaultMonoFamily
  const fontSize = () => Math.max(12, Math.round((props.fontSize ?? 16) * (typography()?.scale ?? 1)))
  const showHeader = () => props.showHeader ?? true
  const isEmpty = () => props.tex.trim().length === 0
  const extracted = createMemo(() => extractEquationTag(parseLatex(props.tex)))
  const tagAst = createMemo<MathNode | undefined>(() => {
    const tag = extracted().tag
    if (!tag) return undefined
    if (tag.starred) return { type: "style", variant: "rm", body: tag.label }
    return {
      type: "style",
      variant: "rm",
      body: {
        type: "row",
        children: [
          { type: "op", text: "(", kind: "open" },
          tag.label,
          { type: "op", text: ")", kind: "close" },
        ],
      },
    }
  })

  const handleCopy = () => {
    clipboard?.writeText(props.tex)
    setCopied(true)
    if (copyTimer !== undefined) timerHost.clearTimeout?.(copyTimer)
    copyTimer = timerHost.setTimeout?.(() => {
      copyTimer = undefined
      setCopied(false)
    }, 1500)
  }

  return (
    <Col
      id={props.id}
      width={props.width}
      height={props.height}
      grow={props.grow}
      class={mathBlockVariants({ class: props.class })}
      vars={props.vars}
      style={props.style}
      clip
    >
      <Show when={showHeader()}>
        <Row class={mathHeaderVariants()}>
          <Icon icon={Sigma} size={13} color="mutedText" />
          <Text text="latex" class="text-xs font-mono text-muted-text" />
          <Spacer />
          <Show when={!isEmpty()}>
            <PrimitiveButton
              ariaLabel={showSource() ? "Render LaTeX equation" : "View LaTeX source"}
              class={mathActionButtonVariants({ active: showSource() })}
              onPress={() => setShowSource(prev => !prev)}
            >
              <Icon icon={showSource() ? Eye : Code2} size={12} color={showSource() ? "accent" : "mutedText"} />
              <Text
                text={showSource() ? "Rendered" : "Source"}
                class={showSource() ? "text-xs font-medium text-accent leading-tight" : "text-xs font-medium text-muted-text leading-tight"}
              />
            </PrimitiveButton>
          </Show>
          <PrimitiveButton
            ariaLabel={copied() ? "Copied LaTeX source" : "Copy LaTeX source"}
            class={mathActionButtonVariants({ copied: copied() })}
            onPress={handleCopy}
          >
            <Icon icon={copied() ? Check : Copy} size={12} color={copied() ? "success" : "mutedText"} />
            <Text
              text={copied() ? "Copied" : "Copy"}
              class={copied() ? "text-xs font-medium text-success leading-tight" : "text-xs font-medium text-muted-text leading-tight"}
            />
          </PrimitiveButton>
        </Row>
      </Show>

      <Show
        when={!showSource() && !isEmpty()}
        fallback={
          <Code
            variant="flush"
            code={props.tex}
            language="latex"
            font={`400 ${Math.max(11, fontSize() - 2)}px ${codeFontFamily()}`}
            selectable={props.selectable ?? true}
            wrap={false}
          />
        }
      >
        <Show
          when={tagAst()}
          fallback={
            <ScrollView axis="horizontal" width="100%">
              <Row padding={14} justify="center" align="center">
                <MathCanvas
                  tex={props.tex}
                  ast={extracted().body}
                  display
                  fontSize={fontSize()}
                  color={props.color}
                  sansFamily={fontFamily()}
                  monoFamily={codeFontFamily()}
                />
              </Row>
            </ScrollView>
          }
        >
          {tag => (
            <Row width="100%" align="center" padding={{ left: 14, right: 14, top: 10, bottom: 10 }} gap={12}>
              <ScrollView axis="horizontal" grow={1}>
                <Row padding={{ top: 4, bottom: 4 }} justify="center" align="center">
                  <MathCanvas
                    tex={props.tex}
                    ast={extracted().body}
                    display
                    fontSize={fontSize()}
                    color={props.color}
                    sansFamily={fontFamily()}
                    monoFamily={codeFontFamily()}
                  />
                </Row>
              </ScrollView>
              <Row shrink={0} align="center">
                <MathCanvas
                  tex="tag"
                  ast={tag()}
                  display={false}
                  fontSize={Math.max(12, fontSize() - 2)}
                  color="mutedText"
                  sansFamily={fontFamily()}
                  monoFamily={codeFontFamily()}
                />
              </Row>
            </Row>
          )}
        </Show>
      </Show>
    </Col>
  )
}
