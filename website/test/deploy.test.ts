import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { SITE_URL } from "../src/lib/site-meta"

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8")

interface HeaderRule { readonly pattern: string; readonly headers: readonly string[] }

function parseHeaders(source: string): HeaderRule[] {
  const rules: { pattern: string; headers: string[] }[] = []
  for (const line of source.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue
    if (/^\s/.test(line)) rules.at(-1)!.headers.push(line.trim())
    else rules.push({ pattern: line.trim(), headers: [] })
  }
  return rules
}

/** URL patterns that let a browser reuse a file without asking the server first. */
function unrevalidated(rules: readonly HeaderRule[]): string[] {
  return rules
    .filter(rule => rule.headers.some(header => /^cache-control:.*(max-age=[1-9]|stale-while-revalidate)/i.test(header)))
    .map(rule => rule.pattern)
}

test("GS-5: only content-hashed files are cached without revalidation", () => {
  expect(unrevalidated(parseHeaders(read("public/_headers")))).toEqual(["/sdk/chunks/*"])
  expect(read("scripts/build-sdk.ts")).toContain('chunkFileNames: "chunks/[name]-[hash].js"')
  // The rule that shipped before: an entry reused for a day requests chunks the next deploy removed.
  expect(unrevalidated(parseHeaders("/sdk/*\n  Cache-Control: public, max-age=3600"))).toEqual(["/sdk/*"])
})

test("GS-6: the deployed host is the one the site calls itself", () => {
  const routes = [...read("wrangler.jsonc").matchAll(/"pattern":\s*"([^"]+)"/g)].map(match => match[1])
  expect(routes).toEqual([new URL(SITE_URL).host])
  expect(read("public/llms.txt")).toContain(`Website: ${SITE_URL}/docs/`)
  expect(read("astro.config.mjs")).toContain("site: SITE_URL")
})
