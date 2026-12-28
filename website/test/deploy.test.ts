import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { brokenAddresses } from "../scripts/verify-links"
import { REPO_URL, SITE_URL } from "../src/lib/site-meta"

let dist: string
beforeEach(() => { dist = mkdtempSync(join(tmpdir(), "sunglint-site-")) })
afterEach(() => rmSync(dist, { recursive: true, force: true }))

function build(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dist, name)), { recursive: true })
    writeFileSync(join(dist, name), text)
  }
}

test("GS-6: an address inside the site stays below its path and leads to a file", () => {
  build({ "index.html": "", "docs/index.html": "", "docs/a/index.html": "", "empty/note.txt": "", "icon.svg": "" })
  const works = ["", "docs/", "docs/a/", "docs/a/#part", "docs/?q=1", "icon.svg"]
  const fails = ["docs/b/", "empty/", "icon.png"]
  for (const site of ["https://example.com/app", "https://example.com", "https://example.com/a/b/"]) {
    const base = new URL(site).pathname.replace(/\/$/, "")
    for (const page of ["index.html", "docs/a/index.html"]) {
      const check = (address: string) => {
        build({ [page]: `<a href="${address}">x</a>` })
        return brokenAddresses(dist, site).length === 0
      }
      const up = "../".repeat(page.split("/").length - 1) || "./"
      for (const path of works) expect([site, page, path, check(`${base}/${path}`), check(up + path)]).toEqual([site, page, path, true, true])
      for (const path of fails) expect([site, page, path, check(`${base}/${path}`), check(up + path)]).toEqual([site, page, path, false, false])
      // Without the path of the site, an address leaves it.
      if (base) expect(check("/docs/")).toBe(false)
      expect(check("https://elsewhere.com/docs/b/")).toBe(true)
      build({ [page]: `<script type="module">import("${up}gone.js")</script>` })
      expect(brokenAddresses(dist, site)).toEqual([`${page}: ${up}gone.js`])
      build({ [page]: `<code>import("${up}gone.js")</code>` })
      expect(brokenAddresses(dist, site)).toEqual([])
      build({ [page]: "" })
    }
  }
})

test("GS-6: the site calls itself what GitHub Pages serves", () => {
  const [, owner, repository] = new URL(REPO_URL).pathname.split("/")
  expect(SITE_URL).toBe(`https://${owner}.github.io/${repository}`)
  const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8")
  expect(read("public/llms.txt")).toContain(`Website: ${SITE_URL}/docs/`)
  // The packages and the README of a new project send people to the site.
  const manifests = readdirSync(fileURLToPath(new URL("../../packages", import.meta.url)))
    .map(name => `../packages/${name}/package.json`).filter(path => existsSync(fileURLToPath(new URL(`../${path}`, import.meta.url))))
  for (const manifest of manifests.map(path => JSON.parse(read(path))).filter(entry => !entry.private)) {
    expect([manifest.name, manifest.homepage]).toEqual([manifest.name, `${SITE_URL}/`])
  }
  expect(read("../packages/cli/src/init.mjs")).toContain(`[Sunglint](${SITE_URL}/)`)
})

// Counterexample: the documented page imported a package name, which no browser resolves, and the hosted script drew nothing until it was called.
test("GC-10: the documented page runs from one hosted script, which registers its element", () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8")
  const tag = `<script type="module" src="${SITE_URL}/sdk/sunglint-live.js"></script>`
  const page = read("../docs/app-host/_examples/web-sunglint-live-embed.html")
  expect(page).toStartWith(tag)
  expect(page.slice(0, page.indexOf("<sunglint-live"))).not.toContain("import ")
  expect(read("public/llms.txt")).toContain(tag)
  expect(read("scripts/build-sdk.ts")).toContain('"sunglint-live": resolve(websiteRoot, "src/live-sdk.ts")')
  expect(read("src/live-sdk.ts")).toMatch(/^registerSunglintLiveElement\(\)$/m)
})

test("GS-6: landing page loads showcase via BASE bootstrap so /sunglint without trailing slash works", () => {
  const indexAstro = readFileSync(fileURLToPath(new URL("../src/pages/index.astro", import.meta.url)), "utf8")
  expect(indexAstro).not.toMatch(/import\(\s*["']\.\/sdk\//)
  expect(indexAstro).toContain("`${BASE}/sunglint-showcase-bootstrap.js`")
  const bootstrap = readFileSync(fileURLToPath(new URL("../public/sunglint-showcase-bootstrap.js", import.meta.url)), "utf8")
  expect(bootstrap).toContain('import("./sdk/desktop-showcase.js")')
})
