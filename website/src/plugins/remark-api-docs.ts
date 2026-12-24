import { getApiDocsIndex, type ApiPropField, type ApiSymbolDoc } from "../lib/api-docs"

interface MdastNode {
  type: string
  lang?: string | null
  meta?: string | null
  value?: string
  url?: string
  title?: string | null
  children?: MdastNode[]
  data?: {
    hProperties?: Record<string, unknown>
  }
}

interface VFileLike {
  path?: string
  history?: string[]
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function formatInlineMarkdown(text: string): string {
  const escaped = escapeHtml(text)
  return escaped.replace(/`([^`]+)`/g, "<code>$1</code>")
}

function parseMeta(meta?: string | null): { title?: string; exclude: Set<string>; inlineSpecs: string[] } {
  const exclude = new Set<string>()
  const inlineSpecs: string[] = []
  let title: string | undefined
  if (!meta) return { exclude, inlineSpecs }

  const tokenRe = /([A-Za-z_][\w-]*=(?:"[^"]*"|'[^']*'|\S+)|\S+)/g
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(meta))) {
    const token = match[1]
    const eq = token.indexOf("=")
    if (eq !== -1) {
      const key = token.slice(0, eq).toLowerCase()
      const rawVal = token.slice(eq + 1).replace(/^['"]|['"]$/g, "")
      if (key === "title") title = rawVal
      else if (key === "exclude") {
        for (const item of rawVal.split(",")) {
          const clean = item.trim()
          if (clean) exclude.add(clean)
        }
      }
    } else {
      inlineSpecs.push(token)
    }
  }
  return { title, exclude, inlineSpecs }
}

export function parseApiPropsFence(meta?: string | null, value?: string | null): {
  title?: string
  exclude: Set<string>
  specs: string[]
} {
  const parsed = parseMeta(meta)
  const bodySpecs = (value ?? "")
    .split(/[\s,]+/)
    .map(s => s.trim())
    .filter(Boolean)
  return {
    title: parsed.title,
    exclude: parsed.exclude,
    specs: [...parsed.inlineSpecs, ...bodySpecs],
  }
}

function renderPropRow(prop: ApiPropField): string {
  const badges: string[] = []
  if (!prop.optional) {
    badges.push('<span class="sunglint-api-badge sunglint-api-badge-required">required</span>')
  }
  if (prop.readonly) {
    badges.push('<span class="sunglint-api-badge">readonly</span>')
  }
  if (prop.defaultValue !== undefined) {
    badges.push(`<span class="sunglint-api-badge sunglint-api-badge-default">default: <code>${escapeHtml(prop.defaultValue)}</code></span>`)
  }

  const descHtml = prop.description
    ? `<div class="sunglint-api-prop-desc">${formatInlineMarkdown(prop.description)}</div>`
    : ""

  return [
    `<div class="sunglint-api-prop-row">`,
    `<div class="sunglint-api-prop-head">`,
    `<a class="sunglint-api-prop-name" href="${escapeHtml(prop.githubUrl)}" target="_blank" rel="noopener noreferrer" title="View line ${prop.line} on GitHub"><code>${escapeHtml(prop.name)}${prop.optional ? "?" : ""}</code></a>`,
    badges.length > 0 ? `<div class="sunglint-api-badges">${badges.join("")}</div>` : "",
    `<code class="sunglint-api-prop-type">${escapeHtml(prop.type)}</code>`,
    `</div>`,
    descHtml,
    `</div>`,
  ].join("")
}

function renderSymbolCard(sym: ApiSymbolDoc, exclude: ReadonlySet<string>, customTitle?: string): string {
  const index = getApiDocsIndex()
  const filteredProps = sym.props.filter(prop => !exclude.has(prop.name))
  const titleText = customTitle || sym.name

  const extendsHtml = sym.extendsList.length > 0
    ? `<span class="sunglint-api-extends">extends ${sym.extendsList.map(ext => {
        const target = index.resolve(`${sym.packageName}#${ext.name}`) ?? index.resolve(ext.name)
        return target
          ? `<a href="${escapeHtml(target.githubUrl)}" target="_blank" rel="noopener noreferrer"><code>${escapeHtml(ext.raw)}</code></a>`
          : `<code>${escapeHtml(ext.raw)}</code>`
      }).join(", ")}</span>`
    : ""

  const headerHtml = [
    `<div class="sunglint-api-header">`,
    `<div class="sunglint-api-title-group">`,
    `<code class="sunglint-api-symbol">${escapeHtml(titleText)}</code>`,
    `<span class="sunglint-api-pkg">${escapeHtml(sym.packageName)}</span>`,
    extendsHtml,
    `</div>`,
    `<a class="sunglint-api-source" href="${escapeHtml(sym.githubUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(sym.relPath)}#L${sym.startLine} ↗</a>`,
    `</div>`,
  ].join("")

  const summaryHtml = sym.description
    ? `<p class="sunglint-api-summary">${formatInlineMarkdown(sym.description)}</p>`
    : ""

  const bodyHtml = filteredProps.length > 0
    ? `<div class="sunglint-api-prop-list">${filteredProps.map(renderPropRow).join("")}</div>`
    : `<pre class="sunglint-api-type-block"><code>${escapeHtml(sym.tsDeclaration)}</code></pre>`

  return `<section class="not-content sunglint-api-props">${headerHtml}${summaryHtml}${bodyHtml}</section>`
}

function visit(node: MdastNode, contextPath?: string): void {
  if (!node.children) return
  const index = getApiDocsIndex()
  const out: MdastNode[] = []

  for (const child of node.children) {
    if (child.type === "code" && child.lang?.trim().toLowerCase() === "api-props") {
      const { title, exclude, specs } = parseApiPropsFence(child.meta, child.value)
      if (specs.length === 0) {
        throw new Error(`[remark-api-docs] Empty \`\`\`api-props\`\`\` block${contextPath ? ` in ${contextPath}` : ""}.`)
      }
      const html = specs
        .map((spec, idx) => {
          const sym = index.resolveOrThrow(spec, contextPath)
          return renderSymbolCard(sym, exclude, idx === 0 ? title : undefined)
        })
        .join("\n")
      out.push({ type: "html", value: html })
      continue
    }

    if (child.type === "link" && typeof child.url === "string" && child.url.startsWith("sym:")) {
      const specifier = child.url.slice(4).trim()
      const sym = index.resolveOrThrow(specifier, contextPath)
      child.url = sym.githubUrl
      child.data ??= {}
      child.data.hProperties = {
        ...(child.data.hProperties ?? {}),
        target: "_blank",
        rel: "noopener noreferrer",
        title: `${sym.packageName} · ${sym.relPath}#L${sym.startLine}`,
      }
    }

    visit(child, contextPath)
    out.push(child)
  }

  node.children = out
}

/**
 * Remark plugin that lowers ```` ```api-props ```` blocks into structured Props views and resolves
 * inline `[Label](sym:SymbolName)` links into exact GitHub `#Lxx-Lyy` source URLs.
 */
export function remarkApiDocs() {
  return (tree: MdastNode, file?: VFileLike) => {
    const contextPath = file?.history?.[0] ?? file?.path
    visit(tree, contextPath)
  }
}
