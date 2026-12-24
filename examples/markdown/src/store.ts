import { createStore, type StorageValue, type Store } from "@sunglint/ui"
import type { StateStorage } from "@sunglint/ui/host"
import { getShowcaseSamples, type MarkdownSample } from "./samples"
import { countLines } from "./streaming-parser"
import { countMarkdownWords } from "./word-count"

export type MarkdownViewMode = "reader" | "source" | "split"
export type SidebarTab = "files" | "outline"
export type MarkdownFileOrigin = "sample" | "local" | "dropped" | "created"

export interface MarkdownFileRecord {
  readonly id: string
  readonly filename: string
  readonly title: string
  readonly origin: MarkdownFileOrigin
  readonly path?: string
  readonly sampleId?: string
  readonly source: string
  readonly baselineSource: string
  readonly wordCount: number
  readonly lineCount: number
  readonly blockCount: number
  readonly updatedAt: number
  readonly dirty: boolean
}

export interface MarkdownStoreState {
  readonly records: readonly MarkdownFileRecord[]
  readonly activeId: string | null
  readonly searchQuery: string
  readonly sidebarOpen: boolean
  readonly sidebarWidth: number
  readonly sidebarTab: SidebarTab
  readonly mode: MarkdownViewMode
  readonly splitWidth: number
  readonly wrapCode: boolean
  readonly lastSavedAt: number | null
}

interface PersistedRecordEntry {
  readonly id: string
  readonly filename: string
  readonly title: string
  readonly origin: MarkdownFileOrigin
  readonly path?: string
  readonly sampleId?: string
  readonly source?: string
  readonly baselineSource?: string
  readonly wordCount: number
  readonly lineCount: number
  readonly blockCount: number
  readonly updatedAt: number
  readonly dirty: boolean
}

interface PersistedSnapshot {
  readonly version: 3
  readonly initialized: boolean
  readonly activeId: string | null
  readonly sidebarOpen: boolean
  readonly sidebarWidth: number
  readonly sidebarTab: SidebarTab
  readonly mode: MarkdownViewMode
  readonly splitWidth: number
  readonly wrapCode: boolean
  readonly records: readonly PersistedRecordEntry[]
}

const DEFAULT_STORAGE_KEY = "markdown.studio.workspace.v3"
const MAX_PERSISTED_USER_RECORDS = 24
export const MAX_PERSISTED_SOURCE_CHARS = 512 * 1024
const SAVE_DEBOUNCE_MS = 260
const SYNC_WORD_COUNT_LIMIT = 64 * 1024

const MARKDOWN_EXT_RE = /\.(md|markdown|mdown|mkd|mdx|txt)$/i

export function normalizeMarkdownFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .replace(/^\.+/, "")
    .trim()
  if (!cleaned) return ""
  return MARKDOWN_EXT_RE.test(cleaned) ? cleaned : `${cleaned}.md`
}

export function deriveMarkdownTitle(source: string, fallbackFilename: string): string {
  const lines = source.slice(0, 4096).split(/\r?\n/, 24)
  for (let i = 0; i < lines.length; i++) {
    const match = /^\s*#{1,6}\s+(.+?)\s*#*$/.exec(lines[i])
    if (match && match[1].trim().length > 0) {
      return match[1].trim()
    }
  }
  return fallbackFilename.replace(MARKDOWN_EXT_RE, "") || fallbackFilename
}

export function formatRelativeTimestamp(updatedAt: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - updatedAt) / 1000))
  if (diffSec < 45) return "now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d`
}

function buildSampleRecord(sample: MarkdownSample, timestamp: number): MarkdownFileRecord {
  const source = sample.source
  return {
    id: `sample:${sample.id}`,
    filename: sample.filename,
    title: sample.label,
    origin: "sample",
    sampleId: sample.id,
    source,
    baselineSource: source,
    wordCount: countMarkdownWords(source),
    lineCount: countLines(source),
    blockCount: 0,
    updatedAt: timestamp,
    dirty: false,
  }
}

function isValidMode(value: unknown): value is MarkdownViewMode {
  return value === "reader" || value === "source" || value === "split"
}

function isValidTab(value: unknown): value is SidebarTab {
  return value === "files" || value === "outline"
}

function isValidOrigin(value: unknown): value is MarkdownFileOrigin {
  return value === "sample" || value === "local" || value === "dropped" || value === "created"
}

function validatePersistedSnapshot(value: unknown): value is PersistedSnapshot & StorageValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  if (obj.version !== 3) return false
  if (typeof obj.initialized !== "boolean") return false
  if (obj.activeId !== null && typeof obj.activeId !== "string") return false
  if (typeof obj.sidebarOpen !== "boolean") return false
  if (typeof obj.sidebarWidth !== "number" || !Number.isFinite(obj.sidebarWidth)) return false
  if (!isValidTab(obj.sidebarTab)) return false
  if (!isValidMode(obj.mode)) return false
  if (typeof obj.splitWidth !== "number" || !Number.isFinite(obj.splitWidth)) return false
  if (typeof obj.wrapCode !== "boolean") return false
  if (!Array.isArray(obj.records)) return false
  return obj.records.every(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false
    const rec = item as Record<string, unknown>
    return (
      typeof rec.id === "string" &&
      typeof rec.filename === "string" &&
      typeof rec.title === "string" &&
      isValidOrigin(rec.origin) &&
      typeof rec.wordCount === "number" &&
      typeof rec.lineCount === "number" &&
      typeof rec.blockCount === "number" &&
      typeof rec.updatedAt === "number" &&
      typeof rec.dirty === "boolean"
    )
  })
}

function serializeState(state: MarkdownStoreState): PersistedSnapshot {
  let userCount = 0
  const persistedRecords: PersistedRecordEntry[] = []

  for (const record of state.records) {
    if (record.origin !== "sample") {
      if (userCount >= MAX_PERSISTED_USER_RECORDS) continue
      userCount++
    }
    const isUnmodifiedSample = record.origin === "sample" && !record.dirty && record.source === record.baselineSource
    const sourceFits = record.source.length <= MAX_PERSISTED_SOURCE_CHARS
    const baselineFits = record.baselineSource.length <= MAX_PERSISTED_SOURCE_CHARS

    persistedRecords.push({
      id: record.id,
      filename: record.filename,
      title: record.title,
      origin: record.origin,
      ...(record.path ? { path: record.path } : {}),
      ...(record.sampleId ? { sampleId: record.sampleId } : {}),
      ...(!isUnmodifiedSample && sourceFits ? { source: record.source } : {}),
      ...(!isUnmodifiedSample && baselineFits ? { baselineSource: record.baselineSource } : {}),
      wordCount: record.wordCount,
      lineCount: record.lineCount,
      blockCount: record.blockCount,
      updatedAt: record.updatedAt,
      dirty: record.dirty,
    })
  }

  return {
    version: 3,
    initialized: true,
    activeId: state.activeId,
    sidebarOpen: state.sidebarOpen,
    sidebarWidth: state.sidebarWidth,
    sidebarTab: state.sidebarTab,
    mode: state.mode,
    splitWidth: state.splitWidth,
    wrapCode: state.wrapCode,
    records: persistedRecords,
  }
}

function hydrateState(
  persisted: PersistedSnapshot | null,
  samples: readonly MarkdownSample[],
  now: () => number,
): MarkdownStoreState {
  const sampleById = new Map(samples.map(sample => [sample.id, sample]))
  const baseTime = now()

  if (!persisted || !persisted.initialized) {
    const seeded = samples.map((sample, idx) => buildSampleRecord(sample, baseTime - idx * 60_000))
    return {
      records: seeded,
      activeId: seeded[0]?.id ?? null,
      searchQuery: "",
      sidebarOpen: true,
      sidebarWidth: 248,
      sidebarTab: "outline",
      mode: "reader",
      splitWidth: 380,
      wrapCode: true,
      lastSavedAt: null,
    }
  }

  const records: MarkdownFileRecord[] = []

  for (const entry of persisted.records) {
    if (entry.origin === "sample" && entry.sampleId) {
      const sample = sampleById.get(entry.sampleId)
      if (!sample) continue
      const baseline = entry.baselineSource ?? sample.source
      const source = entry.source ?? baseline
      records.push({
        id: `sample:${sample.id}`,
        filename: entry.filename || sample.filename,
        title: entry.title || sample.label,
        origin: "sample",
        sampleId: sample.id,
        source,
        baselineSource: baseline,
        wordCount: entry.wordCount || countMarkdownWords(source),
        lineCount: entry.lineCount || countLines(source),
        blockCount: entry.blockCount,
        updatedAt: entry.updatedAt,
        dirty: source !== baseline,
      })
      continue
    }

    if (typeof entry.source !== "string") continue
    const baseline = typeof entry.baselineSource === "string" ? entry.baselineSource : entry.source
    records.push({
      id: entry.id,
      filename: entry.filename,
      title: entry.title || deriveMarkdownTitle(entry.source, entry.filename),
      origin: entry.origin,
      ...(entry.path ? { path: entry.path } : {}),
      source: entry.source,
      baselineSource: baseline,
      wordCount: entry.wordCount || countMarkdownWords(entry.source),
      lineCount: entry.lineCount || countLines(entry.source),
      blockCount: entry.blockCount,
      updatedAt: entry.updatedAt,
      dirty: entry.source !== baseline,
    })
  }

  const activeId = persisted.activeId && records.some(r => r.id === persisted.activeId)
    ? persisted.activeId
    : records[0]?.id ?? null

  return {
    records,
    activeId,
    searchQuery: "",
    sidebarOpen: persisted.sidebarOpen,
    sidebarWidth: Math.max(196, Math.min(380, persisted.sidebarWidth)),
    sidebarTab: persisted.sidebarTab,
    mode: persisted.mode,
    splitWidth: Math.max(240, Math.min(640, persisted.splitWidth)),
    wrapCode: persisted.wrapCode,
    lastSavedAt: null,
  }
}

export interface UpsertFileInput {
  readonly filename: string
  readonly source: string
  readonly origin: "local" | "dropped"
  readonly path?: string
  readonly wordCount?: number
  readonly lineCount?: number
  readonly blockCount?: number
}

export interface FlushPersistenceResult {
  readonly persisted: boolean
  readonly activePersisted: boolean
  readonly reason?: "no-storage" | "too-large" | "quota"
}

export interface MarkdownDocumentStore {
  readonly store: Store<MarkdownStoreState>
  getActiveRecord(): MarkdownFileRecord | undefined
  selectRecord(id: string): MarkdownFileRecord | undefined
  selectSample(sampleId: string): MarkdownFileRecord | undefined
  createDocument(options?: { filename?: string; source?: string }): MarkdownFileRecord
  upsertFileRecord(input: UpsertFileInput): MarkdownFileRecord
  updateActiveSource(
    nextSource: string,
    stats?: { wordCount?: number; lineCount?: number; blockCount?: number },
  ): void
  syncActiveParsedStats(stats: {
    wordCount: number
    lineCount: number
    blockCount: number
    source?: string
    commitBaseline?: boolean
  }): void
  saveActiveDocument(saved?: {
    readonly filename?: string
    readonly path?: string
    readonly origin?: MarkdownFileOrigin
  }): MarkdownFileRecord | undefined
  hasFilenameCollision(id: string, rawFilename: string): boolean
  renameDocument(id: string, nextFilename: string, nextPath?: string): MarkdownFileRecord | undefined
  revertActiveDocument(): MarkdownFileRecord | undefined
  deleteRecord(id: string): MarkdownFileRecord | undefined
  setSearchQuery(query: string): void
  setSidebarOpen(next: boolean | ((prev: boolean) => boolean)): void
  setSidebarWidth(width: number): void
  setSidebarTab(tab: SidebarTab): void
  setMode(next: MarkdownViewMode | ((prev: MarkdownViewMode) => MarkdownViewMode)): void
  setSplitWidth(width: number): void
  setWrapCode(next: boolean | ((prev: boolean) => boolean)): void
  flushPersistence(): FlushPersistenceResult
  dispose(): void
}

export interface CreateMarkdownDocumentStoreOptions {
  readonly storage?: StateStorage
  readonly storageKey?: string
  readonly samples?: readonly MarkdownSample[]
  readonly now?: () => number
}

export function createMarkdownDocumentStore(
  options: CreateMarkdownDocumentStoreOptions = {},
): MarkdownDocumentStore {
  const samples = options.samples ?? getShowcaseSamples()
  const now = options.now ?? (() => Date.now())
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY

  const defaultPersisted: PersistedSnapshot = {
    version: 3,
    initialized: false,
    activeId: null,
    sidebarOpen: true,
    sidebarWidth: 248,
    sidebarTab: "outline",
    mode: "reader",
    splitWidth: 380,
    wrapCode: true,
    records: [],
  }

  let storageSignal: ReturnType<StateStorage["app"]> | undefined
  let hydratedPersisted: PersistedSnapshot | null = null

  if (options.storage) {
    try {
      storageSignal = options.storage.app(storageKey, defaultPersisted as unknown as StorageValue, {
        validate: validatePersistedSnapshot,
      })
      const raw = storageSignal.get() as unknown as PersistedSnapshot
      if (raw && raw.initialized) {
        hydratedPersisted = raw
      }
    } catch {
      storageSignal = undefined
    }
  }

  const initialState = hydrateState(hydratedPersisted, samples, now)
  const store = createStore<MarkdownStoreState>(initialState)

  let persistTimer: ReturnType<typeof setTimeout> | undefined
  let untitledSeq = 1
  for (const r of initialState.records) {
    const match = /^untitled-(\d+)\.md$/i.exec(r.filename)
    if (match) untitledSeq = Math.max(untitledSeq, Number(match[1]) + 1)
  }

  function flushPersistence(): FlushPersistenceResult {
    if (persistTimer !== undefined) {
      clearTimeout(persistTimer)
      persistTimer = undefined
    }
    const state = store.getState()
    const active = state.activeId ? state.records.find(r => r.id === state.activeId) : state.records[0]
    const activeFits = !active || active.source.length <= MAX_PERSISTED_SOURCE_CHARS
    if (!storageSignal) {
      return { persisted: false, activePersisted: activeFits, reason: "no-storage" }
    }
    try {
      const payload = serializeState(state)
      storageSignal.set(payload as unknown as StorageValue)
      return activeFits
        ? { persisted: true, activePersisted: true }
        : { persisted: true, activePersisted: false, reason: "too-large" }
    } catch {
      return { persisted: false, activePersisted: false, reason: "quota" }
    }
  }

  function schedulePersistence(): void {
    if (!storageSignal) return
    if (persistTimer !== undefined) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      persistTimer = undefined
      flushPersistence()
    }, SAVE_DEBOUNCE_MS)
  }

  function getActiveRecord(): MarkdownFileRecord | undefined {
    const state = store.getState()
    if (!state.activeId) return state.records[0]
    return state.records.find(r => r.id === state.activeId) ?? state.records[0]
  }

  function selectRecord(id: string): MarkdownFileRecord | undefined {
    const state = store.getState()
    const target = state.records.find(r => r.id === id)
    if (!target) return undefined
    if (state.activeId !== target.id) {
      store.setState({ activeId: target.id })
      schedulePersistence()
    }
    return target
  }

  function selectSample(sampleId: string): MarkdownFileRecord | undefined {
    const state = store.getState()
    const existing = state.records.find(r => r.sampleId === sampleId)
    return existing ? selectRecord(existing.id) : undefined
  }

  function createDocument(opts: { filename?: string; source?: string } = {}): MarkdownFileRecord {
    const seq = untitledSeq++
    const filename = opts.filename ?? `untitled-${seq}.md`
    const timestamp = now()
    const source = opts.source ?? `# Untitled ${seq}\n\n`
    const record: MarkdownFileRecord = {
      id: `doc:${timestamp}:${seq}`,
      filename,
      title: deriveMarkdownTitle(source, filename),
      origin: "created",
      source,
      baselineSource: source,
      wordCount: countMarkdownWords(source),
      lineCount: countLines(source),
      blockCount: 0,
      updatedAt: timestamp,
      dirty: false,
    }
    store.setState(prev => ({
      records: [record, ...prev.records],
      activeId: record.id,
      sidebarTab: "files",
      mode: prev.mode === "reader" ? "split" : prev.mode,
    }))
    flushPersistence()
    return record
  }

  function upsertFileRecord(input: UpsertFileInput): MarkdownFileRecord {
    const timestamp = now()
    const state = store.getState()
    const existing = state.records.find(
      r => r.origin !== "sample" && ((input.path && r.path === input.path) || (!input.path && r.filename === input.filename)),
    )
    const id = existing?.id ?? `file:${timestamp}:${Math.random().toString(36).slice(2, 7)}`
    const record: MarkdownFileRecord = {
      id,
      filename: input.filename,
      title: deriveMarkdownTitle(input.source, input.filename),
      origin: input.origin,
      ...(input.path ? { path: input.path } : existing?.path ? { path: existing.path } : {}),
      source: input.source,
      baselineSource: input.source,
      wordCount: input.wordCount ?? (input.source.length <= SYNC_WORD_COUNT_LIMIT ? countMarkdownWords(input.source) : 0),
      lineCount: input.lineCount ?? (input.source.length <= SYNC_WORD_COUNT_LIMIT ? countLines(input.source) : 0),
      blockCount: input.blockCount ?? 0,
      updatedAt: timestamp,
      dirty: false,
    }
    const rest = state.records.filter(r => r.id !== id)
    store.setState({
      records: [record, ...rest],
      activeId: id,
    })
    flushPersistence()
    return record
  }

  function updateActiveSource(
    nextSource: string,
    stats?: { wordCount?: number; lineCount?: number; blockCount?: number },
  ): void {
    const timestamp = now()
    store.setState(prev => {
      const idx = prev.records.findIndex(r => r.id === prev.activeId)
      if (idx < 0) return prev
      const current = prev.records[idx]
      const small = nextSource.length <= SYNC_WORD_COUNT_LIMIT
      const updated: MarkdownFileRecord = {
        ...current,
        source: nextSource,
        title: current.origin === "sample" && nextSource === current.baselineSource
          ? current.title
          : deriveMarkdownTitle(nextSource, current.filename),
        wordCount: stats?.wordCount ?? (small ? countMarkdownWords(nextSource) : current.wordCount),
        lineCount: stats?.lineCount ?? (small ? countLines(nextSource) : current.lineCount),
        blockCount: stats?.blockCount ?? current.blockCount,
        updatedAt: timestamp,
        dirty: nextSource !== current.baselineSource,
      }
      const nextRecords = prev.records.slice()
      nextRecords[idx] = updated
      return { records: nextRecords }
    })
    schedulePersistence()
  }

  function syncActiveParsedStats(stats: {
    wordCount: number
    lineCount: number
    blockCount: number
    source?: string
    commitBaseline?: boolean
  }): void {
    store.setState(prev => {
      const idx = prev.records.findIndex(r => r.id === prev.activeId)
      if (idx < 0) return prev
      const current = prev.records[idx]
      const nextSource = stats.source ?? current.source
      const nextBaseline = stats.commitBaseline ? nextSource : current.baselineSource
      const updated: MarkdownFileRecord = {
        ...current,
        source: nextSource,
        baselineSource: nextBaseline,
        title: current.origin === "sample" && nextSource === nextBaseline
          ? current.title
          : deriveMarkdownTitle(nextSource, current.filename),
        wordCount: stats.wordCount,
        lineCount: stats.lineCount,
        blockCount: stats.blockCount,
        dirty: nextSource !== nextBaseline,
      }
      const nextRecords = prev.records.slice()
      nextRecords[idx] = updated
      return { records: nextRecords }
    })
    if (stats.commitBaseline) flushPersistence()
  }

  function saveActiveDocument(meta?: {
    readonly filename?: string
    readonly path?: string
    readonly origin?: MarkdownFileOrigin
  }): MarkdownFileRecord | undefined {
    const timestamp = now()
    let saved: MarkdownFileRecord | undefined
    store.setState(prev => {
      const idx = prev.records.findIndex(r => r.id === prev.activeId)
      if (idx < 0) return prev
      const current = prev.records[idx]
      const nextFilename = meta?.filename ? (normalizeMarkdownFilename(meta.filename) || current.filename) : current.filename
      const nextPath = meta?.path ?? current.path
      const nextOrigin = meta?.origin ?? (nextPath ? "local" : current.origin)
      saved = {
        ...current,
        filename: nextFilename,
        title: current.origin === "sample" && !meta?.filename && current.source === current.baselineSource
          ? current.title
          : deriveMarkdownTitle(current.source, nextFilename),
        origin: nextOrigin,
        ...(nextPath ? { path: nextPath } : {}),
        baselineSource: current.source,
        dirty: false,
        updatedAt: timestamp,
      }
      const nextRecords = prev.records.slice()
      nextRecords[idx] = saved
      return { records: nextRecords, lastSavedAt: timestamp }
    })
    flushPersistence()
    return saved
  }

  function hasFilenameCollision(id: string, rawFilename: string): boolean {
    const normalized = normalizeMarkdownFilename(rawFilename)
    if (!normalized) return false
    const targetKey = normalized.toLowerCase()
    const state = store.getState()
    return state.records.some(r => r.id !== id && r.filename.toLowerCase() === targetKey)
  }

  function renameDocument(id: string, rawFilename: string, nextPath?: string): MarkdownFileRecord | undefined {
    const normalized = normalizeMarkdownFilename(rawFilename)
    if (!normalized) return undefined
    if (hasFilenameCollision(id, normalized)) return undefined
    const timestamp = now()
    let renamed: MarkdownFileRecord | undefined
    store.setState(prev => {
      const idx = prev.records.findIndex(r => r.id === id)
      if (idx < 0) return prev
      const current = prev.records[idx]
      if (current.filename === normalized && (nextPath === undefined || current.path === nextPath)) {
        renamed = current
        return prev
      }
      const resolvedPath = nextPath !== undefined ? nextPath : current.path
      renamed = {
        ...current,
        filename: normalized,
        title: deriveMarkdownTitle(current.source, normalized),
        ...(resolvedPath ? { path: resolvedPath } : {}),
        updatedAt: timestamp,
      }
      const nextRecords = prev.records.slice()
      nextRecords[idx] = renamed
      return { records: nextRecords }
    })
    flushPersistence()
    return renamed
  }

  function revertActiveDocument(): MarkdownFileRecord | undefined {
    const timestamp = now()
    let reverted: MarkdownFileRecord | undefined
    store.setState(prev => {
      const idx = prev.records.findIndex(r => r.id === prev.activeId)
      if (idx < 0) return prev
      const current = prev.records[idx]
      const small = current.baselineSource.length <= SYNC_WORD_COUNT_LIMIT
      reverted = {
        ...current,
        source: current.baselineSource,
        wordCount: small ? countMarkdownWords(current.baselineSource) : current.wordCount,
        lineCount: small ? countLines(current.baselineSource) : current.lineCount,
        dirty: false,
        updatedAt: timestamp,
      }
      const nextRecords = prev.records.slice()
      nextRecords[idx] = reverted
      return { records: nextRecords }
    })
    flushPersistence()
    return reverted
  }

  function deleteRecord(id: string): MarkdownFileRecord | undefined {
    const state = store.getState()
    const target = state.records.find(r => r.id === id)
    if (!target) return undefined
    const nextRecords = state.records.filter(r => r.id !== id)
    const nextActiveId = state.activeId === id ? (nextRecords[0]?.id ?? null) : state.activeId
    store.setState({
      records: nextRecords,
      activeId: nextActiveId,
    })
    flushPersistence()
    return nextActiveId ? nextRecords.find(r => r.id === nextActiveId) : undefined
  }

  return {
    store,
    getActiveRecord,
    selectRecord,
    selectSample,
    createDocument,
    upsertFileRecord,
    updateActiveSource,
    syncActiveParsedStats,
    saveActiveDocument,
    hasFilenameCollision,
    renameDocument,
    revertActiveDocument,
    deleteRecord,
    setSearchQuery(searchQuery) {
      store.setState({ searchQuery })
    },
    setSidebarOpen(next) {
      store.setState(prev => ({ sidebarOpen: typeof next === "function" ? next(prev.sidebarOpen) : next }))
      schedulePersistence()
    },
    setSidebarWidth(width) {
      const clamped = Math.max(196, Math.min(380, Math.round(width)))
      store.setState({ sidebarWidth: clamped })
      schedulePersistence()
    },
    setSidebarTab(sidebarTab) {
      store.setState({ sidebarTab })
      schedulePersistence()
    },
    setMode(next) {
      store.setState(prev => ({ mode: typeof next === "function" ? next(prev.mode) : next }))
      schedulePersistence()
    },
    setSplitWidth(width) {
      const clamped = Math.max(240, Math.min(640, Math.round(width)))
      store.setState({ splitWidth: clamped })
      schedulePersistence()
    },
    setWrapCode(next) {
      store.setState(prev => ({ wrapCode: typeof next === "function" ? next(prev.wrapCode) : next }))
      schedulePersistence()
    },
    flushPersistence,
    dispose() {
      flushPersistence()
    },
  }
}
