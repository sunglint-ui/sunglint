import type { AccessibilityAction, AccessibilityNode, LiveRegionPoliteness } from "@sunglint/ui/host"
import type { Bounds } from "@sunglint/ui"
import { cursorProperty } from "../input/pointer"

const visuallyHiddenStyle =
  "position:fixed;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);clip-path:inset(50%);white-space:nowrap;border:0;pointer-events:none"

function createLiveRegion(document: Document, politeness: LiveRegionPoliteness): HTMLDivElement {
  const region = document.createElement("div")
  region.setAttribute("role", politeness === "assertive" ? "alert" : "status")
  region.setAttribute("aria-live", politeness)
  region.setAttribute("aria-atomic", "true")
  region.setAttribute("aria-relevant", "additions text")
  return region
}

type Element = HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | HTMLSpanElement | HTMLDivElement
type FullscreenDocument = Document & { webkitFullscreenElement?: HTMLElement | null }

let nextRoot = 0

function positionedParent(doc: Document, canvas: HTMLCanvasElement): HTMLElement | undefined {
  const parent = canvas.parentElement
  if (!parent || parent === doc.body || parent === doc.documentElement) return undefined
  const position = doc.defaultView?.getComputedStyle?.(parent)?.position
  return position && position !== "static" ? parent : undefined
}

function resolveAccessibilityHost(doc: Document, canvas: HTMLCanvasElement): { host: HTMLElement; local: boolean } {
  const local = positionedParent(doc, canvas)
  if (local) return { host: local, local: true }
  const fs = (doc as FullscreenDocument).fullscreenElement ?? (doc as FullscreenDocument).webkitFullscreenElement
  if (fs && typeof (fs as Node).contains === "function" && (fs as Node).contains(canvas)) {
    return { host: fs as HTMLElement, local: false }
  }
  return { host: doc.body, local: false }
}

function attribute(element: HTMLElement, name: string, value: string | number | boolean | undefined): void {
  const next = value === undefined ? null : String(value)
  if (element.getAttribute(name) === next) return
  if (next === null) element.removeAttribute(name)
  else element.setAttribute(name, next)
}

function sameBounds(a: Readonly<Bounds>, b: Readonly<Bounds>): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

export class WebAccessibility {
  readonly root: HTMLDivElement
  readonly liveRoot: HTMLDivElement
  private readonly liveRegions: Record<LiveRegionPoliteness, { slots: readonly [HTMLDivElement, HTMLDivElement]; index: 0 | 1 }>
  private readonly entries = new Map<number, { element: Element; node: AccessibilityNode; owns?: string }>()
  private readonly listeners = new AbortController()
  private readonly original: readonly [string, string | null][]
  private transform = { x: 0, y: 0, sx: 1, sy: 1 }
  private localHost = false

  constructor(private readonly canvas: HTMLCanvasElement, private readonly perform: (action: AccessibilityAction) => boolean) {
    const document = canvas.ownerDocument
    this.root = document.createElement("div")
    this.root.id = `sunglint-accessibility-${++nextRoot}`
    this.root.dataset.sunglintAccessibility = ""
    this.root.style.cssText = "position:fixed;inset:0;overflow:hidden;pointer-events:none"
    this.root.style.touchAction = document.defaultView?.getComputedStyle(canvas).touchAction ?? ""
    this.liveRoot = document.createElement("div")
    this.liveRoot.dataset.sunglintLiveRegion = ""
    this.liveRoot.style.cssText = visuallyHiddenStyle
    const politeA = createLiveRegion(document, "polite")
    const politeB = createLiveRegion(document, "polite")
    const assertiveA = createLiveRegion(document, "assertive")
    const assertiveB = createLiveRegion(document, "assertive")
    this.liveRoot.append(politeA)
    this.liveRoot.append(politeB)
    this.liveRoot.append(assertiveA)
    this.liveRoot.append(assertiveB)
    this.liveRegions = {
      polite: { slots: [politeA, politeB], index: 0 },
      assertive: { slots: [assertiveA, assertiveB], index: 0 },
    }
    this.mountRoot()
    this.original = ["role", "aria-owns", "aria-activedescendant"].map(name => [name, canvas.getAttribute(name)])
    if (!canvas.hasAttribute("role")) canvas.setAttribute("role", "application")
    const owns = [canvas.getAttribute("aria-owns"), this.root.id].filter(Boolean).join(" ")
    canvas.setAttribute("aria-owns", owns)
    const options = { signal: this.listeners.signal }
    document.defaultView?.addEventListener("scroll", this.position, { ...options, capture: true, passive: true })
    document.defaultView?.addEventListener("resize", this.position, options)
    document.addEventListener?.("fullscreenchange", this.syncHost, options)
    document.addEventListener?.("webkitfullscreenchange", this.syncHost, options)
  }

  // Run after the canvas pointer and focus handlers have received the event.
  connectPointer(): void {
    this.root.addEventListener("pointerdown", event => {
      if (event.isPrimary) event.preventDefault()
    }, { signal: this.listeners.signal })
  }

  update(nodes: readonly AccessibilityNode[]): void {
    this.position()
    const current = new Set(nodes.map(node => node.id))
    for (const [id, { element }] of this.entries) {
      if (!current.has(id)) {
        element.remove()
        this.entries.delete(id)
      }
    }
    const owned = new Map<number, string[]>()
    for (const node of nodes) {
      if (node.parentId === undefined || !current.has(node.parentId)) continue
      let list = owned.get(node.parentId)
      if (!list) owned.set(node.parentId, list = [])
      list.push(`${this.root.id}-${node.id}`)
    }
    let next = this.root.firstChild
    for (const node of nodes) {
      let entry = this.entries.get(node.id)
      if (entry && (entry.node.role !== node.role || entry.node.multiline !== node.multiline)) {
        if (next === entry.element) next = next.nextSibling
        entry.element.remove()
        entry = undefined
      }
      if (!entry) {
        entry = { element: this.create(node), node }
        this.entries.set(node.id, entry)
        this.place(entry.element, node.bounds)
        this.updateElement(entry.element, node)
      } else if (entry.node !== node) {
        if (!sameBounds(entry.node.bounds, node.bounds)) this.place(entry.element, node.bounds)
        this.updateElement(entry.element, node)
        entry.node = node
      }
      const owns = owned.get(node.id)?.join(" ")
      if (entry.owns !== owns) {
        attribute(entry.element, "aria-owns", owns)
        entry.owns = owns
      }
      // The browser can edit a control between two identical scene snapshots.
      if (entry.element instanceof HTMLInputElement || entry.element instanceof HTMLTextAreaElement) {
        const value = String(node.value ?? "")
        if (entry.element.value !== value) entry.element.value = value
      }
      if (entry.element !== next) this.root.insertBefore(entry.element, next)
      next = entry.element.nextSibling
    }
    const focused = nodes.find(node => node.focused && node.focusable)
    attribute(this.canvas, "aria-activedescendant", focused && this.entries.get(focused.id)?.element.id)
  }

  announce(message: string, politeness: LiveRegionPoliteness = "polite"): void {
    if (this.listeners.signal.aborted) return
    const trimmed = message.trim()
    if (!trimmed) return
    const group = this.liveRegions[politeness]
    const nextIndex: 0 | 1 = group.index === 0 ? 1 : 0
    group.slots[group.index].textContent = ""
    group.slots[nextIndex].textContent = trimmed
    group.index = nextIndex
  }

  dispose(): void {
    if (this.listeners.signal.aborted) return
    this.listeners.abort()
    this.root.remove()
    this.liveRoot.remove()
    this.entries.clear()
    for (const [name, value] of this.original) attribute(this.canvas, name, value ?? undefined)
  }

  private create(node: AccessibilityNode): Element {
    const document = this.canvas.ownerDocument
    let element: Element
    if (node.role === "textbox" && node.multiline) {
      element = document.createElement("textarea")
    } else if (node.role === "slider" || node.role === "textbox" || node.role === "spinbutton") {
      const input = document.createElement("input")
      input.type = node.role === "slider" ? "range" : node.role === "spinbutton" ? "number" : "text"
      element = input
    } else if (
      node.role === "tree" ||
      node.role === "navigation" ||
      node.role === "menu" ||
      node.role === "tablist" ||
      node.role === "tabpanel" ||
      node.role === "listbox" ||
      node.role === "radiogroup" ||
      node.role === "dialog"
    ) {
      element = document.createElement("div")
    } else if (node.role === "text" || node.role === "heading" || node.role === "img" || node.role === "progressbar") {
      element = document.createElement("span")
    } else {
      const button = document.createElement("button")
      button.type = "button"
      element = button
    }
    const { id } = node
    element.id = `${this.root.id}-${id}`
    element.tabIndex = -1
    element.style.cssText = "position:absolute;box-sizing:border-box;margin:0;padding:0;border:0;min-width:0;min-height:0;resize:none;opacity:0;overflow:hidden"
    element.addEventListener("click", event => {
      if (!this.entries.get(id)?.node.pressable) return
      event.preventDefault()
      const fromPointer = event instanceof MouseEvent &&
        ("pointerType" in event ? Boolean(event.pointerType) : event.isTrusted && event.detail > 0)
      if (!fromPointer) {
        this.perform({ id, action: "press" })
        return
      }
      // A pointer can hit the last published mirror position while the view is moving.
      const rect = this.canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      this.perform({ id, action: "press", point: {
        x: (event.clientX - rect.left) * this.canvas.clientWidth / rect.width,
        y: (event.clientY - rect.top) * this.canvas.clientHeight / rect.height,
      } })
    })
    element.addEventListener("focus", () => {
      const current = this.entries.get(id)?.node
      if (current?.focusable && !current.editable) this.perform({ id, action: "focus" })
    })
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      element.addEventListener("input", () => {
        const value = element instanceof HTMLInputElement && element.type !== "text" ? element.valueAsNumber : element.value
        if (typeof value === "string" || Number.isFinite(value)) this.perform({ id, action: "setValue", value })
      })
      element.addEventListener("keydown", (event: Event) => {
        if (!(event instanceof KeyboardEvent)) return
        if (!this.entries.get(id)?.node.adjustable) return
        const action = event.key === "ArrowRight" || event.key === "ArrowUp" ? "increment" :
          event.key === "ArrowLeft" || event.key === "ArrowDown" ? "decrement" : undefined
        if (action && this.perform({ id, action })) event.preventDefault()
      })
    }
    return element
  }

  private updateElement(element: Element, node: AccessibilityNode): void {
    const { role, label, disabled, checked, selected, expanded, current, level, min, max, step, value } = node
    if (role !== "text") attribute(element, "role", role)
    if (role === "text" || role === "heading") {
      if (element.textContent !== label) element.textContent = label
    } else attribute(element, "aria-label", label)
    attribute(element, "aria-level", level ?? (role === "heading" ? 2 : undefined))
    attribute(element, "aria-disabled", disabled ? true : undefined)
    attribute(element, "aria-checked", role === "button" ? undefined : checked)
    attribute(element, "aria-pressed", role === "button" ? checked : undefined)
    attribute(element, "aria-selected", selected)
    attribute(element, "aria-expanded", expanded)
    attribute(element, "aria-current", current ? current : undefined)
    attribute(element, "aria-haspopup", role === "combobox" ? "listbox" : undefined)
    attribute(element, "aria-valuemin", role === "progressbar" ? min : undefined)
    attribute(element, "aria-valuemax", role === "progressbar" ? max : undefined)
    attribute(element, "aria-valuenow", role === "progressbar" && typeof value === "number" ? value : undefined)
    attribute(element, "aria-valuetext", role === "combobox" || (role === "progressbar" && typeof value === "string") ? value : undefined)
    element.style.pointerEvents = node.pressable || node.editable || node.adjustable ? "auto" : "none"
    const cursor = node.editable && (role === "textbox" || role === "spinbutton") ? "text" : node.pressable ? "pointer" : "default"
    element.style.cursor = `var(${cursorProperty}, ${cursor})`
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      element.readOnly = !node.editable
      if (element instanceof HTMLInputElement && element.type !== "text") {
        attribute(element, "min", min)
        attribute(element, "max", max)
        attribute(element, "step", step ?? "any")
      }
    }
  }

  private mountRoot(): void {
    const document = this.canvas.ownerDocument
    const { host, local } = resolveAccessibilityHost(document, this.canvas)
    this.localHost = local
    this.root.style.position = local ? "absolute" : "fixed"
    if (local) {
      if (this.root.parentNode !== host) host.insertBefore(this.root, this.canvas.nextSibling)
    } else if (this.root.parentNode !== host) {
      host.append(this.root)
    }
    const fs = (document as FullscreenDocument).fullscreenElement ?? (document as FullscreenDocument).webkitFullscreenElement
    const liveHost = fs && typeof (fs as Node).contains === "function" && (fs as Node).contains(this.canvas)
      ? fs as HTMLElement
      : document.body
    if (this.liveRoot.parentNode !== liveHost) liveHost.append(this.liveRoot)
  }

  private readonly syncHost = (): void => {
    this.mountRoot()
    this.position()
  }

  readonly position = (): void => {
    const rect = this.canvas.getBoundingClientRect()
    const origin = this.localHost && typeof this.root.getBoundingClientRect === "function"
      ? this.root.getBoundingClientRect()
      : undefined
    const x = origin ? rect.left - origin.left : rect.left
    const y = origin ? rect.top - origin.top : rect.top
    const sx = rect.width / Math.max(1, this.canvas.clientWidth)
    const sy = rect.height / Math.max(1, this.canvas.clientHeight)
    const { x: prevX, y: prevY, sx: previousX, sy: previousY } = this.transform
    if (x === prevX && y === prevY && sx === previousX && sy === previousY) return
    this.transform = { x, y, sx, sy }
    for (const { node, element } of this.entries.values()) this.place(element, node.bounds)
  }

  private place(element: Element, bounds: Readonly<Bounds>): void {
    const { x, y, sx, sy } = this.transform
    const { style } = element
    style.left = `${x + bounds.x * sx}px`
    style.top = `${y + bounds.y * sy}px`
    style.width = `${bounds.width * sx}px`
    style.height = `${bounds.height * sy}px`
  }
}
