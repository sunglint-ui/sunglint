import { CacheExpiry, wallClock, type CacheClock } from "./cache-expiry"
import type { Key } from "./views"

interface ResponseBody {
  getReader(): {
    read(): PromiseLike<{ done: true; value?: Uint8Array } | { done: false; value: Uint8Array }>
    releaseLock(): void
  }
  cancel(): PromiseLike<void>
}

interface UrlResponse {
  readonly ok: boolean
  readonly status: number
  readonly type?: string
  readonly headers: { get(name: string): string | null }
  readonly body: ResponseBody | null
}

export type OpenUrl = (href: string, reload: boolean, timeoutMs: number) => {
  readonly response: PromiseLike<UrlResponse>
  cancel(): void
}

interface UrlResource {
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly contentType: string
  /** Latest time to reuse a derived resource. Infinity leaves the idle timeout to its owner. */
  readonly reuseUntil: number
}

export interface UrlResourceLease {
  readonly ready: Promise<UrlResource>
  /** Account for an encoded copy that will be freed with the lease (for example a Web Blob). */
  reserve(bytes: number): void
  release(): void
}

interface UrlResourceLimits {
  maxResourceBytes: number
  maxBytes: number
  maxEntries: number
  maxConcurrent: number
  maxIdleMs: number
  timeoutMs: number
}

const defaults: UrlResourceLimits = {
  maxResourceBytes: 16 * 1024 * 1024,
  maxBytes: 64 * 1024 * 1024,
  maxEntries: 512,
  maxConcurrent: 6,
  maxIdleMs: 60_000,
  timeoutMs: 30_000,
}

/** Request headers that stay constant across uniform UrlResources fetches within a process/origin. */
const invariantVaryHeaders = new Set(["accept-encoding", "accept", "origin", "user-agent"])

function hasDynamicVary(vary: string | null): boolean {
  if (!vary) return false
  for (const field of vary.split(",")) {
    const name = field.trim().toLowerCase()
    if (name && !invariantVaryHeaders.has(name)) return true
  }
  return false
}

interface Entry {
  readonly key: string
  readonly href: string
  readonly reload: boolean
  readonly ready: Promise<UrlResource>
  resolve(value: UrlResource): void
  reject(error: unknown): void
  phase: "queued" | "loading" | "ready"
  references: number
  bytes: number
  expiresAt: number
  cancelled?: boolean
  cancel?: () => void
}

function freshnessLifetime(response: UrlResponse, controls: readonly string[], date: number): number | undefined {
  const ages = controls.filter(value => /^max-age\s*(?:=|$)/.test(value))
  if (ages.length) {
    const match = ages.length === 1 && /^max-age\s*=\s*(\d+|"\d+")$/.exec(ages[0]!)
    const seconds = match ? Number(match[1]!.replaceAll('"', "")) : 0
    return Number.isSafeInteger(seconds) ? Math.min(seconds, 3_153_600_000) * 1000 : 0
  }
  const expires = response.headers.get("expires")
  if (expires !== null) return Math.max(0, Date.parse(expires) - date) || 0
  const modified = Date.parse(response.headers.get("last-modified") ?? "")
  if (response.status === 200 && Number.isFinite(modified) && modified <= date) {
    return Math.min(86_400_000, (date - modified) / 10)
  }
}

function cachePolicy(response: UrlResponse, maxIdleMs: number, startedAt: number, now: number) {
  const controls = response.headers.get("cache-control")?.toLowerCase().split(",").map(value => value.trim()) ?? []
  if (hasDynamicVary(response.headers.get("vary")) || controls.some(value => /^(?:no-store|no-cache)(?:\s*=|$)/.test(value))) {
    return { shareWhileLoading: false, expiresAt: 0, reuseUntil: 0 }
  }
  const rawAge = Number(response.headers.get("age") ?? 0)
  const age = Number.isFinite(rawAge) ? Math.max(0, rawAge) : 0
  const sentAt = Date.parse(response.headers.get("date") ?? "")
  const date = Number.isFinite(sentAt) ? sentAt : now
  const lifetime = freshnessLifetime(response, controls, date)
  let reuseUntil = 0
  if (lifetime !== undefined) {
    const elapsed = Math.max(Math.max(0, now - startedAt) + age * 1000, now - date)
    if (lifetime > elapsed) reuseUntil = now + lifetime - elapsed
  } else if (response.status === 200 && !controls.includes("must-revalidate")) {
    // A derived resource can still use its owner's idle lifetime.
    reuseUntil = Infinity
  }
  // CORS may hide Vary. Let the browser manage reuse of cross-origin HTTP bytes.
  const expiresAt = response.type !== "cors" && lifetime !== undefined ? Math.min(now + maxIdleMs, reuseUntil) : 0
  return { shareWhileLoading: true, expiresAt, reuseUntil }
}

/** App-owned, bounded storage for HTTP(S) bodies and their in-flight downloads. */
export class UrlResources {
  private readonly limits: UrlResourceLimits
  private readonly entries = new Set<Entry>()
  private readonly shared = new Map<string, Entry>()
  private readonly pending = new Set<Entry>()
  private readonly idle = new Set<Entry>()
  private readonly expiry: CacheExpiry
  private running = 0
  private bytes = 0
  private disposed = false

  constructor(
    private readonly open: OpenUrl,
    limits: Partial<UrlResourceLimits> = {},
    private readonly clock: CacheClock = wallClock,
  ) {
    this.expiry = new CacheExpiry(clock, () => this.pruneExpired(clock.now()))
    this.limits = { ...defaults, ...limits }
    for (const [key, value] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(value) || value < (key === "maxIdleMs" ? 0 : 1)) {
        throw new RangeError("Invalid URL resource limit: " + key)
      }
    }
  }

  acquire(href: string, version?: Key): UrlResourceLease {
    if (this.disposed) throw new Error("The URL resource store has been disposed.")
    if (!/^https?:\/\//i.test(href)) throw new TypeError("A URL resource requires HTTP or HTTPS.")
    const hash = href.indexOf("#")
    const requestHref = hash === -1 ? href : href.slice(0, hash)
    const now = this.clock.now()
    this.pruneExpired(now)
    const key = JSON.stringify([requestHref, version])
    let entry = this.shared.get(key)
    if (entry?.phase === "ready" && entry.expiresAt <= now) {
      this.unshare(entry)
      if (entry.references === 0) this.discard(entry)
      entry = undefined
    }
    if (!entry) {
      while (this.entries.size >= this.limits.maxEntries && this.evictIdle()) {}
      if (this.entries.size >= this.limits.maxEntries) throw new RangeError("The URL resource entry limit is full.")
      let resolve!: Entry["resolve"]
      let reject!: Entry["reject"]
      const ready = new Promise<UrlResource>((yes, no) => { resolve = yes; reject = no })
      void ready.catch(() => {})
      entry = {
        key, href: requestHref, reload: version !== undefined, ready, resolve, reject,
        phase: "queued", references: 0, bytes: 0, expiresAt: 0,
      }
      this.entries.add(entry)
      this.shared.set(key, entry)
      this.pending.add(entry)
    }
    this.idle.delete(entry)
    entry.references++
    this.pump()

    let held: Entry | undefined = entry
    let copies = 0
    return {
      get ready() {
        if (!held) throw new Error("The URL resource lease has been released.")
        return held.ready
      },
      reserve: bytes => {
        if (!held || held.phase !== "ready" || this.disposed || !this.entries.has(held)) {
          throw new Error("A ready URL resource lease is required.")
        }
        if (!Number.isSafeInteger(bytes) || bytes < 0) throw new RangeError("Invalid URL resource reservation.")
        this.reserve(held, bytes)
        copies += bytes
      },
      release: () => {
        if (!held) return
        const released = held
        held = undefined
        if (this.entries.has(released)) this.free(released, copies)
        if (--released.references !== 0) return
        const now = this.clock.now()
        if (this.shared.get(released.key) === released && released.expiresAt > now) {
          this.idle.add(released)
          this.pruneExpired(now)
        } else this.discard(released)
      },
    }
  }

  private unshare(entry: Entry): void {
    if (this.shared.get(entry.key) === entry) this.shared.delete(entry.key)
  }

  private discard(entry: Entry): void {
    this.unshare(entry)
    this.idle.delete(entry)
    if (entry.phase === "loading") {
      if (!entry.cancelled) {
        entry.cancelled = true
        try { entry.cancel?.() } catch {}
      }
      return
    }
    if (this.pending.delete(entry)) entry.reject(new Error("The URL request was cancelled."))
    if (this.entries.delete(entry)) this.free(entry, entry.bytes)
  }

  private pruneExpired(now: number): void {
    let next = Infinity
    for (const entry of this.idle) {
      if (entry.expiresAt <= now) this.discard(entry)
      else next = Math.min(next, entry.expiresAt)
    }
    this.expiry.update(next)
  }

  private evictIdle(): boolean {
    const oldest = this.idle.values().next().value
    if (!oldest) return false
    this.discard(oldest)
    return true
  }

  private reserve(entry: Entry, bytes: number): void {
    while (this.bytes + bytes > this.limits.maxBytes && this.evictIdle()) {}
    if (this.bytes + bytes > this.limits.maxBytes) throw new RangeError("The URL resource byte budget is full.")
    this.bytes += bytes
    entry.bytes += bytes
  }

  private free(entry: Entry, bytes: number): void {
    this.bytes -= bytes
    entry.bytes -= bytes
  }

  private pump(): void {
    if (this.disposed) return
    while (this.running < this.limits.maxConcurrent) {
      const next = this.pending.values().next().value
      if (!next) break
      this.pending.delete(next)
      next.phase = "loading"
      this.running++
      void this.load(next)
    }
  }

  private async load(entry: Entry): Promise<void> {
    let response: UrlResponse | undefined
    let success = false
    try {
      const startedAt = this.clock.now()
      const request = this.open(entry.href, entry.reload, this.limits.timeoutMs)
      entry.cancel = () => request.cancel()
      response = await request.response
      if (entry.cancelled) throw new Error("The URL request was cancelled.")
      if (!response.ok) throw new Error("URL request failed with status " + response.status + ".")
      if (Number(response.headers.get("content-length")) > this.limits.maxResourceBytes) {
        throw new RangeError("The URL resource exceeds its byte limit.")
      }
      const policy = cachePolicy(response, this.limits.maxIdleMs, startedAt, this.clock.now())
      if (!policy.shareWhileLoading) this.unshare(entry)
      const bytes = await this.readBody(entry, response.body)
      if (entry.cancelled) throw new Error("The URL request was cancelled.")
      if (policy.expiresAt <= this.clock.now()) this.unshare(entry)
      entry.expiresAt = policy.expiresAt
      success = true
      entry.resolve({
        bytes,
        contentType: response.headers.get("content-type") ?? "",
        reuseUntil: policy.reuseUntil,
      })
    } catch (error) {
      if (!entry.cancelled) {
        try { entry.cancel?.() } catch {}
      }
      if (response?.body) {
        try { void Promise.resolve(response.body.cancel()).catch(() => {}) } catch {}
      }
      entry.reject(error)
    } finally {
      entry.phase = "ready"
      entry.cancel = undefined
      this.running--
      if (!success || entry.cancelled || entry.references === 0) this.discard(entry)
      this.pump()
    }
  }

  private async readBody(entry: Entry, body: ResponseBody | null): Promise<Uint8Array<ArrayBuffer>> {
    if (!body) return new Uint8Array(0)
    const reader = body.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let length = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (entry.cancelled) throw new Error("The URL request was cancelled.")
        if (done) break
        if (value.byteLength === 0) continue
        const nextLength = length + value.byteLength
        if (nextLength > this.limits.maxResourceBytes) throw new RangeError("The URL resource exceeds its byte limit.")
        this.reserve(entry, value.byteLength)
        const compact = value.byteOffset === 0 && value.byteLength === value.buffer.byteLength &&
          value.buffer instanceof ArrayBuffer
          ? (value as Uint8Array<ArrayBuffer>)
          : value.slice()
        chunks.push(compact)
        length = nextLength
      }
      if (chunks.length === 0) return new Uint8Array(0)
      if (chunks.length === 1) return chunks[0]!
      const data = new Uint8Array(length)
      let offset = 0
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i]!
        data.set(chunk, offset)
        offset += chunk.byteLength
        chunks[i] = undefined!
      }
      return data
    } finally {
      reader.releaseLock()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.expiry.clear()
    for (const entry of this.entries) this.discard(entry)
  }
}
