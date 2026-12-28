// Host-side Headless Chrome runner for `packages/perf`.
// Bundles `chrome-entry.tsx` once per repo root, serves it alongside `sunglint-scene-core.wasm`,
// and launches an isolated headless Chrome process per scene run.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createSunglintBuildPlugin } from "../../compiler/src/bun-plugin"
import type { SceneResult } from "./run-scene"

export type ChromeBackendMode = "webgpu" | "webgl2"

interface BundleArtifact {
  readonly appJs: string
  readonly wasmBytes: Uint8Array<ArrayBuffer>
}

const bundleCache = new Map<string, BundleArtifact>()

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

export function resolveChromeBinary(): string {
  const envPath = process.env.CHROME_PATH
  if (envPath && existsSync(envPath)) return envPath
  const candidates = process.platform === "darwin"
    ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
      ]
    : process.platform === "linux"
      ? ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"]
      : ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error("Could not find Chrome/Chromium binary. Set CHROME_PATH to your browser executable.")
}

async function getBundleForRoot(root: string): Promise<BundleArtifact> {
  const cached = bundleCache.get(root)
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
    minify: true,
    throw: false,
    plugins: [plugin],
  })
  if (!built.success) {
    const detail = built.logs.map(log => log.message).join("\n")
    throw new Error(`Failed to bundle Chrome perf entry at ${entryPath}:\n${detail}`)
  }
  const rawWasm = readFileSync(wasmPath)
  const wasmBytes = new Uint8Array(rawWasm.byteLength)
  wasmBytes.set(rawWasm)
  const artifact: BundleArtifact = {
    appJs: await built.outputs[0]!.text(),
    wasmBytes,
  }
  bundleCache.set(root, artifact)
  return artifact
}

export async function runChromeSceneProcess(
  root: string,
  scene: string,
  options: { readonly warmup: number; readonly rounds: number; readonly frames: number },
  mode: ChromeBackendMode,
): Promise<SceneResult | { scene: string; error: string }> {
  const chromeBinary = resolveChromeBinary()
  const { appJs, wasmBytes } = await getBundleForRoot(root)

  let resolveResult!: (value: SceneResult | { scene: string; error: string }) => void
  const resultPromise = new Promise<SceneResult | { scene: string; error: string }>(resolve => {
    resolveResult = resolve
  })

  const crossOriginHeaders = {
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
  }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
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
      if (url.pathname === "/result" && req.method === "POST") {
        const body = await req.json() as SceneResult
        resolveResult(body)
        return new Response("ok")
      }
      if (url.pathname === "/error" && req.method === "POST") {
        const body = await req.json() as { scene?: string; error?: string }
        resolveResult({ scene, error: body.error ?? "Unknown browser error" })
        return new Response("ok")
      }
      return new Response("not found", { status: 404 })
    },
  })

  const profileDir = mkdtempSync(join(tmpdir(), "sunglint-perf-chrome-"))
  const query = new URLSearchParams({
    scene,
    warmup: String(options.warmup),
    rounds: String(options.rounds),
    frames: String(options.frames),
    mode,
  })
  const pageUrl = `http://127.0.0.1:${server.port}/?${query.toString()}`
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
    pageUrl,
  ]

  const chrome = Bun.spawn(args, { stdout: "ignore", stderr: "pipe" })
  const timeoutMs = 120_000
  const timeout = setTimeout(() => {
    resolveResult({ scene, error: `Timed out waiting for Chrome (${timeoutMs / 1000}s)` })
  }, timeoutMs)

  // Also resolve early if Chrome exits unexpectedly before posting a result.
  void chrome.exited.then(async code => {
    const stderr = await new Response(chrome.stderr).text().catch(() => "")
    const tail = stderr.trim().split("\n").slice(-6).join("\n")
    resolveResult({ scene, error: `Chrome exited (${code}) before posting result.${tail ? `\n${tail}` : ""}` })
  })

  try {
    return await resultPromise
  } finally {
    clearTimeout(timeout)
    chrome.kill()
    await chrome.exited.catch(() => {})
    server.stop(true)
    rmSync(profileDir, { recursive: true, force: true })
  }
}
