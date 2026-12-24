import { expect, spyOn, test } from "bun:test"
import { Rect, createEffect } from "../src"
import { createComponent, createScene, type FrameStats, type PaintImage } from "../src/host"
import { noInput, noText, noop, unexpected } from "./harness"

const uploads = { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 1 }

function fixture(report = true) {
  let clock = 100
  let pending: ((now: number) => void) | undefined
  let presented = true
  const frames: FrameStats[] = []
  const image: PaintImage = {
    vector: false, references: 0,
    acquire: box => ({ box, texture: { id: 1, references: 0 } }),
  }
  const timer = spyOn(performance, "now").mockImplementation(() => clock)
  const scene = createScene({
    viewport() { clock += 1; return { width: 40, height: 40, scale: 1 } },
    requestFrame(callback) { pending = callback; return () => { pending = undefined } },
    text: noText,
    lineTextures: {
      emitText: unexpected, emitTextLine: unexpected, emitParagraph: unexpected, dispose: noop,
      flush() { clock += 4 }, prune() { clock += 2 },
    },
    imageTextures: {
      image: () => image, svg: unexpected, dispose: noop,
      flush() { clock += 2 }, prune() { clock += 3 },
    },
    presenter: { render() { clock += 5; return presented ? uploads : undefined }, dispose: noop },
    connectInput: noInput,
    onFrame: report ? stats => { frames.push(stats); clock += 100 } : undefined,
    onError(error) { throw error },
  })
  function Panel() {
    createEffect(() => { clock += 7 })
    return Rect({ width: 20, height: 20, draw(canvas) {
      clock += 2
      canvas.fillRect(0, 0, 20, 20, "#ff0000")
      canvas.drawImage("fixture.png", 0, 0, 4, 4)
    } })
  }
  scene.update(() => createComponent(Panel, {}))
  return {
    frames, timer, scene,
    setPresented(value: boolean) { presented = value },
    tick() {
      const callback = pending
      pending = undefined
      if (!callback) throw new Error("Expected a scheduled frame.")
      callback(9000)
    },
    get pending() { return pending !== undefined },
    dispose() { try { scene.dispose() } finally { timer.mockRestore() } },
  }
}

test("frame timing separates preparation, presenter waits and cleanup from onFrame and effects", () => {
  const app = fixture()
  try {
    app.tick()
    expect(app.frames[0]).toMatchObject({
      frame: 1, timestampMs: 114, frameTimeMs: 19, prepareTimeMs: 9, submitTimeMs: 5,
    })
    expect(app.pending).toBe(false)
  } finally { app.dispose() }
})

test("failed submissions do not publish frame timing or increment the successful frame count", () => {
  const app = fixture()
  try {
    app.setPresented(false)
    app.tick()
    expect(app.frames).toHaveLength(0)
    expect(app.pending).toBe(true)
    app.setPresented(true)
    app.tick()
    expect(app.frames).toHaveLength(1)
    expect(app.frames[0].frame).toBe(1)
    expect(app.frames[0].frameTimeMs).toBeGreaterThan(0)
    expect(app.pending).toBe(false)
  } finally { app.dispose() }
})

test("scenes without frame telemetry do not read the timing clock", () => {
  const app = fixture(false)
  try {
    app.tick()
    expect(app.timer).not.toHaveBeenCalled()
    expect(app.pending).toBe(false)
  } finally { app.dispose() }
})
