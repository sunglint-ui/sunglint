/**
 * Ambient Bun global for this script (not bundled with the website tsconfig,
 * which only covers src/**). Mirrors the Bun runtime APIs used here.
 */
declare const Bun: {
  resolveSync(specifier: string, paths?: string | URL | readonly (string | URL)[]): string
  file(path: string | URL): { text(): Promise<string>; exists(): Promise<boolean> }
}

import { readdirSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import "../../packages/compiler/src/bun-preload.ts"
import type { Child } from "../../packages/ui/src/index.ts"
import { compileLiveTsx } from "../../packages/compiler/src/browser.ts"
import { getDefaultTailwindCompiler, transformTailwindTsx } from "../../packages/tailwind/src/browser.ts"

const ui = await import("../../packages/ui/src/index.ts")
const uiRuntime = await import("../../packages/ui/src/compiler-runtime.ts")
const components = await import("../../packages/components/src/index.ts")
const tailwind = await import("../../packages/tailwind/src/index.ts")
const tailwindRuntime = await import("../../packages/tailwind/src/runtime.ts")
const { render } = await import("../../packages/testing/src/index.ts")

const websiteRoot = fileURLToPath(new URL("..", import.meta.url))
const liveRoot = resolve(websiteRoot, "../packages/live")
const lucide = await import(Bun.resolveSync("lucide", liveRoot))
const distDir = resolve(websiteRoot, "dist")

function collectHtml(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) collectHtml(full, out)
    else if (entry.endsWith(".html")) out.push(full)
  }
  return out
}

const allowedImports = new Set([
  "@sunglint/ui",
  "@sunglint/ui/compiler-runtime",
  "@sunglint/components",
  "@sunglint/tailwind",
  "@sunglint/tailwind/runtime",
  "lucide",
])

const liveModules: Record<string, unknown> = {
  "@sunglint/ui": ui,
  "@sunglint/ui/compiler-runtime": uiRuntime,
  "@sunglint/components": components,
  "@sunglint/tailwind": tailwind,
  "@sunglint/tailwind/runtime": tailwindRuntime,
  lucide,
}

const tw = await getDefaultTailwindCompiler()
const files = collectHtml(distDir)
let total = 0

for (const file of files) {
  const html = await Bun.file(file).text()
  const rel = relative(websiteRoot, file)
  if (/href="sym:/.test(html) || /data-language="api-props"/.test(html)) {
    console.error(`[verify-snippets] Unresolved sym: link or unrendered api-props block found in ${rel}`)
    process.exit(1)
  }
  let index = 0
  for (const match of html.matchAll(/<script type="text\/sunglint-tsx">([\s\S]*?)<\/script>/g)) {
    index++
    total++
    const raw = match[1].trim()
    const transformed = transformTailwindTsx(raw, tw) ?? raw
    const compiled = compileLiveTsx(transformed, { allowedImports })
    if (!compiled.ok) {
      console.error(`[verify-snippets] Failed to compile ${rel} #${index}:`, compiled.diagnostics)
      process.exit(1)
    }
    try {
      const evaluated = compiled.evaluate(specifier => {
        if (!(specifier in liveModules)) throw new Error(`Unsupported live import: ${specifier}`)
        return liveModules[specifier] as Record<string, unknown>
      })
      if (!evaluated.ok) {
        throw new Error(`${evaluated.diagnostic.stage}: ${evaluated.diagnostic.message}`)
      }
      const root = evaluated.component ?? evaluated.exports.default
      if (typeof root !== "function") {
        throw new Error(`Live snippet must default-export a component function (got ${typeof root}).`)
      }
      const view = render(() => (root as (props: Record<string, never>) => Child)({}), {
        size: { width: 640, height: 360 },
      })
      view.unmount()
    } catch (error) {
      console.error(`[verify-snippets] Runtime mount failed in ${rel} #${index}:`, error)
      process.exit(1)
    }
  }
}

console.log(`[verify-snippets] Verified ${total} live TSX snippet(s) (compile + runtime mount) across ${files.length} HTML file(s).`)

function collectDemoTsx(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) collectDemoTsx(full, out)
    else if (entry.endsWith(".tsx") && full.includes("/_demos/")) out.push(full)
  }
  return out
}

function collectExampleFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) collectExampleFiles(full, out)
    else if (full.includes("/_examples/")) out.push(full)
  }
  return out
}

const docsDir = resolve(websiteRoot, "../docs")
const demoFiles = collectDemoTsx(docsDir)
const exampleFiles = collectExampleFiles(docsDir)

function collectMarkdown(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory() && !entry.startsWith("_")) collectMarkdown(full, out)
    else if ((entry.endsWith(".md") || entry.endsWith(".mdx")) && !entry.startsWith("_")) out.push(full)
  }
  return out
}

const referencedDemos = new Set<string>()
const referencedExamples = new Set<string>()
for (const mdFile of collectMarkdown(docsDir)) {
  const mdText = await Bun.file(mdFile).text()
  const mdDir = resolve(mdFile, "..")
  for (const match of mdText.matchAll(/(?:\]\(|src=["'])(\.[^)"'\s]+\.(?:tsx|ts|html|css|json|toml|sh))(?=[\s)"'])/g)) {
    const target = resolve(mdDir, match[1])
    if (target.includes("/_demos/") && demoFiles.includes(target)) {
      referencedDemos.add(target)
    } else if (target.includes("/_examples/") && exampleFiles.includes(target)) {
      referencedExamples.add(target)
    } else {
      console.error(`[verify-snippets] Broken or misplaced example reference "${match[1]}" in ${relative(docsDir, mdFile)}`)
      process.exit(1)
    }
  }
}

for (const exampleFile of exampleFiles) {
  if (!referencedExamples.has(exampleFile)) {
    console.error(`[verify-snippets] Orphan external example not referenced by any doc: ${relative(docsDir, exampleFile)}`)
    process.exit(1)
  }
}
if (exampleFiles.length > 0) {
  console.log(`[verify-snippets] Verified ${exampleFiles.length} external _examples/* file(s) exist and are referenced by docs.`)
}

for (const demoFile of demoFiles) {
  if (!referencedDemos.has(demoFile)) {
    console.error(`[verify-snippets] Orphan external demo not referenced by any doc: ${relative(docsDir, demoFile)}`)
    process.exit(1)
  }
  const raw = await Bun.file(demoFile).text()
  const transformed = transformTailwindTsx(raw, tw) ?? raw
  const compiled = compileLiveTsx(transformed, { allowedImports })
  if (!compiled.ok) {
    console.error(`[verify-snippets] External demo failed compile guard (${relative(docsDir, demoFile)}):`, compiled.diagnostics)
    process.exit(1)
  }
}
if (demoFiles.length > 0) {
  console.log(`[verify-snippets] Verified ${demoFiles.length} external _demos/*.tsx file(s) obey single-file sandbox imports and doc references.`)
}

const llmsPath = join(distDir, "llms.txt")
const llmsFile = Bun.file(llmsPath)
if (!(await llmsFile.exists())) {
  console.error(`[verify-snippets] Missing generated llms.txt at ${llmsPath}`)
  process.exit(1)
}
const llmsText = await llmsFile.text()
if (
  !llmsText.includes("# Sunglint") ||
  !llmsText.includes("Important notes:") ||
  !llmsText.includes("## Docs") ||
  !llmsText.includes("## Examples") ||
  !llmsText.includes("## Reference") ||
  !llmsText.includes("Base URL: https://github.com/sunglint-ui/sunglint/blob/main/docs/") ||
  llmsText.trim().length < 200
) {
  console.error(`[verify-snippets] Invalid or incomplete static llms.txt (${llmsText.length} bytes)`)
  process.exit(1)
}
// Verify every relative .md doc link in static llms.txt resolves to a real file in docs/.
for (const match of llmsText.matchAll(/\]\(([a-z0-9/_-]+\.md)\)/g)) {
  const target = resolve(docsDir, match[1])
  if (!(await Bun.file(target).exists())) {
    console.error(`[verify-snippets] Broken doc path in llms.txt: ${match[1]}`)
    process.exit(1)
  }
}
if (/bunshell/i.test(llmsText)) {
  console.error("[verify-snippets] Legacy identifier found in generated llms.txt")
  process.exit(1)
}
if (await Bun.file(join(distDir, "llms-full.txt")).exists()) {
  console.error("[verify-snippets] Unexpected llms-full.txt artifact remains in dist/")
  process.exit(1)
}
console.log("[verify-snippets] Verified static llms.txt index and doc paths.")
