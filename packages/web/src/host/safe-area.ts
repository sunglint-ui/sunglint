import type { Bounds, SafeAreaInsets } from "@sunglint/ui"
import { emptySafeArea } from "@sunglint/ui/host"

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean
  getTitlebarAreaRect(): DOMRect
}

interface Edges { top: number; right: number; bottom: number; left: number }

/** Viewport edges from env(safe-area-inset-*), and the title-bar area of an installed app with window controls overlay. */
export interface PageSafeArea {
  readonly viewport: Edges
  /** The area left for content beside the window controls, in viewport coordinates. */
  readonly titleBarArea?: Bounds
}

/** Map the page's safe area onto a canvas, whose rectangle is in viewport coordinates. */
export function canvasSafeArea(page: PageSafeArea, canvas: Bounds, viewport: { width: number; height: number }): SafeAreaInsets {
  const clamp = (value: number, limit: number) => Math.min(Math.max(0, value), Math.max(0, limit))
  let top = clamp(page.viewport.top - canvas.y, canvas.height)
  const left = clamp(page.viewport.left - canvas.x, canvas.width)
  const right = clamp(canvas.x + canvas.width - (viewport.width - page.viewport.right), canvas.width)
  const bottom = clamp(canvas.y + canvas.height - (viewport.height - page.viewport.bottom), canvas.height)
  let titleBar = emptySafeArea.titleBar
  let controls: Bounds | undefined
  const area = page.titleBarArea
  if (area && area.width > 0 && area.height > 0 && canvas.y < area.y + area.height) {
    const height = clamp(area.y + area.height - canvas.y, canvas.height)
    const controlsY = clamp(area.y - canvas.y, canvas.height)
    const controlsHeight = Math.max(0, height - controlsY)
    const reserveLeft = clamp(area.x - canvas.x, canvas.width)
    const reserveRight = clamp(canvas.x + canvas.width - (area.x + area.width), canvas.width)
    titleBar = { height, left: reserveLeft, right: reserveRight }
    // The overlay reports the free area; the controls fill the larger reservation beside it.
    controls = reserveRight >= reserveLeft
      ? { x: canvas.width - reserveRight, y: controlsY, width: reserveRight, height: controlsHeight }
      : { x: 0, y: controlsY, width: reserveLeft, height: controlsHeight }
    if (controls.width === 0 || controls.height === 0) controls = undefined
    top = Math.max(top, height)
  }
  if (top === 0 && right === 0 && bottom === 0 && left === 0 && titleBar.height === 0) return emptySafeArea
  return { top, right, bottom, left, titleBar, ...controls && { controls } }
}

/** Measure the page's safe area and call update whenever it may have changed. Returns a refresh function and cleanup. */
export function watchSafeArea(canvas: HTMLCanvasElement, update: (insets: SafeAreaInsets) => void) {
  const document = canvas.ownerDocument
  const view = document.defaultView
  const overlay = (view?.navigator as { windowControlsOverlay?: WindowControlsOverlay } | undefined)?.windowControlsOverlay
  const visualViewport = view?.visualViewport
  const probe = document.createElement("div")
  probe.setAttribute("aria-hidden", "true")
  probe.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)"
  ;(document.body ?? document.documentElement)?.append(probe)

  function refresh(): void {
    const style = view?.getComputedStyle(probe)
    const read = (value: string | undefined) => Number.parseFloat(value ?? "") || 0
    const box = canvas.getBoundingClientRect()
    const area = overlay?.visible ? overlay.getTitlebarAreaRect() : undefined
    update(canvasSafeArea({
      viewport: {
        top: read(style?.paddingTop), right: read(style?.paddingRight),
        bottom: read(style?.paddingBottom), left: read(style?.paddingLeft),
      },
      titleBarArea: area && { x: area.x, y: area.y, width: area.width, height: area.height },
    }, { x: box.left, y: box.top, width: box.width, height: box.height },
    { width: view?.innerWidth ?? 0, height: view?.innerHeight ?? 0 }))
  }

  view?.addEventListener("resize", refresh)
  view?.addEventListener("scroll", refresh, { capture: true, passive: true })
  visualViewport?.addEventListener("resize", refresh)
  visualViewport?.addEventListener("scroll", refresh)
  overlay?.addEventListener("geometrychange", refresh)
  refresh()
  return {
    refresh,
    dispose() {
      view?.removeEventListener("resize", refresh)
      view?.removeEventListener("scroll", refresh, true)
      visualViewport?.removeEventListener("resize", refresh)
      visualViewport?.removeEventListener("scroll", refresh)
      overlay?.removeEventListener("geometrychange", refresh)
      probe.remove()
    },
  }
}
