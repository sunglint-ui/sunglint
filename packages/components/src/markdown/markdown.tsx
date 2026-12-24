/** @jsxImportSource @sunglint/ui */
import { createMemo, splitProps } from "@sunglint/ui"
import { parseMarkdown, type MarkdownDocument } from "./parser"
import { LazyMarkdownView, MarkdownView, type LazyMarkdownViewProps, type MarkdownViewProps } from "./view"

type MarkdownSource = { text: string; document?: never } | { document: MarkdownDocument; text?: never }
export type MarkdownProps = Omit<MarkdownViewProps, "document"> & MarkdownSource
export type LazyMarkdownProps = Omit<LazyMarkdownViewProps, "document"> & MarkdownSource

/** Render text, or reuse a document the caller has already parsed. */
export function Markdown(props: MarkdownProps) {
  const [source, rest] = splitProps(props, ["text", "document"])
  const parsed = createMemo(() => source.document ?? parseMarkdown(source.text ?? ""))
  return <MarkdownView {...rest} document={parsed()} />
}

/** Render Markdown in a virtualized scroll viewport with selection across scrolled content. */
export function LazyMarkdown(props: LazyMarkdownProps) {
  const [source, rest] = splitProps(props, ["text", "document"])
  const parsed = createMemo(() => source.document ?? parseMarkdown(source.text ?? ""))
  return <LazyMarkdownView {...rest} document={parsed()} />
}
