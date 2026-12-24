import { expect, test } from "bun:test"
import { isDeepStrictEqual } from "node:util"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import {
  CommandRingWriter, SCENE_EVENT_BOUNDS_CHANGED, SCENE_EVENT_STRIDE_WORDS, ST_MODE, ST_OUT_PRIMARY,
  SUBTREE_MODE_IDEAL_WIDTH, SUBTREE_OUT_WORDS, SUBTREE_PARAMS_WORDS,
} from "../../src/runtime/shared-scene-bridge"
import {
  HG_BOUNDS_H, HG_BOUNDS_W, HG_MEASURED_H, HG_NATURAL_H, HG_PAINT_H, HL_HEIGHT, HL_LAYOUT_FLAGS, HL_MAX_W,
  HL_WIDTH, SOA_DIRTY_LAYOUT, SOA_GEO_STRIDE, SOA_LAYOUT_STRIDE, soaHandleChunk, soaHandleSlot,
} from "../../src/runtime/soa-store"
import { modelCheck } from "./model-checker"

type Offer = { width: number; height: number; leaf: number }
type Result = {
  state: Offer
  ideal: number
  root: number[]
  child: number[]
  events: number[]
  repeat: number
}

// Layers(maxWidth=100, align=stretch) > Col(resize=1/2) > Rect(height=40).
// The child's natural offer is 40. Stretch overrides it exactly when the
// assigned height differs from the child's original measured height of 20.
function childBox({ height, leaf }: Offer) {
  const natural = height === 20 ? 40 : height
  return [leaf, natural / 2, natural / 2, natural, natural]
}

function changes(from: Offer, to: Offer) {
  const bounds = (s: Offer) => [[100, s.height], childBox(s).slice(0, 2), [s.leaf, 40]]
  const previous = bounds(from)
  return bounds(to).flatMap((box, i) => isDeepStrictEqual(box, previous[i]) ? [] : [i])
}

test("exhaustive BFS checks proposal, placement and intrinsic reuse against a closed-form layout", () => {
  const offers = [120, 160].flatMap(width => [10, 20, 60].flatMap(height => [24, 72].map(leaf => ({ width, height, leaf }))))
  const scene = createDefaultSharedSceneBackend()
  const writer = new CommandRingWriter()
  const params = new Float32Array(SUBTREE_PARAMS_WORDS).fill(NaN)
  params[ST_MODE] = SUBTREE_MODE_IDEAL_WIDTH
  const out = new Float32Array(SUBTREE_OUT_WORDS)
  function field(h: number, key: number, value: number) {
    const views = scene.chunkViews(soaHandleChunk(h))
    const words = key === HL_LAYOUT_FLAGS ? views.layoutU32 : views.layoutF32
    words[soaHandleSlot(h) * SOA_LAYOUT_STRIDE + key] = value
    scene.markDirty(h, SOA_DIRTY_LAYOUT)
  }
  function box(h: number) {
    const { geoF32 } = scene.chunkViews(soaHandleChunk(h))
    const base = soaHandleSlot(h) * SOA_GEO_STRIDE
    return [HG_BOUNDS_W, HG_BOUNDS_H, HG_MEASURED_H, HG_NATURAL_H, HG_PAINT_H].map(k => geoF32[base + k])
  }
  try {
    const report = modelCheck<Offer, Offer, Result>({
      name: "SceneLayout",
      initial: offers[0],
      events: () => offers,
      step(from, to) {
        const root = scene.allocNode("layers")
        const child = scene.allocNode("col")
        const leaf = scene.allocNode("rect")
        const handles = [root, child, leaf]
        scene.appendChild(root, child)
        scene.appendChild(child, leaf)
        field(root, HL_LAYOUT_FLAGS, 3) // stretch
        field(root, HL_MAX_W, 100)
        field(leaf, HL_HEIGHT, 40)
        field(leaf, HL_WIDTH, from.leaf)
        writer.reset()
        writer.setHeightFactor(child, 0.5)
        scene.commitCommands(writer.words, writer.length)
        scene.tickFrame(root, from.width, from.height, true)
        writer.reset()
        const ideal = () => {
          scene.layoutSubtree(writer.words, 0, root, params, out)
          return out[ST_OUT_PRIMARY]
        }
        if (from.leaf !== to.leaf) {
          field(leaf, HL_WIDTH, 48)
          ideal() // Refill the intrinsic cache while ancestor dirty bits remain set.
          field(leaf, HL_WIDTH, to.leaf)
        }
        const width = ideal()
        const tick = scene.tickFrame(root, to.width, to.height, true)
        const events: number[] = []
        for (let i = 0; i < tick.events.length; i += SCENE_EVENT_STRIDE_WORDS) {
          if (tick.events[i] !== SCENE_EVENT_BOUNDS_CHANGED) throw new Error("Unexpected layout event")
          events.push(handles.indexOf(tick.events[i + 1]))
        }
        const result = { state: to, ideal: width, root: box(root), child: box(child), events, repeat: 0 }
        const repeat = scene.tickFrame(root, to.width, to.height, true)
        result.repeat = repeat.laidOutNodes + repeat.events.length
        handles.forEach(h => scene.freeNode(h))
        return result
      },
      transitionInvariants: [{
        name: "intrinsic reads observe the last write even before dirty acknowledgement",
        check: (_, to, r) => r.ideal === to.leaf,
        fault: (from, to, r) => from.leaf !== to.leaf ? { ...r, ideal: 48 } : undefined,
      }, {
        name: "an equal-size remeasure still restores the placed paint height",
        check: (_, to, r) => isDeepStrictEqual(r.root, [100, to.height, 20, 20, to.height]),
        fault(from, to, r) {
          if (from.height === to.height && from.width !== to.width && from.leaf === to.leaf && to.height !== 20) {
            return { ...r, root: [...r.root.slice(0, 4), 20] }
          }
        },
      }, {
        name: "a changed placement starts with the original child measurement",
        check: (_, to, r) => isDeepStrictEqual(r.child, childBox(to)),
        fault(from, to, r) {
          if (from.height === 10 && to.height === 20 && from.width === to.width && from.leaf === to.leaf) {
            return { ...r, child: [to.leaf, 10, 10, 20, 20] }
          }
        },
      }, {
        name: "bounds events are the ordered geometric delta",
        check: (from, to, r) => isDeepStrictEqual(r.events, changes(from, to)),
        fault: (_, __, r) => r.events.length > 1 ? { ...r, events: [...r.events].reverse() } : undefined,
      }, {
        name: "repeating a committed placement is silent and skips measurement",
        check: (_, __, r) => r.repeat === 0,
        fault: (_, __, r) => ({ ...r, repeat: 1 }),
      }],
    })
    expect([report.states, report.transitions, report.controls.length]).toEqual([12, 144, 5])
  } finally {
    scene.dispose()
  }
})
