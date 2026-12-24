/** @jsxImportSource @sunglint/ui */
import {
  Col, Layers, Row, Show, Text, createAnimatedValue, createEffect, createMemo, createSignal, onMount, untracked, useSafeArea,
  type Child, type NumberSource,
} from "@sunglint/ui"
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle, prefersReducedMotion, useReducedMotion } from "@sunglint/components"
import { Content, type ContentProps } from "./content"
import type { Repository } from "./repository"
import { SidebarEdge } from "./parts"
import { Sidebar } from "./sidebar"
import { EditorTheme } from "./theme"
import { createWorkspace, type View, type Workspace } from "./workspace"

/** What menus, shortcuts and the window call. */
export interface EditorController {
  /** Show a list, and with it the sidebar. */
  show(view: View): void
  toggleSidebar(): void
  save(): void
  find(): void
  /** Close the tab on screen. Returns false when there is none. */
  closeTab(): boolean
  /** Read the folder again. */
  refresh(): void
  /** Ask about edits that are not saved. Resolves to false when the user wants to stay. */
  leave(): Promise<boolean>
}

export interface EditorAppProps {
  repository: Repository
  /** A file to show at the start. Defaults to the README. */
  initialPath?: string
  onOpenFolder?: () => void
  onController?: (controller: EditorController) => void
}

interface Question {
  readonly names: readonly string[]
  readonly answer: (leave: boolean) => void
}

function SaveDialog(props: { workspace: Workspace; question: Question | undefined }): Child {
  // The text stays as it is while the dialog fades out.
  const names = createMemo<readonly string[]>(previous => props.question?.names ?? previous ?? [])
  const answer = (leave: boolean) => props.question?.answer(leave)
  return (
    <Dialog open={props.question !== undefined} onOpenChange={open => { if (!open) answer(false) }} alert size="sm">
      <DialogHeader>
        <DialogTitle>Save your changes?</DialogTitle>
        <DialogDescription>{names().length === 1 ? `${names()[0]} is not saved.` : `${names().length} files are not saved.`}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" onPress={() => answer(false)}>Cancel</Button>
        <Button variant="outline" onPress={() => answer(true)}>Discard</Button>
        <Button onPress={() => { void props.workspace.saveAll(names()).then(answer) }}>Save</Button>
      </DialogFooter>
    </Dialog>
  )
}

export function EditorApp(props: EditorAppProps): Child {
  const workspace = createWorkspace(props.repository)
  const [finding, setFinding] = createSignal<ContentProps["finding"]>()
  const [question, setQuestion] = createSignal<Question | undefined>()
  const [width, setWidth] = createSignal(280)
  const [sidebarOpen, setSidebarOpen] = createSignal(true)
  /** Stays true until a sidebar that closes is out of sight. It is only hidden then, and keeps its scroll position. */
  const [sidebarVisible, setSidebarVisible] = createSignal(true)
  const opened = createAnimatedValue(1)
  const reducedMotion = useReducedMotion()
  const safeArea = useSafeArea()
  const sidebarWidth = createMemo((): NumberSource => {
    const full = width()
    return { source: opened, map: part => Math.round(full * part) }
  })
  const leading = createMemo((): NumberSource => {
    const full = width(), buttons = safeArea().titleBar.left
    return { source: opened, map: part => Math.max(0, buttons - Math.round(full * part)) }
  })

  function openSidebar(open: boolean): void {
    if (open === sidebarOpen()) return
    setSidebarOpen(open)
    if (open) setSidebarVisible(true)
    void opened.animateTo(open ? 1 : 0, { durationMs: reducedMotion() || prefersReducedMotion() ? 0 : 200, easing: "ease-out" }).finished
      .then(result => { if (result === "finished") setSidebarVisible(open) })
  }

  /** Ask about files that are not saved. Resolves to false when the user wants to keep them open. */
  function mayDrop(names: readonly string[]): Promise<boolean> {
    question()?.answer(false)
    if (names.length === 0) return Promise.resolve(true)
    return new Promise(resolve => setQuestion({
      names,
      answer(leave) {
        setQuestion(undefined)
        resolve(leave)
      },
    }))
  }

  function closeTab(id: string): void {
    if (workspace.close(id)) return
    const tab = workspace.tabs().list.find(item => item.id === id)
    if (tab) void mayDrop([tab.path]).then(drop => { if (drop) workspace.close(id, true) })
  }

  const controller: EditorController = {
    show(view) {
      workspace.setView(view)
      openSidebar(true)
    },
    toggleSidebar: () => openSidebar(!sidebarOpen()),
    save() {
      const tab = workspace.active()
      if (tab?.kind === "file") void workspace.save(tab.path)
    },
    find() {
      const tab = workspace.active()
      if (tab?.kind !== "file") return
      workspace.format(tab.id, false)
      setFinding(before => ({ id: tab.id, request: (before?.request ?? 0) + 1 }))
    },
    closeTab() {
      const { active } = workspace.tabs()
      if (active !== undefined) closeTab(active)
      return active !== undefined
    },
    refresh: () => { void workspace.refresh() },
    leave: () => mayDrop(workspace.edited()),
  }

  onMount(() => {
    props.onController?.(controller)
    void workspace.refresh()
  })

  // Another refresh can overtake the first one, so this waits for the files and not for a certain call.
  createEffect(() => {
    if (!workspace.ready()) return
    untracked(() => {
      const files = workspace.files()
      const first = props.initialPath ?? files.find(path => /^readme\.md$/i.test(path)) ?? files[0]
      if (first !== undefined && workspace.tabs().list.length === 0) void workspace.open(first)
    })
  })

  const content = () => (
    <Layers width="100%" height="100%">
      <Row sizing="matchParent" class="items-stretch">
        <Row width={sidebarWidth()} height="100%" shrink={0} clip visibility={sidebarVisible() ? "visible" : "hidden"}>
          <Sidebar workspace={workspace} width={width()} onOpenFolder={props.onOpenFolder} />
        </Row>
        <Show when={sidebarOpen()}>
          <SidebarEdge value={width()} onChange={setWidth} min={210} max={560} ariaLabel="Width of the sidebar" />
        </Show>
        <Content
          workspace={workspace} sidebarOpen={sidebarOpen()} onToggleSidebar={controller.toggleSidebar} leading={leading()}
          finding={finding()} onFindClose={() => setFinding(undefined)} onClose={closeTab}
        />
      </Row>
      <Show when={workspace.problem()}>
        {problem => (
          <Col sizing="matchParent" pointerEvents="box-none" class="items-center justify-end p-6">
            <Row maxWidth={560} class="items-center gap-3 pl-4 pr-2 py-2 rounded-lg surface-floating border border-danger">
              <Text text={problem()} minWidth={0} class="text-xs text-text" />
              <Button size="sm" variant="ghost" onPress={workspace.dismissProblem}>Dismiss</Button>
            </Row>
          </Col>
        )}
      </Show>
      <SaveDialog workspace={workspace} question={question()} />
    </Layers>
  )
  return <EditorTheme>{content()}</EditorTheme>
}
