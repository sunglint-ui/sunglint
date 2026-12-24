/** @jsxImportSource @sunglint/ui */
import {
  Col, Paragraph, Row, ScrollView, Show, Spacer, Text, ThemeContext, createMemo, createSignal, onCleanup,
  useClipboard, useContext,
  type Child, type ClassList, type ClassValue, type Clipboard, type ContainerProps, type PaintColor,
  type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva, defaultMonoFamily, type DesignTheme } from "@sunglint/tailwind"
import { Check, Copy } from "lucide"
import { codeLines, createGutter, drawCodeBackground, type CodeGutterCell, type CodeLine } from "./code-lines"
import { codeRuns, resolveCodeLanguage, type CodeLanguage } from "./code-tokens"
import { Icon } from "./icon"
import { PrimitiveButton } from "./primitive/button"

const timerHost = globalThis as {
  setTimeout?: (callback: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

export type CodeVariant = "default" | "flush"

/** Reusable syntax-highlighted `<Code>` container variants compiled at build time via `cva`. */
export const codeVariants = cva("", {
  variants: {
    variant: {
      default: "rounded-lg bg-s2/40 dark:bg-s0 border border-border",
      flush: "",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

/** Reusable `<Code>` top header strip variants compiled via `cva`. */
export const codeHeaderVariants = cva("items-center gap-2 bg-s1 border-b border-border pl-3 pr-2.5 py-1.5")

/** Reusable `<Code>` filename label typography variants compiled via `cva`. */
export const codeFilenameVariants = cva("text-xs font-mono font-medium text-text")

/** Reusable `<Code>` language badge typography variants compiled via `cva`. */
export const codeLanguageVariants = cva("text-xs font-mono text-muted-text")

/** Reusable `<Code>` copy button container variants compiled via `cva`. */
export const codeCopyButtonVariants = cva(
  "px-2 py-0.5 gap-1 items-center rounded-[5px] cursor-pointer transition-colors duration-100 hover:bg-state-hover active:bg-state-active focus-visible:ring-2 focus-visible:ring-focus-ring",
  {
    variants: {
      copied: {
        true: "bg-success/15 border border-success/40",
        false: "border border-border",
      },
    },
    defaultVariants: {
      copied: false,
    },
  },
)

/** Reusable `<Code>` copy button label typography variants (isolated text channel) compiled via `cva`. */
export const codeCopyButtonLabelVariants = cva("text-xs font-medium leading-tight", {
  variants: {
    copied: {
      true: "text-success",
      false: "text-muted-text",
    },
  },
  defaultVariants: {
    copied: false,
  },
})

export interface CodeProps extends Pick<ContainerProps, "width" | "height" | "grow" | "padding" | "style"> {
  id?: ViewId
  code: string
  language?: CodeLanguage | (string & {})
  font?: string
  lineHeight?: number
  selectable?: boolean
  /** Defaults to wrapping. Disable it to scroll long lines horizontally. */
  wrap?: boolean
  /** Show the 1-based number of each source line. */
  lineNumbers?: boolean
  /** Optional filename or title rendered in a top header strip. */
  filename?: string
  /** Show a copy-to-clipboard button in the header strip. */
  copyable?: boolean
  /** Optional callback invoked when the user clicks Copy. */
  onCopy?: (code: string) => void
  /** 1-based line numbers highlighted with a subtle accent tint. */
  highlightLines?: readonly number[] | ReadonlySet<number>
  /** Paint across a source line, including any wrapped continuations and gutter columns. */
  lineBackground?(line: CodeLine): PaintColor | undefined
  /** Add right-aligned gutter columns. Use null or undefined for an empty cell. */
  lineGutter?(line: CodeLine): readonly CodeGutterCell[] | undefined
  /** Visual chrome style (`"default"` or `"flush"`). Defaults to `"default"`. */
  variant?: CodeVariant
  /** Compile-time Tailwind classes overriding the outer code container. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
}

export function Code(props: CodeProps): Child {
  const theme = useContext(ThemeContext)
  let clipboard: Clipboard | undefined
  try {
    clipboard = useClipboard()
  } catch {
    clipboard = undefined
  }
  const [copied, setCopied] = createSignal(false)
  let copyTimer: unknown
  onCleanup(() => {
    if (copyTimer !== undefined) timerHost.clearTimeout?.(copyTimer)
  })

  const variant = (): CodeVariant => props.variant ?? "default"
  const language = () => resolveCodeLanguage(props.language)
  const typography = () => (theme.get() as DesignTheme).typography
  const font = () => {
    if (props.font) return props.font
    const scale = typography()?.scale ?? 1
    const family = typography()?.monoFamily ?? defaultMonoFamily
    return `400 ${Math.round(13 * scale)}px ${family}`
  }
  const lineHeight = () => props.lineHeight ?? Math.ceil(20 * (typography()?.scale ?? 1))
  const resolvedClass = (): ClassValue =>
    codeVariants({
      variant: variant(),
      class: props.class,
    })
  const headerClass = (): ClassValue => codeHeaderVariants()
  const copyButtonClass = (): ClassValue => codeCopyButtonVariants({ copied: copied() })

  const runs = createMemo(() => codeRuns(props.code, language()))
  const highlightSet = createMemo<ReadonlySet<number> | undefined>(() => {
    const list = props.highlightLines
    if (!list) return undefined
    return list instanceof Set ? list : new Set(list as readonly number[])
  })
  const resolvedLineBackground = createMemo<((line: CodeLine) => PaintColor | undefined) | undefined>(() => {
    const custom = props.lineBackground
    const highlighted = highlightSet()
    if (!custom && (!highlighted || highlighted.size === 0)) return undefined
    return line => custom?.(line) ?? (highlighted?.has(line.lineNumber) ? "accent/12" : undefined)
  })
  const hasGutter = () => Boolean(props.lineNumbers || props.lineGutter)
  const decorated = () => hasGutter() || resolvedLineBackground() !== undefined
  const lines = createMemo(() => decorated() ? codeLines(props.code) : undefined)
  const labels = createMemo(() => {
    const gutter = props.lineGutter
    return gutter && lines()?.map(line => gutter(line))
  })
  const gutter = createMemo(() => hasGutter()
    ? createGutter(font(), props.lineNumbers ? lines()?.length ?? 0 : 0, labels()) : undefined)
  const drawBackground = createMemo(() => {
    const all = lines()
    const bg = resolvedLineBackground()
    return all && (gutter() || bg) ? drawCodeBackground(all, gutter(), bg) : undefined
  })
  const wrap = () => props.wrap ?? true
  const showHeader = () => Boolean(props.filename || props.copyable)
  const bodyPadding = () => props.padding ?? 12

  const handleCopy = () => {
    props.onCopy?.(props.code)
    if (clipboard) {
      void clipboard.writeText(props.code).catch(() => {})
    }
    setCopied(true)
    if (copyTimer !== undefined) timerHost.clearTimeout?.(copyTimer)
    copyTimer = timerHost.setTimeout?.(() => {
      copyTimer = undefined
      setCopied(false)
    }, 1600)
  }

  const content = () => <Paragraph runs={runs()} font={font()} lineHeight={lineHeight()} whiteSpace="pre-wrap"
    direction="ltr" align="left" selectable={props.selectable ?? true}
    measureInsetLeft={gutter()?.measureWidth} drawBackground={drawBackground()} />

  const body = () => (
    <Show when={!wrap() || props.height !== undefined} fallback={
      <Col grow={showHeader() ? 1 : undefined} padding={bodyPadding()}>{content()}</Col>
    }>
      <ScrollView
        grow={showHeader() ? 1 : undefined}
        axis={wrap() ? "vertical" : props.height === undefined ? "horizontal" : "both"}
        height={showHeader() ? undefined : props.height}
        padding={bodyPadding()}
      >
        {content()}
      </ScrollView>
    </Show>
  )

  return (
    <Show
      when={showHeader()}
      fallback={
        <Show when={!wrap() || props.height !== undefined} fallback={
          <Col
            id={props.id}
            width={props.width}
            grow={props.grow}
            padding={bodyPadding()}
            class={resolvedClass()}
            vars={props.vars}
            style={props.style}
          >
            {content()}
          </Col>
        }>
          <ScrollView
            id={props.id}
            width={props.width}
            grow={props.grow}
            axis={wrap() ? "vertical" : props.height === undefined ? "horizontal" : "both"}
            height={props.height}
            padding={bodyPadding()}
            class={resolvedClass()}
            vars={props.vars}
            style={props.style}
          >
            {content()}
          </ScrollView>
        </Show>
      }
    >
      <Col
        id={props.id}
        width={props.width}
        height={props.height}
        grow={props.grow}
        clip
        class={resolvedClass()}
        vars={props.vars}
        style={props.style}
      >
        <Row shrink={0} class={headerClass()}>
          <Show when={Boolean(props.filename)}>
            <Text
              text={props.filename ?? ""}
              class={codeFilenameVariants()}
              maxLines={1}
              overflow="ellipsis"
            />
          </Show>
          <Show when={language() !== "text"}>
            <Text
              text={language()}
              class={codeLanguageVariants()}
            />
          </Show>
          <Spacer />
          <Show when={Boolean(props.copyable)}>
            <PrimitiveButton
              as={Row}
              ariaLabel={copied() ? "Copied code" : "Copy code"}
              onPress={handleCopy}
              class={copyButtonClass()}
            >
              <Icon icon={copied() ? Check : Copy} size="xs" color={copied() ? "success" : "mutedText"} />
              <Text
                text={copied() ? "Copied" : "Copy"}
                accessibility={false}
                class={codeCopyButtonLabelVariants({ copied: copied() })}
              />
            </PrimitiveButton>
          </Show>
        </Row>
        {body()}
      </Col>
    </Show>
  )
}
