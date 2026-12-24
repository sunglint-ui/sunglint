import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, posix, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export interface DocSidebarMeta {
  readonly label?: string
  readonly order?: number
  readonly hidden?: boolean
}

export interface DocFileNode {
  readonly kind: "file"
  readonly slug: string
  readonly title: string
  readonly description?: string
  readonly label: string
  readonly order: number
  readonly hidden: boolean
}

export interface DocGroupNode {
  readonly kind: "group"
  readonly dir: string
  readonly label: string
  readonly order: number
  readonly items: readonly DocTreeNode[]
}

export type DocTreeNode = DocFileNode | DocGroupNode

export type StarlightSidebarItem =
  | { label: string; slug: string }
  | { label: string; items: StarlightSidebarItem[] }

interface ChapterConfig {
  readonly label: string
  readonly dir: string
  /** Optional root doc slug included before scanning `dir` (e.g. `"docs"` for Getting Started). */
  readonly includeRootSlug?: string
}

export const CHAPTER_ORDER: readonly ChapterConfig[] = [
  { label: "Getting Started", dir: "getting-started", includeRootSlug: "docs" },
  { label: "Reactive", dir: "reactive" },
  { label: "Text", dir: "text" },
  { label: "Rendering", dir: "rendering" },
  { label: "Layout", dir: "layout" },
  { label: "Styling & Materials", dir: "styling" },
  { label: "Interaction", dir: "interaction" },
  { label: "Animation", dir: "animation" },
  { label: "Accessibility", dir: "accessibility" },
  { label: "Headless Primitives", dir: "primitives" },
  { label: "Components", dir: "components" },
  { label: "Audio", dir: "audio" },
  { label: "Testing", dir: "testing" },
  { label: "App & Host", dir: "app-host" },
  { label: "Distribute", dir: "distribute" },
]

const defaultDocsRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)), "docs")

function isMarkdown(name: string): boolean {
  return (name.endsWith(".md") || name.endsWith(".mdx")) && !name.startsWith("_")
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseInlineObject(raw: string): Record<string, string> {
  const inner = raw.trim().slice(1, -1)
  const out: Record<string, string> = {}
  for (const part of inner.split(",")) {
    const colon = part.indexOf(":")
    if (colon === -1) continue
    const key = part.slice(0, colon).trim()
    const value = unquote(part.slice(colon + 1))
    if (key) out[key] = value
  }
  return out
}

function parseFrontmatter(content: string): {
  readonly title?: string
  readonly description?: string
  readonly sidebar: DocSidebarMeta
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) return { sidebar: {} }
  const lines = match[1].split(/\r?\n/)
  let title: string | undefined
  let description: string | undefined
  let sidebarLabel: string | undefined
  let sidebarOrder: number | undefined
  let sidebarHidden = false
  let inSidebar = false

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue
    const indent = line.length - line.trimStart().length
    const trimmed = line.trim()

    if (indent === 0) {
      inSidebar = false
      const colon = trimmed.indexOf(":")
      if (colon === -1) continue
      const key = trimmed.slice(0, colon).trim()
      const rawVal = trimmed.slice(colon + 1).trim()
      if (key === "title") title = unquote(rawVal)
      else if (key === "description") description = unquote(rawVal)
      else if (key === "sidebar") {
        if (rawVal.startsWith("{") && rawVal.endsWith("}")) {
          const obj = parseInlineObject(rawVal)
          if (obj.label) sidebarLabel = obj.label
          if (obj.order !== undefined && Number.isFinite(Number(obj.order))) {
            sidebarOrder = Number(obj.order)
          }
          if (obj.hidden === "true") sidebarHidden = true
        } else {
          inSidebar = true
        }
      }
    } else if (inSidebar) {
      const colon = trimmed.indexOf(":")
      if (colon === -1) continue
      const key = trimmed.slice(0, colon).trim()
      const val = unquote(trimmed.slice(colon + 1))
      if (key === "label") sidebarLabel = val
      else if (key === "order" && Number.isFinite(Number(val))) sidebarOrder = Number(val)
      else if (key === "hidden") sidebarHidden = val === "true"
    }
  }

  return {
    title,
    description,
    sidebar: { label: sidebarLabel, order: sidebarOrder, hidden: sidebarHidden },
  }
}

export function slugFromRelPath(relPath: string): string {
  const clean = relPath
    .replace(/\\/g, "/")
    .replace(/(?:^|\/)index\.(md|mdx)$/, "")
    .replace(/\.(md|mdx)$/, "")
  return clean ? `docs/${clean}` : "docs"
}

function prettifyName(name: string): string {
  return name
    .replace(/^\d+[-_]/, "")
    .split(/[-_]/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

function readCategoryMeta(dirPath: string): { readonly label?: string; readonly order?: number } {
  const metaPath = join(dirPath, "_category.json")
  if (!existsSync(metaPath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as { label?: unknown; order?: unknown }
    return {
      label: typeof parsed.label === "string" ? parsed.label : undefined,
      order: typeof parsed.order === "number" && Number.isFinite(parsed.order) ? parsed.order : undefined,
    }
  } catch {
    return {}
  }
}

function compareNodes(a: DocTreeNode, b: DocTreeNode): number {
  if (a.order !== b.order) return a.order - b.order
  return a.label.localeCompare(b.label)
}

function scanDirectory(docsRoot: string, relDir: string): readonly DocTreeNode[] {
  const absDir = join(docsRoot, relDir)
  if (!existsSync(absDir)) return []
  const dirents = readdirSync(absDir, { withFileTypes: true })
  const hasMultipleEntries =
    dirents.filter(d => (d.isFile() && isMarkdown(d.name)) || (d.isDirectory() && !d.name.startsWith("_"))).length > 1

  const nodes: DocTreeNode[] = []
  for (const entry of dirents) {
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue
    const relPath = relDir ? posix.join(relDir, entry.name) : entry.name
    if (entry.isFile() && isMarkdown(entry.name)) {
      const parsed = parseFrontmatter(readFileSync(join(docsRoot, relPath), "utf8"))
      if (parsed.sidebar.hidden) continue
      const isIndex = /^index\.(md|mdx)$/.test(entry.name)
      const slug = slugFromRelPath(relPath)
      const fallbackTitle = isIndex ? prettifyName(posix.basename(relDir) || "Docs") : prettifyName(entry.name.replace(/\.(md|mdx)$/, ""))
      const title = parsed.title || fallbackTitle
      const label = parsed.sidebar.label ?? (isIndex && hasMultipleEntries ? "Overview" : title)
      const order = parsed.sidebar.order ?? (isIndex ? 0 : 1000)
      nodes.push({ kind: "file", slug, title, description: parsed.description, label, order, hidden: false })
    } else if (entry.isDirectory()) {
      const subItems = scanDirectory(docsRoot, relPath)
      if (subItems.length === 0) continue
      const meta = readCategoryMeta(join(docsRoot, relPath))
      const minChildOrder = Math.min(...subItems.map(item => item.order))
      nodes.push({
        kind: "group",
        dir: relPath,
        label: meta.label ?? prettifyName(entry.name),
        order: meta.order ?? minChildOrder,
        items: subItems,
      })
    }
  }

  return nodes.sort(compareNodes)
}

function toStarlightItems(nodes: readonly DocTreeNode[]): StarlightSidebarItem[] {
  return nodes.map(node =>
    node.kind === "file"
      ? { label: node.label, slug: node.slug }
      : { label: node.label, items: toStarlightItems(node.items) },
  )
}

export function flattenDocFiles(nodes: readonly DocTreeNode[]): readonly DocFileNode[] {
  const out: DocFileNode[] = []
  for (const node of nodes) {
    if (node.kind === "file") out.push(node)
    else out.push(...flattenDocFiles(node.items))
  }
  return out
}

export interface BuiltDocChapter {
  readonly label: string
  readonly dir: string
  readonly items: readonly DocTreeNode[]
}

export function buildDocsTree(docsRoot: string = defaultDocsRoot): readonly BuiltDocChapter[] {
  const rootDirents = existsSync(docsRoot) ? readdirSync(docsRoot, { withFileTypes: true }) : []
  const topFiles = new Map<string, DocFileNode>()
  const knownDirs = new Set<string>()

  for (const entry of rootDirents) {
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue
    if (entry.isFile() && isMarkdown(entry.name)) {
      const parsed = parseFrontmatter(readFileSync(join(docsRoot, entry.name), "utf8"))
      if (parsed.sidebar.hidden) continue
      const slug = slugFromRelPath(entry.name)
      const title = parsed.title || prettifyName(entry.name.replace(/\.(md|mdx)$/, ""))
      topFiles.set(slug, {
        kind: "file",
        slug,
        title,
        description: parsed.description,
        label: parsed.sidebar.label ?? title,
        order: parsed.sidebar.order ?? (slug === "docs" ? 0 : 1000),
        hidden: false,
      })
    }
  }

  const chapters: BuiltDocChapter[] = []
  const consumedRootSlugs = new Set<string>()

  for (const cfg of CHAPTER_ORDER) {
    knownDirs.add(cfg.dir)
    const items: DocTreeNode[] = []
    if (cfg.includeRootSlug) {
      const rootNode = topFiles.get(cfg.includeRootSlug)
      if (rootNode) {
        items.push(rootNode)
        consumedRootSlugs.add(rootNode.slug)
      }
    }
    const dirItems = scanDirectory(docsRoot, cfg.dir)
    items.push(...dirItems)
    if (items.length > 0) {
      chapters.push({ label: cfg.label, dir: cfg.dir, items })
    }
  }

  // Automatically pick up any new top-level folders or root markdown files added later.
  const extraDirs = rootDirents
    .filter(d => d.isDirectory() && !d.name.startsWith(".") && !d.name.startsWith("_") && !knownDirs.has(d.name))
    .sort((a, b) => a.name.localeCompare(b.name))
  for (const dir of extraDirs) {
    const dirItems = scanDirectory(docsRoot, dir.name)
    if (dirItems.length === 0) continue
    const meta = readCategoryMeta(join(docsRoot, dir.name))
    chapters.push({ label: meta.label ?? prettifyName(dir.name), dir: dir.name, items: dirItems })
  }

  const extraFiles = [...topFiles.values()]
    .filter(f => !consumedRootSlugs.has(f.slug))
    .sort(compareNodes)
  if (extraFiles.length > 0) {
    chapters.push({ label: "Reference", dir: "", items: extraFiles })
  }

  return chapters
}

export function getStarlightSidebar(docsRoot: string = defaultDocsRoot): StarlightSidebarItem[] {
  return buildDocsTree(docsRoot).map(chapter => ({
    label: chapter.label,
    items: toStarlightItems(chapter.items),
  }))
}
