import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { build, defaultClientConditions } from "vite"
import { sunglintSolidCompiler } from "@sunglint/compiler/vite"

const root = fileURLToPath(new URL("..", import.meta.url))
const args = process.argv.slice(2)
let outDir = resolve(root, "dist/sdk")
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out" && args[i + 1]) {
    outDir = resolve(process.cwd(), args[++i])
  }
}

await build({
  root,
  configFile: false,
  logLevel: "info",
  // PostCSS checks this on a syntax error. Library builds otherwise leave it to the host.
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  environments: {
    client: {
      resolve: {
        conditions: [...defaultClientConditions, "worker"],
      },
    },
  },
  plugins: [sunglintSolidCompiler()],
  build: {
    outDir,
    emptyOutDir: true,
    target: "es2022",
    sourcemap: true,
    minify: true,
    lib: {
      entry: {
        "sunglint-live": resolve(root, "src/web.ts"),
        "sunglint-live-core": resolve(root, "src/index.ts"),
        "sunglint-compiler": resolve(root, "../compiler/src/browser.ts"),
        "sunglint-tailwind": resolve(root, "../tailwind/src/browser.ts"),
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
