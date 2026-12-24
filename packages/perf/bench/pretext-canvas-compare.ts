/**
 * Browser apples-to-apples comparison on `text-column-reflow`:
 *   Pure `@chenglou/pretext` + HTML5 Canvas 2D (full / culled / visible-only)
 *   vs Sunglint Web (`@sunglint/web` + WASM `sunglint-scene-core` + WebGPU)
 *
 * Run:
 *   bun packages/perf/bench/pretext-canvas-compare.ts
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createSunglintSolidPlugin } from "../../compiler/src/bun-plugin"

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const WASM_PATH = resolve(import.meta.dir, "../../ui/wasm/sunglint-scene-core.wasm")
const ENTRY_PATH = resolve(import.meta.dir, "pretext-canvas-browser.tsx")

const HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; background: #fff; overflow: hidden; }
    canvas { display: block; width: 800px; height: 600px; position: fixed; top: 0; left: 0; }
  </style>
</head>
<body>
  <canvas id="canvas2d"></canvas>
  <canvas id="canvasSunglint"></canvas>
  <script type="module" src="/app.js"></script>
</body>
</html>`

async function main() {
  const build = await Bun.build({
    entrypoints: [ENTRY_PATH],
    target: "browser",
    format: "esm",
    minify: false,
    sourcemap: "inline",
    plugins: [createSunglintSolidPlugin()],
  })
  if (!build.success) {
    for (const log of build.logs) console.error(log)
    throw new Error("Failed to bundle browser benchmark")
  }
  const appJs = await build.outputs[0]!.text()
  const wasmBytes = readFileSync(WASM_PATH)

  let resolveResult!: (value: unknown) => void
  let rejectResult!: (reason: unknown) => void
  const resultPromise = new Promise<unknown>((resolve, reject) => {
    resolveResult = resolve
    rejectResult = reject
  })

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      const crossOriginHeaders = {
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "require-corp",
      }
      if (url.pathname === "/") {
        return new Response(HTML, { headers: { ...crossOriginHeaders, "content-type": "text/html; charset=utf-8" } })
      }
      if (url.pathname === "/app.js") {
        return new Response(appJs, { headers: { ...crossOriginHeaders, "content-type": "application/javascript; charset=utf-8" } })
      }
      if (url.pathname === "/sunglint-scene-core.wasm") {
        return new Response(wasmBytes, { headers: { ...crossOriginHeaders, "content-type": "application/wasm" } })
      }
      if (url.pathname === "/log" && req.method === "POST") {
        const body = await req.json()
        console.error("[browser]", JSON.stringify(body))
        return new Response("ok")
      }
      if (url.pathname === "/result" && req.method === "POST") {
        const body = await req.json()
        resolveResult(body)
        return new Response("ok")
      }
      if (url.pathname === "/error" && req.method === "POST") {
        const body = await req.json()
        rejectResult(new Error(`Browser error: ${JSON.stringify(body)}`))
        return new Response("ok")
      }
      return new Response("not found", { status: 404 })
    },
  })

  const profileDir = mkdtempSync(join(tmpdir(), "sunglint-pretext-bench-"))
  const url = `http://127.0.0.1:${server.port}/`
  const chrome = Bun.spawn(
    [
      CHROME_PATH,
      "--headless=new",
      "--use-gl=angle",
      "--use-angle=metal",
      "--enable-unsafe-webgpu",
      "--force-device-scale-factor=2",
      "--window-size=900,700",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      `--user-data-dir=${profileDir}`,
      url,
    ],
    { stdout: "ignore", stderr: "pipe" },
  )

  const timeout = setTimeout(() => {
    rejectResult(new Error("Timed out waiting for Chrome benchmark result (90s)"))
  }, 90_000)

  try {
    const result = await resultPromise
    clearTimeout(timeout)
    console.log(JSON.stringify(result, null, 2))
  } finally {
    clearTimeout(timeout)
    chrome.kill()
    await chrome.exited.catch(() => {})
    server.stop(true)
    rmSync(profileDir, { recursive: true, force: true })
  }
}

await main()
