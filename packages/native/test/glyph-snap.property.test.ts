import { expect, test } from "bun:test"
import { Col, Paragraph, Rect, Row, ScrollView, Text, signal, type Child, type TransformTarget } from "@sunglint/ui"
import { createScene, packPhysicalDamageRects, type FrameStats } from "@sunglint/ui/host"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { createNativeText } from "../src/text/text"
import { Presenter } from "./gpu-backend"

const addon = loadWindowAddon(nativePlatform()!)
const font = "13px system-ui, sans-serif"
const label = "Ag繁體中文 12"
const noop = () => {}
const unexpected = (): never => { throw new Error("Unused host service.") }

function createTextScene(width: number, height: number, scale: number) {
  const presenter = Presenter.createOffscreen()
  const frames: FrameStats[] = []
  let pending: ((now: number) => void) | undefined
  const scene = createScene({
    ...createNativeText(addon, presenter), presenter,
    viewport: () => ({ width, height, scale }),
    requestFrame(callback) { pending = callback; return () => { pending = undefined } },
    imageTextures: { image: unexpected, svg: unexpected, prune: noop, dispose: noop },
    connectInput: () => ({
      focus: { register: unexpected, hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
      pointer: { reconcile: noop, dispose: noop }, viewHost: unexpected, openLink: unexpected,
    }),
    onFrame: frame => frames.push(frame),
    onError: error => { throw error },
  })
  return {
    presenter, scene, frames, pixelWidth: width * scale, pixelHeight: height * scale,
    render(): Buffer {
      const callback = pending
      pending = undefined
      callback?.(frames.length * 16)
      return Buffer.from(presenter.readPixels())
    },
  }
}

/** Places `child` at an exact logical offset. */
const at = (x: number, y: number, child: Child) => Col({ children: [
  Rect({ height: y }), Row({ children: [Rect({ width: x, height: 1 }), child] }),
] })

/** The device pixel that a box edge at `v` snaps to: the first one whose centre is inside. */
const nearest = (v: number, scale: number) => Math.ceil(v * scale - 0.5) / scale

const kinds: Record<string, (x: number, y: number) => Child> = {
  text: (x, y) => at(x, y, Text({ font, color: "#ffffff", children: label })),
  paragraph: (x, y) => at(x, y, Paragraph({ font, color: "#ffffff", width: 90, selectable: false, children: label })),
  canvas: (x, y) => at(x, y, Rect({ width: 90, height: 24, draw: canvas => canvas.fillText(label, 1, 2, { font, color: "#ffffff" }) })),
  translated: (x, y) => at(0, 0, Text({ font, color: "#ffffff", transform: { translateX: x, translateY: y } satisfies TransformTarget, children: label })),
}

test("a line at any fractional offset has the pixels of the nearest device pixel", () => {
  let seed = 48271
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n
  for (const scale of [1, 1.25, 1.5, 2, 3]) {
    const app = createTextScene(128, 48, scale)
    try {
      const offsets: [number, number][] = [[4, 4.5], [4.5, 4], [4.5, 5.5]]
      for (let i = 0; i < 12; i++) offsets.push([4 + pick(128) / 32, 4 + pick(128) / 32])
      for (const [kind, build] of Object.entries(kinds)) for (const [x, y] of offsets) {
        const draw = (x: number, y: number) => { app.scene.update(() => build(x, y)); return app.render() }
        const expected = draw(nearest(x, scale), nearest(y, scale))
        expect(expected.some((v, i) => i % 4 === 0 && v > 128)).toBe(true)
        const actual = draw(x, y)
        let worst = 0
        for (let i = 0; i < actual.length; i++) worst = Math.max(worst, Math.abs(actual[i] - expected[i]))
        expect({ kind, scale, x, y, worst }).toEqual({ kind, scale, x, y, worst: 0 })
      }
    } finally {
      app.scene.dispose()
    }
  }
})

test("scrolled lines at different fractional offsets move together by whole device pixels", () => {
  for (const scale of [1, 1.25, 1.5, 2]) {
    const app = createTextScene(128, 64, scale)
    const offset = signal(0)
    try {
      // Fractional row heights put every line at a different fraction of a pixel.
      app.scene.update(() => ScrollView({ width: 128, height: 64, get offset() { return offset.get() }, children:
        Array.from({ length: 12 }, (_, i) => Rect({ height: 17.3, draw: canvas => canvas.fillText(label + i, 1, 0, { font, color: "#ffffff" }) })) }))
      const stride = app.pixelWidth * 4
      const start = app.render()
      for (let step = 1; step <= 64; step++) {
        offset.set(step / 8 + step / 100)
        const moved = app.render()
        const rows = Math.round(nearest(offset.get(), scale) * scale)
        // Rows that enter at the bottom have nothing to compare with.
        const length = (app.pixelHeight - rows) * stride
        expect({ scale, step, equal: moved.subarray(0, length).equals(start.subarray(rows * stride, rows * stride + length)) })
          .toEqual({ scale, step, equal: true })
      }
    } finally {
      app.scene.dispose()
    }
  }
})

test("a row scrolled to the viewport edge keeps its first pixel", () => {
  for (const scale of [1, 1.25, 1.5, 2]) for (const height of [16.5, 17.3, 18.75]) {
    const app = createTextScene(128, 64, scale)
    const offset = signal(0)
    try {
      app.scene.update(() => ScrollView({ width: 128, height: 64, get offset() { return offset.get() }, children:
        Array.from({ length: 16 }, () => Rect({ height, draw: canvas => canvas.fillRect(0, 0, 128, 1 / scale, "#ff0000") })) }))
      for (let row = 0; row < 10; row++) {
        offset.set(row * height)
        expect({ scale, height, row, red: app.render()[0] }).toEqual({ scale, height, row, red: 255 })
      }
    } finally {
      app.scene.dispose()
    }
  }
})

test("rounding damage outward covers a snapped glyph quad without padding", () => {
  const target = new Uint32Array(4)
  for (const scale of [1, 1.25, 1.5, 2, 3]) for (let step = 0; step < 512; step++) {
    // A quad is whole device pixels in size, at a whole device pixel of its node. Layout stores f32.
    const node = Math.fround(8 + step / 128), left = 3, size = 11
    const x = Math.fround(node + left / scale), width = Math.fround(size / scale)
    const rect = { x, y: x, width, height: width }
    expect(packPhysicalDamageRects(target, 0, rect, undefined, 1, 240 * scale, 240 * scale, 240, 240, 0)).toBe(1)
    const start = Math.round(nearest(node, scale) * scale) + left
    expect(target[0]).toBeLessThanOrEqual(start)
    expect(target[0] + target[2]).toBeGreaterThanOrEqual(start + size)
  }
})

test("partial redraws cover the snapped glyphs", () => {
  // The surface is much larger than the text, so the damaged area stays inside the partial redraw budget.
  for (const scale of [1, 1.25, 2]) for (const opacity of [1, 0.5]) {
    const app = createTextScene(256, 256, scale)
    const value = signal(label), y = signal(0)
    const build = (value: () => string, y: () => number) => Col({ opacity, children: [
      Rect({ get height() { return y() } }), Rect({ height: 6 }),
      Row({ children: [Rect({ width: 4.5 }), Text({ font, color: "#ffffff", get children() { return value() } })] }),
    ] })
    try {
      app.scene.update(() => build(() => value.get(), () => y.get()))
      app.render()
      const steps: [string, number][] = [["jgÅ", 0], ["jgÅ", 0.5], [label, 0.5], ["中", 0.75], ["中jÅ", 2.5], ["", 2.5], [label, 1.25]]
      for (const [text, top] of steps) {
        value.set(text)
        y.set(top)
        const actual = app.render()
        const full = createTextScene(256, 256, scale)
        try {
          full.scene.update(() => build(() => text, () => top))
          expect({ scale, opacity, text, top, equal: actual.equals(full.render()) }).toEqual({ scale, opacity, text, top, equal: true })
        } finally {
          full.scene.dispose()
        }
      }
    } finally {
      app.scene.dispose()
    }
  }
})

test("scaled and rotated text keeps its exact position", () => {
  const app = createTextScene(128, 64, 1)
  try {
    for (const transform of [{ scale: 1.1 }, { rotation: 0.1 }] satisfies TransformTarget[]) {
      const draw = (y: number) => {
        app.scene.update(() => at(8, y, Text({ font, color: "#ffffff", transform, children: label })))
        return app.render()
      }
      const frames = [16, 16.125, 16.25, 16.375].map(draw)
      for (let i = 1; i < frames.length; i++) expect(frames[i].equals(frames[i - 1])).toBe(false)
    }
  } finally {
    app.scene.dispose()
  }
})
