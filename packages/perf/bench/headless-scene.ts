import type { Child } from "@sunglint/ui"
import { Compositor, createScene, FineTree, type RenderFrame } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"

export function createHeadlessRunner(view: () => Child, width = 1280, height = 800) {
  let latest!: RenderFrame
  let frames = 0
  let now = 0
  let pending: ((t: number) => void) | undefined
  const compositor = new Compositor()
  const tree = new FineTree()
  const resources = headlessResources()
  const scene = createScene({
    ...resources,
    presenter: {
      ...resources.presenter,
      render(frame) {
        latest = frame
        frames++
        return {
          orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
          drawCalls: frame.batches.length,
        }
      },
    },
    text: headlessText,
    theme: { get: () => darkTheme },
    viewTree: tree,
    viewport: () => ({ width, height, scale: 2 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput(interaction) {
      return new HeadlessInput(interaction, () => ({ width, height, scale: 2 }), headlessText, () => {})
    },
    onError(error) { throw error },
  })
  scene.update(view)
  const flush = (dt = 16.666) => {
    now += dt
    const cb = pending
    pending = undefined
    if (cb) cb(now)
    return compositor.plan(latest.batches, { width, height, pixelWidth: width * 2, pixelHeight: height * 2 })
  }
  const initialPlan = flush(0)
  return {
    flush,
    initialPlan,
    get frame() { return latest },
    get frames() { return frames },
    dispose: () => scene.dispose(),
  }
}
