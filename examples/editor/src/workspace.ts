import { createMemo, createSignal, untracked } from "@sunglint/ui"
import { isEdited, reduceDocument, serialize, type Document, type DocumentEvent } from "./document"
import { noHistory, noStatus, type Commit, type FileChange, type FileContent, type Repository } from "./repository"
import { changeTab, fileTab, noTabs, reduceTabs, type ChangeTab, type TabsEvent } from "./tabs"

/** What the list beside the content shows. */
export type View = "files" | "changes" | "history"

/** The two sides of a comparison. `reason` replaces them when one of them is not text. */
export type Comparison = { readonly before: string; readonly after: string } | { readonly reason: string }

export type Workspace = ReturnType<typeof createWorkspace>

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Keep the old value when nothing changed, so that lists and their selection stay as they are. */
function sameJson<T>(before: T, after: T): boolean {
  return before === after || JSON.stringify(before) === JSON.stringify(after)
}

/** Everything the window shows about one folder, and what the user can do with it. */
export function createWorkspace(repository: Repository) {
  const [view, setView] = createSignal<View>("files")
  const [files, setFiles] = createSignal<readonly string[]>([], { equals: sameJson })
  const [status, setStatus] = createSignal(noStatus, { equals: sameJson })
  const [history, setHistory] = createSignal(noHistory, { equals: sameJson })
  const [ready, setReady] = createSignal(false)
  const [problem, setProblem] = createSignal<string | undefined>()
  const [tabs, setTabs] = createSignal(noTabs)
  /** The file of every open file tab. */
  const [documents, setDocuments] = createSignal<ReadonlyMap<string, Document>>(new Map())
  /** Rises whenever a file on disk may differ from what was read before. */
  const [revision, setRevision] = createSignal(0)

  const active = createMemo(() => tabs().list.find(tab => tab.id === tabs().active))
  const edited = createMemo(() => [...documents()].filter(([, doc]) => isEdited(doc)).map(([name]) => name))

  function dispatch(name: string, event: DocumentEvent): void {
    const before = untracked(documents)
    const current = before.get(name)
    if (!current) return
    const next = reduceDocument(current, event)
    if (next !== current) setDocuments(new Map(before).set(name, next))
  }

  let writes = 0
  async function readFile(name: string): Promise<void> {
    const at = writes
    let content: FileContent | undefined
    try { content = await repository.read(name) } catch { content = undefined }
    // A save that happened meanwhile makes this older than what the document already knows.
    if (at !== writes) return readFile(name)
    dispatch(name, { type: "read", content })
  }

  /** The only way to change the tabs, so that a file is held exactly as long as its tab is open. */
  function show(event: TabsEvent): void {
    const next = reduceTabs(untracked(tabs), event)
    const before = untracked(documents)
    const paths = next.list.filter(tab => tab.kind === "file").map(tab => tab.path)
    if (paths.length !== before.size || paths.some(name => !before.has(name))) {
      setDocuments(new Map(paths.map(name => [name, before.get(name) ?? { phase: "loading" }])))
    }
    setTabs(next)
  }

  async function open(name: string): Promise<void> {
    const known = untracked(documents).has(name)
    show({ type: "open", tab: fileTab(name) })
    if (!known) await readFile(name)
  }

  /** Close a tab, unless that would lose an edit that the user has not agreed to drop. */
  function close(id: string, discard = false): boolean {
    const tab = untracked(tabs).list.find(item => item.id === id)
    if (tab?.kind === "file" && !discard && isEdited(untracked(documents).get(tab.path))) return false
    show({ type: "close", id })
    return true
  }

  function edit(name: string, text: string): void {
    dispatch(name, { type: "edited", text })
    show({ type: "keep", id: fileTab(name).id })
  }

  let latestRefresh = 0
  /** Read the folder again, because something else may have changed it. */
  async function refresh(): Promise<void> {
    const turn = ++latestRefresh
    try {
      const [nextFiles, nextStatus, nextHistory] = await Promise.all([repository.files(), repository.status(), repository.history()])
      if (turn !== latestRefresh) return
      setFiles(nextFiles)
      setStatus(nextStatus)
      setHistory(nextHistory)
      setRevision(value => value + 1)
      setReady(true)
      await Promise.all([...untracked(documents).keys()].map(readFile))
    } catch (error) {
      if (turn === latestRefresh) setProblem(message(error))
    }
  }

  // One write at a time: a second save compares the file with what the first one wrote.
  let writing: Promise<unknown> = Promise.resolve()
  function save(name: string): Promise<boolean> {
    const job = writing.then(async () => {
      const doc = untracked(documents).get(name)
      if (doc?.phase !== "open" || !isEdited(doc)) return true
      if (doc.conflict !== undefined) return false
      const text = serialize(doc)
      writes++
      if (await repository.write(name, text, doc.disk) === "changed") {
        await readFile(name)
        return false
      }
      writes++
      dispatch(name, { type: "written", disk: text })
      await refresh()
      return true
    }).catch((error: unknown) => {
      setProblem(message(error))
      return false
    })
    writing = job
    return job
  }

  async function compare(item: FileChange, before: string | undefined, after?: string): Promise<Comparison> {
    try {
      const [left, right] = await Promise.all([
        item.kind === "added" || before === undefined ? { text: "" } : repository.read(item.path, before),
        item.kind === "deleted" ? { text: "" } : repository.read(item.path, after),
      ])
      if ("reason" in left) return left
      if ("reason" in right) return right
      return { before: left.text, after: right.text }
    } catch (error) {
      return { reason: message(error) }
    }
  }

  return {
    name: repository.name, withoutHistory: repository.withoutHistory,
    view, setView, files, status, history, ready, revision, refresh,
    problem, dismissProblem: () => setProblem(undefined),
    documents, edited, edit, save,
    tabs, active, open, close,
    openChange: (change: FileChange, commit?: ChangeTab["commit"]) => show({ type: "open", tab: changeTab(change, commit) }),
    activate: (id: string) => show({ type: "activate", id }),
    format: (id: string, formatted: boolean) => show({ type: "format", id, formatted }),
    /** Settle a conflict. */
    settle: (name: string, choice: "keep" | "reload") => dispatch(name, { type: choice }),
    /** Save these files. Shows the first one that can't be saved. */
    async saveAll(names: readonly string[]): Promise<boolean> {
      for (const name of names) if (!await save(name)) { show({ type: "activate", id: fileTab(name).id }); return false }
      return true
    },
    changesIn: (item: Commit) => repository.changesIn(item),
    compare,
  }
}
