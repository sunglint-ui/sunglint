import { expect, test } from "bun:test"
import { isDeepStrictEqual } from "node:util"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { SCENE_EVENT_BOUNDS_CHANGED, SCENE_EVENT_STRIDE_WORDS } from "../../src/runtime/shared-scene-bridge"
import {
  HG_BOUNDS_X, HL_HEIGHT, HL_LAYOUT_FLAGS, HL_WIDTH, SOA_DIRTY_LAYOUT, SOA_DIRTY_SUBTREE_LAYOUT,
  SOA_DIRTY_SUBTREE_TOPOLOGY, SOA_DIRTY_TEXT, SOA_DIRTY_TOPOLOGY, SOA_GEO_STRIDE, SOA_LAYOUT_STRIDE,
  SOA_TOPO_STRIDE, TOPO_DIRTY_MASK, soaHandleChunk, soaHandleSlot,
} from "../../src/runtime/soa-store"
import { modelCheck } from "./model-checker"

type State = { viewport: number; delta: number; tail: number }
type Result = { state: State; boxes: number[][]; events: number[]; pending: number }
const layoutMask = SOA_DIRTY_LAYOUT | SOA_DIRTY_TEXT | SOA_DIRTY_TOPOLOGY |
  SOA_DIRTY_SUBTREE_LAYOUT | SOA_DIRTY_SUBTREE_TOPOLOGY
const count = 96
const first = 15
const last = 49

// Two opposite height edits move exactly the intervening interval. An
// independent edit near the tail must survive convergence of the prefix.
function boxes({ viewport, delta, tail }: State) {
  const x = viewport - 80
  return [[0, 0, viewport, count * 8], [x, 0, 80, count * 8],
    ...Array.from({ length: count }, (_, i) => [
      x, i * 8 + (i > first && i <= last ? delta : 0), i === count - 1 ? tail : 8,
      8 + (i === first ? delta : i === last ? -delta : 0),
    ])]
}

test("exhaustive BFS checks stack prefix convergence, origin changes and ordered publication", () => {
  const states = [80, 112].flatMap(viewport => [-1, 0, 1].flatMap(delta =>
    [8, 16].map(tail => ({ viewport, delta, tail }))))
  const scene = createDefaultSharedSceneBackend()
  function write(h: number, key: number, value: number) {
    const views = scene.chunkViews(soaHandleChunk(h))
    const words = key === HL_LAYOUT_FLAGS ? views.layoutU32 : views.layoutF32
    words[soaHandleSlot(h) * SOA_LAYOUT_STRIDE + key] = value
    scene.markDirty(h, SOA_DIRTY_LAYOUT)
  }
  try {
    const report = modelCheck<State, State, Result>({
      name: "StackIntervals",
      initial: states[0],
      events: () => states,
      step(from, to) {
        const root = scene.allocNode("layers")
        const stack = scene.allocNode("col")
        scene.appendChild(root, stack)
        write(root, HL_LAYOUT_FLAGS, 2 << 3) // justify=end
        write(stack, HL_WIDTH, 80)
        const expected = boxes(from)
        const children = Array.from({ length: count }, (_, i) => {
          const h = scene.allocNode("rect")
          scene.appendChild(stack, h)
          write(h, HL_WIDTH, expected[i + 2][2])
          write(h, HL_HEIGHT, expected[i + 2][3])
          return h
        })
        const handles = [root, stack, ...children]
        scene.tickFrame(root, from.viewport, count * 8, true)
        scene.markDirty(children[first], SOA_DIRTY_LAYOUT)
        scene.tickFrame(root, from.viewport, count * 8, true)

        // Deliberately mark in reverse order and touch the first item twice.
        if (from.tail !== to.tail) write(children[count - 1], HL_WIDTH, to.tail)
        if (from.delta !== to.delta) {
          write(children[last], HL_HEIGHT, 8 - to.delta)
          write(children[first], HL_HEIGHT, 9)
          write(children[first], HL_HEIGHT, 8 + to.delta)
        }
        const tick = scene.tickFrame(root, to.viewport, count * 8, true)
        const events: number[] = []
        for (let i = 0; i < tick.events.length; i += SCENE_EVENT_STRIDE_WORDS) {
          if (tick.events[i] !== SCENE_EVENT_BOUNDS_CHANGED) throw new Error("unexpected layout event")
          events.push(handles.indexOf(tick.events[i + 1]))
        }
        let pending = 0
        const actual = handles.map(h => {
          const { geoF32, topo } = scene.chunkViews(soaHandleChunk(h))
          const base = soaHandleSlot(h) * SOA_GEO_STRIDE + HG_BOUNDS_X
          pending |= topo[soaHandleSlot(h) * SOA_TOPO_STRIDE + TOPO_DIRTY_MASK] & layoutMask
          return Array.from(geoF32.subarray(base, base + 4))
        })
        handles.forEach(h => scene.freeNode(h))
        return { state: to, boxes: actual, events, pending }
      },
      transitionInvariants: [{
        name: "prefix equality cannot mask a new global origin",
        check: (_, to, r) => r.boxes.slice(1).every(b => b[0] === to.viewport - 80),
        fault(from, to, r) {
          if (from.viewport !== to.viewport && from.delta === to.delta) {
            const stale = r.boxes.map((b, i) => i < 18 ? b : [from.viewport - 80, ...b.slice(1)])
            return { ...r, boxes: stale }
          }
        },
      }, {
        name: "compensating edits preserve the independent dirty tail",
        check: (_, to, r) => boxes(to).every((b, i) => isDeepStrictEqual(b.slice(1), r.boxes[i].slice(1))),
        fault(from, to, r) {
          if (from.delta !== to.delta && from.tail !== to.tail) {
            return { ...r, boxes: [...r.boxes.slice(0, -1), boxes(from).at(-1)!] }
          }
        },
      }, {
        name: "the event stream contains only changed boxes in tree order",
        check(from, to, r) {
          const old = boxes(from)
          return isDeepStrictEqual(r.events, boxes(to).flatMap((b, i) => isDeepStrictEqual(old[i], b) ? [] : [i]))
        },
        fault: (_, __, r) => r.events.length > 1 ? { ...r, events: [...r.events].reverse() } : undefined,
      }, {
        name: "successful partial placement acknowledges every edited child",
        check: (_, __, r) => r.pending === 0,
        fault: (from, to, r) => from.tail !== to.tail ? { ...r, pending: SOA_DIRTY_LAYOUT } : undefined,
      }],
    })
    expect([report.states, report.transitions, report.controls.length]).toEqual([12, 144, 4])
  } finally {
    scene.dispose()
  }
})
