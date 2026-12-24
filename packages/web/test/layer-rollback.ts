import { expect } from "bun:test"
import { Composition, publishBatches, type RecordTable, type RenderFrame, type ScenePresenter } from "@sunglint/ui/host"

/** Fail after content has drawn, when its records have already been consumed. */
export function verifyLayerRollback(presenter: ScenePresenter, failOverlay: () => void) {
  const uploads: boolean[] = []
  const table: RecordTable = {
    byteLength: 64,
    flush(_write, full) { uploads.push(Boolean(full)); return 0 },
  }
  const scope = new Composition()
  scope.opacity = 0.5
  const frame: RenderFrame = {
    size: { width: 16, height: 16 }, scale: 1, clearColor: [0, 0, 0, 1],
    tables: { order: table, instances: table, rects: table, anchors: table, uniforms: table },
    batches: publishBatches([{ start: 0, count: 1, composition: scope }]),
    overlay: {
      active: true, dirty: true, bounds: { x: 0, y: 0, width: 12, height: 12 },
      clearColor: [0, 0, 0, 0], batches: [{ start: 1, count: 1 }], hitRegions: [], modal: false, dismissOnOutside: false,
    },
  }
  expect(presenter.render(frame)?.compositionRenders).toBe(1)
  expect(presenter.render(frame)?.compositionRenders).toBe(0)
  expect(uploads.splice(0)).toEqual([...Array(5).fill(true), ...Array(5).fill(false)])
  scope.revision++
  failOverlay()
  expect(() => presenter.render(frame)).toThrow("overlay submission")
  expect(uploads.splice(0)).toEqual(Array(5).fill(false))
  const clean = { ...frame, contentDirty: false, overlay: { ...frame.overlay!, dirty: false } }
  expect(presenter.render(clean)?.compositionRenders).toBe(1)
  expect(uploads.splice(0)).toEqual(Array(5).fill(true))
  expect(presenter.render(frame)?.compositionRenders).toBe(0)
  expect(uploads.splice(0)).toEqual(Array(5).fill(false))
  const next: RecordTable = { ...table }
  const replaced = { order: next, instances: next, rects: next, anchors: next, uniforms: next }
  expect(presenter.render({ ...clean, tables: replaced })?.compositionRenders).toBe(1)
  expect(uploads).toEqual(Array(5).fill(true))
}
