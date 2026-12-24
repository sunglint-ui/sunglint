/** Checks that every address inside the built site leads to a file of it, below the path the site is served at. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { SITE_URL } from "../src/lib/site-meta.ts"

const attributes = /<[a-z][^>]*?\s(?:href|src)="([^"]*)"|\burl\(["']?([^"')]+)["']?\)/g
const imports = /\bimport\("([^"]+)"\)/g

export function brokenAddresses(dist: string, site: string): string[] {
  const root = new URL(site.replace(/\/?$/, "/"))
  const files = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter(name => /\.(html|css)$|^[^/]+\.js$/.test(name))
  const broken = new Set<string>()
  for (const name of files) {
    const page = new URL(relative(dist, join(dist, name)).split(sep).join("/").replace(/(^|\/)index\.html$/, "$1"), root)
    // Code samples are text, not addresses of the page. The error page is not at an address of its own, but names one.
    const text = readFileSync(join(dist, name), "utf8")
      .replace(/<script type="text\/sunglint-tsx">[\s\S]*?<\/script>/g, "")
      .replace(name === "404.html" ? /<link rel="canonical"[^>]*>/ : "", "")
    const code = name.endsWith(".html") ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]).join("\n") : text
    const found = [...text.matchAll(attributes), ...code.matchAll(imports)].map(match => match[1] ?? match[2])
    for (const encoded of found) {
      const address = encoded.replaceAll("&amp;", "&")
      if (!URL.canParse(address, page)) { broken.add(`${name}: ${address}`); continue }
      const target = new URL(address, page)
      if (target.origin !== root.origin) continue
      const path = target.pathname.startsWith(root.pathname) && join(dist, decodeURIComponent(target.pathname.slice(root.pathname.length)))
      if (!path || !existsSync(path) || (statSync(path).isDirectory() && !existsSync(join(path, "index.html")))) broken.add(`${name}: ${address}`)
    }
  }
  return [...broken]
}

if (import.meta.main) {
  const broken = brokenAddresses(fileURLToPath(new URL("../dist", import.meta.url)), SITE_URL)
  if (broken.length) {
    console.error(`[verify-links] ${broken.length} address(es) lead nowhere:\n${broken.slice(0, 40).join("\n")}`)
    process.exit(1)
  }
  console.log("[verify-links] Every address inside the site leads to one of its files.")
}
