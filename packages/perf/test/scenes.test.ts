// Every perf scene must render deterministically and keep scheduling work. Each scene renders headlessly twice and
// the two runs must draw the same instances in the same order, so a scene cannot drift between measurements.
import { expect, test } from "bun:test"
import type { Child } from "@sunglint/ui"
import { createScene, type RenderFrame, type ScenePresenter } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import type { Harness, Viewport } from "../src/harness"
import { defaultViewport, scenes, type Scene } from "../src/scenes"

const steps = 8

function tableBytes(table: RenderFrame["tables"]["order"]): Uint8Array {
  const bytes = new Uint8Array(table.byteLength)
  let offset = 0
  table.flush((data, byteOffset, byteLength) => {
    bytes.set(new Uint8Array(data, byteOffset, byteLength), offset)
    offset += byteLength
  }, true)
  return bytes.subarray(0, offset)
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

/**
 * What a presenter draws for one frame, in a form `toEqual` can compare. Each batch lists the instances it draws
 * rather than its offset into the order table, which can reserve headroom at the front.
 */
function capture(frame: RenderFrame) {
  const { order, instances, rects, anchors, uniforms } = frame.tables
  const orderBytes = tableBytes(order)
  const drawOrder = new Uint32Array(orderBytes.buffer, orderBytes.byteOffset, orderBytes.byteLength / 4)
  return {
    size: frame.size, scale: frame.scale, clearColor: [...frame.clearColor],
    instances: base64(tableBytes(instances)), rects: base64(tableBytes(rects)), anchors: base64(tableBytes(anchors)),
    uniforms: uniforms && base64(tableBytes(uniforms)),
    batches: frame.batches.map(batch => ({
      draws: [...drawOrder.subarray(batch.start, batch.start + batch.count)],
      texture: batch.texture, shader: batch.shader, clip: batch.clip?.bounds,
      composition: Boolean(batch.composition), backdrop: batch.backdrop?.sigma, custom: batch.custom?.passKind,
    })),
  }
}

/** Mount a scene headlessly, step it, and return what each frame drew. */
function record(scene: Scene) {
  let viewport = scene.viewport ?? defaultViewport
  let pending: ((now: number) => void) | undefined
  let now = 0
  const frames: ReturnType<typeof capture>[] = []
  const resources = headlessResources()
  const presenter: ScenePresenter = {
    render(frame) {
      frames.push(capture(frame))
      return resources.presenter.render(frame)
    },
    dispose() {},
  }
  const mounted = createScene({
    ...resources, presenter, text: headlessText, theme: { get: () => darkTheme },
    viewport: () => viewport,
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput: interaction => new HeadlessInput(interaction, () => viewport, headlessText, () => {}),
    onError(error) { throw error },
  })
  const harness = {
    resize(next: Viewport) {
      viewport = next
      mounted.requestFrame()
    },
  } as unknown as Harness
  const tick = () => {
    const callback = pending
    if (!callback) throw new Error(`${scene.name}: the step scheduled no frame.`)
    pending = undefined
    now += 1000 / 60
    callback(now)
  }
  try {
    const run: { view: () => Child; step(frame: number): void } = scene.setup(harness)
    mounted.update(run.view)
    tick()
    for (let frame = 0; frame < steps; frame++) {
      run.step(frame)
      tick()
    }
  } finally {
    mounted.dispose()
  }
  return frames
}

for (const scene of scenes) {
  test(`${scene.name} schedules a frame on every step and draws the same frames each run`, () => {
    const expected = record(scene)
    expect(expected.length).toBe(steps + 1)
    expect(expected.every(frame => frame.batches.length > 0)).toBe(true)
    expect(record(scene)).toEqual(expected)
  })
}
