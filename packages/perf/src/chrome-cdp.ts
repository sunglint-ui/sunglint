// Zero-dependency Chrome DevTools Protocol (CDP) profiler & trace runner for `packages/perf`.
// Launches headless Chrome with `--remote-debugging-port=0`, runs `chrome-entry.tsx?profile=1`,
// and captures V8 `.cpuprofile` + optional Chrome `.trace.json` + external sourcemap.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createSunglintBuildPlugin } from "../../compiler/src/bun-plugin"
import type { ChromeCpuProfile, ChromeTraceEvent, SunglintProfileMeta } from "./chrome-profile"
import { resolveChromeBinary, type ChromeBackendMode } from "./chrome-runner"

export interface ChromeProfileCaptureOptions {
  readonly scene: string
  readonly mode: ChromeBackendMode
  readonly warmup: number
  readonly frames: number
  readonly intervalUs: number
  readonly captureTrace: boolean
  readonly commit?: string
}

export interface ChromeProfileCaptureResult {
  readonly profile: ChromeCpuProfile
  readonly sourceMapJson?: string
  readonly traceEvents?: readonly ChromeTraceEvent[]
  readonly meta: SunglintProfileMeta
}

interface ProfileBundleArtifact {
  readonly appJs: string
  readonly sourceMapJson?: string
  readonly wasmBytes: Uint8Array<ArrayBuffer>
}

const profileBundleCache = new Map<string, ProfileBundleArtifact>()

const HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; background: #000; overflow: hidden; }
    canvas { display: block; position: fixed; top: 0; left: 0; }
  </style>
</head>
<body>
  <canvas id="sunglint-perf-canvas"></canvas>
  <script type="module" src="/app.js"></script>
</body>
</html>`

async function getProfileBundleForRoot(root: string): Promise<ProfileBundleArtifact> {
  const cached = profileBundleCache.get(root)
  if (cached) return cached
  const entryPath = resolve(root, "packages/perf/src/chrome-entry.tsx")
  const wasmPath = resolve(root, "packages/ui/wasm/sunglint-scene-core.wasm")
  if (!existsSync(wasmPath)) {
    throw new Error(`Missing WASM scene core at ${wasmPath}. Run: bun --filter @sunglint/ui build:wasm`)
  }
  const plugin = await createSunglintBuildPlugin()
  const built = await Bun.build({
    entrypoints: [entryPath],
    target: "browser",
    format: "esm",
    minify: { whitespace: true, syntax: true, identifiers: false },
    sourcemap: "external",
    throw: false,
    plugins: [plugin],
  })
  if (!built.success) {
    const detail = built.logs.map(log => log.message).join("\n")
    throw new Error(`Failed to bundle Chrome profile entry at ${entryPath}:\n${detail}`)
  }
  const jsOut = built.outputs.find(o => o.kind === "entry-point") ?? built.outputs[0]!
  const mapOut = built.outputs.find(o => o.kind === "sourcemap")
  const rawWasm = readFileSync(wasmPath)
  const wasmBytes = new Uint8Array(rawWasm.byteLength)
  wasmBytes.set(rawWasm)
  const artifact: ProfileBundleArtifact = {
    appJs: await jsOut.text(),
    sourceMapJson: mapOut ? await mapOut.text() : undefined,
    wasmBytes,
  }
  profileBundleCache.set(root, artifact)
  return artifact
}

async function readDevToolsWsUrl(stderr: ReadableStream<Uint8Array>, timeoutMs: number): Promise<string> {
  const reader = stderr.getReader()
  const dec = new TextDecoder()
  let buf = ""
  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      const remaining = Math.max(10, deadline - Date.now())
      const step = await Promise.race([
        reader.read(),
        new Promise<{ value: undefined; done: true }>(r => setTimeout(() => r({ value: undefined, done: true }), remaining)),
      ])
      if (step.done) break
      buf += dec.decode(step.value, { stream: true })
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) return m[1]!
    }
  } finally {
    reader.releaseLock()
  }
  throw new Error(`Timed out waiting for Chrome DevTools endpoint.\n${buf.slice(0, 600)}`)
}

interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly message?: string }
}

class MinimalCdpClient {
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>()
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()

  constructor(private readonly ws: WebSocket) {
    ws.onmessage = ev => {
      const msg = JSON.parse(String(ev.data)) as CdpMessage
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(`CDP error: ${msg.error.message ?? JSON.stringify(msg.error)}`))
        else entry.resolve(msg.result ?? {})
      } else if (msg.method) {
        const set = this.listeners.get(msg.method)
        if (set) for (const fn of set) fn(msg.params ?? {})
      }
    }
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      this.pending.set(id, { resolve, reject })
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params }
      this.ws.send(JSON.stringify(payload))
    })
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): () => void {
    let set = this.listeners.get(method)
    if (!set) { set = new Set(); this.listeners.set(method, set) }
    set.add(handler)
    return () => { set?.delete(handler) }
  }

  close(): void {
    for (const entry of this.pending.values()) entry.reject(new Error("CDP connection closed."))
    this.pending.clear()
    this.ws.close()
  }
}

export async function captureChromeProfile(
  root: string,
  options: ChromeProfileCaptureOptions,
): Promise<ChromeProfileCaptureResult> {
  const chromeBinary = resolveChromeBinary()
  const { appJs, sourceMapJson, wasmBytes } = await getProfileBundleForRoot(root)

  const crossOriginHeaders = {
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
  }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/") {
        return new Response(HTML, { headers: { ...crossOriginHeaders, "content-type": "text/html; charset=utf-8" } })
      }
      if (url.pathname === "/app.js") {
        return new Response(appJs, { headers: { ...crossOriginHeaders, "content-type": "application/javascript; charset=utf-8" } })
      }
      if (url.pathname === "/sunglint-scene-core.wasm") {
        return new Response(wasmBytes, { headers: { ...crossOriginHeaders, "content-type": "application/wasm" } })
      }
      return new Response("not found", { status: 404 })
    },
  })

  const profileDir = mkdtempSync(join(tmpdir(), "sunglint-perf-cdp-"))
  const pageUrl = `http://127.0.0.1:${server.port}/?profile=1`
  const args = [
    chromeBinary,
    "--headless=new",
    ...(process.platform === "darwin" ? ["--use-gl=angle", "--use-angle=metal"] : []),
    "--enable-unsafe-webgpu",
    "--force-device-scale-factor=2",
    "--window-size=1440,900",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    `--user-data-dir=${profileDir}`,
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    pageUrl,
  ]

  const chrome = Bun.spawn(args, { stdout: "ignore", stderr: "pipe" })
  let client: MinimalCdpClient | undefined

  try {
    const wsUrl = await readDevToolsWsUrl(chrome.stderr, 15_000)
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve()
      ws.onerror = () => reject(new Error(`Failed to open CDP WebSocket: ${wsUrl}`))
    })
    client = new MinimalCdpClient(ws)

    let targetId = ""
    for (let i = 0; i < 100; i++) {
      const res = await client.send("Target.getTargets")
      const infos = (res.targetInfos as { targetId: string; type: string; url: string }[] | undefined) ?? []
      const page = infos.find(t => t.type === "page" && t.url.includes(`127.0.0.1:${server.port}`))
      if (page) { targetId = page.targetId; break }
      await Bun.sleep(50)
    }
    if (!targetId) throw new Error("Could not find Chrome page target for profiling.")

    const attached = await client.send("Target.attachToTarget", { targetId, flatten: true })
    const sessionId = String(attached.sessionId)

    const evalPage = async <T = unknown>(expression: string, awaitPromise = false): Promise<T> => {
      const res = await client!.send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true }, sessionId)
      const exc = res.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined
      if (exc) throw new Error(exc.exception?.description ?? exc.text ?? "Browser evaluation error")
      return (res.result as { value?: T } | undefined)?.value as T
    }

    await client.send("Runtime.enable", {}, sessionId)
    await client.send("Profiler.enable", {}, sessionId)
    await client.send("Profiler.setSamplingInterval", { interval: Math.max(10, options.intervalUs | 0) }, sessionId)

    let ready = false
    for (let i = 0; i < 200; i++) {
      ready = await evalPage<boolean>("Boolean(window.__sunglintPerfReady)")
      if (ready) break
      await Bun.sleep(50)
    }
    if (!ready) throw new Error("Timed out waiting for Chrome profile bridge to load.")

    const device = await evalPage<string>(
      `window.__sunglintPerfSetup(${JSON.stringify(options.scene)}, ${options.warmup}, ${JSON.stringify(options.mode)})`,
      true,
    )

    const traceEvents: ChromeTraceEvent[] = []
    let traceDonePromise: Promise<void> | undefined
    let offData: (() => void) | undefined
    let offComplete: (() => void) | undefined

    if (options.captureTrace) {
      let resolveTrace!: () => void
      traceDonePromise = new Promise<void>(r => { resolveTrace = r })
      offData = client.on("Tracing.dataCollected", params => {
        const chunk = params.value as ChromeTraceEvent[] | undefined
        if (chunk) traceEvents.push(...chunk)
      })
      offComplete = client.on("Tracing.tracingComplete", () => resolveTrace())
      await client.send("Tracing.start", {
        transferMode: "ReportEvents",
        categories: [
          "v8.execute",
          "disabled-by-default-v8.gc",
          "blink.user_timing",
          "devtools.timeline",
        ].join(","),
      })
    }

    await client.send("Profiler.start", {}, sessionId)
    const runSummary = await evalPage<{
      avgMsPerFrame: number
      frames: number
      device: string
      phasesMs: Record<string, number>
    }>(`window.__sunglintPerfRun(${options.frames}, ${options.captureTrace ? "true" : "false"})`)
    const stopRes = await client.send("Profiler.stop", {}, sessionId)

    if (options.captureTrace) {
      await client.send("Tracing.end")
      await Promise.race([traceDonePromise, Bun.sleep(10_000)])
      offData?.()
      offComplete?.()
    }

    await evalPage("window.__sunglintPerfCleanup()", true)

    const rawProfile = stopRes.profile as ChromeCpuProfile
    const meta: SunglintProfileMeta = {
      scene: options.scene,
      backend: options.mode === "webgl2" ? "chrome-webgl2" : "chrome",
      frames: runSummary.frames,
      avgMsPerFrame: runSummary.avgMsPerFrame,
      commit: options.commit,
      phasesMs: runSummary.phasesMs,
    }
    const profile: ChromeCpuProfile = {
      ...rawProfile,
      sunglintMeta: meta,
    }
    return {
      profile,
      sourceMapJson,
      traceEvents: options.captureTrace ? traceEvents : undefined,
      meta: { ...meta, backend: `${meta.backend} (${device})` },
    }
  } finally {
    client?.close()
    chrome.kill()
    await chrome.exited.catch(() => {})
    server.stop(true)
    rmSync(profileDir, { recursive: true, force: true })
  }
}
