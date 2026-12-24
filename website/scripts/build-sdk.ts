import { copyFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { sunglintSolidCompiler } from "../../packages/compiler/src/vite.ts"

const websiteRoot = fileURLToPath(new URL("..", import.meta.url))
const repoRoot = resolve(websiteRoot, "..")
const liveRoot = resolve(repoRoot, "packages/live")
const outDir = resolve(websiteRoot, "public/sdk")
const vitePath = Bun.resolveSync("vite", liveRoot)
const { build, defaultClientConditions } = await import(pathToFileURL(vitePath).href)

await build({
  root: liveRoot,
  configFile: false,
  logLevel: "info",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  resolve: {
    alias: [
      { find: /^@sunglint\/ui\/compiler-runtime$/, replacement: resolve(repoRoot, "packages/ui/src/compiler-runtime.ts") },
      { find: /^@sunglint\/ui\/host$/, replacement: resolve(repoRoot, "packages/ui/src/host.ts") },
      { find: /^@sunglint\/ui$/, replacement: resolve(repoRoot, "packages/ui/src/index.ts") },
      { find: /^@sunglint\/tailwind\/runtime$/, replacement: resolve(repoRoot, "packages/tailwind/src/runtime.ts") },
      { find: /^@sunglint\/tailwind\/browser$/, replacement: resolve(repoRoot, "packages/tailwind/src/browser.ts") },
      { find: /^@sunglint\/tailwind$/, replacement: resolve(repoRoot, "packages/tailwind/src/index.ts") },
      { find: /^@sunglint\/components\/fsm$/, replacement: resolve(repoRoot, "packages/components/src/fsm/index.ts") },
      { find: /^@sunglint\/components\/markdown\/parser$/, replacement: resolve(repoRoot, "packages/components/src/markdown/parser.ts") },
      { find: /^@sunglint\/components\/markdown\/view$/, replacement: resolve(repoRoot, "packages/components/src/markdown/view.tsx") },
      { find: /^@sunglint\/components$/, replacement: resolve(repoRoot, "packages/components/src/index.ts") },
      { find: /^@sunglint\/desktop-simulator$/, replacement: resolve(websiteRoot, "src/desktop-simulator/index.ts") },
      { find: /^@sunglint\/example-markdown\/web$/, replacement: resolve(repoRoot, "examples/markdown/src/web.tsx") },
      { find: /^@sunglint\/example-chart\/web$/, replacement: resolve(repoRoot, "examples/chart/src/web.tsx") },
      { find: /^@sunglint\/example-gantt\/web$/, replacement: resolve(repoRoot, "examples/gantt/src/web.tsx") },
      { find: /^@sunglint\/example-player\/web$/, replacement: resolve(repoRoot, "examples/player/src/web.tsx") },
      { find: /^@sunglint\/example-shader-studio\/web$/, replacement: resolve(repoRoot, "examples/shader-studio/src/web.tsx") },
      { find: /^@sunglint\/example-sysmon\/web$/, replacement: resolve(repoRoot, "examples/sysmon/src/web.tsx") },
      { find: /^@sunglint\/ui\/wasm$/, replacement: resolve(repoRoot, "packages/ui/wasm/sunglint-scene-core.wasm") },
      { find: /^@sunglint\/web\/webgl2-shaders$/, replacement: resolve(repoRoot, "packages/web/src/render/webgl2-shaders.ts") },
      { find: /^@sunglint\/web\/embed$/, replacement: resolve(repoRoot, "packages/web/src/host/embed.ts") },
      { find: /^@sunglint\/web\/wasm$/, replacement: resolve(repoRoot, "packages/ui/wasm/sunglint-scene-core.wasm") },
      { find: /^@sunglint\/web$/, replacement: resolve(repoRoot, "packages/web/src/index.ts") },
    ],
  },
  environments: {
    client: {
      resolve: {
        conditions: [...defaultClientConditions, "worker"],
      },
    },
  },
  plugins: [sunglintSolidCompiler()],
  // Chunks and workers load from beside the entry, wherever the site is served.
  base: "./",
  build: {
    outDir,
    emptyOutDir: true,
    target: "es2022",
    // Maps embed the full source, so only `bun run dev` asks for them.
    sourcemap: process.argv.includes("--sourcemap"),
    minify: true,
    lib: {
      entry: {
        "sunglint-design": resolve(websiteRoot, "src/design-shell.ts"),
        "sunglint-live": resolve(liveRoot, "src/web.ts"),
        "sunglint-tailwind": resolve(repoRoot, "packages/tailwind/src/browser.ts"),
        "desktop-showcase": resolve(websiteRoot, "src/desktop-showcase.ts"),
      },
      formats: ["es"],
    },
    rolldownOptions: {
      output: {
        chunkFileNames: "chunks/[name]-[hash].js",
        entryFileNames: "[name].js",
      },
    },
  },
})

copyFileSync(
  resolve(repoRoot, "packages/ui/wasm/sunglint-scene-core.wasm"),
  resolve(outDir, "sunglint-scene-core.wasm"),
)
