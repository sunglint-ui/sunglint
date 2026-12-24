import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { buildGithubBlobUrl } from "../lib/api-docs"

interface MdastNode {
  type: string
  lang?: string | null
  meta?: string | null
  value?: string
  url?: string
  title?: string | null
  children?: MdastNode[]
}

interface VFileLike {
  path?: string
  history?: string[]
}

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)))
const LIVE_LANGUAGES = new Set(["sunglint", "sunglint-tsx"])
const LIVE_CAPABLE_LANGUAGES = new Set(["tsx", "jsx", "typescript", "ts", ...LIVE_LANGUAGES])

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

function escapeScriptBody(source: string): string {
  return source.replace(/<\/(script)/gi, "<\\/$1")
}

export interface ParsedFence {
  live: boolean
  example: boolean
  mode: "preview" | "split" | "code"
  profile: "docs" | "generative"
  height?: number
  padding?: number
  title?: string
  group?: string
  tab?: string
  src?: string
  llms?: "include" | "skip"
  /** Consecutive static examples sharing this name render side by side. */
  compare?: string
}

const EXAMPLE_EXTENSIONS = new Set([".tsx", ".ts", ".html", ".css", ".json", ".toml", ".sh"])

export function parseFence(lang?: string | null, meta?: string | null): ParsedFence {
  const normalizedLang = lang?.trim().toLowerCase() || undefined
  let live = normalizedLang !== undefined && LIVE_LANGUAGES.has(normalizedLang)
  let example = false
  let mode: ParsedFence["mode"] = "split"
  let profile: ParsedFence["profile"] = "docs"
  let height: number | undefined
  let padding: number | undefined
  let title: string | undefined
  let group: string | undefined
  let tab: string | undefined
  let src: string | undefined
  let llms: ParsedFence["llms"] | undefined
  let compare: string | undefined

  if (meta) {
    const pattern = /([A-Za-z_][\w-]*)(?:=(?:"([^"]*)"|'([^']*)'|(\S+)))?/g
    let match: RegExpExecArray | null
    while ((match = pattern.exec(meta))) {
      const key = match[1].toLowerCase()
      const value = match[2] ?? match[3] ?? match[4]
      if (key === "live" || key === "preview" || key === "runnable") {
        if (!normalizedLang || LIVE_CAPABLE_LANGUAGES.has(normalizedLang)) live = true
      } else if (key === "example" || key === "code") {
        example = true
      } else if (key === "mode" && (value === "preview" || value === "split" || value === "code")) {
        mode = value
      } else if (key === "profile" && (value === "docs" || value === "generative")) {
        profile = value
      } else if (key === "height" && value !== undefined) {
        const n = Number(value)
        if (Number.isFinite(n) && n > 0) height = n
      } else if (key === "padding" && value !== undefined) {
        const n = Number(value)
        if (Number.isFinite(n) && n >= 0) padding = n
      } else if (key === "title" && value !== undefined) {
        title = value
      } else if (key === "group" && value !== undefined) {
        group = value
      } else if (key === "tab" && value !== undefined) {
        tab = value
      } else if (key === "compare" && value !== undefined) {
        compare = value
      } else if (key === "src" && value !== undefined) {
        src = value
      } else if (key === "llms" && (value === "include" || value === "skip")) {
        llms = value
      }
    }
  }

  return { live, example, mode, profile, height, padding, title, group, tab, src, llms, compare }
}

function linkText(node: MdastNode): string {
  if (typeof node.value === "string") return node.value
  return (node.children ?? []).map(linkText).join("")
}

export function resolveExternalLiveDemo(
  src: string,
  markdownFilePath?: string,
): { code: string; relPath: string; githubUrl: string } {
  if (!markdownFilePath) {
    throw new Error(`[remark-sunglint-live] Cannot resolve external demo "${src}" without a source Markdown file path.`)
  }
  const absPath = resolve(dirname(markdownFilePath), src)
  if (!existsSync(absPath)) {
    throw new Error(`[remark-sunglint-live] Missing external demo file "${src}" (referenced in ${markdownFilePath}).`)
  }
  const relPath = relative(repoRoot, absPath).split(/[\\/]/).join("/")
  return {
    code: readFileSync(absPath, "utf8"),
    relPath,
    githubUrl: buildGithubBlobUrl(relPath),
  }
}

interface LiveEntry {
  fence: ParsedFence
  code: string
  sourceFileName?: string
  githubUrl?: string
}

function extractLiveEntry(node: MdastNode, markdownFilePath?: string): LiveEntry | undefined {
  if (node.type === "code") {
    const fence = parseFence(node.lang, node.meta)
    if (!fence.live) return undefined
    if (fence.src) {
      const resolved = resolveExternalLiveDemo(fence.src, markdownFilePath)
      return {
        fence,
        code: resolved.code,
        sourceFileName: basename(resolved.relPath),
        githubUrl: resolved.githubUrl,
      }
    }
    return { fence, code: node.value ?? "" }
  }

  if (node.type === "paragraph" && node.children?.length === 1) {
    const child = node.children[0]
    if (
      child.type === "link" &&
      typeof child.url === "string" &&
      !child.url.startsWith("http://") &&
      !child.url.startsWith("https://") &&
      child.url.endsWith(".tsx") &&
      typeof child.title === "string"
    ) {
      const fence = parseFence("tsx", child.title)
      if (!fence.live) return undefined
      const label = linkText(child).trim()
      if (!fence.title && label) fence.title = label
      const resolved = resolveExternalLiveDemo(child.url, markdownFilePath)
      return {
        fence,
        code: resolved.code,
        sourceFileName: basename(resolved.relPath),
        githubUrl: resolved.githubUrl,
      }
    }
  }

  return undefined
}

function buildLiveElement(fence: ParsedFence, rawCode: string, extraClass = "not-content sunglint-live-block"): string {
  const attrs = [
    `class="${extraClass}"`,
    `profile="${fence.profile}"`,
    `mode="${fence.mode}"`,
  ]
  if (fence.title) attrs.push(`title="${escapeHtmlAttr(fence.title)}"`)
  if (fence.padding !== undefined) attrs.push(`padding="${fence.padding}"`)
  if (fence.height !== undefined) attrs.push(`height="${fence.height}px"`)
  else attrs.push('auto-height="true"')
  const code = escapeScriptBody(rawCode.trim())
  return `<sunglint-live ${attrs.join(" ")}><script type="text/sunglint-tsx">\n${code}\n</script></sunglint-live>`
}

function renderSourceBadge(entry: LiveEntry): string {
  if (!entry.githubUrl || !entry.sourceFileName) return ""
  return `<a class="sunglint-live-source" href="${escapeHtmlAttr(entry.githubUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtmlText(entry.sourceFileName)} ↗</a>`
}

function renderStaticExampleCodeNode(
  node: MdastNode,
  markdownFilePath?: string,
): MdastNode[] | undefined {
  if (node.type !== "paragraph" || node.children?.length !== 1) return undefined
  const child = node.children[0]
  if (
    child.type !== "link" ||
    typeof child.url !== "string" ||
    child.url.startsWith("http://") ||
    child.url.startsWith("https://") ||
    typeof child.title !== "string"
  ) {
    return undefined
  }
  const extMatch = child.url.match(/\.[a-z0-9]+$/i)
  const ext = extMatch?.[0].toLowerCase()
  if (!ext || !EXAMPLE_EXTENSIONS.has(ext)) return undefined
  const fence = parseFence(ext.slice(1), child.title)
  if (!fence.example || fence.live) return undefined

  const resolved = resolveExternalLiveDemo(child.url, markdownFilePath)
  const label = linkText(child).trim() || basename(resolved.relPath)
  const codeNode: MdastNode = {
    type: "code",
    lang: ext.slice(1),
    meta: `title="${label.replaceAll('"', '\\"')}"`,
    value: resolved.code.trimEnd(),
  }
  const badgeNode: MdastNode = {
    type: "html",
    value: `<div class="not-content sunglint-live-source-row"><a class="sunglint-live-source" href="${escapeHtmlAttr(resolved.githubUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtmlText(basename(resolved.relPath))} ↗</a></div>`,
  }
  return [codeNode, badgeNode]
}

function compareGroup(node: MdastNode | undefined): string | undefined {
  const link = node?.type === "paragraph" && node.children?.length === 1 ? node.children[0] : undefined
  return link?.type === "link" && link.title ? parseFence(undefined, link.title).compare : undefined
}

function visit(node: MdastNode, markdownFilePath?: string): void {
  if (!node.children) return
  const out: MdastNode[] = []
  let i = 0
  while (i < node.children.length) {
    const child = node.children[i]
    const compare = compareGroup(child)
    if (compare) {
      const columns: MdastNode[][] = []
      while (compareGroup(node.children[i]) === compare) {
        const column = renderStaticExampleCodeNode(node.children[i], markdownFilePath)
        if (!column) break
        columns.push(column)
        i++
      }
      if (columns.length > 0) {
        out.push({ type: "html", value: `<div class="sunglint-compare" data-compare="${escapeHtmlAttr(compare)}">` })
        for (const column of columns) {
          out.push({ type: "html", value: '<div class="sunglint-compare-column">' }, ...column, { type: "html", value: "</div>" })
        }
        out.push({ type: "html", value: "</div>" })
        continue
      }
    }
    const staticNodes = renderStaticExampleCodeNode(child, markdownFilePath)
    if (staticNodes) {
      out.push(...staticNodes)
      i++
      continue
    }
    const entry = extractLiveEntry(child, markdownFilePath)
    if (entry) {
      if (entry.fence.group) {
        const groupName = entry.fence.group
        const entries: LiveEntry[] = [entry]
        let j = i + 1
        while (j < node.children.length) {
          const nextEntry = extractLiveEntry(node.children[j], markdownFilePath)
          if (!nextEntry || nextEntry.fence.group !== groupName) break
          entries.push(nextEntry)
          j++
        }

        const first = entries[0]
        const buttons = entries
          .map((item, idx) => {
            const label = item.fence.tab ?? item.fence.title ?? `Example ${idx + 1}`
            return `<button type="button" class="sunglint-live-tab" role="tab" aria-selected="${idx === 0 ? "true" : "false"}" data-tab-index="${idx}">${escapeHtmlText(label)}</button>`
          })
          .join("")

        const templates = entries
          .slice(1)
          .map((item, offset) => {
            const idx = offset + 1
            const metaAttrs = [`data-live-tab="${idx}"`]
            if (item.fence.title) metaAttrs.push(`data-title="${escapeHtmlAttr(item.fence.title)}"`)
            if (item.fence.padding !== undefined) metaAttrs.push(`data-padding="${item.fence.padding}"`)
            if (item.fence.height !== undefined) metaAttrs.push(`data-height="${item.fence.height}px"`)
            if (item.githubUrl) metaAttrs.push(`data-source-url="${escapeHtmlAttr(item.githubUrl)}"`)
            if (item.sourceFileName) metaAttrs.push(`data-source-name="${escapeHtmlAttr(item.sourceFileName)}"`)
            const code = escapeScriptBody(item.code.trim())
            return `<template ${metaAttrs.join(" ")}><script type="text/sunglint-tsx">\n${code}\n</script></template>`
          })
          .join("")

        const firstTitle = first.fence.title ?? first.fence.tab ?? "Live Preview"
        const liveHtml = buildLiveElement({ ...first.fence, title: firstTitle }, first.code, "sunglint-live-block sunglint-live-in-tabs")
        const sourceLink = renderSourceBadge(first)
        const tabHeader = sourceLink
          ? `<div class="sunglint-live-tabheader"><div class="sunglint-live-tabbar" role="tablist">${buttons}</div>${sourceLink}</div>`
          : `<div class="sunglint-live-tabbar" role="tablist">${buttons}</div>`
        out.push({
          type: "html",
          value: `<div class="not-content sunglint-live-tabs" data-live-group="${escapeHtmlAttr(groupName)}">${tabHeader}${liveHtml}${templates}</div>`,
        })
        i = j
        continue
      }

      const liveHtml = buildLiveElement(entry.fence, entry.code)
      const sourceLink = renderSourceBadge(entry)
      out.push({
        type: "html",
        value: sourceLink
          ? `<div class="not-content sunglint-live-sourced">${liveHtml}<div class="sunglint-live-source-row">${sourceLink}</div></div>`
          : liveHtml,
      })
      i++
      continue
    }

    visit(child, markdownFilePath)
    out.push(child)
    i++
  }
  node.children = out
}

/**
 * Remark plugin that transforms Markdown fenced live blocks and standalone `.tsx` demo links
 * (`[Label](./_demos/foo.tsx "live ...")` or ```` ```tsx live src="./_demos/foo.tsx" ````)
 * into `<sunglint-live>` custom elements at build time.
 */
export function remarkSunglintLive() {
  return (tree: MdastNode, file?: VFileLike) => {
    const markdownFilePath = file?.history?.[0] ?? file?.path
    visit(tree, markdownFilePath)
  }
}
