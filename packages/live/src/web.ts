import { createSignal, signal, type Child, type Theme } from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/compiler-runtime"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { parseMarkdown, type MarkdownDocument } from "./markdown-parser.ts"
import { mountWidget, type AutoHeightOptions, type WidgetOptions } from "@sunglint/web/embed"
import type { MountedView, WebGL2Shaders } from "@sunglint/web"
import { createLiveReport, errorMessage, type LiveReport } from "./report.ts"
import { LiveView } from "./live-view.tsx"
import { parseLiveFenceMeta, type LiveProfile, type LiveRegistry } from "./profiles.ts"

export { mountWidget, type AutoHeightOptions, type WidgetOptions } from "@sunglint/web/embed"
export * from "./index.ts"

export type LiveElementMode = "preview" | "split" | "code"

const BaseElement: typeof HTMLElement = typeof HTMLElement !== "undefined"
  ? HTMLElement
  : (class {} as unknown as typeof HTMLElement)

function resolveTheme(modeAttr: string | null | undefined): Theme {
  return modeAttr === "light" ? lightTheme : darkTheme
}

const ELEMENT_STYLES = `
:host {
  display: block;
  box-sizing: border-box;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  border: 1px solid var(--sunglint-live-border, rgba(128, 128, 140, 0.28));
  border-radius: var(--sunglint-live-radius, 10px);
  overflow: hidden;
  background: var(--sunglint-live-bg, ${darkTheme.colors.background});
  color: var(--sunglint-live-fg, #e4e4e7);
}
:host([theme="light"]) {
  background: var(--sunglint-live-bg, ${lightTheme.colors.background});
  color: var(--sunglint-live-fg, #18181b);
  border-color: var(--sunglint-live-border, rgba(24, 24, 27, 0.14));
}
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: rgba(128, 128, 140, 0.08);
  border-bottom: 1px solid var(--sunglint-live-border, rgba(128, 128, 140, 0.22));
  font-size: 12px;
}
.bar[hidden] { display: none; }
.title { font-weight: 600; opacity: 0.78; }
.actions { display: flex; gap: 6px; }
.btn {
  appearance: none;
  border: 1px solid var(--sunglint-live-border, rgba(128, 128, 140, 0.3));
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
}
.btn:hover { background: rgba(128, 128, 140, 0.14); }
.stage {
  position: relative;
  width: 100%;
  padding: 0;
  box-sizing: border-box;
  background: ${darkTheme.colors.background};
}
:host([theme="light"]) .stage {
  background: ${lightTheme.colors.background};
}
.stage[hidden] { display: none; }
canvas {
  display: block;
  width: 100%;
  height: 180px;
  outline: none;
}
.editor {
  border-top: 1px solid var(--sunglint-live-border, rgba(128, 128, 140, 0.22));
  background: rgba(128, 128, 140, 0.06);
  max-height: calc(32 * 1.55em + 24px);
  overflow: auto;
  font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.editor[hidden] { display: none; }
.editor-grid {
  display: grid;
  min-height: calc(8 * 1.55em + 24px);
}
.highlight,
textarea {
  grid-area: 1 / 1;
  width: 100%;
  min-height: 100%;
  box-sizing: border-box;
  border: 0;
  padding: 12px;
  margin: 0;
  font: inherit;
  line-height: 1.55;
  white-space: pre-wrap;
  word-wrap: break-word;
  overflow-wrap: break-word;
  tab-size: 2;
}
.highlight {
  pointer-events: none;
  user-select: none;
  color: inherit;
}
textarea {
  display: block;
  background: transparent;
  color: transparent;
  caret-color: #f4f4f5;
  resize: none;
  overflow: hidden;
  outline: none;
}
:host([theme="light"]) textarea {
  caret-color: #18181b;
}
.tok-comment { color: ${darkTheme.colors.codeComment}; font-style: italic; }
.tok-string { color: ${darkTheme.colors.codeString}; }
.tok-keyword { color: ${darkTheme.colors.codeKeyword}; }
.tok-number { color: ${darkTheme.colors.codeNumber}; }
.tok-tag { color: ${darkTheme.colors.codeTag}; }
:host([theme="light"]) .tok-comment { color: ${lightTheme.colors.codeComment}; }
:host([theme="light"]) .tok-string { color: ${lightTheme.colors.codeString}; }
:host([theme="light"]) .tok-keyword { color: ${lightTheme.colors.codeKeyword}; }
:host([theme="light"]) .tok-number { color: ${lightTheme.colors.codeNumber}; }
:host([theme="light"]) .tok-tag { color: ${lightTheme.colors.codeTag}; }
.error {
  padding: 10px 12px;
  color: #f87171;
  font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre-wrap;
}
.error[hidden] { display: none; }
`

const DEFAULT_SCENE_WASM_URL: URL | undefined =
  typeof window !== "undefined" && typeof import.meta?.url === "string"
    ? new URL(/* @vite-ignore */ "./sunglint-scene-core.wasm", import.meta.url)
    : undefined

const DEFAULT_STAGE_PADDING = 16

function parsePaddingAttr(value: string | null): number {
  if (value === null || value.trim() === "") return DEFAULT_STAGE_PADDING
  const n = Number.parseFloat(value)
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_STAGE_PADDING
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

const TSX_TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(<\/?[A-Za-z][A-Za-z0-9._-]*|\/>)|\b(import|export|default|from|function|return|const|let|var|if|else|for|of|in|new|typeof|type|interface|true|false|null|undefined|async|await)\b|\b(\d+(?:\.\d+)?)\b/g

function highlightTsx(source: string): string {
  let out = ""
  let last = 0
  TSX_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TSX_TOKEN_RE.exec(source))) {
    if (match.index > last) out += escapeHtml(source.slice(last, match.index))
    const text = escapeHtml(match[0])
    if (match[1]) out += `<span class="tok-comment">${text}</span>`
    else if (match[2]) out += `<span class="tok-string">${text}</span>`
    else if (match[3]) out += `<span class="tok-tag">${text}</span>`
    else if (match[4]) out += `<span class="tok-keyword">${text}</span>`
    else if (match[5]) out += `<span class="tok-number">${text}</span>`
    else out += text
    last = match.index + match[0].length
  }
  if (last < source.length) out += escapeHtml(source.slice(last))
  return source.endsWith("\n") ? `${out} ` : out
}

/** Built-in GLSL programs, fetched only by browsers that have no WebGPU adapter. */
const loadBuiltinWebGl2Shaders = () => import("@sunglint/web/webgl2-shaders").then(module => module.default)

/** Every element has a WebGL2 source, so none of them depends on WebGPU alone. */
export function liveWebGl2Source(own?: WebGL2Shaders | (() => Promise<WebGL2Shaders>)) {
  return own ?? loadBuiltinWebGl2Shaders
}

/**
 * Standard Custom Element (`<sunglint-live>`) for embedding interactive Sunglint TSX snippets inside plain HTML
 * Markdown pages or external web applications (for example AI chat UIs).
 */
export class SunglintLiveElement extends BaseElement {
  static observedAttributes = ["code", "theme", "profile", "mode", "height", "padding", "auto-height", "outpaint", "title"]

  private readonly shadow: ShadowRoot
  private readonly barEl: HTMLDivElement
  private readonly titleEl: HTMLSpanElement
  private readonly toggleBtn: HTMLButtonElement
  private readonly stageEl: HTMLDivElement
  private readonly canvasEl: HTMLCanvasElement
  private readonly editorEl: HTMLDivElement
  private readonly highlightEl: HTMLPreElement
  private readonly textareaEl: HTMLTextAreaElement
  private readonly errorEl: HTMLDivElement

  private readonly codeSig = createSignal("")
  private readonly streamingSig = createSignal(false)
  private readonly profileSig = createSignal<LiveProfile>("generative")
  private readonly paddingSig = createSignal(DEFAULT_STAGE_PADDING)
  private readonly hostModulesSig = createSignal<Readonly<Record<string, Record<string, unknown>>> | undefined>(undefined)
  private readonly componentPropsSig = createSignal<Record<string, unknown> | undefined>(undefined)
  private readonly resourceOriginsSig = createSignal<readonly string[] | undefined>(undefined)
  private readonly registrySig = createSignal<LiveRegistry | undefined>(undefined)
  private readonly themeSig = signal<Theme>(darkTheme)

  private mounted?: MountedView
  private mounting = false
  private destroyed = false
  private showCode = false
  private webgl2Shaders?: WebGL2Shaders | (() => Promise<WebGL2Shaders>)

  constructor() {
    super()
    this.shadow = this.attachShadow({ mode: "open" })
    const style = document.createElement("style")
    style.textContent = ELEMENT_STYLES
    this.shadow.append(style)

    this.barEl = document.createElement("div")
    this.barEl.className = "bar"
    this.titleEl = document.createElement("span")
    this.titleEl.className = "title"
    const actions = document.createElement("div")
    actions.className = "actions"
    this.toggleBtn = document.createElement("button")
    this.toggleBtn.type = "button"
    this.toggleBtn.className = "btn"
    this.toggleBtn.textContent = "Code"
    this.toggleBtn.addEventListener("click", () => {
      this.showCode = !this.showCode
      this.syncChrome()
    })
    actions.append(this.toggleBtn)
    this.barEl.append(this.titleEl, actions)

    this.stageEl = document.createElement("div")
    this.stageEl.className = "stage"
    this.canvasEl = document.createElement("canvas")
    this.stageEl.append(this.canvasEl)

    this.errorEl = document.createElement("div")
    this.errorEl.className = "error"
    this.errorEl.hidden = true

    this.editorEl = document.createElement("div")
    this.editorEl.className = "editor"
    const editorGrid = document.createElement("div")
    editorGrid.className = "editor-grid"
    this.highlightEl = document.createElement("pre")
    this.highlightEl.className = "highlight"
    this.highlightEl.setAttribute("aria-hidden", "true")
    this.textareaEl = document.createElement("textarea")
    this.textareaEl.spellcheck = false
    this.textareaEl.autocomplete = "off"
    this.textareaEl.setAttribute("autocorrect", "off")
    this.textareaEl.setAttribute("autocapitalize", "off")
    this.textareaEl.addEventListener("input", () => {
      const next = this.textareaEl.value
      this.highlightEl.innerHTML = highlightTsx(next)
      this.codeSig[1](next)
    })
    this.textareaEl.addEventListener("keydown", event => {
      if (event.key !== "Tab") return
      event.preventDefault()
      const start = this.textareaEl.selectionStart
      const end = this.textareaEl.selectionEnd
      const value = this.textareaEl.value
      const next = `${value.slice(0, start)}  ${value.slice(end)}`
      this.textareaEl.value = next
      this.textareaEl.selectionStart = this.textareaEl.selectionEnd = start + 2
      this.highlightEl.innerHTML = highlightTsx(next)
      this.codeSig[1](next)
    })
    editorGrid.append(this.highlightEl, this.textareaEl)
    this.editorEl.append(editorGrid)

    this.shadow.append(this.barEl, this.stageEl, this.errorEl, this.editorEl)
  }

  get code(): string { return this.codeSig[0]() }
  set code(value: string) {
    this.codeSig[1](value)
    if (this.textareaEl.value !== value) this.textareaEl.value = value
    this.highlightEl.innerHTML = highlightTsx(value)
  }

  get streaming(): boolean { return this.streamingSig[0]() }
  set streaming(value: boolean) { this.streamingSig[1](Boolean(value)) }

  get profile(): LiveProfile { return this.profileSig[0]() }
  set profile(value: LiveProfile) { this.profileSig[1](value === "docs" ? "docs" : "generative") }

  get hostModules(): Readonly<Record<string, Record<string, unknown>>> | undefined { return this.hostModulesSig[0]() }
  set hostModules(value: Readonly<Record<string, Record<string, unknown>>> | undefined) { this.hostModulesSig[1](value) }

  get componentProps(): Record<string, unknown> | undefined { return this.componentPropsSig[0]() }
  set componentProps(value: Record<string, unknown> | undefined) { this.componentPropsSig[1](value) }

  /** Origins that images and videos may load from. */
  get resourceOrigins(): readonly string[] | undefined { return this.resourceOriginsSig[0]() }
  set resourceOrigins(value: readonly string[] | undefined) { this.resourceOriginsSig[1](value) }

  get registry(): LiveRegistry | undefined { return this.registrySig[0]() }
  set registry(value: LiveRegistry | undefined) { this.registrySig[1](value) }

  get webgl2(): WebGL2Shaders | (() => Promise<WebGL2Shaders>) | undefined { return this.webgl2Shaders }
  set webgl2(value: WebGL2Shaders | (() => Promise<WebGL2Shaders>) | undefined) { this.webgl2Shaders = value }

  connectedCallback(): void {
    this.destroyed = false
    this.readInitialSource()
    this.syncAttributes()
    this.syncChrome()
    void this.ensureMounted()
  }

  disconnectedCallback(): void {
    this.destroyed = true
    this.mounted?.dispose()
    this.mounted = undefined
  }

  attributeChangedCallback(name: string, _oldValue: string | null, newValue: string | null): void {
    if (name === "code" && newValue !== null) this.code = newValue
    else if (name === "theme") {
      this.themeSig.set(resolveTheme(this.getAttribute("theme")))
    } else if (name === "profile") this.profile = newValue === "docs" ? "docs" : "generative"
    else if (name === "mode") {
      this.showCode = newValue === "split" || newValue === "code"
      this.syncChrome()
    } else if (name === "height" && newValue) {
      this.canvasEl.style.height = /^\d+$/.test(newValue.trim()) ? `${newValue.trim()}px` : newValue
    } else if (name === "padding") {
      this.paddingSig[1](parsePaddingAttr(newValue))
    } else if (name === "title") {
      this.syncChrome()
    }
  }

  private readInitialSource(): void {
    if (this.codeSig[0]()) return
    const attrCode = this.getAttribute("code")
    if (attrCode !== null) {
      this.code = attrCode
      return
    }
    const script = this.querySelector('script[type="text/sunglint-tsx"], script[type="text/tsx"]')
    if (script?.textContent) {
      this.code = script.textContent.trim()
      return
    }
    const tpl = this.querySelector("template")
    if (tpl?.content.textContent) {
      this.code = tpl.content.textContent.trim()
      return
    }
    const raw = this.textContent?.trim()
    if (raw) this.code = raw
  }

  private syncAttributes(): void {
    this.themeSig.set(resolveTheme(this.getAttribute("theme")))
    const profileAttr = this.getAttribute("profile")
    if (profileAttr === "docs" || profileAttr === "generative") this.profile = profileAttr
    const mode = this.getAttribute("mode")
    this.showCode = mode === "split" || mode === "code"
    const height = this.getAttribute("height")
    if (height) {
      this.canvasEl.style.height = /^\d+$/.test(height.trim()) ? `${height.trim()}px` : height
    }
    this.paddingSig[1](parsePaddingAttr(this.getAttribute("padding")))
  }

  private syncChrome(): void {
    const mode = (this.getAttribute("mode") as LiveElementMode | null) ?? "preview"
    const title = this.getAttribute("title") ?? ""
    const hasBar = Boolean(title) || mode === "split" || mode === "code"
    this.barEl.hidden = !hasBar
    this.titleEl.textContent = title || "Live Preview"
    this.toggleBtn.textContent = this.showCode ? "Hide Code" : "Code"
    this.editorEl.hidden = !this.showCode
    this.stageEl.hidden = mode === "code" && this.showCode
  }

  private async ensureMounted(): Promise<void> {
    if (this.mounted || this.mounting || this.destroyed) return
    this.mounting = true
    const hasFixedHeight = this.hasAttribute("height")
    const autoHeightAttr = this.getAttribute("auto-height")
    const autoHeight: boolean | AutoHeightOptions = autoHeightAttr === "false"
      ? false
      : !hasFixedHeight || autoHeightAttr === "" || autoHeightAttr === "true"
    const outpaintAttr = this.getAttribute("outpaint")
    const overlayOutpaint = outpaintAttr !== "false"
    const sceneWasmAttr = this.getAttribute("scene-wasm")
    const sceneWasm = sceneWasmAttr === "false" || sceneWasmAttr === "off"
      ? false
      : sceneWasmAttr && sceneWasmAttr.trim() !== ""
        ? sceneWasmAttr.trim()
        : DEFAULT_SCENE_WASM_URL

    try {
      const self = this
      const mounted = await mountWidget(
        this.canvasEl,
        () => createComponent(LiveView, {
          get code() { return self.codeSig[0]() },
          get profile() { return self.profileSig[0]() },
          get padding() { return self.paddingSig[0]() },
          get registry() { return self.registrySig[0]() },
          get hostModules() { return self.hostModulesSig[0]() },
          get componentProps() { return self.componentPropsSig[0]() },
          get streaming() { return self.streamingSig[0]() },
          get resourceOrigins() { return self.resourceOriginsSig[0]() },
          onError: (report: LiveReport) => {
            self.dispatchEvent(new CustomEvent("sunglint-error", { detail: report, bubbles: true }))
          },
          onWarning: (report: LiveReport) => {
            self.dispatchEvent(new CustomEvent("sunglint-warning", { detail: report, bubbles: true }))
          },
        } as never) as Child,
        {
          theme: this.themeSig,
          autoHeight,
          overlayOutpaint,
          sceneWasm,
          webgl2: liveWebGl2Source(this.webgl2Shaders),
          onError: error => {
            this.failHost(error)
          },
        },
      )
      if (this.destroyed) {
        mounted.dispose()
        return
      }
      this.mounted = mounted
      this.dataset.backend = mounted.backend
      this.dataset.sceneBackend = mounted.sceneBackend
      this.errorEl.hidden = true
      this.dispatchEvent(new CustomEvent("sunglint-ready", {
        detail: { backend: mounted.backend, sceneBackend: mounted.sceneBackend },
        bubbles: true,
      }))
    } catch (error) {
      this.failHost(error)
    } finally {
      this.mounting = false
    }
  }

  /** The canvas itself failed, so there is no view left to show the problem in. */
  private failHost(error: unknown): void {
    this.errorEl.textContent = errorMessage(error)
    this.errorEl.hidden = false
    const detail = createLiveReport(this.code, [{ stage: "runtime", message: errorMessage(error) }], error)
    this.dispatchEvent(new CustomEvent("sunglint-error", { detail, bubbles: true }))
  }
}

/** Register `<sunglint-live>` (idempotent). */
export function registerSunglintLiveElement(tagName = "sunglint-live"): typeof SunglintLiveElement {
  if (typeof customElements !== "undefined" && !customElements.get(tagName)) {
    customElements.define(tagName, SunglintLiveElement)
  }
  return SunglintLiveElement
}

export interface RenderMarkdownDomOptions {
  readonly theme?: "light" | "dark"
  readonly profile?: LiveProfile
  readonly defaultMode?: LiveElementMode
  readonly hostModules?: Readonly<Record<string, Record<string, unknown>>>
  readonly componentProps?: Record<string, unknown>
  readonly webgl2?: WebGL2Shaders | (() => Promise<WebGL2Shaders>)
  readonly tagName?: string
}

type MdNode = MarkdownDocument["children"][number]

function renderInlineNodes(nodes: readonly any[], doc: Document): DocumentFragment {
  const frag = doc.createDocumentFragment()
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        frag.append(doc.createTextNode(node.value ?? ""))
        break
      case "inlineCode": {
        const code = doc.createElement("code")
        code.textContent = node.value ?? ""
        frag.append(code)
        break
      }
      case "strong": {
        const strong = doc.createElement("strong")
        strong.append(renderInlineNodes(node.children ?? [], doc))
        frag.append(strong)
        break
      }
      case "emphasis": {
        const em = doc.createElement("em")
        em.append(renderInlineNodes(node.children ?? [], doc))
        frag.append(em)
        break
      }
      case "link": {
        const a = doc.createElement("a")
        const href = typeof node.url === "string" ? node.url.trim() : ""
        if (/^(?:https?:|mailto:|tel:|#|\/)/i.test(href)) a.href = href
        if (href.startsWith("http")) {
          a.target = "_blank"
          a.rel = "noopener noreferrer"
        }
        a.append(renderInlineNodes(node.children ?? [], doc))
        frag.append(a)
        break
      }
      case "break":
        frag.append(doc.createElement("br"))
        break
      case "image": {
        const img = doc.createElement("img")
        img.src = node.url ?? ""
        img.alt = node.alt ?? ""
        if (node.title) img.title = node.title
        frag.append(img)
        break
      }
      default:
        if (Array.isArray(node.children)) frag.append(renderInlineNodes(node.children, doc))
        else if (typeof node.value === "string") frag.append(doc.createTextNode(node.value))
    }
  }
  return frag
}

/**
 * Render a Markdown string into semantic HTML inside `container`, hydrating fenced live blocks
 * (`tsx live`, `jsx live`, `sunglint`) as interactive `<sunglint-live>` widgets.
 */
export function renderMarkdownDocument(
  markdown: string,
  container: HTMLElement,
  options: RenderMarkdownDomOptions = {},
): { dispose(): void; readonly liveElements: readonly SunglintLiveElement[] } {
  const tagName = options.tagName ?? "sunglint-live"
  registerSunglintLiveElement(tagName)

  const doc = container.ownerDocument
  const parsed = parseMarkdown(markdown)
  const liveElements: SunglintLiveElement[] = []

  function renderBlock(node: MdNode): Node | null {
    switch (node.type) {
      case "heading": {
        const h = doc.createElement(`h${Math.min(6, Math.max(1, node.depth))}`)
        h.append(renderInlineNodes(node.children, doc))
        return h
      }
      case "paragraph": {
        const p = doc.createElement("p")
        p.append(renderInlineNodes(node.children, doc))
        return p
      }
      case "blockquote": {
        const bq = doc.createElement("blockquote")
        for (const child of node.children) {
          const el = renderBlock(child)
          if (el) bq.append(el)
        }
        return bq
      }
      case "list": {
        const list = doc.createElement(node.ordered ? "ol" : "ul")
        if (node.ordered && node.start && node.start !== 1) list.setAttribute("start", String(node.start))
        for (const item of node.children) {
          const li = doc.createElement("li")
          for (const child of item.children) {
            const el = renderBlock(child)
            if (el) li.append(el)
          }
          list.append(li)
        }
        return list
      }
      case "thematicBreak":
        return doc.createElement("hr")
      case "table": {
        const table = doc.createElement("table")
        const thead = doc.createElement("thead")
        const tbody = doc.createElement("tbody")
        node.children.forEach((row, rowIndex) => {
          const tr = doc.createElement("tr")
          row.children.forEach((cell, colIndex) => {
            const td = doc.createElement(rowIndex === 0 ? "th" : "td")
            const align = node.align?.[colIndex]
            if (align) td.style.textAlign = align
            td.append(renderInlineNodes(cell.children, doc))
            tr.append(td)
          })
          ;(rowIndex === 0 ? thead : tbody).append(tr)
        })
        table.append(thead, tbody)
        return table
      }
      case "code": {
        const fence = parseLiveFenceMeta(node.lang ?? undefined, node.meta ?? undefined)
        if (fence.live) {
          const el = doc.createElement(tagName) as SunglintLiveElement
          el.setAttribute("theme", options.theme ?? "dark")
          el.setAttribute("profile", fence.profile ?? options.profile ?? "docs")
          el.setAttribute("mode", fence.mode ?? options.defaultMode ?? "split")
          if (fence.title) el.setAttribute("title", fence.title)
          if (fence.padding !== undefined) el.setAttribute("padding", String(fence.padding))
          if (fence.height) el.setAttribute("height", `${fence.height}px`)
          else el.setAttribute("auto-height", "true")
          el.code = node.value
          if (options.hostModules) el.hostModules = options.hostModules
          if (options.componentProps) el.componentProps = options.componentProps
          if (options.webgl2) el.webgl2 = options.webgl2
          liveElements.push(el)
          return el
        }
        const pre = doc.createElement("pre")
        const code = doc.createElement("code")
        if (node.lang) code.className = `language-${node.lang}`
        code.textContent = node.value
        pre.append(code)
        return pre
      }
      default:
        return null
    }
  }

  container.replaceChildren()
  const frag = doc.createDocumentFragment()
  for (const child of parsed.children) {
    const rendered = renderBlock(child)
    if (rendered) frag.append(rendered)
  }
  container.append(frag)

  return {
    liveElements,
    dispose() {
      for (const el of liveElements) el.remove()
      liveElements.length = 0
      container.replaceChildren()
    },
  }
}
