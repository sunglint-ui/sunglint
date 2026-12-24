import { expect, test } from "bun:test"
import { Col, Overlay, Rect, createSignal, type Bounds } from "@sunglint/ui"
import { darkTheme } from "@sunglint/tailwind"
import { createScene, type LineTextures } from "@sunglint/ui/host"
import { Presenter } from "./gpu-backend"

const unsupported = (): never => { throw new Error("Unexpected text or input operation") }
const noop = () => {}

const stubText = {
  measureText: unsupported,
  wrapEditorText: unsupported,
  prepareText: unsupported,
  prepareParagraph: unsupported,
  clearCache: noop,
}
const stubLines: LineTextures = {
  acquire: unsupported,
  emitText: unsupported, emitTextLine: unsupported, emitParagraph: unsupported,
  prune: noop,
  dispose: noop,
}
const stubImages = {
  image: unsupported,
  svg: unsupported,
  prune: noop,
  dispose: noop,
}

function readPixel(pixels: Uint8Array, widthPx: number, xPx: number, yPx: number): number[] {
  const offset = (yPx * widthPx + xPx) * 4
  return [...pixels.subarray(offset, offset + 4)]
}

test("HAL offscreen layered renderer splits content and out-painted overlay into independent GPU targets", () => {
  const presenter = Presenter.createOffscreen({ layered: true })
  expect(presenter.layered).toBe(true)

  const [open, setOpen] = createSignal(true)
  const [overlayColor, setOverlayColor] = createSignal<"#0000ff" | "#00ff00">("#0000ff")
  const [contentColor, setContentColor] = createSignal<"#ff0000" | "#ffff00">("#ff0000")
  const [blur, setBlur] = createSignal(false)
  let pending: ((now: number) => void) | undefined
  let now = 0

  // Content is 64x48 logical @ 2x -> 128x96 pixels.
  // Overlay out-paints around content: origin (-20, -10), size 120x100 logical @ 2x -> 240x200 pixels.
  const overlayArea: Bounds = { x: -20, y: -10, width: 120, height: 100 }

  const scene = createScene({
    viewport: () => ({ width: 64, height: 48, scale: 2 }),
    overlayViewport: () => overlayArea,
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    presenter,
    text: stubText,
    lineTextures: stubLines,
    imageTextures: stubImages,
    connectInput: () => ({
      focus: { register: () => ({ focus: noop, blur: noop, focused: false }), hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop },
      viewHost: unsupported,
      openLink: unsupported,
    }),
    theme: { get: () => ({ ...darkTheme, colors: { ...darkTheme.colors, background: "#000000" } }) },
    onError: error => { throw error },
  })

  const tick = () => {
    const fn = pending
    pending = undefined
    if (!fn) throw new Error("Expected a scheduled frame")
    fn(now += 16)
  }

  try {
    scene.update(() => Col({
      width: 64, height: 48,
      children: [
        Rect({ width: 32, height: 24, get style() { return { fill: contentColor() } } }),
        Overlay({
          get open() { return open() },
          width: 40,
          // Out-paint into negative coords (-12, -4) AND past content bottom/right!
          placement: { kind: "point", x: -12, y: -4 },
          get children() {
            return blur()
              ? Rect({ width: 40, height: 30, style: { backdropEffect: { name: "blur", params: { blur: 8 } } } })
              : Rect({ width: 40, height: 30, get style() { return { fill: overlayColor() } } })
          },
        }),
      ],
    }))

    // Frame 1: both Content and Overlay render into their own GPU targets.
    tick()
    const content1 = presenter.readPixels()
    const overlay1 = presenter.readOverlayPixels()
    expect(content1.length).toBe(128 * 96 * 4)
    expect(overlay1.length).toBe(240 * 200 * 4)

    // Content target has the red 32x24 rect (0..64 x 0..48 px) and black background elsewhere; ZERO blue overlay bleed!
    expect(readPixel(content1, 128, 16, 16)).toEqual([255, 0, 0, 255])
    expect(readPixel(content1, 128, 100, 80)).toEqual([0, 0, 0, 255])

    // Overlay target has transparent [0,0,0,0] background and blue 40x30 panel at (-12, -4).
    // With overlay origin (-20, -10) @ 2x: local logical (8, 6) -> pixel (16, 12)..(96, 72).
    expect(readPixel(overlay1, 240, 4, 4)).toEqual([0, 0, 0, 0]) // outside panel -> transparent
    expect(readPixel(overlay1, 240, 24, 20)).toEqual([0, 0, 255, 255]) // inside out-painted negative region!
    expect(readPixel(overlay1, 240, 140, 140)).toEqual([0, 0, 0, 0]) // far corner -> transparent, ZERO content bleed!

    // Frame 2: update ONLY overlay color -> content target stays intact (red), overlay turns green.
    setOverlayColor("#00ff00")
    tick()
    const content2 = presenter.readPixels()
    const overlay2 = presenter.readOverlayPixels()
    expect(readPixel(content2, 128, 16, 16)).toEqual([255, 0, 0, 255])
    expect(readPixel(overlay2, 240, 24, 20)).toEqual([0, 255, 0, 255])
    expect(readPixel(overlay2, 240, 4, 4)).toEqual([0, 0, 0, 0])

    // Frame 3: update ONLY content color -> content turns yellow (via partial redraw!), overlay stays green.
    setContentColor("#ffff00")
    tick()
    const content3 = presenter.readPixels()
    const overlay3 = presenter.readOverlayPixels()
    expect(readPixel(content3, 128, 16, 16)).toEqual([255, 255, 0, 255])
    expect(readPixel(content3, 128, 100, 80)).toEqual([0, 0, 0, 255])
    expect(readPixel(overlay3, 240, 24, 20)).toEqual([0, 255, 0, 255])

    // Frame 4: close overlay -> overlay target clears back to transparent while content remains yellow.
    setOpen(false)
    tick()
    const content4 = presenter.readPixels()
    const overlay4 = presenter.readOverlayPixels()
    expect(readPixel(content4, 128, 16, 16)).toEqual([255, 255, 0, 255])
    expect(readPixel(overlay4, 240, 24, 20)).toEqual([0, 0, 0, 0])

    // Opening a backdrop filter on a frame with unchanged content must still make that content available.
    setBlur(true)
    setOpen(true)
    tick()
    const firstBlur = presenter.readOverlayPixels()
    const yellowEdge = readPixel(firstBlur, 240, 64, 68)
    expect(yellowEdge[0]).toBeGreaterThan(40)
    expect(yellowEdge[1]).toBeLessThan(215)
    expect(yellowEdge[1]).toBe(yellowEdge[0])
    expect(yellowEdge[3]).toBeGreaterThan(220)
    expect(readPixel(firstBlur, 240, 4, 4)).toEqual([0, 0, 0, 0])

    // Changing only the background reruns the existing backdrop filter.
    setContentColor("#ff0000")
    tick()
    const redEdge = readPixel(presenter.readOverlayPixels(), 240, 64, 68)
    expect(redEdge).toEqual([yellowEdge[0], 0, 0, yellowEdge[3]])
  } finally {
    scene.dispose()
  }
})
