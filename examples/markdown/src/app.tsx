/** @jsxImportSource @sunglint/ui */
import {
  Col, Layers, LazyList, Rect, Resizer, Row, Show, Spacer, Text, ThemeContext,
  WindowControlsSpace, WindowDragRegion,
  batch, createAnimatedValue, createEffect, createMemo, createScrollController, createSignal,
  onCleanup, rawColor, spring, useContext, useSafeArea, useStore,
  type Child, type DragOverEvent, type DropEvent, type DroppedFile, type KeyInputEvent,
  type NumberSource, type PaintColor, type ResizerState,
} from "@sunglint/ui"
import { StorageContext, type StateStorage } from "@sunglint/ui/host"
import {
  Button, CodeEditor, Input, LazyMarkdownView, Tabs, TabsList, TabsTrigger, VerticalScrollbar,
  extractMarkdownBlockAnchors, findBlockAnchorForLine, mathPlugin, mermaidPlugin,
  type CodeCursorPosition, type CodeEditorHandle, type CodeRange,
  type MarkdownDocument, type MarkdownHeading,
} from "@sunglint/components"
import {
  createScrollSyncGuard, findDocumentMatches, lineForPreviewScrollRatio,
} from "./document-sync"
import {
  createMarkdownParserClient, isMarkdownFile, parseMarkdownSync,
  type MarkdownParserClient, type ParsedPayload,
} from "./parser-client"
import {
  createMarkdownDocumentStore, normalizeMarkdownFilename,
  type MarkdownDocumentStore, type MarkdownFileRecord, type MarkdownViewMode, type SidebarTab,
} from "./store"

const plugins = [mathPlugin, mermaidPlugin]

export type { MarkdownViewMode, SidebarTab, MarkdownFileRecord, MarkdownDocumentStore }

export interface MarkdownAppNotification {
  readonly title: string
  readonly body: string
  readonly subtitle?: string
}

export interface MarkdownSaveRequest {
  readonly id: string
  readonly filename: string
  readonly source: string
  readonly path?: string
  readonly saveAs?: boolean
}

export interface MarkdownSaveResult {
  readonly filename?: string
  readonly path?: string
}

export interface MarkdownRenameRequest {
  readonly id: string
  readonly oldPath: string
  readonly nextFilename: string
}

export interface MarkdownRenameResult {
  readonly filename: string
  readonly path: string
}

export interface MarkdownAppController {
  openFile(): void
  newDocument(): void
  saveDocument(saveAs?: boolean): void
  startRename(): void
  openFind(): void
  setMode(mode: MarkdownViewMode): void
  toggleSidebar(): void
}

export interface MarkdownAppProps {
  /** Parser client (defaults to an inline fallback; pass `createWebMarkdownParserClient()` for Web Worker parsing). */
  readonly parser?: MarkdownParserClient
  /** Optional custom document store (defaults to an internal `createMarkdownDocumentStore` wired to `StorageContext`). */
  readonly documentStore?: MarkdownDocumentStore
  /** Optional explicit persistence backend (overrides `StorageContext` when testing persistence). */
  readonly storage?: StateStorage
  /** Enable frosted translucent titlebar and sidebar materials (for desktop vibrancy hosts). */
  readonly translucent?: boolean
  /** Optional extra trailing title-bar slot. */
  readonly titleBarExtra?: Child
  readonly onPickFile?: () => Promise<DroppedFile | null>
  /** Persist the active Markdown file to disk or download/File System Access handle. Return `null` when user cancels. */
  readonly onSaveFile?: (request: MarkdownSaveRequest) => Promise<MarkdownSaveResult | null>
  /** Rename a disk-backed file when the user renames it in the app. */
  readonly onRenameFile?: (request: MarkdownRenameRequest) => Promise<MarkdownRenameResult | null>
  readonly onOpenLink?: (href: string) => void
  /** Called when the app wants to dispatch an OS-level notification. */
  readonly onNotify?: (notification: MarkdownAppNotification) => void
  /** Called when the active document changes (name, dirty state, or selection). */
  readonly onActiveDocumentChange?: (record: MarkdownFileRecord | undefined) => void
  /** Receives imperative commands so host menu bars and system trays can drive the app. */
  readonly onController?: (controller: MarkdownAppController) => void
}

function SidebarIcon(props: { active?: boolean }): Child {
  return (
    <Rect
      width={15}
      height={15}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        const color = props.active ? "text" : "mutedText"
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.roundedRect(1.5, 2.25, 12, 10.5, 2)
          v.moveTo(5.25, 2.25)
          v.lineTo(5.25, 12.75)
          v.stroke(color, { width: 1.25, cap: "round", join: "round" })
        })
      }}
    />
  )
}

function ReaderIcon(props: { active?: boolean }): Child {
  return (
    <Rect
      width={14}
      height={14}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        const color = props.active ? "accent" : "mutedText"
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.roundedRect(2, 1.8, 10, 10.4, 1.8)
          v.moveTo(4.4, 4.8)
          v.lineTo(9.6, 4.8)
          v.moveTo(4.4, 7.2)
          v.lineTo(9.6, 7.2)
          v.moveTo(4.4, 9.6)
          v.lineTo(7.6, 9.6)
          v.stroke(color, { width: 1.2, cap: "round", join: "round" })
        })
      }}
    />
  )
}

function CodeIcon(props: { active?: boolean }): Child {
  return (
    <Rect
      width={14}
      height={14}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        const color = props.active ? "accent" : "mutedText"
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.moveTo(4.9, 4.2)
          v.lineTo(2.1, 7)
          v.lineTo(4.9, 9.8)
          v.moveTo(9.1, 4.2)
          v.lineTo(11.9, 7)
          v.lineTo(9.1, 9.8)
          v.moveTo(7.8, 3.4)
          v.lineTo(6.2, 10.6)
          v.stroke(color, { width: 1.2, cap: "round", join: "round" })
        })
      }}
    />
  )
}

function SplitIcon(props: { active?: boolean }): Child {
  return (
    <Rect
      width={14}
      height={14}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        const color = props.active ? "accent" : "mutedText"
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.roundedRect(1.5, 2.2, 11, 9.6, 1.8)
          v.moveTo(7, 2.2)
          v.lineTo(7, 11.8)
          v.stroke(color, { width: 1.2, cap: "round", join: "round" })
        })
      }}
    />
  )
}

function OpenFileIcon(): Child {
  return (
    <Rect
      width={14}
      height={14}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          // Document outline with folded corner
          v.moveTo(2.5, 1.6)
          v.lineTo(8.3, 1.6)
          v.lineTo(11.5, 4.8)
          v.lineTo(11.5, 12.4)
          v.lineTo(2.5, 12.4)
          v.closePath()
          v.moveTo(8.3, 1.6)
          v.lineTo(8.3, 4.8)
          v.lineTo(11.5, 4.8)
          // Upward open/import arrow inside page
          v.moveTo(7, 10.2)
          v.lineTo(7, 6.4)
          v.moveTo(5.2, 8.1)
          v.lineTo(7, 6.2)
          v.lineTo(8.8, 8.1)
          v.stroke("mutedText", { width: 1.15, cap: "round", join: "round" })
        })
      }}
    />
  )
}

function PlusIcon(): Child {
  return (
    <Rect
      width={14}
      height={14}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.moveTo(7, 2.8)
          v.lineTo(7, 11.2)
          v.moveTo(2.8, 7)
          v.lineTo(11.2, 7)
          v.stroke("mutedText", { width: 1.35, cap: "round" })
        })
      }}
    />
  )
}

function FileGlyph(props: { active?: boolean }): Child {
  return (
    <Rect
      width={13}
      height={13}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        const color = props.active ? "accent" : "mutedText"
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.moveTo(2.6, 1.4)
          v.lineTo(7.8, 1.4)
          v.lineTo(10.5, 4.1)
          v.lineTo(10.5, 11.6)
          v.lineTo(2.6, 11.6)
          v.closePath()
          v.moveTo(7.8, 1.4)
          v.lineTo(7.8, 4.1)
          v.lineTo(10.5, 4.1)
          v.stroke(color, { width: 1.15, cap: "round", join: "round" })
        })
      }}
    />
  )
}

function TrashIcon(): Child {
  return (
    <Rect
      width={12}
      height={12}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.moveTo(3, 3)
          v.lineTo(9, 9)
          v.moveTo(9, 3)
          v.lineTo(3, 9)
          v.stroke("mutedText", { width: 1.25, cap: "round" })
        })
      }}
    />
  )
}

function EditPencilIcon(props: { size?: number; active?: boolean } = {}): Child {
  const s = props.size ?? 12
  return (
    <Rect
      width={s}
      height={s}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        const color = props.active ? "accent" : "mutedText"
        canvas.drawVector(0, 0, width, height, v => {
          const scale = width / 12
          v.beginPath()
          v.moveTo(8.3 * scale, 1.9 * scale)
          v.lineTo(10.1 * scale, 3.7 * scale)
          v.lineTo(4.2 * scale, 9.6 * scale)
          v.lineTo(2.0 * scale, 10.0 * scale)
          v.lineTo(2.4 * scale, 7.8 * scale)
          v.closePath()
          v.moveTo(7.1 * scale, 3.1 * scale)
          v.lineTo(8.9 * scale, 4.9 * scale)
          v.stroke(color, { width: 1.1, cap: "round", join: "round" })
        })
      }}
    />
  )
}

function UploadIcon(): Child {
  return (
    <Rect
      width={22}
      height={22}
      accessibility={false}
      draw={(canvas, { width, height }) => {
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.moveTo(11, 14.8)
          v.lineTo(11, 5.2)
          v.moveTo(7.2, 8.8)
          v.lineTo(11, 5)
          v.lineTo(14.8, 8.8)
          v.moveTo(4, 15.4)
          v.lineTo(4, 17.6)
          v.lineTo(18, 17.6)
          v.lineTo(18, 15.4)
          v.stroke("accent", { width: 1.6, cap: "round", join: "round" })
        })
      }}
    />
  )
}

const STREAM_AUTO_THRESHOLD_CHARS = 28_000
const EMPTY_DOCUMENT: MarkdownDocument = { type: "root", children: [] }

export function MarkdownApp(props: MarkdownAppProps): Child {
  const ownsParser = !props.parser
  const parser = props.parser ?? createMarkdownParserClient()
  const storageCtx = useContext(StorageContext)
  const ownsStore = !props.documentStore
  const docStore = props.documentStore ?? createMarkdownDocumentStore({
    storage: props.storage ?? storageCtx?.storage,
  })
  const themeSignal = useContext(ThemeContext)
  const safeArea = useSafeArea()
  const isDark = () => themeSignal.get().mode !== "light"

  // Reactive slices subscribed cleanly from createStore via useStore
  const records = useStore(docStore.store, "records")
  const activeId = useStore(docStore.store, "activeId")
  const searchQuery = useStore(docStore.store, "searchQuery")
  const sidebarOpen = useStore(docStore.store, "sidebarOpen")
  const sidebarWidth = useStore(docStore.store, "sidebarWidth")
  const sidebarTab = useStore(docStore.store, "sidebarTab")
  const mode = useStore(docStore.store, "mode")
  const splitWidth = useStore(docStore.store, "splitWidth")
  const wrapCode = useStore(docStore.store, "wrapCode")
  const lastSavedAt = useStore(docStore.store, "lastSavedAt")

  const recordById = createMemo(() => {
    const map = new Map<string, MarkdownFileRecord>()
    const list = records()
    for (let i = 0; i < list.length; i++) map.set(list[i].id, list[i])
    return map
  })

  const activeRecord = createMemo<MarkdownFileRecord | undefined>(() => {
    const id = activeId()
    return (id ? recordById().get(id) : undefined) ?? records()[0]
  })

  if (props.onActiveDocumentChange) {
    createEffect(() => {
      props.onActiveDocumentChange?.(activeRecord())
    })
  }

  const filteredRecordIds = createMemo<readonly string[]>(() => {
    const query = searchQuery().trim().toLowerCase()
    const list = records()
    if (!query) return list.map(r => r.id)
    const out: string[] = []
    for (let i = 0; i < list.length; i++) {
      const r = list[i]
      if (r.filename.toLowerCase().includes(query) || r.title.toLowerCase().includes(query)) {
        out.push(r.id)
      }
    }
    return out
  })

  // Material palette (vibrancy-aware translucent surfaces for macOS/desktop simulator)
  const titleBarFill = (): PaintColor =>
    props.translucent ? (isDark() ? rawColor("#13151cba") : rawColor("#ffffffc4")) : "surface"
  const sidebarFill = (): PaintColor =>
    props.translucent ? (isDark() ? rawColor("#0d1017a6") : rawColor("#f2f4f8b4")) : "panel"
  const paperFill = (): PaintColor =>
    props.translucent ? (isDark() ? rawColor("#111217ea") : rawColor("#fffffff4")) : "surface"
  const sourceFill = (): PaintColor =>
    props.translucent ? (isDark() ? rawColor("#0c0e13e2") : rawColor("#f9fafbec")) : "background"
  const gutterFill = (): PaintColor =>
    props.translucent ? (isDark() ? rawColor("#0f1117ec") : rawColor("#f2f4f8f2")) : "panel"
  const statusBarFill = (): PaintColor =>
    props.translucent ? (isDark() ? rawColor("#101218d6") : rawColor("#fbfbfde4")) : "surface"
  const navActiveFill = (): PaintColor =>
    isDark() ? rawColor("#3b82f62b") : rawColor("#2563eb1c")
  const subtleHoverFill = (): PaintColor =>
    isDark() ? rawColor("#ffffff11") : rawColor("#0000000b")
  const subtleActiveFill = (): PaintColor =>
    isDark() ? rawColor("#ffffff1a") : rawColor("#00000012")
  const hairlineColor = (): PaintColor =>
    isDark() ? rawColor("#ffffff16") : rawColor("#00000014")

  // Animated macOS NavigationSplitView sidebar state
  const initialOpen = sidebarOpen()
  const sidebarProgress = createAnimatedValue(initialOpen ? 1 : 0)
  const [sidebarMounted, setSidebarMounted] = createSignal(initialOpen)

  const animatedSidebarWidth: NumberSource = {
    source: sidebarProgress,
    map: p => Math.max(0, Math.round(sidebarWidth() * p)),
  }
  const sidebarSlideX: NumberSource = {
    source: sidebarProgress,
    map: p => (p - 1) * 24,
  }
  const sidebarOpacity: NumberSource = {
    source: sidebarProgress,
    map: p => Math.max(0, Math.min(1, p * 1.25 - 0.25)),
  }
  const detailLeftSafeWidth: NumberSource = {
    source: sidebarProgress,
    map: p => {
      const leftInset = safeArea().titleBar.left
      const currentSidebar = Math.max(0, Math.round(sidebarWidth() * p))
      const remainingControls = Math.max(0, leftInset - currentSidebar)
      return remainingControls + 10
    },
  }

  function setSidebarAnimated(next: boolean): void {
    const current = sidebarOpen()
    if (current === next && sidebarMounted() === next) return
    docStore.setSidebarOpen(next)
    if (next) {
      setSidebarMounted(true)
      sidebarProgress.animateTo(1, spring({ responseMs: 280, dampingRatio: 0.94 }))
    } else {
      const playback = sidebarProgress.animateTo(0, spring({ responseMs: 230, dampingRatio: 0.96 }))
      void playback.finished.then(result => {
        if (result === "finished" && !sidebarOpen()) {
          setSidebarMounted(false)
        }
      })
    }
  }

  // Initial synchronous parse of the active record so first paint is instant
  const initialRecord = docStore.getActiveRecord()
  const initialParsed = initialRecord ? parseMarkdownSync(initialRecord.source) : null
  if (initialParsed) {
    docStore.syncActiveParsedStats({
      wordCount: initialParsed.wordCount,
      lineCount: initialParsed.lineCount,
      blockCount: initialParsed.document.children.length,
    })
  }

  const [parsedDoc, setParsedDoc] = createSignal<MarkdownDocument>(initialParsed?.document ?? EMPTY_DOCUMENT)
  const [headings, setHeadings] = createSignal<readonly MarkdownHeading[]>(initialParsed?.headings ?? [])
  const [parseMs, setParseMs] = createSignal<number>(initialParsed?.parseMs ?? 0)
  const [streamChunks, setStreamChunks] = createSignal<number>(0)
  const [liveWordCount, setLiveWordCount] = createSignal<number | null>(null)
  const [liveLineCount, setLiveLineCount] = createSignal<number | null>(null)
  const [docRevision, setDocRevision] = createSignal(0)
  const [workerState, setWorkerState] = createSignal<"idle" | "preview" | "streaming" | "parsing">("idle")
  const [loadProgress, setLoadProgress] = createSignal<{ bytesRead: number; totalBytes: number } | null>(null)
  const [cursor, setCursor] = createSignal<CodeCursorPosition>({ line: 1, column: 1, offset: 0, selectionLength: 0 })
  const [draggingOver, setDraggingOver] = createSignal(false)
  const [notice, setNotice] = createSignal<string | null>(null)
  const [activeHeadingKey, setActiveHeadingKey] = createSignal<string | null>(null)
  const [savedToast, setSavedToast] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [renamingId, setRenamingId] = createSignal<string | null>(null)
  const [renameDraft, setRenameDraft] = createSignal("")
  let renameInputFocused = false

  // Phase 4: In-document search (`Cmd/Ctrl + F`) & split-pane bidirectional scroll sync
  const [findOpen, setFindOpen] = createSignal(false)
  const [findQuery, setFindQuery] = createSignal("")
  const [findIndex, setFindIndex] = createSignal(0)
  const [syncScrollEnabled, setSyncScrollEnabled] = createSignal(true)
  let editorHandle: CodeEditorHandle | undefined
  const scrollSyncGuard = createScrollSyncGuard(160)
  let lastSyncedPreviewOffset = -1

  const blockAnchors = createMemo(() => extractMarkdownBlockAnchors(parsedDoc()))
  const findResult = createMemo(() => {
    if (!findOpen()) return { matches: [], truncated: false }
    return findDocumentMatches(activeRecord()?.source ?? "", findQuery())
  })
  const findHighlightRanges = createMemo<readonly CodeRange[]>(() => findResult().matches)
  const clampedFindIndex = createMemo(() => {
    const count = findResult().matches.length
    if (count === 0) return -1
    const idx = findIndex()
    return ((idx % count) + count) % count
  })

  const scrollController = createScrollController()
  const filesScrollController = createScrollController()
  const outlineScrollController = createScrollController()

  function jumpToSearchMatch(targetIdx: number): void {
    const matches = findResult().matches
    if (matches.length === 0) return
    const nextIdx = ((targetIdx % matches.length) + matches.length) % matches.length
    setFindIndex(nextIdx)
    const match = matches[nextIdx]
    const currentMode = mode()
    if (currentMode === "split" || currentMode === "source") {
      editorHandle?.select(match.start, match.end)
    }
    if (currentMode === "reader" || currentMode === "split") {
      const anchor = findBlockAnchorForLine(blockAnchors(), match.line)
      if (anchor) {
        scrollSyncGuard.tryAcquire("editor")
        scrollController.scrollTo(anchor.key, { align: "center" })
      }
    }
  }

  function openFindBar(): void {
    setFindOpen(true)
    if (findQuery().trim().length > 0 && findResult().matches.length > 0) {
      jumpToSearchMatch(Math.max(0, clampedFindIndex()))
    }
  }

  function closeFindBar(): void {
    setFindOpen(false)
    if (mode() !== "reader") editorHandle?.focus()
  }

  function handleFindQueryChange(next: string): void {
    setFindQuery(next)
    setFindIndex(0)
    const result = findDocumentMatches(activeRecord()?.source ?? "", next)
    if (result.matches.length > 0) {
      const match = result.matches[0]
      if (mode() === "split" || mode() === "source") {
        editorHandle?.select(match.start, match.end)
      }
      if (mode() === "reader" || mode() === "split") {
        const anchor = findBlockAnchorForLine(blockAnchors(), match.line)
        if (anchor) {
          scrollSyncGuard.tryAcquire("editor")
          scrollController.scrollTo(anchor.key, { align: "center" })
        }
      }
    }
  }

  function handleFindKeyDown(event: KeyInputEvent): boolean | void {
    if (event.key === "Escape") {
      event.preventDefault()
      closeFindBar()
      return true
    }
    if (event.key === "Enter") {
      event.preventDefault()
      const delta = event.shiftKey ? -1 : 1
      jumpToSearchMatch(clampedFindIndex() + delta)
      return true
    }
  }

  function syncPreviewToSourceLine(line: number): void {
    if (mode() !== "split" || !syncScrollEnabled()) return
    const anchor = findBlockAnchorForLine(blockAnchors(), line)
    if (!anchor) return
    if (!scrollSyncGuard.tryAcquire("editor")) return
    scrollController.scrollTo(anchor.key, { align: "start" })
  }

  function handleEditorCursorChange(next: CodeCursorPosition): void {
    setCursor(next)
    syncPreviewToSourceLine(next.line)
  }

  function handleEditorScroll(topLine: number): void {
    syncPreviewToSourceLine(topLine)
  }

  // Preview -> Editor reverse scroll sync in Split mode (guarded against feedback ping-pong).
  createEffect(() => {
    const m = scrollController.metrics.get()
    if (mode() !== "split" || !syncScrollEnabled()) {
      lastSyncedPreviewOffset = m.offset
      return
    }
    if (m.maxOffset <= 0 || Math.abs(m.offset - lastSyncedPreviewOffset) < 4) return
    lastSyncedPreviewOffset = m.offset
    if (!scrollSyncGuard.tryAcquire("preview")) return
    const targetLine = lineForPreviewScrollRatio(blockAnchors(), m.offset / m.maxOffset)
    editorHandle?.scrollToLine(targetLine)
  })
  let cancelActiveStream: (() => void) | undefined
  let parseSeq = 0
  let editTimer: ReturnType<typeof setTimeout> | undefined
  let savedToastTimer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    cancelActiveStream?.()
    if (editTimer !== undefined) clearTimeout(editTimer)
    if (savedToastTimer !== undefined) clearTimeout(savedToastTimer)
    if (ownsParser) parser.dispose()
    if (ownsStore) docStore.dispose()
  })

  function cancelPendingWork(): void {
    cancelActiveStream?.()
    cancelActiveStream = undefined
    if (editTimer !== undefined) {
      clearTimeout(editTimer)
      editTimer = undefined
    }
    parseSeq++
  }

  function clearParsedView(): void {
    cancelPendingWork()
    batch(() => {
      setParsedDoc(EMPTY_DOCUMENT)
      setHeadings([])
      setParseMs(0)
      setStreamChunks(0)
      setLiveWordCount(null)
      setLiveLineCount(null)
      setLoadProgress(null)
      setWorkerState("idle")
      setActiveHeadingKey(null)
      setDocRevision(r => r + 1)
    })
  }

  function applyParsedResult(parsed: ParsedPayload, bumpRevision: boolean, chunks = 0): void {
    batch(() => {
      setParsedDoc(parsed.document)
      setHeadings(parsed.headings)
      setParseMs(parsed.parseMs)
      if (chunks > 0) setStreamChunks(chunks)
      if (bumpRevision) setDocRevision(r => r + 1)
    })
  }

  function parseRecordOffThread(record: MarkdownFileRecord): void {
    cancelPendingWork()
    const seq = ++parseSeq
    const text = record.source
    scrollController.scrollToStart()

    // Small documents parse in < 0.5 ms synchronously — avoid worker roundtrip flicker and stale previews.
    if (text.length < STREAM_AUTO_THRESHOLD_CHARS) {
      const parsed = parseMarkdownSync(text)
      batch(() => {
        setNotice(null)
        setActiveHeadingKey(null)
        setLoadProgress(null)
        setStreamChunks(1)
        setLiveWordCount(null)
        setLiveLineCount(null)
        setWorkerState("idle")
        setCursor({ line: 1, column: 1, offset: 0, selectionLength: 0 })
        applyParsedResult(parsed, true, 1)
        docStore.syncActiveParsedStats({
          wordCount: parsed.wordCount,
          lineCount: parsed.lineCount,
          blockCount: parsed.document.children.length,
        })
      })
      return
    }

    batch(() => {
      setNotice(null)
      setActiveHeadingKey(null)
      setLoadProgress(null)
      setStreamChunks(0)
      setLiveWordCount(null)
      setLiveLineCount(null)
      setCursor({ line: 1, column: 1, offset: 0, selectionLength: 0 })
      setWorkerState("streaming")
    })

    if (parser.streamSource) {
      let firstChunk = true
      cancelActiveStream = parser.streamSource(
        text,
        {
          onChunk(chunk) {
            if (seq !== parseSeq) return
            const bump = firstChunk
            firstChunk = false
            batch(() => {
              applyParsedResult(chunk, bump, chunk.chunkCount)
              setLiveWordCount(chunk.wordCount)
              setLiveLineCount(chunk.lineCount)
              setWorkerState("streaming")
              setLoadProgress({ bytesRead: chunk.bytesRead, totalBytes: chunk.totalBytes })
            })
          },
          onProgress(progress) {
            if (seq !== parseSeq) return
            setLoadProgress(progress)
          },
          onComplete(result) {
            if (seq !== parseSeq) return
            cancelActiveStream = undefined
            batch(() => {
              applyParsedResult(result, firstChunk, result.chunkCount ?? streamChunks())
              setLiveWordCount(null)
              setLiveLineCount(null)
              setWorkerState("idle")
              setLoadProgress(null)
              docStore.syncActiveParsedStats({
                wordCount: result.wordCount,
                lineCount: result.lineCount,
                blockCount: result.document.children.length,
              })
            })
          },
          onError(message) {
            if (seq !== parseSeq) return
            cancelActiveStream = undefined
            batch(() => {
              setLiveWordCount(null)
              setLiveLineCount(null)
              setWorkerState("idle")
              setLoadProgress(null)
              setNotice(message)
            })
          },
        },
        { chunkSize: 192 * 1024, intervalMs: 0 },
      )
      return
    }

    void parser.parse(text).then(result => {
      if (seq !== parseSeq) return
      batch(() => {
        applyParsedResult(result, true, 1)
        setWorkerState("idle")
        docStore.syncActiveParsedStats({
          wordCount: result.wordCount,
          lineCount: result.lineCount,
          blockCount: result.document.children.length,
        })
      })
    }, error => {
      if (seq !== parseSeq) return
      batch(() => {
        setWorkerState("idle")
        setNotice(error instanceof Error ? error.message : "Could not parse Markdown.")
      })
    })
  }

  function selectRecordById(id: string): void {
    cancelRename()
    scrollSyncGuard.reset()
    lastSyncedPreviewOffset = -1
    const record = docStore.selectRecord(id)
    if (!record) return
    parseRecordOffThread(record)
  }

  function handleNewDocument(): void {
    cancelRename()
    const created = docStore.createDocument()
    parseRecordOffThread(created)
  }

  function startRename(id?: string): void {
    const rec = id ? recordById().get(id) : activeRecord()
    if (!rec) return
    if (!sidebarOpen()) setSidebarAnimated(true)
    if (sidebarTab() !== "files") docStore.setSidebarTab("files")
    renameInputFocused = false
    setRenameDraft(rec.filename)
    setRenamingId(rec.id)
  }

  function cancelRename(): void {
    renameInputFocused = false
    setRenamingId(null)
  }

  async function commitRename(): Promise<void> {
    const targetId = renamingId()
    if (!targetId) return
    const rec = recordById().get(targetId)
    const normalized = normalizeMarkdownFilename(renameDraft())
    renameInputFocused = false
    setRenamingId(null)
    if (!rec || !normalized || normalized === rec.filename) return

    if (docStore.hasFilenameCollision(rec.id, normalized)) {
      setNotice(`A document named "${normalized}" already exists.`)
      return
    }

    let nextPath = rec.path
    let nextFilename = normalized
    if (rec.path && props.onRenameFile) {
      try {
        const moved = await props.onRenameFile({
          id: rec.id,
          oldPath: rec.path,
          nextFilename: normalized,
        })
        if (!moved) return
        nextFilename = moved.filename
        nextPath = moved.path
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : `Could not rename "${rec.filename}".`)
        return
      }
    }
    docStore.renameDocument(rec.id, nextFilename, nextPath)
  }

  function handleRenameKeyDown(event: KeyInputEvent): boolean | void {
    if (event.key === "Escape") {
      event.preventDefault()
      cancelRename()
      return true
    }
  }

  function handleRenameFocusChange(focused: boolean): void {
    if (focused) {
      renameInputFocused = true
    } else if (renameInputFocused && renamingId() !== null) {
      void commitRename()
    }
  }

  function handleDeleteRecord(id: string): void {
    if (renamingId() === id) cancelRename()
    const wasActive = activeId() === id
    const fallback = docStore.deleteRecord(id)
    if (!wasActive) return
    if (fallback) {
      parseRecordOffThread(fallback)
    } else {
      clearParsedView()
    }
  }

  async function handleSaveDocument(saveAs = false): Promise<void> {
    const rec = activeRecord()
    if (!rec || saving()) return
    setSaving(true)
    setNotice(null)
    try {
      let savedMeta: MarkdownSaveResult | undefined
      if (props.onSaveFile) {
        const res = await props.onSaveFile({
          id: rec.id,
          filename: rec.filename,
          source: rec.source,
          path: rec.path,
          saveAs,
        })
        if (res === null) return
        savedMeta = res
      }
      const saved = docStore.saveActiveDocument(savedMeta)
      if (!saved) return
      if (!savedMeta?.path && !saveAs) {
        const flush = docStore.flushPersistence()
        if (!flush.activePersisted && (flush.reason === "too-large" || flush.reason === "quota")) {
          setNotice("Document exceeds browser storage limit — use File → Save As… to save a copy to disk.")
          return
        }
      }
      setSavedToast(true)
      if (savedToastTimer !== undefined) clearTimeout(savedToastTimer)
      savedToastTimer = setTimeout(() => {
        savedToastTimer = undefined
        setSavedToast(false)
      }, 1800)
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : `Could not save "${rec.filename}".`)
    } finally {
      setSaving(false)
    }
  }

  function handleRevertDocument(): void {
    const reverted = docStore.revertActiveDocument()
    if (!reverted) return
    parseRecordOffThread(reverted)
  }

  function handleEditSource(next: string): void {
    cancelActiveStream?.()
    cancelActiveStream = undefined
    if (editTimer !== undefined) clearTimeout(editTimer)
    const seq = ++parseSeq

    batch(() => {
      docStore.updateActiveSource(next)
      setLoadProgress(null)
      setWorkerState("parsing")
    })

    const delay = next.length > 256_000 ? 180 : next.length > 24_000 ? 75 : 16
    editTimer = setTimeout(() => {
      editTimer = undefined
      void parser.parse(next).then(result => {
        if (seq !== parseSeq) return
        batch(() => {
          applyParsedResult(result, false)
          setWorkerState("idle")
          docStore.syncActiveParsedStats({
            wordCount: result.wordCount,
            lineCount: result.lineCount,
            blockCount: result.document.children.length,
          })
        })
      }, error => {
        if (seq !== parseSeq) return
        batch(() => {
          setWorkerState("idle")
          setNotice(error instanceof Error ? error.message : "Could not parse Markdown.")
        })
      })
    }, delay)
  }

  function appendMarkdownSnippet(snippet: string): void {
    const current = activeRecord()?.source ?? ""
    const sep = current.length === 0 || current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n"
    handleEditSource(current + sep + snippet)
  }

  function loadFile(file: DroppedFile, nextOrigin: "dropped" | "local"): void {
    if (!isMarkdownFile(file)) {
      setNotice(`Unsupported file "${file.name}". Drop a .md, .markdown, or .txt file.`)
      return
    }
    cancelPendingWork()
    const seq = ++parseSeq

    docStore.upsertFileRecord({
      filename: file.name,
      source: "",
      origin: nextOrigin,
      path: file.path,
      wordCount: 0,
      lineCount: 0,
      blockCount: 0,
    })

    batch(() => {
      setNotice(null)
      setActiveHeadingKey(null)
      setStreamChunks(0)
      setLiveWordCount(null)
      setLiveLineCount(null)
      setWorkerState("parsing")
      setLoadProgress(file.size > 0 ? { bytesRead: 0, totalBytes: file.size } : null)
    })
    scrollController.scrollToStart()

    let receivedPreviewOrChunk = false
    cancelActiveStream = parser.openFile(file, {
      onPreview(result) {
        if (seq !== parseSeq) return
        receivedPreviewOrChunk = true
        batch(() => {
          applyParsedResult(result, true, 1)
          setLiveWordCount(result.wordCount)
          setLiveLineCount(result.lineCount)
          setWorkerState("preview")
          setLoadProgress({ bytesRead: result.bytesRead, totalBytes: result.totalBytes })
        })
      },
      onChunk(chunk) {
        if (seq !== parseSeq) return
        const bump = !receivedPreviewOrChunk
        receivedPreviewOrChunk = true
        batch(() => {
          applyParsedResult(chunk, bump, chunk.chunkCount)
          setLiveWordCount(chunk.wordCount)
          setLiveLineCount(chunk.lineCount)
          setWorkerState("streaming")
          setLoadProgress({ bytesRead: chunk.bytesRead, totalBytes: chunk.totalBytes })
        })
      },
      onProgress(progress) {
        if (seq !== parseSeq) return
        setLoadProgress(progress)
      },
      onComplete(result) {
        if (seq !== parseSeq) return
        cancelActiveStream = undefined
        batch(() => {
          applyParsedResult(result, !receivedPreviewOrChunk, result.chunkCount ?? Math.max(1, streamChunks()))
          setLiveWordCount(null)
          setLiveLineCount(null)
          setWorkerState("idle")
          setLoadProgress(null)
          docStore.syncActiveParsedStats({
            source: result.source,
            wordCount: result.wordCount,
            lineCount: result.lineCount,
            blockCount: result.document.children.length,
            commitBaseline: true,
          })
        })
        props.onNotify?.({
          title: `Opened ${file.name}`,
          subtitle: "Stream Parsed",
          body: `${result.document.children.length} blocks · ${result.wordCount.toLocaleString()} words parsed in ${result.parseMs.toFixed(1)} ms`,
        })
      },
      onError(message) {
        if (seq !== parseSeq) return
        cancelActiveStream = undefined
        batch(() => {
          setLiveWordCount(null)
          setLiveLineCount(null)
          setWorkerState("idle")
          setLoadProgress(null)
          setNotice(message)
        })
      },
    })
  }

  async function handlePickFile(): Promise<void> {
    if (!props.onPickFile) return
    const file = await props.onPickFile()
    if (file) loadFile(file, "local")
  }

  function handleDragOver(event: DragOverEvent): void {
    if (event.phase === "leave") {
      setDraggingOver(false)
      return
    }
    setDraggingOver(true)
    event.accept("copy")
  }

  function handleDrop(event: DropEvent): void {
    setDraggingOver(false)
    if (event.files.length > 0) {
      loadFile(event.files[0], "dropped")
      return
    }
    if (event.text && event.text.trim().length > 0) {
      const rec = docStore.upsertFileRecord({
        filename: "dropped-snippet.md",
        source: event.text,
        origin: "dropped",
      })
      parseRecordOffThread(rec)
    }
  }

  function handleAppShortcut(event: KeyInputEvent): boolean {
    if (renamingId() !== null) {
      if (event.key === "Escape") {
        event.preventDefault()
        cancelRename()
        return true
      }
      return false
    }
    if (event.key === "Escape" && findOpen()) {
      event.preventDefault()
      closeFindBar()
      return true
    }
    const primary = event.metaKey || event.ctrlKey
    if (!primary || event.altKey) return false
    const key = event.key.toLowerCase()
    if (key === "f" && !event.shiftKey) {
      event.preventDefault()
      openFindBar()
      return true
    }
    if (key === "g") {
      if (findOpen() && findResult().matches.length > 0) {
        event.preventDefault()
        jumpToSearchMatch(clampedFindIndex() + (event.shiftKey ? -1 : 1))
        return true
      }
    }
    if (key === "s") {
      event.preventDefault()
      void handleSaveDocument(event.shiftKey)
      return true
    }
    if (key === "n" && !event.shiftKey) {
      event.preventDefault()
      handleNewDocument()
      return true
    }
    if (key === "o" && !event.shiftKey && props.onPickFile) {
      event.preventDefault()
      void handlePickFile()
      return true
    }
    if (key === "l" && event.shiftKey) {
      event.preventDefault()
      setSidebarAnimated(!sidebarOpen())
      return true
    }
    if (!event.shiftKey && key === "1") {
      event.preventDefault()
      docStore.setMode("reader")
      return true
    }
    if (!event.shiftKey && key === "2") {
      event.preventDefault()
      docStore.setMode("split")
      return true
    }
    if (!event.shiftKey && key === "3") {
      event.preventDefault()
      docStore.setMode("source")
      return true
    }
    return false
  }

  function handleGlobalKeyDown(event: KeyInputEvent): void {
    handleAppShortcut(event)
  }

  function jumpToHeading(key: string): void {
    setActiveHeadingKey(key)
    scrollController.scrollTo(key, { align: "start" })
  }

  props.onController?.({
    openFile: () => { void handlePickFile() },
    newDocument: handleNewDocument,
    saveDocument: saveAs => { void handleSaveDocument(Boolean(saveAs)) },
    startRename: () => startRename(activeRecord()?.id),
    openFind: openFindBar,
    setMode: next => docStore.setMode(next),
    toggleSidebar: () => setSidebarAnimated(!sidebarOpen()),
  })

  const progressRatio = () => {
    const p = loadProgress()
    if (!p || p.totalBytes <= 0) return 0
    return Math.min(1, Math.max(0, p.bytesRead / p.totalBytes))
  }

  const workerStatusText = () => {
    const state = workerState()
    if (state === "preview" || state === "streaming") {
      const pct = Math.round(progressRatio() * 100)
      return pct > 0 ? `Worker ${pct}%` : "Streaming…"
    }
    if (state === "parsing") return "Parsing…"
    return ""
  }

  const renderPillResizer = ({ hovered, dragging }: ResizerState): Child => (
    <Show when={hovered.get() || dragging.get()}>
      <Col grow={1} align="center" justify="center">
        <Rect
          width={dragging.get() ? 4 : 3}
          height={dragging.get() ? 48 : 36}
          style={{
            fill: dragging.get() ? "accent" : isDark() ? rawColor("#60a5facc") : rawColor("#2563ebcc"),
            radius: 999,
          }}
        />
      </Col>
    </Show>
  )

  const renderEditorPane = (): Child => (
    <Col grow={1} align="stretch" style={{ fill: sourceFill() }}>
      {/* Clean Markdown Formatting Toolbar (interactive block insertion only) */}
      <Row
        height={30}
        padding={{ left: 10, right: 10 }}
        gap={4}
        align="center"
        style={{
          fill: gutterFill(),
          borderBottom: { width: 1, color: hairlineColor() },
        }}
      >
        {(
          [
            { label: "H2", aria: "Insert Heading", snippet: "## Section Heading\n\n" },
            { label: "Bold", aria: "Insert Bold", snippet: "**Highlighted note** " },
            { label: "Code", aria: "Insert Code Block", snippet: "```ts\nconst ready = true\n```\n" },
            { label: "Task", aria: "Insert Task Item", snippet: "- [ ] New action item\n" },
          ] as const
        ).map(tool => (
          <Row
            padding={{ top: 2, bottom: 2, left: 6, right: 6 }}
            align="center"
            cursor="pointer"
            style={{
              radius: 4,
              hover: { fill: subtleHoverFill() },
            }}
            accessibility={{
              role: "button",
              label: tool.aria,
              onPress: () => appendMarkdownSnippet(tool.snippet),
            }}
            onClick={() => appendMarkdownSnippet(tool.snippet)}
          >
            <Text text={tool.label} accessibility={false} class="text-xs font-mono text-muted-text" />
          </Row>
        ))}
      </Row>

      <Show when={activeId()} keyed>
        {() => (
          <CodeEditor
            ref={handle => { editorHandle = handle }}
            value={activeRecord()?.source ?? ""}
            onChange={handleEditSource}
            onKeyDown={handleAppShortcut}
            onSubmit={() => { void handleSaveDocument(false) }}
            onCursorChange={handleEditorCursorChange}
            onScroll={handleEditorScroll}
            highlights={findOpen() ? findHighlightRanges() : undefined}
            activeHighlight={findOpen() && clampedFindIndex() >= 0 ? clampedFindIndex() : undefined}
            language="markdown"
            variant="flush"
            background={sourceFill()}
            gutterBackground={gutterFill()}
            wrap={wrapCode()}
            lineNumbers
            highlightActiveLine
            placeholder="Write Markdown here…"
            ariaLabel="Markdown source editor"
            grow={1}
          />
        )}
      </Show>
    </Col>
  )

  return (
    <Layers
      grow={1}
      width="100%"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onKeyDown={handleGlobalKeyDown}
    >
      {/* macOS NavigationSplitView Shell: Full-height animated Sidebar + Detail Column */}
      <Row
        width="100%"
        height="100%"
        align="stretch"
        style={{ fill: props.translucent ? "transparent" : "surface" }}
      >
        {/* Left Navigation Sidebar — spring-animated width, slide & fade with zero inner text reflow */}
        <Col
          width={animatedSidebarWidth}
          height="100%"
          clip
          align="stretch"
          style={{
            fill: sidebarFill(),
            borderRight: sidebarMounted() ? { width: 1, color: hairlineColor() } : undefined,
          }}
        >
          <Show when={sidebarMounted()}>
            <Col
              width={sidebarWidth()}
              height="100%"
              align="stretch"
              pointerEvents={sidebarOpen() ? "auto" : "none"}
              opacity={sidebarOpacity}
              transform={{ translateX: sidebarSlideX }}
            >
              {/* Full-height Sidebar Header (shares top 44px band with macOS traffic lights) */}
              <Row height={44} align="center" padding={{ right: 10 }} gap={4}>
                <Show
                  when={safeArea().titleBar.left > 0}
                  fallback={
                    <Row padding={{ left: 12 }} align="center">
                      <Text text="Library" class="text-xs font-semibold text-muted-text" opacity={0.85} />
                    </Row>
                  }
                >
                  <WindowControlsSpace side="left" spacing={10} height={44} alignControls />
                </Show>

                <WindowDragRegion grow={1} height={44} />

                <Show when={Boolean(props.onPickFile)}>
                  <Row
                    width={26}
                    height={26}
                    align="center"
                    justify="center"
                    cursor="pointer"
                    style={{
                      fill: "transparent",
                      radius: 6,
                      hover: { fill: subtleHoverFill() },
                    }}
                    accessibility={{
                      role: "button",
                      label: "Open File",
                      onPress: () => { void handlePickFile() },
                    }}
                    onClick={() => { void handlePickFile() }}
                  >
                    <OpenFileIcon />
                  </Row>
                </Show>

                <Row
                  width={26}
                  height={26}
                  align="center"
                  justify="center"
                  cursor="pointer"
                  style={{
                    fill: "transparent",
                    radius: 6,
                    hover: { fill: subtleHoverFill() },
                  }}
                  accessibility={{
                    role: "button",
                    label: "New Document",
                    onPress: handleNewDocument,
                  }}
                  onClick={handleNewDocument}
                >
                  <PlusIcon />
                </Row>
              </Row>

              {/* Built-in Tabs Navigation Switcher (Files | Outline) */}
              <Row padding={{ left: 10, right: 10, bottom: 8 }} align="stretch">
                <Tabs
                  value={sidebarTab()}
                  onChange={next => {
                    if (next !== "files" && renamingId() !== null) cancelRename()
                    docStore.setSidebarTab(next)
                  }}
                  size="sm"
                  gap={0}
                  grow={1}
                >
                  <TabsList fullWidth class="p-0.5 rounded-lg">
                    <TabsTrigger
                      value="files"
                      ariaLabel="Files"
                      class="h-6 px-2"
                    >
                      Files
                      <Text
                        text={String(records().length)}
                        accessibility={false}
                        class="text-xs font-mono tabular-nums text-muted-text"
                        opacity={sidebarTab() === "files" ? 0.8 : 0.55}
                      />
                    </TabsTrigger>
                    <TabsTrigger
                      value="outline"
                      ariaLabel="Outline"
                      class="h-6 px-2"
                    >
                      Outline
                      <Text
                        text={String(headings().length)}
                        accessibility={false}
                        class="text-xs font-mono tabular-nums text-muted-text"
                        opacity={sidebarTab() === "outline" ? 0.8 : 0.55}
                      />
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </Row>

              {/* Sidebar Body: Virtualized Files Library (from Store) OR Virtualized Outline */}
              <Show
                when={sidebarTab() === "outline"}
                fallback={
                  <Col grow={1} align="stretch">
                    <Row padding={{ left: 10, right: 10, bottom: 6 }} gap={4} align="center">
                      <Input
                        grow={1}
                        size="sm"
                        placeholder="Filter saved files…"
                        value={searchQuery()}
                        onChange={q => docStore.setSearchQuery(q)}
                        ariaLabel="Filter files"
                      />
                    </Row>

                    <Show
                      when={filteredRecordIds().length > 0}
                      fallback={
                        <Col grow={1} padding={{ top: 18, left: 14, right: 14 }} gap={8}>
                          <Text
                            text={records().length === 0 ? "History is empty." : "No matching files."}
                            class="text-xs text-muted-text"
                            opacity={0.78}
                          />
                          <Show when={searchQuery().trim().length > 0}>
                            <Row gap={6}>
                              <Button size="sm" variant="ghost" onPress={() => docStore.setSearchQuery("")}>Clear Filter</Button>
                            </Row>
                          </Show>
                        </Col>
                      }
                    >
                      <Layers grow={1} width="100%" alignment="topStart">
                        <LazyList
                          width="100%"
                          height="100%"
                          controller={filesScrollController}
                          items={filteredRecordIds()}
                          itemKey={id => id}
                          estimatedItemHeight={32}
                          overscan={160}
                          gap={2}
                          padding={{ top: 2, bottom: 10, left: 10, right: 10 }}
                          renderItem={id => {
                          const rec = () => recordById().get(id)
                          const selected = () => activeId() === id
                          const [rowHovered, setRowHovered] = createSignal(false)
                          const isRenamingRow = () => renamingId() === id
                          const showRowActions = () => !isRenamingRow() && (rowHovered() || selected())
                          return (
                            <Show when={rec()}>
                              <Row
                                height={32}
                                padding={{ left: 8, right: 6 }}
                                gap={7}
                                align="center"
                                cursor="pointer"
                                onPointerEnter={() => setRowHovered(true)}
                                onPointerLeave={() => setRowHovered(false)}
                                style={{
                                  fill: selected() ? navActiveFill() : "transparent",
                                  radius: 6,
                                  hover: { fill: selected() ? navActiveFill() : subtleHoverFill() },
                                }}
                                accessibility={() => {
                                  const r = rec()
                                  return {
                                    role: "button",
                                    label: r?.filename ?? id,
                                    checked: selected(),
                                    onPress: () => selectRecordById(id),
                                  }
                                }}
                                onClick={() => {
                                  if (!isRenamingRow()) selectRecordById(id)
                                }}
                              >
                                <Row width={14} height={14} align="center" justify="center" shrink={0}>
                                  <FileGlyph active={selected()} />
                                </Row>

                                <Show
                                  when={isRenamingRow()}
                                  fallback={
                                    <Row grow={1} align="center" gap={6}>
                                      <Text
                                        text={rec()?.filename ?? ""}
                                        accessibility={false}
                                        maxLines={1}
                                        overflow="ellipsis"
                                        grow={1}
                                        class={selected() ? "text-xs font-semibold text-text" : "text-xs font-medium text-text"}
                                      />
                                      <Show when={Boolean(rec()?.dirty)}>
                                        <Rect
                                          width={6}
                                          height={6}
                                          shrink={0}
                                          accessibility={false}
                                          style={{ fill: "accent", radius: 999 }}
                                        />
                                      </Show>
                                    </Row>
                                  }
                                >
                                  <Row
                                    grow={1}
                                    align="center"
                                    onClick={event => event.stopPropagation()}
                                  >
                                    <Input
                                      size="sm"
                                      grow={1}
                                      minWidth={60}
                                      autoFocus
                                      selectOnFocus
                                      value={renameDraft()}
                                      onChange={setRenameDraft}
                                      onSubmit={() => { void commitRename() }}
                                      onKeyDown={handleRenameKeyDown}
                                      onFocusChange={handleRenameFocusChange}
                                      placeholder="filename.md"
                                      ariaLabel={`Rename ${rec()?.filename ?? "document"} input`}
                                    />
                                  </Row>
                                </Show>

                                <Show when={showRowActions()}>
                                  <Row gap={2} align="center" shrink={0}>
                                    <Row
                                      width={20}
                                      height={20}
                                      align="center"
                                      justify="center"
                                      cursor="pointer"
                                      style={{
                                        radius: 4,
                                        hover: { fill: subtleActiveFill() },
                                      }}
                                      accessibility={() => ({
                                        role: "button",
                                        label: `Rename ${rec()?.filename ?? "file"}`,
                                        onPress: () => startRename(id),
                                      })}
                                      onClick={event => {
                                        event.stopPropagation()
                                        startRename(id)
                                      }}
                                    >
                                      <EditPencilIcon size={11} />
                                    </Row>

                                    <Row
                                      width={20}
                                      height={20}
                                      align="center"
                                      justify="center"
                                      cursor="pointer"
                                      style={{
                                        radius: 4,
                                        hover: { fill: subtleActiveFill() },
                                      }}
                                      accessibility={() => ({
                                        role: "button",
                                        label: `Delete ${rec()?.filename ?? "file"}`,
                                        onPress: () => handleDeleteRecord(id),
                                      })}
                                      onClick={event => {
                                        event.stopPropagation()
                                        handleDeleteRecord(id)
                                      }}
                                    >
                                      <TrashIcon />
                                    </Row>
                                  </Row>
                                </Show>
                              </Row>
                            </Show>
                          )
                        }}
                        />
                        <VerticalScrollbar controller={filesScrollController} />
                      </Layers>
                    </Show>
                  </Col>
                }
              >
                {/* Virtualized Document Outline List */}
                <Show
                  when={headings().length > 0}
                  fallback={
                    <Col grow={1} padding={{ top: 14, left: 14, right: 14 }}>
                      <Text text="No headings yet." class="text-xs text-muted-text" opacity={0.72} />
                    </Col>
                  }
                >
                  <Layers grow={1} width="100%" alignment="topStart">
                    <LazyList
                      width="100%"
                      height="100%"
                      controller={outlineScrollController}
                      items={headings()}
                      itemKey={h => `${docRevision()}:${h.key}`}
                      estimatedItemHeight={28}
                      overscan={160}
                      gap={1}
                      padding={{ top: 2, bottom: 10, left: 10, right: 10 }}
                      renderItem={heading => {
                      const indent = Math.min(3, Math.max(0, heading.depth - 1)) * 11
                      const active = () => activeHeadingKey() === heading.key
                      return (
                        <Row
                          padding={{ top: 5, bottom: 5, left: 8 + indent, right: 8 }}
                          gap={6}
                          align="center"
                          cursor="pointer"
                          style={{
                            fill: active() ? navActiveFill() : "transparent",
                            radius: 6,
                            hover: { fill: active() ? navActiveFill() : subtleHoverFill() },
                          }}
                          accessibility={() => ({
                            role: "button",
                            label: heading.text,
                            selected: active(),
                            onPress: () => jumpToHeading(heading.key),
                          })}
                          onClick={() => jumpToHeading(heading.key)}
                        >
                          <Show when={active()}>
                            <Rect width={2.5} height={11} accessibility={false} style={{ fill: "accent", radius: 999 }} />
                          </Show>
                          <Text
                            text={heading.text}
                            accessibility={false}
                            maxLines={1}
                            overflow="ellipsis"
                            grow={1}
                            class={active()
                              ? "text-xs font-semibold text-accent"
                              : heading.depth === 1
                                ? "text-xs font-medium text-text"
                                : "text-xs text-muted-text"}
                          />
                        </Row>
                      )
                    }}
                    />
                    <VerticalScrollbar controller={outlineScrollController} />
                  </Layers>
                </Show>
              </Show>
            </Col>
          </Show>
        </Col>

        {/* Full-height Zero-Gap Overlay Seam Resizer */}
        <Show when={sidebarOpen()}>
          <Resizer
            value={sidebarWidth()}
            onChange={w => docStore.setSidebarWidth(w)}
            min={196}
            max={380}
            hitSize={10}
            length={96}
            ariaLabel="Sidebar width"
          >
            {renderPillResizer}
          </Resizer>
        </Show>

        {/* Right Detail Column: Unified Toolbar + Reader/Split/Source + Status Bar */}
        <Col grow={1} height="100%" align="stretch">
          {/* Detail Toolbar — coordinates smoothly with macOS traffic lights when sidebar slides closed */}
          <Row
            height={44}
            align="center"
            gap={8}
            style={{ fill: titleBarFill(), borderBottom: { width: 1, color: hairlineColor() } }}
          >
            <Show
              when={!sidebarMounted() && safeArea().titleBar.left > 0}
              fallback={
                <Rect
                  width={detailLeftSafeWidth}
                  height={44}
                  grow={0}
                  windowDragRegion
                  accessibility={false}
                />
              }
            >
              <WindowControlsSpace side="left" spacing={10} height={44} alignControls />
            </Show>

            {/* Leading Controls: Sidebar Toggle + Active File Title + Worker Stream Status */}
            <Row align="center" gap={6}>
              <Row
                width={26}
                height={26}
                align="center"
                justify="center"
                cursor="pointer"
                style={{
                  fill: sidebarOpen() ? subtleActiveFill() : "transparent",
                  radius: 6,
                  hover: { fill: subtleHoverFill() },
                }}
                accessibility={() => ({
                  role: "button",
                  label: sidebarOpen() ? "Hide Sidebar" : "Show Sidebar",
                  checked: sidebarOpen(),
                  onPress: () => setSidebarAnimated(!sidebarOpen()),
                })}
                onClick={() => setSidebarAnimated(!sidebarOpen())}
              >
                <SidebarIcon active={sidebarOpen()} />
              </Row>

              <Show
                when={activeRecord() !== undefined}
                fallback={
                  <Text
                    text="Markdown Studio"
                    maxLines={1}
                    overflow="ellipsis"
                    maxWidth={220}
                    class="text-xs font-medium text-muted-text"
                  />
                }
              >
                <Row align="center" gap={6} padding={{ left: 2 }}>
                  <Text
                    text={activeRecord()!.filename}
                    maxLines={1}
                    overflow="ellipsis"
                    maxWidth={220}
                    class="text-xs font-medium text-text"
                  />
                  <Show when={activeRecord()!.dirty}>
                    <Rect
                      width={6}
                      height={6}
                      accessibility={{ role: "img", label: "Unsaved changes" }}
                      style={{ fill: "accent", radius: 999 }}
                    />
                  </Show>
                </Row>
              </Show>

              <Show when={workerState() !== "idle"}>
                <Text text={workerStatusText()} class="text-xs font-mono text-accent" />
              </Show>
            </Row>

            <WindowDragRegion grow={1} height={44} />

            {/* Trailing Controls: Search Toggle, Split Sync Toggle & 3-Mode Tabs */}
            <Row align="center" gap={6}>
              <Show when={mode() === "split"}>
                <Row
                  height={24}
                  padding={{ left: 7, right: 7 }}
                  align="center"
                  cursor="pointer"
                  style={{
                    fill: syncScrollEnabled() ? navActiveFill() : "transparent",
                    radius: 6,
                    hover: { fill: syncScrollEnabled() ? navActiveFill() : subtleHoverFill() },
                  }}
                  accessibility={() => ({
                    role: "button",
                    label: syncScrollEnabled() ? "Disable scroll sync" : "Enable scroll sync",
                    checked: syncScrollEnabled(),
                    onPress: () => setSyncScrollEnabled(prev => !prev),
                  })}
                  onClick={() => setSyncScrollEnabled(prev => !prev)}
                >
                  <Text
                    text="Sync"
                    accessibility={false}
                    class={syncScrollEnabled() ? "text-xs font-medium text-accent" : "text-xs text-muted-text"}
                  />
                </Row>
              </Show>

              <Row
                height={24}
                padding={{ left: 7, right: 7 }}
                align="center"
                cursor="pointer"
                style={{
                  fill: findOpen() ? navActiveFill() : "transparent",
                  radius: 6,
                  hover: { fill: findOpen() ? navActiveFill() : subtleHoverFill() },
                }}
                accessibility={() => ({
                  role: "button",
                  label: findOpen() ? "Close Find" : "Find in document",
                  checked: findOpen(),
                  onPress: () => (findOpen() ? closeFindBar() : openFindBar()),
                })}
                onClick={() => (findOpen() ? closeFindBar() : openFindBar())}
              >
                <Text
                  text="Find"
                  accessibility={false}
                  class={findOpen() ? "text-xs font-medium text-accent" : "text-xs text-muted-text"}
                />
              </Row>

              <Tabs value={mode()} onChange={next => docStore.setMode(next)} size="sm" gap={0}>
                <TabsList class="p-0.5 rounded-lg">
                  <TabsTrigger value="reader" ariaLabel="Reader Mode" class="h-6 px-2">
                    <ReaderIcon active={mode() === "reader"} />
                  </TabsTrigger>
                  <TabsTrigger value="split" ariaLabel="Split View" class="h-6 px-2">
                    <SplitIcon active={mode() === "split"} />
                  </TabsTrigger>
                  <TabsTrigger value="source" ariaLabel="Source Mode" class="h-6 px-2">
                    <CodeIcon active={mode() === "source"} />
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              {props.titleBarExtra}
            </Row>

            <Show
              when={safeArea().titleBar.right > 0}
              fallback={<WindowDragRegion width={10} grow={0} height={44} />}
            >
              <WindowControlsSpace side="right" spacing={10} height={44} alignControls />
            </Show>
          </Row>

          {/* Hairline streaming progress bar (invisible at idle) */}
          <Show when={workerState() !== "idle"}>
            <Row height={1.5} width="100%" style={{ fill: hairlineColor() }}>
              <Rect
                height={1.5}
                width={`${Math.max(10, Math.round(progressRatio() * 100))}%`}
                style={{ fill: "accent" }}
              />
            </Row>
          </Show>

          {/* In-Document Search Bar (Cmd/Ctrl + F) */}
          <Show when={findOpen()}>
            <Row
              height={36}
              padding={{ left: 12, right: 12 }}
              gap={8}
              align="center"
              style={{ fill: gutterFill(), borderBottom: { width: 1, color: hairlineColor() } }}
            >
              <Input
                value={findQuery()}
                onChange={handleFindQueryChange}
                onKeyDown={handleFindKeyDown}
                placeholder="Find in document…"
                ariaLabel="Find in document"
                size="sm"
                autoFocus
                width={240}
              />
              <Text
                text={
                  findQuery().trim().length === 0
                    ? ""
                    : findResult().matches.length === 0
                      ? "No matches"
                      : `${clampedFindIndex() + 1} / ${findResult().matches.length}${findResult().truncated ? "+" : ""}`
                }
                class="text-xs font-mono text-muted-text"
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={findResult().matches.length === 0}
                ariaLabel="Previous match"
                onPress={() => jumpToSearchMatch(clampedFindIndex() - 1)}
              >
                Prev
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={findResult().matches.length === 0}
                ariaLabel="Next match"
                onPress={() => jumpToSearchMatch(clampedFindIndex() + 1)}
              >
                Next
              </Button>
              <Spacer />
              <Button size="sm" variant="ghost" ariaLabel="Close search" onPress={closeFindBar}>
                Close
              </Button>
            </Row>
          </Show>

          {/* Quiet inline error notice */}
          <Show when={notice() !== null}>
            <Row class="px-4 py-2 items-center gap-2 bg-danger/10 border-b border-danger">
              <Text text={notice() ?? ""} grow={1} class="text-xs text-danger" />
              <Button size="sm" variant="ghost" onPress={() => setNotice(null)}>Dismiss</Button>
            </Row>
          </Show>

          {/* Main Document Surface (Empty State OR Reader / Split / Source) */}
          <Col grow={1} align="stretch">
            <Show
              when={activeRecord() !== undefined}
              fallback={
                <Col grow={1} align="center" justify="center" gap={10} style={{ fill: paperFill() }}>
                  <Text text="No Markdown document open" class="text-sm font-semibold text-text" />
                  <Text
                    text="Create a new note or drop any .md file onto this window."
                    class="text-xs text-muted-text"
                  />
                  <Row gap={8} padding={{ top: 4 }}>
                    <Button size="sm" onPress={handleNewDocument}>New Note</Button>
                  </Row>
                </Col>
              }
            >
              <Show
                when={mode() === "reader"}
                fallback={
                  <Show
                    when={mode() === "source"}
                    fallback={
                      <Row grow={1} align="stretch">
                        <Col
                          width={splitWidth()}
                          align="stretch"
                          style={{ fill: sourceFill(), borderRight: { width: 1, color: hairlineColor() } }}
                        >
                          {renderEditorPane()}
                        </Col>

                        <Resizer
                          value={splitWidth()}
                          onChange={w => docStore.setSplitWidth(w)}
                          min={240}
                          max={620}
                          hitSize={10}
                          length={84}
                          ariaLabel="Split editor width"
                        >
                          {renderPillResizer}
                        </Resizer>

                        <Col grow={1} align="stretch" style={{ fill: paperFill() }}>
                          <LazyMarkdownView
                            grow={1}
                            document={parsedDoc()}
                            plugins={plugins}
                            padding={{ top: 28, bottom: 44, left: 32, right: 32 }}
                            gap={15}
                            wrapCode={wrapCode()}
                            controller={scrollController}
                            onLink={props.onOpenLink}
                          />
                        </Col>
                      </Row>
                    }
                  >
                    {renderEditorPane()}
                  </Show>
                }
              >
                <Col grow={1} align="stretch" style={{ fill: paperFill() }}>
                  <LazyMarkdownView
                    grow={1}
                    document={parsedDoc()}
                    plugins={plugins}
                    padding={{
                      top: 34,
                      bottom: 52,
                      left: sidebarOpen() ? 42 : 76,
                      right: sidebarOpen() ? 42 : 76,
                    }}
                    gap={15}
                    wrapCode={wrapCode()}
                    controller={scrollController}
                    onLink={props.onOpenLink}
                  />
                </Col>
              </Show>
            </Show>

            {/* Bottom Status Bar */}
            <Row
              height={26}
              padding={{ left: 12, right: 14 }}
              gap={10}
              align="center"
              style={{ fill: statusBarFill(), borderTop: { width: 1, color: hairlineColor() } }}
            >
              <Text
                text={
                  mode() === "source"
                    ? "Source Code"
                    : mode() === "split"
                      ? "Split Editor"
                      : "Reader"
                }
                class="text-xs text-muted-text"
                opacity={0.8}
              />

              <Show when={Boolean(activeRecord()?.dirty)}>
                <Row gap={4} align="center">
                  <Row
                    padding={{ top: 1, bottom: 1, left: 6, right: 6 }}
                    cursor="pointer"
                    style={{ radius: 4, hover: { fill: subtleHoverFill() } }}
                    accessibility={{
                      role: "button",
                      label: "Save Changes",
                      onPress: () => { void handleSaveDocument(false) },
                    }}
                    onClick={() => { void handleSaveDocument(false) }}
                  >
                    <Text text={saving() ? "Saving…" : "Save"} accessibility={false} class="text-xs font-medium text-accent" />
                  </Row>

                  <Row
                    padding={{ top: 1, bottom: 1, left: 6, right: 6 }}
                    cursor="pointer"
                    style={{ radius: 4, hover: { fill: subtleHoverFill() } }}
                    accessibility={{
                      role: "button",
                      label: "Revert Changes",
                      onPress: handleRevertDocument,
                    }}
                    onClick={handleRevertDocument}
                  >
                    <Text text="Revert" accessibility={false} class="text-xs text-muted-text" />
                  </Row>
                </Row>
              </Show>

              <Show when={savedToast() && !activeRecord()?.dirty && lastSavedAt() !== null}>
                <Text text="Saved" class="text-xs text-accent" opacity={0.9} />
              </Show>

              <Spacer />

              <Show when={activeRecord() !== undefined && (mode() === "source" || mode() === "split")}>
                <Text
                  text={cursor().selectionLength > 0
                    ? `Ln ${cursor().line}, Col ${cursor().column} (${cursor().selectionLength} sel)`
                    : `Ln ${cursor().line}, Col ${cursor().column}`}
                  class="text-xs font-mono text-muted-text"
                  opacity={0.78}
                />
              </Show>

              <Row
                padding={{ top: 2, bottom: 2, left: 6, right: 6 }}
                cursor="pointer"
                style={{ radius: 4, hover: { fill: subtleHoverFill() } }}
                accessibility={() => ({
                  role: "button",
                  label: wrapCode() ? "Wrap Code" : "No Wrap",
                  checked: wrapCode(),
                  onPress: () => docStore.setWrapCode(v => !v),
                })}
                onClick={() => docStore.setWrapCode(v => !v)}
              >
                <Text
                  text={wrapCode() ? "Wrap" : "No Wrap"}
                  accessibility={false}
                  class="text-xs text-muted-text"
                  opacity={0.78}
                />
              </Row>

              <Show when={activeRecord() !== undefined}>
                <Text
                  text={
                    streamChunks() > 1
                      ? `${parsedDoc().children.length} blocks · ${streamChunks()} chunks · ${parseMs().toFixed(1)} ms`
                      : `${parsedDoc().children.length} blocks · ${(liveWordCount() ?? activeRecord()!.wordCount).toLocaleString()} words · ${(liveLineCount() ?? activeRecord()!.lineCount).toLocaleString()} lines`
                  }
                  class="text-xs font-mono tabular-nums text-muted-text"
                  opacity={0.78}
                />
              </Show>
            </Row>
          </Col>
        </Col>
      </Row>

      {/* Clean Full-Window Drag & Drop Veil */}
      <Show when={draggingOver()}>
        <Col
          sizing="matchParent"
          padding={24}
          pointerEvents="none"
          class="bg-backdrop backdrop-blur-sm items-center justify-center"
        >
          <Col
            width={340}
            padding={{ top: 26, bottom: 26, left: 24, right: 24 }}
            gap={8}
            align="center"
            style={{
              fill: paperFill(),
              radius: 14,
              border: { width: 1.5, color: "accent" },
            }}
          >
            <UploadIcon />
            <Text text="Drop Markdown file to open" class="text-sm font-semibold text-text" />
            <Text text="Stream-parsed incrementally and saved to store" class="text-xs text-muted-text" />
          </Col>
        </Col>
      </Show>
    </Layers>
  )
}
