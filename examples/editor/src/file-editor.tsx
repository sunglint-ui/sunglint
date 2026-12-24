/** @jsxImportSource @sunglint/ui */
import { Col, Layers, Row, Show, Text, createEffect, createMemo, createScrollController, createSignal, type Child } from "@sunglint/ui"
import {
  Button, CodeEditor, Input, LazyMarkdownView, VerticalScrollbar, parseMarkdown, type CodeEditorHandle, type TextBoxHandle,
} from "@sunglint/components"
import type { OpenDocument } from "./document"
import { findMatches, maxMatches } from "./find"
import { Message } from "./parts"
import type { FileTab } from "./tabs"
import type { Workspace } from "./workspace"

function FindBar(props: { text: string; editor: CodeEditorHandle | undefined; request: number; onMatches: (matches: ReturnType<typeof findMatches>, active: number) => void; onClose: () => void }): Child {
  const [query, setQuery] = createSignal("")
  const [active, setActive] = createSignal(0)
  const matches = createMemo(() => findMatches(props.text, query()))
  const current = () => Math.min(active(), Math.max(0, matches().length - 1))
  let box: TextBoxHandle | undefined

  createEffect(() => props.onMatches(matches(), current()))
  createEffect(() => {
    if (props.request > 0) {
      box?.focus()
      box?.selectAll()
    }
  })

  function show(index: number): void {
    const found = matches()
    if (found.length === 0) return
    const next = (index + found.length) % found.length
    setActive(next)
    props.editor?.select(found[next].start, found[next].end)
  }

  function change(next: string): void {
    setQuery(next)
    show(0)
  }

  const count = () => {
    const total = matches().length
    if (!query()) return ""
    return total === 0 ? "No matches" : `${current() + 1} of ${total}${total === maxMatches ? "+" : ""}`
  }

  return (
    <Row class="h-11 shrink-0 items-center gap-2 px-3 bg-background/50">
      <Input
        size="sm" width={240} value={query()} onChange={change} placeholder="Find" ariaLabel="Find in file" autoFocus ref={next => { box = next }}
        onKeyDown={event => {
          if (event.key === "Enter") show(current() + (event.shiftKey ? -1 : 1))
          else if (event.key === "Escape") props.onClose()
          else return
          event.preventDefault()
          return true
        }}
      />
      <Text text={count()} width={84} class="text-xs text-muted-text" />
      <Button size="sm" variant="ghost" disabled={matches().length === 0} ariaLabel="Previous match" onPress={() => show(current() - 1)}>↑</Button>
      <Button size="sm" variant="ghost" disabled={matches().length === 0} ariaLabel="Next match" onPress={() => show(current() + 1)}>↓</Button>
      <Button size="sm" variant="ghost" ariaLabel="Close search" onPress={props.onClose}>Done</Button>
    </Row>
  )
}

function ConflictBar(props: { deleted: boolean; onSettle: (choice: "keep" | "reload") => void }): Child {
  return (
    <Row class="h-11 shrink-0 items-center gap-2 px-4 bg-warning/15">
      <Text
        grow={1} minWidth={0} maxLines={1} overflow="ellipsis" class="text-xs text-text"
        text={props.deleted ? "This file was deleted while you were editing it." : "This file changed on disk while you were editing it."}
      />
      <Button size="sm" variant="outline" onPress={() => props.onSettle("keep")}>Keep my version</Button>
      <Show when={!props.deleted}>
        <Button size="sm" variant="outline" onPress={() => props.onSettle("reload")}>Load the file</Button>
      </Show>
    </Row>
  )
}

function MarkdownPreview(props: { text: string }): Child {
  const controller = createScrollController()
  const document = createMemo(() => parseMarkdown(props.text))
  return (
    <Layers grow={1}>
      <Col sizing="matchParent">
        <LazyMarkdownView grow={1} document={document()} controller={controller} padding={32} gap={16} />
      </Col>
      <VerticalScrollbar controller={controller} />
    </Layers>
  )
}

export interface FileEditorProps {
  workspace: Workspace
  tab: FileTab
  /** Show the formatted Markdown instead of the source. */
  formatted: boolean
  /** The number of the latest request to search, or `undefined` while the search bar is closed. */
  finding: number | undefined
  onFindClose: () => void
}

export const isMarkdown = (path: string) => /\.(?:md|markdown)$/i.test(path)

function OpenFile(props: FileEditorProps): Child {
  const { workspace } = props
  const { path } = props.tab
  // The editor can outlive its document for a moment, while its tab closes.
  const document = createMemo<OpenDocument>(previous => {
    const current = workspace.documents().get(path)
    return current?.phase === "open" ? current : previous!
  })
  const [matches, setMatches] = createSignal<ReturnType<typeof findMatches>>([])
  const [active, setActive] = createSignal(0)
  const [editor, setEditor] = createSignal<CodeEditorHandle | undefined>()

  return (
    <Col grow={1} width="100%">
      <Show when={document().conflict !== undefined}>
        <ConflictBar deleted={document().conflict === null} onSettle={choice => workspace.settle(path, choice)} />
      </Show>
      <Show when={!props.formatted} fallback={<MarkdownPreview text={document().text} />}>
        <Show when={props.finding !== undefined}>
          <FindBar
            text={document().text} editor={editor()} request={props.finding ?? 0}
            onMatches={(found, index) => { setMatches(found); setActive(index) }}
            onClose={() => { setMatches([]); props.onFindClose(); editor()?.focus() }}
          />
        </Show>
        <CodeEditor
          ref={setEditor} grow={1} variant="flush" background="surface" ariaLabel={path} language={path.split(".").at(-1)} fontSize={13}
          wrap={isMarkdown(path)} value={document().text} onChange={text => workspace.edit(path, text)}
          highlights={matches()} activeHighlight={active()}
        />
      </Show>
    </Col>
  )
}

export function FileEditor(props: FileEditorProps): Child {
  const document = () => props.workspace.documents().get(props.tab.path)
  const reason = () => {
    const current = document()
    return current?.phase === "unreadable" ? current.reason : undefined
  }
  return (
    <Show when={document()?.phase === "open"} fallback={<Show when={reason()}>{text => <Message title={props.tab.path} detail={text()} />}</Show>}>
      <OpenFile {...props} />
    </Show>
  )
}
