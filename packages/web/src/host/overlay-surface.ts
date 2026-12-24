import type { Bounds, Point } from "@sunglint/ui"
import type { OverlaySurfaceState } from "@sunglint/ui/host"
import { cursorProperty } from "../input/pointer"

interface SurfacePosition {
  x: number
  y: number
  sx: number
  sy: number
}

type FullscreenDocument = Document & { webkitFullscreenElement?: HTMLElement | null }

function overlayHost(doc: Document, canvas: HTMLCanvasElement): HTMLElement {
  const fs = (doc as FullscreenDocument).fullscreenElement ?? (doc as FullscreenDocument).webkitFullscreenElement
  if (fs && typeof (fs as Node).contains === "function" && (fs as Node).contains(canvas)) {
    return fs as HTMLElement
  }
  return doc.body
}

/** A transparent output canvas with pointer targets only over interactive overlay panels. */
export class WebOverlaySurface {
  readonly root: HTMLDivElement
  readonly canvas: HTMLCanvasElement
  private readonly listeners = new AbortController()
  private readonly regions: HTMLDivElement[] = []
  private state?: OverlaySurfaceState
  private lastPosition?: SurfacePosition

  constructor(private readonly content: HTMLCanvasElement) {
    const document = content.ownerDocument
    this.canvas = document.createElement("canvas")
    this.canvas.hidden = true
    this.canvas.style.cssText = "position:absolute;pointer-events:none"
    this.root = document.createElement("div")
    this.root.hidden = true
    this.root.dataset.sunglintOverlay = ""
    this.root.setAttribute("aria-hidden", "true")
    // Keep the canvas and its hit regions together above the page's stacking contexts.
    if (typeof this.root.showPopover === "function") this.root.popover = "manual"
    this.root.style.cssText = "position:fixed;inset:0;width:auto;height:auto;margin:0;border:0;padding:0;" +
      `background:transparent;z-index:2147483647;overflow:hidden;pointer-events:none;cursor:var(${cursorProperty},auto)`
    this.root.append(this.canvas)
  }

  attach(accessibilityRoot: HTMLElement, requestFrame: () => void): void {
    const document = this.content.ownerDocument
    const placeInHost = () => {
      const host = overlayHost(document, this.content)
      if (accessibilityRoot.parentNode === host) accessibilityRoot.before(this.root)
      else host.append(this.root)
    }
    placeInHost()
    this.root.style.touchAction = accessibilityRoot.style.touchAction
    const options = { signal: this.listeners.signal }
    const window = document.defaultView
    const moved = () => {
      if (this.active) requestFrame()
    }
    const syncHost = () => {
      const expectedParent = overlayHost(document, this.content)
      if (expectedParent && this.root.parentNode !== expectedParent) {
        const wasVisible = !this.root.hidden
        if (wasVisible && this.root.popover && this.root.isConnected) {
          try { this.root.hidePopover() } catch {}
        }
        placeInHost()
        if (wasVisible && this.root.popover && this.root.isConnected) {
          try { this.root.showPopover() } catch {}
        }
      }
      if (this.active) {
        this.position(true)
        requestFrame()
      }
    }
    window?.addEventListener("scroll", moved, { ...options, capture: true, passive: true })
    window?.addEventListener("resize", moved, options)
    document.addEventListener?.("fullscreenchange", syncHost, options)
    document.addEventListener?.("webkitfullscreenchange", syncHost, options)
    // Keep keyboard focus on the scene while interacting with a panel outside its canvas.
    this.root.addEventListener("pointerdown", event => {
      if (event.isPrimary && event.button === 0) event.preventDefault()
    }, options)
  }

  viewport(): Bounds | undefined {
    const { documentElement } = this.content.ownerDocument
    const { x, y, sx, sy } = this.measurePosition()
    if (sx <= 0 || sy <= 0) return
    return {
      x: -x / sx, y: -y / sy,
      width: documentElement.clientWidth / sx, height: documentElement.clientHeight / sy,
    }
  }

  update(state: OverlaySurfaceState): void {
    this.state = state
    this.canvas.hidden = !state.active
    this.root.style.pointerEvents = state.active && state.modal ? "auto" : "none"
    const count = state.active && !state.modal ? state.hitRegions.length : 0
    while (this.regions.length > count) this.regions.pop()!.remove()
    while (this.regions.length < count) {
      const region = this.content.ownerDocument.createElement("div")
      region.style.cssText = "position:absolute;pointer-events:auto"
      this.regions.push(region)
      this.root.append(region)
    }
    this.position(true)
  }

  get active(): boolean { return this.state?.active === true }

  private measurePosition(): SurfacePosition {
    const rect = this.content.getBoundingClientRect()
    return {
      x: rect.left, y: rect.top,
      sx: rect.width / Math.max(1, this.content.clientWidth),
      sy: rect.height / Math.max(1, this.content.clientHeight),
    }
  }

  /** Synchronize the DOM projection and report a change in the canvas-to-page mapping. */
  position(force = false): boolean {
    const state = this.state
    if (!state?.active) {
      this.lastPosition = undefined
      this.setVisible(false)
      return false
    }
    const current = this.measurePosition()
    const { x, y, sx, sy } = current
    const last = this.lastPosition
    const changed = !last || x !== last.x || y !== last.y || sx !== last.sx || sy !== last.sy
    if (!force && !changed) return false
    this.lastPosition = current
    const visible = sx > 0 && sy > 0
    this.setVisible(visible)
    if (!visible) return changed
    const place = (element: HTMLElement, bounds: Readonly<Bounds>) => {
      const style = element.style
      style.left = `${x + bounds.x * sx}px`
      style.top = `${y + bounds.y * sy}px`
      style.width = `${bounds.width * sx}px`
      style.height = `${bounds.height * sy}px`
    }
    place(this.canvas, state.bounds)
    this.regions.forEach((region, index) => place(region, state.hitRegions[index]!))
    return changed
  }

  private setVisible(visible: boolean): void {
    const { root } = this
    if (root.hidden === !visible) return
    if (!visible && root.popover && root.isConnected) {
      try { root.hidePopover() } catch {}
    }
    root.hidden = !visible
    if (visible && root.popover && root.isConnected) {
      try { root.showPopover() } catch {}
    }
  }

  get dismissOnOutside(): boolean {
    return !this.root.hidden && this.state?.dismissOnOutside === true
  }

  contains(point: Point): boolean {
    const state = this.state
    return !this.root.hidden && !!state && (state.modal || state.hitRegions.some(region =>
      point.x >= region.x && point.y >= region.y && point.x < region.x + region.width && point.y < region.y + region.height,
    ))
  }

  dispose(): void {
    this.listeners.abort()
    this.state = undefined
    this.setVisible(false)
    this.root.remove()
  }
}
