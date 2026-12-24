import { expect, test } from "bun:test"
import { Rect } from "../src"
import { testDark as darkTheme } from "./themes"
import { Compositor, createScene, isCustomPass, type ScenePresenter } from "../src/host"
import { flattenPath, strokePolygons } from "../src/render/vector/geometry"
import { manualFrames, noInput, noResources, noop } from "./harness"


test("DrawCanvas.drawCustom emits strict Z-order CustomPassCommand with zero instance-table slots", () => {
  const compositor = new Compositor()
  let lastPlan: ReturnType<Compositor["plan"]> | undefined
  let lastInstanceWrites = -1
  const presenter: ScenePresenter = {
    render({ size, scale, tables, batches }) {
      tables.order.flush(noop, false)
      lastInstanceWrites = tables.instances.flush(noop, false)
      tables.rects.flush(noop, false)
      tables.anchors.flush(noop, false)
      lastPlan = compositor.plan(batches, {
        width: size.width, height: size.height,
        pixelWidth: Math.round(size.width * scale), pixelHeight: Math.round(size.height * scale),
      })
      lastPlan.commit()
      return { orderWrites: 0, instanceWrites: lastInstanceWrites, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 1 }
    },
    dispose: noop,
  }
  const clock = manualFrames()
  const scene = createScene({
    ...noResources,
    viewport: () => ({ width: 200, height: 120, scale: 2 }),
    requestFrame: clock.requestFrame,
    presenter,
    connectInput: noInput,
    theme: { get: () => darkTheme },
    onError: err => { throw err },
  })
  try {
    scene.update(() => Rect({
      width: 200, height: 120,
      draw(canvas) {
        canvas.fillRect(0, 0, 200, 120, "#101820")
        canvas.drawCustom?.(20, 10, 160, 80, { passKind: 1, resourceId: 7, hasCompute: true })
        canvas.fillRect(0, 0, 10, 10, "#ffffff")
      },
    }))
    clock.run(0)
    // Only the two fillRects consume quad instance slots; drawCustom consumes 0.
    expect(lastInstanceWrites).toBe(2)
    expect(lastPlan!.commands).toHaveLength(3)
    expect(isCustomPass(lastPlan!.commands[1])).toBe(true)
    expect(lastPlan!.customPasses).toHaveLength(1)
    expect(lastPlan!.customPasses[0]).toMatchObject({
      pass: { passKind: 1, resourceId: 7, hasCompute: true },
      bounds: { x: 40, y: 20, width: 320, height: 160 },
      scissor: { x: 40, y: 20, width: 320, height: 160 },
    })
  } finally {
    scene.dispose()
  }
})

test("VectorStroke.dash splits contours into dashed stroke polygons", () => {
  const contours = flattenPath([["M", 0, 0], ["L", 40, 0]], 0.2)
  const solid = strokePolygons(contours, { width: 2, cap: "butt", join: "miter", miterLimit: 4, dashOffset: 0 }, 0.2)
  const dashed = strokePolygons(contours, { width: 2, cap: "butt", join: "miter", miterLimit: 4, dash: [6, 4], dashOffset: 0 }, 0.2)
  expect(solid).toHaveLength(1)
  expect(dashed).toHaveLength(4)
})
