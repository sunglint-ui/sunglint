import { type Marker, RunTrace } from "../glyph-fixture"
import { measureGlyphs } from "../../../testing/src/text"
import type { LineTextures } from "../../src/render/resources"
import { emptyUniformTable, type RenderFrame, type RecordTable, type ScenePresenter } from "../../src/render/presenter"
import { FrameSubmission } from "../../src/render/submission-state"
import { quadRecordWords } from "../../src/render/quads"
import type { Box, Draw, FrameMark, Ink, Resources, Surface } from "./reference-engine"

export const box = (b: { x: number; y: number; width: number; height: number }): Box => [b.x, b.y, b.width, b.height]

export class ObservationError extends Error {
  constructor(readonly channel: "resources" | "tables", message: string) { super(message) }
}

/** Observe the real cache at allocation, acquisition and retirement, without inspecting its keys. */
function trackLines() {
  let allocated = 0, released = 0
  const live = new Map<number, Ink>()
  const handles = new Map<number, Marker>()
  const raster = new RunTrace({
    track, measure: measureGlyphs,
    observe(line) {
      const id = ++allocated
      live.set(id, [line.width, line.height, line.baseline, line.fragments.map(f => [f.text, f.x, f.color, f.underline])])
      return id
    },
    release(id) {
      if (!live.delete(id)) throw new ObservationError("resources", "double release of texture " + id)
      released++
    },
  })
  function track(handle: Marker) {
    if (!live.has(handle.id)) throw new ObservationError("resources", "reacquired retired texture " + handle.id)
    handles.set(handle.id, handle)
    return handle
  }
  const lineTextures: LineTextures = {
    emitText: raster.emitText.bind(raster), emitTextLine: raster.emitTextLine.bind(raster),
    emitParagraph: raster.emitParagraph.bind(raster), prune: () => raster.prune(), dispose: () => raster.dispose(),
  }
  function ink(id: number) {
    const line = live.get(id)
    if (!line) throw new ObservationError("resources", "drawing retired texture " + id)
    return line
  }
  function resources(drawn: readonly number[]): Resources {
    const uses = new Map<number, number>()
    for (const id of drawn) uses.set(id, (uses.get(id) ?? 0) + 1)
    const refs: number[] = []
    for (const [id, handle] of handles) {
      if (handle.references !== (uses.get(id) ?? 0)) {
        throw new ObservationError("resources", "wrong ownership " + JSON.stringify({ id, references: handle.references, drawn }))
      }
      if (handle.references) refs.push(handle.references)
    }
    return [allocated, released, refs.sort()]
  }
  return { lineTextures, ink, resources, clear: () => raster.dispose() }
}

type Attempt = [content: boolean, overlay: boolean, uploadAll: boolean]

function blank() { return { draws: [] as Draw[], textures: [] as number[] } }

/** Independent storage for uploaded words and the two physical targets. Only actual writes change them. */
export function observePresenter(layered: boolean, trace: FrameMark[]) {
  const lines = trackLines()
  const buffers = new Map<RecordTable, Uint32Array>()
  const attempts: Attempt[] = []
  let remaining = 0, after = 0
  let content = blank(), overlay = blank()
  let surface: Surface | undefined
  function upload(table: RecordTable, full: boolean) {
    let words = buffers.get(table)
    if (!words || words.byteLength < table.byteLength) {
      words = new Uint32Array(table.byteLength / 4)
      buffers.set(table, words)
      full = true
    }
    const data = words
    table.flush((buffer, offset, length) => data.set(new Uint32Array(buffer, offset, length / 4), offset / 4), full)
  }
  function decode({ tables }: RenderFrame, batches: RenderFrame["batches"]) {
    const order = buffers.get(tables.order)!
    const instances = buffers.get(tables.instances)!
    const rects = buffers.get(tables.rects)!
    const anchors = new Float32Array(buffers.get(tables.anchors)!.buffer)
    const placement = new Float32Array(rects.buffer)
    const data = new Float32Array(instances.buffer)
    const { draws, textures } = blank()
    for (const batch of batches) {
      const clip = batch.clip ? box(batch.clip.bounds) : null
      let opacity = 1
      for (let c = batch.composition; c; c = c.parent) opacity *= c.opacity
      for (let i = batch.start; i < batch.start + batch.count; i++) {
        const q = order[i] * quadRecordWords.instances
        const r = instances[q + 10] * quadRecordWords.rects
        const a = rects[r + 6] * quadRecordWords.anchors
        if (anchors[a] !== 1 || anchors[a + 1] !== 0 || anchors[a + 2] !== 0 || anchors[a + 3] !== 1) {
          throw new ObservationError("tables", "invalid or missing translation matrix for anchor " + a)
        }
        const x = placement[r] + anchors[a + 4] + data[q]
        const y = placement[r + 1] + anchors[a + 5] + data[q + 1]
        if (instances[q + 11] === 6) {
          if (batch.texture === undefined) throw new ObservationError("tables", "missing run marker")
          textures.push(batch.texture)
        }
        const world: Box = [x, y, data[q + 2], data[q + 3]]
        draws.push([instances[q + 11], world, Array.from(data.subarray(q + 4, q + 8)), placement[r + 4],
          placement[r + 5], opacity, clip, data[q + 8], data[q + 9]])
      }
    }
    return { draws, textures }
  }

  const submission = new FrameSubmission((frame, plan) => {
    attempts.push([plan.renderContent, plan.renderOverlay, plan.uploadAll])
    const { order, instances, rects, anchors, uniforms = emptyUniformTable } = frame.tables
    const tables = [order, instances, rects, anchors, uniforms]
    for (let i = 0; i < (remaining ? after : tables.length); i++) upload(tables[i], plan.uploadAll)
    if (remaining) {
      remaining--
      // Poison storage without resizing it. Dirty-only replay cannot accidentally pass by reallocation.
      for (const words of buffers.values()) words.fill(0)
      if (after === tables.length) {
        if (plan.renderContent) content = blank()
        if (plan.renderOverlay) overlay = blank()
      }
      return
    }
    if (plan.renderContent) content = decode(frame, frame.batches)
    const layer = frame.overlay
    surface = layer && [layer.active, layer.modal, box(layer.bounds), layer.hitRegions.map(box)]
    if (plan.renderOverlay) overlay = layer?.active ? decode(frame, layer.batches) : blank()
    return { stats: { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
      drawCalls: (plan.renderContent ? frame.batches.length : 0) + (plan.renderOverlay ? layer?.batches.length ?? 0 : 0) } }
  })
  const presenter: ScenePresenter = {
    layered,
    render(frame) {
      const stats = submission.render(frame, layered, 4096)
      trace.push(stats ? "submit" : "reject")
      return stats
    },
    dispose() { submission.invalidate("dispose"); content = overlay = blank() },
  }
  return {
    presenter, attempts, lineTextures: lines.lineTextures, clear: lines.clear,
    interrupt(count: number, prefix: number) { remaining = count; after = prefix },
    observe() {
      const images = content.textures.concat(overlay.textures)
      return { paint: content.draws, overlayPaint: overlay.draws, surface, ink: images.map(lines.ink),
        resources: lines.resources(images) }
    },
  }
}
