import { expect, test } from "bun:test"
import { ImageCache, Observation, UrlResources, type DecodedImage } from "../src/host"

const url = (name: string) => "https://assets.example/" + name

function fakeClock() {
  let now = Date.UTC(2026, 0, 1)
  let timer: { deadline: number; callback: () => void } | undefined
  return {
    now: () => now,
    get deadline() { return timer?.deadline },
    schedule(delayMs: number, callback: () => void) {
      const next = { deadline: now + delayMs, callback }
      timer = next
      return () => { if (timer === next) timer = undefined }
    },
    advance(ms: number) {
      now += ms
      if (!timer || timer.deadline > now) return
      const { callback } = timer
      timer = undefined
      callback()
    },
  }
}

test("shared URL downloads stay active until their final lease and queued releases never start a request", async () => {
  const started: string[] = []
  let cancelled = 0
  const resources = new UrlResources((href) => {
    started.push(href)
    let reject!: (error: unknown) => void
    const response = new Promise<Response>((_, fail) => { reject = fail })
    return {
      response,
      cancel() {
        cancelled++
        reject(new Error("aborted"))
      },
    }
  }, { maxConcurrent: 1, maxEntries: 2 })
  try {
    const first = resources.acquire(url("slow"))
    const second = resources.acquire(url("slow"))
    const queued = resources.acquire(url("queued"))
    const waiting = queued.ready
    expect(started).toEqual([url("slow")])
    expect(() => resources.acquire(url("overflow"))).toThrow("entry limit")
    queued.release()
    await expect(waiting).rejects.toThrow("cancelled")

    const done = second.ready
    first.release()
    expect(cancelled).toBe(0)
    second.release()
    second.release()
    await expect(done).rejects.toThrow("aborted")
    expect(cancelled).toBe(1)

    const next = resources.acquire(url("next"))
    expect(started).toEqual([url("slow"), url("next")])
    resources.dispose()
    await expect(next.ready).rejects.toThrow("aborted")
    next.release()
  } finally {
    resources.dispose()
  }
})

test("a second lease can join an uncached download after the headers arrive", async () => {
  let requests = 0
  let body!: ReadableStreamDefaultController<Uint8Array>
  let reading!: () => void
  const beganReading = new Promise<void>(resolve => { reading = resolve })
  const resources = new UrlResources(() => {
    requests++
    if (requests > 1) {
      return { response: Promise.resolve(new Response(Uint8Array.of(7))), cancel() {} }
    }
    const stream = new ReadableStream<Uint8Array>({ start(controller) { body = controller } })
    return {
      response: Promise.resolve({
        ok: true, status: 200, headers: new Headers(),
        body: {
          getReader() {
            reading()
            return stream.getReader()
          },
          cancel: () => stream.cancel(),
        },
      }),
      cancel() { body.error(new Error("aborted")) },
    }
  })
  try {
    const first = resources.acquire(url("slow-body"))
    await beganReading
    const second = resources.acquire(url("slow-body"))
    expect(requests).toBe(1)
    body.enqueue(Uint8Array.of(7))
    body.close()
    expect(await second.ready).toBe(await first.ready)
    first.release()
    second.release()

    const again = resources.acquire(url("slow-body"))
    await again.ready
    again.release()
    expect(requests).toBe(2)
  } finally {
    resources.dispose()
  }
})

test("oversized HTTP headers and streamed bodies are rejected and their reservations are returned", async () => {
  let cancelled = 0
  const resources = new UrlResources((href) => ({
    response: Promise.resolve(href.endsWith("/header")
      ? new Response(new Uint8Array(1), { headers: { "content-length": "9" } })
      : href.endsWith("/stream")
        ? new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(5))
            controller.enqueue(new Uint8Array(4))
            controller.close()
          },
        }))
        : new Response(new Uint8Array(8))),
    cancel() { cancelled++ },
  }), { maxResourceBytes: 8, maxBytes: 8 })
  try {
    for (const name of ["header", "stream"]) {
      const lease = resources.acquire(url(name))
      await expect(lease.ready).rejects.toThrow("byte limit")
      lease.release()
    }
    expect(cancelled).toBe(2)
    const valid = resources.acquire(url("fits"))
    expect((await valid.ready).bytes.byteLength).toBe(8)
    valid.release()
  } finally {
    resources.dispose()
  }
})

test("the byte budget includes temporary copies, evicts idle entries, and preserves pinned bytes", async () => {
  const requested: string[] = []
  const resources = new UrlResources((href) => {
    requested.push(href)
    return {
      response: Promise.resolve(new Response(Uint8Array.of(1, 2, 3, 4), {
        headers: { "cache-control": "max-age=60" },
      })),
      cancel() {},
    }
  }, { maxResourceBytes: 8, maxBytes: 12 })
  try {
    const first = resources.acquire(url("pinned"))
    const pinned = await first.ready
    first.reserve(4)
    const second = resources.acquire(url("idle"))
    await second.ready

    const rejected = resources.acquire(url("overflow"))
    await expect(rejected.ready).rejects.toThrow("byte budget")
    rejected.release()
    second.release()

    const fits = resources.acquire(url("overflow"))
    expect((await fits.ready).bytes).toEqual(pinned.bytes)
    fits.release()
    first.release()

    const warm = resources.acquire(url("pinned"))
    expect(await warm.ready).toBe(pinned)
    warm.release()
    const replaced = resources.acquire(url("idle"))
    await replaced.ready
    replaced.release()
    expect(requested.filter(href => href === url("idle"))).toHaveLength(2)
    expect(requested.filter(href => href === url("pinned"))).toHaveLength(1)
  } finally {
    resources.dispose()
  }
})

test("HTTP reuse respects freshness, cache directives, variants, and explicit version changes", async () => {
  const requests: { href: string; reload: boolean }[] = []
  const resources = new UrlResources((href, reload) => {
    requests.push({ href, reload })
    const headers: Record<string, string> = { "cache-control": "max-age=60" }
    if (href.endsWith("/private")) headers["cache-control"] += ", NO-STORE"
    if (href.endsWith("/varies")) headers.vary = "Accept-Language"
    if (href.endsWith("/stale")) headers.age = "60"
    return { response: Promise.resolve(new Response(Uint8Array.of(7), { headers })), cancel() {} }
  })
  async function load(name: string, version?: number) {
    const lease = resources.acquire(url(name), version)
    const data = await lease.ready
    expect(data.bytes[0]).toBe(7)
    lease.release()
    return data.reuseUntil
  }
  try {
    expect(await load("fresh")).toBeGreaterThan(Date.now())
    await load("fresh")
    await load("fresh", 1)
    await load("fresh", 1)
    expect(requests.map(request => request.reload)).toEqual([false, true])
    for (const name of ["private", "varies", "stale"]) {
      expect(await load(name)).toBe(0)
      expect(await load(name)).toBe(0)
      expect(requests.filter(request => request.href === url(name))).toHaveLength(2)
    }
  } finally {
    resources.dispose()
  }
})

test("fresh HTTP bytes expire without acquiring another resource", async () => {
  const clock = fakeClock()
  const headers = {
    date: new Date(clock.now()).toUTCString(),
    "last-modified": new Date(clock.now() - 600_000).toUTCString(),
  }
  let downloads = 0
  const resources = new UrlResources(() => {
    downloads++
    return { response: Promise.resolve(new Response(Uint8Array.of(7), { headers })), cancel() {} }
  }, { maxIdleMs: 10 }, clock)
  try {
    const first = resources.acquire(url("heuristic"))
    const resource = await first.ready
    expect(resource.reuseUntil).toBe(clock.now() + 60_000)
    expect(clock.deadline).toBeUndefined()
    first.release()
    expect(clock.deadline).toBe(clock.now() + 10)
    const warm = resources.acquire(url("heuristic"))
    expect(await warm.ready).toBe(resource)
    warm.release()
    expect(downloads).toBe(1)
    clock.advance(10)
    expect(clock.deadline).toBeUndefined()
    const expired = resources.acquire(url("heuristic"))
    expect(await expired.ready).not.toBe(resource)
    expect(downloads).toBe(2)
    expired.release()
    expect(clock.deadline).toBeDefined()
    resources.dispose()
    expect(clock.deadline).toBeUndefined()
  } finally {
    resources.dispose()
  }
})

test("remote image pruning cancels unused loads and disposes late decoder results", () => {
  const cache = new ImageCache(8192, () => {})
  let finish!: (image: DecodedImage) => void
  let cancelled = 0
  let disposed = 0
  try {
    const asset = cache.get(url("image"), false, (complete, maxPixelSize) => {
      expect(maxPixelSize).toBe(4096)
      finish = complete
      return () => { cancelled++ }
    }, { remote: true })
    asset.references++
    cache.prune()
    expect(cancelled).toBe(0)

    asset.references--
    cache.prune()
    expect(cancelled).toBe(1)
    finish({ width: 1, height: 1, upload: () => 1, dispose() { disposed++ } })
    expect(disposed).toBe(1)
  } finally {
    cache.dispose()
  }
})

test("idle remote textures survive remounts and expire independently of frames", () => {
  const clock = fakeClock()
  let uploads = 0
  let loads = 0
  let decodedReleases = 0
  const released: number[] = []
  const cache = new ImageCache(8192, id => released.push(id), clock)
  const box = { x: 0, y: 0, width: 1, height: 1 }
  const image = (name: string, reuseUntil: number = Infinity) =>
    cache.get(url(name), false, finish => {
      loads++
      finish({
        width: 1, height: 1, reuseUntil,
        upload: () => ++uploads,
        dispose() { decodedReleases++ },
      })
    }, { remote: true })

  try {
    const original = image("image")
    original.references++
    const first = original.acquire(box, "fill", 1)
    if (typeof first === "string") throw new Error(first)
    expect(decodedReleases).toBe(1)
    original.references--
    cache.prune()
    expect(clock.deadline).toBeUndefined()
    first.texture.references--
    cache.prune()
    expect(clock.deadline).toBe(clock.now() + 60_000)

    clock.advance(59_000)
    expect(image("image")).toBe(original)
    original.references++
    const remounted = original.acquire(box, "fill", 1)
    if (typeof remounted === "string") throw new Error(remounted)
    expect(remounted.texture).toBe(first.texture)
    expect([loads, uploads]).toEqual([1, 1])

    original.references--
    remounted.texture.references--
    cache.prune()
    expect(clock.deadline).toBe(clock.now() + 60_000)

    const short = image("short", clock.now() + 10)
    const second = short.acquire(box, "fill", 1)
    if (typeof second === "string") throw new Error(second)
    second.texture.references--
    const noStore = image("no-store", 0).acquire(box, "fill", 1)
    if (typeof noStore === "string") throw new Error(noStore)
    noStore.texture.references--
    cache.prune()
    expect(released).toEqual([noStore.texture.id])
    expect(clock.deadline).toBe(clock.now() + 10)

    clock.advance(10)
    expect(released).toEqual([noStore.texture.id, second.texture.id])
    clock.advance(59_990)
    expect(released).toEqual([noStore.texture.id, second.texture.id, first.texture.id])
    expect(clock.deadline).toBeUndefined()
    expect(image("image")).not.toBe(original)
  } finally {
    cache.dispose()
  }
})

test("invariant Vary headers allow reuse while dynamic Vary headers disable it", async () => {
  const requests: string[] = []
  const resources = new UrlResources((href) => {
    requests.push(href)
    const headers: Record<string, string> = { "cache-control": "max-age=60" }
    if (href.endsWith("/cdn")) headers.vary = "Accept-Encoding, Origin, Accept"
    if (href.endsWith("/star")) headers.vary = "*"
    if (href.endsWith("/cookie")) headers.vary = "Accept-Encoding, Cookie"
    return { response: Promise.resolve(new Response(Uint8Array.of(9), { headers })), cancel() {} }
  })
  async function load(name: string) {
    const lease = resources.acquire(url(name))
    const data = await lease.ready
    lease.release()
    return data.reuseUntil
  }
  try {
    expect(await load("cdn")).toBeGreaterThan(Date.now())
    expect(await load("cdn")).toBeGreaterThan(Date.now())
    expect(requests.filter(href => href === url("cdn"))).toHaveLength(1)

    for (const name of ["star", "cookie"]) {
      expect(await load(name)).toBe(0)
      expect(await load(name)).toBe(0)
      expect(requests.filter(href => href === url(name))).toHaveLength(2)
    }
  } finally {
    resources.dispose()
  }
})

test("URL fragments share one HTTP download and multi-chunk bodies stay within exact byte budgets", async () => {
  const requested: string[] = []
  const resources = new UrlResources((href) => {
    requested.push(href)
    return {
      response: Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Uint8Array.of(1, 2, 3, 4))
          controller.enqueue(Uint8Array.of(5, 6, 7, 8))
          controller.close()
        },
      }), { headers: { "cache-control": "max-age=60" } })),
      cancel() {},
    }
  }, { maxResourceBytes: 8, maxBytes: 8 })
  try {
    const first = resources.acquire(url("sprite.svg#a"))
    const second = resources.acquire(url("sprite.svg#b"))
    const [a, b] = await Promise.all([first.ready, second.ready])
    expect(requested).toEqual([url("sprite.svg")])
    expect(a).toBe(b)
    expect([...a.bytes]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(a.bytes.buffer.byteLength).toBe(8)
    first.release()
    second.release()
  } finally {
    resources.dispose()
  }
})

test("synchronous body.cancel throws still reject the lease cleanly", async () => {
  const resources = new UrlResources(() => ({
    response: Promise.resolve({
      ok: true, status: 200, headers: new Headers(),
      body: {
        getReader() {
          return {
            read: () => Promise.reject(new Error("stream boom")),
            releaseLock() {},
          }
        },
        cancel() { throw new Error("sync cancel boom") },
      },
    }),
    cancel() {},
  }))
  try {
    const lease = resources.acquire(url("broken"))
    await expect(lease.ready).rejects.toThrow("stream boom")
    lease.release()
  } finally {
    resources.dispose()
  }
})

test("remote load bursts queue beyond the concurrency cap and defer when decoded or texture budgets fill", () => {
  const clock = fakeClock()
  let uploads = 0
  let started = 0
  const pending: ((image: DecodedImage) => void)[] = []
  const released: number[] = []
  const cache = new ImageCache(8192, id => released.push(id), clock)
  const box = { x: 0, y: 0, width: 16, height: 16 }
  try {
    // 1) Queueing >64 remote loads stays in "loading" without failing.
    const assets = Array.from({ length: 80 }, (_, index) => {
      const asset = cache.get(url(`grid-${index}`), false, finish => {
        started++
        pending.push(finish)
      }, { remote: true })
      asset.references++
      return asset
    })
    expect(started).toBe(64)
    expect(assets[79]!.acquire(box, "fill", 1)).toBe("loading")
    while (pending.length) pending.shift()!({ width: 1, height: 1, reuseUntil: Infinity, upload: () => ++uploads })
    expect(started).toBe(80)
    for (const asset of assets) {
      asset.references--
      cache.prune()
    }

    // 2) Concurrent decoded burst >64MB defers instead of permanently erroring, then recovers once earlier images upload.
    const largeFinishes: ((image: DecodedImage) => void)[] = []
    let largeLoads = 0
    const burst = Array.from({ length: 4 }, (_, index) => {
      const asset = cache.get(url(`burst-${index}`), false, finish => {
        largeLoads++
        largeFinishes.push(finish)
      }, { remote: true })
      asset.references++
      return asset
    })
    let disposed = 0
    const make20MB = (): DecodedImage => ({
      width: 2560, height: 2048, reuseUntil: Infinity,
      upload: () => ++uploads,
      dispose() { disposed++ },
    })
    // First 3 take 60MB; 4th needs 20MB -> deferred (disposed and retried once #0 uploads & frees decoded bytes).
    for (let i = 0; i < 4; i++) largeFinishes.shift()!(make20MB())
    expect(disposed).toBe(1)
    expect(burst[3]!.acquire(box, "fill", 1)).toBe("loading")
    const tex0 = burst[0]!.acquire(box, "fill", 1)
    expect(typeof tex0).not.toBe("string")
    expect(largeLoads).toBe(5)
    largeFinishes.shift()!(make20MB())
    const tex3 = burst[3]!.acquire(box, "fill", 1)
    expect(typeof tex3).not.toBe("string")
    for (const asset of burst) asset.references--
    if (typeof tex0 !== "string") tex0.texture.references--
    if (typeof tex3 !== "string") tex3.texture.references--
    cache.prune()

    // 3) 4096x4096 remote image coexists with an active icon, and active remote textures >256MB defer & wake on prune.
    const icon = cache.get("local-icon", false, finish => finish({ width: 16, height: 16, upload: () => ++uploads }))
    icon.references++
    const iconSample = icon.acquire(box, "fill", 1)
    expect(typeof iconSample).not.toBe("string")

    const huge = Array.from({ length: 4 }, (_, index) => {
      const asset = cache.get(url(`huge-${index}`), false, finish => finish({
        width: 4096, height: 4096, reuseUntil: Infinity, upload: () => ++uploads,
      }), { remote: true })
      asset.references++
      return asset
    })
    const activeHuge = huge.map(asset => asset.acquire(box, "fill", 1))
    // 4 * 64MB + 1KB > 256MB: first 3 (192MB + 1KB) upload; 4th (256MB + 1KB > 256MB) defers as "loading".
    expect(typeof activeHuge[0]).not.toBe("string")
    expect(typeof activeHuge[1]).not.toBe("string")
    expect(typeof activeHuge[2]).not.toBe("string")
    expect(activeHuge[3]).toBe("loading")
    let woken = 0
    const obs = new Observation(() => { woken++ })
    expect(obs.run(() => huge[3]!.acquire(box, "fill", 1))).toBe("loading")
    // Release one 64MB active texture and prune -> wakes waiting 4th huge image.
    huge[0]!.references--
    if (typeof activeHuge[0] !== "string") activeHuge[0].texture.references--
    cache.prune()
    expect(woken).toBe(1)
    expect(typeof huge[3]!.acquire(box, "fill", 1)).not.toBe("string")
    obs.clear()
  } finally {
    cache.dispose()
  }
})

test("pruning an idle remote texture by GPU budget removes its empty shell and timer immediately", () => {
  const clock = fakeClock()
  let uploads = 0
  const released: number[] = []
  const cache = new ImageCache(8192, id => released.push(id), clock)
  const box = { x: 0, y: 0, width: 16, height: 16 }
  try {
    const first = cache.get(url("first"), false, finish => finish({
      width: 4096, height: 4096, reuseUntil: Infinity, upload: () => ++uploads,
    }), { remote: true })
    const s1 = first.acquire(box, "fill", 1)
    if (typeof s1 === "string") throw new Error(s1)
    s1.texture.references--

    const second = cache.get("local-second", false, finish => finish({
      width: 2048, height: 2048, upload: () => ++uploads,
    }))
    second.references++
    const s2 = second.acquire(box, "fill", 1)
    if (typeof s2 === "string") throw new Error(s2)

    cache.prune()
    expect(released).toEqual([s1.texture.id])
    // `first` lost its only texture during pruneTextures, so no idleRemote timer should remain.
    expect(clock.deadline).toBeUndefined()
  } finally {
    cache.dispose()
  }
})
