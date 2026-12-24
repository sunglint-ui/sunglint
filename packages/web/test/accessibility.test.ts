import { expect, test } from "bun:test"
import type { AccessibilityNode } from "@sunglint/ui/host"
import { WebAccessibility } from "../src/host/accessibility"
import { WebOverlaySurface } from "../src/host/overlay-surface"

class FakeElement {
  readonly attrs = new Map<string, string>()
  readonly style: Record<string, string> = { cssText: "" }
  readonly dataset: Record<string, string> = {}
  readonly children: FakeElement[] = []
  parent: FakeElement | null = null
  id = ""
  tabIndex = 0
  type = ""
  textContent = ""
  hidden = false

  constructor(readonly tagName: string) {}

  get parentNode(): FakeElement | null {
    return this.parent
  }

  get parentElement(): FakeElement | null {
    return this.parent
  }

  get isConnected(): boolean {
    return this.parent !== null
  }

  contains(other: FakeElement | null): boolean {
    let cur = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parent
    }
    return false
  }

  before(node: FakeElement): void {
    if (!this.parent) return
    this.parent.insertBefore(node, this)
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null
  }

  get nextSibling(): FakeElement | null {
    if (!this.parent) return null
    const index = this.parent.children.indexOf(this)
    return index >= 0 ? this.parent.children[index + 1] ?? null : null
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }

  append(child: FakeElement): void {
    child.remove()
    child.parent = this
    this.children.push(child)
  }

  insertBefore(child: FakeElement, reference: FakeElement | null): void {
    child.remove()
    child.parent = this
    const index = reference ? this.children.indexOf(reference) : -1
    if (index >= 0) this.children.splice(index, 0, child)
    else this.children.push(child)
  }

  remove(): void {
    if (!this.parent) return
    const index = this.parent.children.indexOf(this)
    if (index >= 0) this.parent.children.splice(index, 1)
    this.parent = null
  }

  addEventListener(): void {}
}

function fakeCanvas() {
  const body = new FakeElement("body")
  const defaultView = {
    getComputedStyle: () => ({ touchAction: "none" }),
    addEventListener() {},
  }
  const ownerDocument = {
    body,
    defaultView,
    createElement: (tag: string) => new FakeElement(tag),
  }
  const canvas = Object.assign(new FakeElement("canvas"), {
    ownerDocument,
    clientWidth: 240,
    clientHeight: 200,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 200 }),
  })
  return { canvas: canvas as unknown as HTMLCanvasElement, body }
}

function node(overrides: Partial<AccessibilityNode> & Pick<AccessibilityNode, "id" | "role" | "label">): AccessibilityNode {
  return {
    bounds: { x: 0, y: 0, width: 200, height: 26 },
    focused: false,
    focusable: false,
    pressable: false,
    editable: false,
    adjustable: false,
    ...overrides,
  }
}

test("WebAccessibility links owned treeitems to their tree container via aria-owns", () => {
  const globals = globalThis as Record<string, unknown>
  const prevInput = globals.HTMLInputElement
  const prevTextarea = globals.HTMLTextAreaElement
  class FakeInput extends FakeElement {}
  class FakeTextarea extends FakeElement {}
  globals.HTMLInputElement = FakeInput
  globals.HTMLTextAreaElement = FakeTextarea
  const { canvas } = fakeCanvas()
  const a11y = new WebAccessibility(canvas, () => true)
  try {
    const root = a11y.root as unknown as FakeElement
    a11y.update([
      node({ id: 1, role: "tree", label: "Project", bounds: { x: 0, y: 0, width: 240, height: 52 } }),
      node({ id: 2, parentId: 1, role: "treeitem", label: "src", level: 1, expanded: true, pressable: true }),
      node({ id: 3, parentId: 1, role: "treeitem", label: "app.tsx", level: 2, pressable: true }),
    ])
    const [treeEl, srcEl, appEl] = root.children
    expect(treeEl.tagName).toBe("div")
    expect(treeEl.getAttribute("role")).toBe("tree")
    expect(treeEl.getAttribute("aria-label")).toBe("Project")
    expect(treeEl.getAttribute("aria-owns")).toBe(`${srcEl.id} ${appEl.id}`)
    expect(treeEl.style.pointerEvents).toBe("none")
    expect(srcEl.getAttribute("role")).toBe("treeitem")
    expect(srcEl.getAttribute("aria-level")).toBe("1")
    expect(srcEl.getAttribute("aria-expanded")).toBe("true")
    expect(appEl.getAttribute("aria-level")).toBe("2")

    // Collapsing updates aria-owns cleanly.
    a11y.update([
      node({ id: 1, role: "tree", label: "Project", bounds: { x: 0, y: 0, width: 240, height: 26 } }),
      node({ id: 2, parentId: 1, role: "treeitem", label: "src", level: 1, expanded: false, pressable: true }),
      node({ id: 4, role: "textbox", label: "Notes", multiline: true, editable: true, bounds: { x: 0, y: 30, width: 200, height: 80 } }),
    ])
    expect(treeEl.getAttribute("aria-owns")).toBe(srcEl.id)
    expect(root.children).toHaveLength(3)
    const textareaEl = root.children[2]
    expect(textareaEl.tagName).toBe("textarea")
    expect(textareaEl.style.cssText).toContain("resize:none")
    expect(textareaEl.style.cssText).toContain("border:0")
    expect(textareaEl.style.cssText).toContain("padding:0")
    // Membership can change while the owning node and child retain identical snapshots.
    const parent = node({ id: 1, role: "tree", label: "Project" })
    const child = node({ id: 2, role: "treeitem", label: "src", parentId: 1 })
    a11y.update([parent, child])
    let semanticReads = 0
    const read = treeEl.getAttribute.bind(treeEl)
    treeEl.getAttribute = name => { if (name === "aria-label") semanticReads++; return read(name) }
    a11y.update([parent])
    expect(treeEl.getAttribute("aria-owns")).toBe(null)
    a11y.update([parent, child])
    expect(treeEl.getAttribute("aria-owns")).toBe(root.children[1].id)
    expect(semanticReads).toBe(0)
  } finally {
    a11y.dispose()
    if (prevInput === undefined) delete globals.HTMLInputElement
    else globals.HTMLInputElement = prevInput
    if (prevTextarea === undefined) delete globals.HTMLTextAreaElement
    else globals.HTMLTextAreaElement = prevTextarea
  }
})

test("WebAccessibility and WebOverlaySurface reparent into fullscreenElement and back on fullscreenchange", () => {
  const body = new FakeElement("body")
  const stage = new FakeElement("div")
  body.append(stage)
  const docListeners = new Map<string, Set<() => void>>()
  const ownerDocument = {
    body,
    fullscreenElement: null as FakeElement | null,
    defaultView: {
      getComputedStyle: () => ({ touchAction: "none" }),
      addEventListener() {},
    },
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener(type: string, fn: () => void, opts?: { signal?: AbortSignal }) {
      let set = docListeners.get(type)
      if (!set) docListeners.set(type, set = new Set())
      set.add(fn)
      opts?.signal?.addEventListener("abort", () => set?.delete(fn))
    },
  }
  const emitFullscreen = () => {
    for (const fn of docListeners.get("fullscreenchange") ?? []) fn()
  }
  const canvas = Object.assign(new FakeElement("canvas"), {
    ownerDocument,
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  })
  stage.append(canvas)

  const a11y = new WebAccessibility(canvas as unknown as HTMLCanvasElement, () => true)
  const overlay = new WebOverlaySurface(canvas as unknown as HTMLCanvasElement)
  let frames = 0
  overlay.attach(a11y.root, () => { frames++ })

  try {
    const a11yRoot = a11y.root as unknown as FakeElement
    const overlayRoot = overlay.root as unknown as FakeElement

    // Initially mounted in document.body
    expect(a11yRoot.parent).toBe(body)
    expect(overlayRoot.parent).toBe(body)

    // Enter fullscreen on stage -> both roots move inside stage (Top Layer)
    ownerDocument.fullscreenElement = stage
    emitFullscreen()
    expect(a11yRoot.parent).toBe(stage)
    expect(overlayRoot.parent).toBe(stage)

    // Canvas mounted WHILE already fullscreen attaches directly into stage
    const lateCanvas = Object.assign(new FakeElement("canvas"), {
      ownerDocument,
      clientWidth: 320,
      clientHeight: 240,
      getBoundingClientRect: () => ({ left: 20, top: 20, width: 320, height: 240 }),
    })
    stage.append(lateCanvas)
    const lateA11y = new WebAccessibility(lateCanvas as unknown as HTMLCanvasElement, () => true)
    expect((lateA11y.root as unknown as FakeElement).parent).toBe(stage)

    // Exit fullscreen -> all roots move back to document.body
    ownerDocument.fullscreenElement = null
    emitFullscreen()
    expect(a11yRoot.parent).toBe(body)
    expect(overlayRoot.parent).toBe(body)
    expect((lateA11y.root as unknown as FakeElement).parent).toBe(body)
    expect(frames).toBe(0)
    lateA11y.dispose()
  } finally {
    overlay.dispose()
    a11y.dispose()
  }
})

test("WebAccessibility scopes its mirror inside a positioned canvas parent while WebOverlaySurface stays in body/fullscreen", () => {
  const globals = globalThis as Record<string, unknown>
  const prevInput = globals.HTMLInputElement
  const prevTextarea = globals.HTMLTextAreaElement
  class FakeInput extends FakeElement {}
  class FakeTextarea extends FakeElement {}
  globals.HTMLInputElement = FakeInput
  globals.HTMLTextAreaElement = FakeTextarea

  const body = new FakeElement("body")
  const stage = new FakeElement("div")
  const windowEl = new FakeElement("div")
  const controlsEl = new FakeElement("div")
  body.append(stage)
  stage.append(windowEl)

  const docListeners = new Map<string, Set<() => void>>()
  const ownerDocument = {
    body,
    fullscreenElement: null as FakeElement | null,
    defaultView: {
      getComputedStyle: (el: FakeElement) => ({
        touchAction: "none",
        position: el === windowEl ? "absolute" : "static",
      }),
      addEventListener() {},
    },
    createElement: (tag: string) => {
      const el = new FakeElement(tag)
      return Object.assign(el, {
        getBoundingClientRect: () => ({ left: 120, top: 80, width: 640, height: 420 }),
      })
    },
    addEventListener(type: string, fn: () => void, opts?: { signal?: AbortSignal }) {
      let set = docListeners.get(type)
      if (!set) docListeners.set(type, set = new Set())
      set.add(fn)
      opts?.signal?.addEventListener("abort", () => set?.delete(fn))
    },
  }
  const canvas = Object.assign(new FakeElement("canvas"), {
    ownerDocument,
    clientWidth: 640,
    clientHeight: 420,
    getBoundingClientRect: () => ({ left: 120, top: 80, width: 640, height: 420 }),
  })
  windowEl.append(canvas)
  windowEl.append(controlsEl)

  const a11y = new WebAccessibility(canvas as unknown as HTMLCanvasElement, () => true)
  const overlay = new WebOverlaySurface(canvas as unknown as HTMLCanvasElement)
  overlay.attach(a11y.root, () => {})

  try {
    const a11yRoot = a11y.root as unknown as FakeElement
    const overlayRoot = overlay.root as unknown as FakeElement

    // Mirror mounts inside the positioned window right after canvas (and BEFORE window controls),
    // so higher-z windows completely occlude lower windows' accessibility mirrors.
    expect(a11yRoot.parent).toBe(windowEl)
    expect(windowEl.children).toEqual([canvas, a11yRoot, controlsEl])
    expect(a11yRoot.style.position).toBe("absolute")

    // Mirror elements are positioned in window-local coordinates (0, 0 origin relative to a11yRoot),
    // not viewport-absolute (120, 80) coordinates.
    a11y.update([
      node({ id: 1, role: "textbox", label: "Markdown source", multiline: true, editable: true, bounds: { x: 40, y: 60, width: 300, height: 200 } }),
    ])
    const textareaEl = a11yRoot.children[0]
    expect(textareaEl.style.left).toBe("40px")
    expect(textareaEl.style.top).toBe("60px")
    expect(textareaEl.style.width).toBe("300px")
    expect(textareaEl.style.height).toBe("200px")

    // Top-Layer overlay surface stays in document.body (and reparents into fullscreenElement),
    // never clipped inside an overflow:hidden window container.
    expect(overlayRoot.parent).toBe(body)
    ownerDocument.fullscreenElement = stage
    for (const fn of docListeners.get("fullscreenchange") ?? []) fn()
    expect(a11yRoot.parent).toBe(windowEl)
    expect(overlayRoot.parent).toBe(stage)
  } finally {
    overlay.dispose()
    a11y.dispose()
    if (prevInput === undefined) delete globals.HTMLInputElement
    else globals.HTMLInputElement = prevInput
    if (prevTextarea === undefined) delete globals.HTMLTextAreaElement
    else globals.HTMLTextAreaElement = prevTextarea
  }
})

test("WebAccessibility manages visually hidden polite and assertive live regions and handles repeated messages", () => {
  const globals = globalThis as Record<string, unknown>
  const prevInput = globals.HTMLInputElement
  const prevTextarea = globals.HTMLTextAreaElement
  class FakeInput extends FakeElement {}
  class FakeTextarea extends FakeElement {}
  globals.HTMLInputElement = FakeInput
  globals.HTMLTextAreaElement = FakeTextarea

  const { canvas, body } = fakeCanvas()
  const a11y = new WebAccessibility(canvas, () => true)
  try {
    const liveRoot = a11y.liveRoot as unknown as FakeElement
    expect(liveRoot.parent).toBe(body)
    expect(liveRoot.children.length).toBe(4)

    const politeSlots = liveRoot.children.filter(el => el.getAttribute("aria-live") === "polite")
    const assertiveSlots = liveRoot.children.filter(el => el.getAttribute("aria-live") === "assertive")
    expect(politeSlots.length).toBe(2)
    expect(assertiveSlots.length).toBe(2)
    expect(politeSlots[0].getAttribute("role")).toBe("status")
    expect(assertiveSlots[0].getAttribute("role")).toBe("alert")

    // First polite announcement populates slot 1
    a11y.announce("Copied to clipboard")
    expect(politeSlots.map(s => s.textContent)).toEqual(["", "Copied to clipboard"])

    // Repeated identical announcement flips slots so screen readers re-announce
    a11y.announce("Copied to clipboard")
    expect(politeSlots.map(s => s.textContent)).toEqual(["Copied to clipboard", ""])

    // Assertive announcement uses the alert channel independently
    a11y.announce("Connection lost", "assertive")
    expect(assertiveSlots.map(s => s.textContent)).toEqual(["", "Connection lost"])
    expect(politeSlots.map(s => s.textContent)).toEqual(["Copied to clipboard", ""])

    // Blank / whitespace announcements are ignored
    a11y.announce("   ", "assertive")
    expect(assertiveSlots.map(s => s.textContent)).toEqual(["", "Connection lost"])

    // Tree updates do not disturb the live region container
    a11y.update([node({ id: 1, role: "button", label: "Save", pressable: true })])
    expect(liveRoot.children.length).toBe(4)
  } finally {
    a11y.dispose()
    if (prevInput === undefined) delete globals.HTMLInputElement
    else globals.HTMLInputElement = prevInput
    if (prevTextarea === undefined) delete globals.HTMLTextAreaElement
    else globals.HTMLTextAreaElement = prevTextarea
  }
  expect((a11y.liveRoot as unknown as FakeElement).parent).toBeNull()
})

test("WebAccessibility renders container landmarks as divs, links children via aria-owns, and publishes aria-current", () => {
  const globals = globalThis as Record<string, unknown>
  const prevInput = globals.HTMLInputElement
  const prevTextarea = globals.HTMLTextAreaElement
  globals.HTMLInputElement = class {}
  globals.HTMLTextAreaElement = class {}
  const { canvas } = fakeCanvas()
  const a11y = new WebAccessibility(canvas, () => true)
  try {
    a11y.update([
      node({ id: 10, role: "navigation", label: "Breadcrumb" }),
      node({ id: 11, parentId: 10, role: "link", label: "Docs", pressable: true }),
      node({ id: 12, parentId: 10, role: "text", label: "Navigation", current: "page" }),
      node({ id: 20, role: "menu", label: "File Menu" }),
      node({ id: 21, parentId: 20, role: "menuitem", label: "Save", pressable: true }),
      node({ id: 30, role: "dialog", label: "Confirm" }),
    ])
    const root = a11y.root as unknown as FakeElement
    const [navEl, linkEl, currentEl, menuEl, itemEl, dialogEl] = root.children
    expect(navEl.tagName).toBe("div")
    expect(navEl.getAttribute("role")).toBe("navigation")
    expect(navEl.getAttribute("aria-label")).toBe("Breadcrumb")
    expect(navEl.getAttribute("aria-owns")).toBe(`${linkEl.id} ${currentEl.id}`)
    expect(linkEl.getAttribute("aria-current")).toBeNull()
    expect(currentEl.getAttribute("aria-current")).toBe("page")

    expect(menuEl.tagName).toBe("div")
    expect(menuEl.getAttribute("role")).toBe("menu")
    expect(menuEl.getAttribute("aria-owns")).toBe(itemEl.id)

    expect(dialogEl.tagName).toBe("div")
    expect(dialogEl.getAttribute("role")).toBe("dialog")
    expect(dialogEl.getAttribute("aria-label")).toBe("Confirm")
  } finally {
    a11y.dispose()
    if (prevInput === undefined) delete globals.HTMLInputElement
    else globals.HTMLInputElement = prevInput
    if (prevTextarea === undefined) delete globals.HTMLTextAreaElement
    else globals.HTMLTextAreaElement = prevTextarea
  }
})
