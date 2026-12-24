import { expect, test } from "bun:test"
import { isDeepStrictEqual } from "node:util"
import { createDefaultSharedSceneBackend } from "../../src/runtime/scene-wasm"
import { CommandRingWriter } from "../../src/runtime/shared-scene-bridge"
import {
  SOA_TOPO_STRIDE, TOPO_FIRST_CHILD, TOPO_LAST_CHILD, TOPO_NEXT_SIBLING, TOPO_PARENT,
  TOPO_PREV_SIBLING, soaHandleChunk, soaHandleSlot,
} from "../../src/runtime/soa-store"
import { modelCheck } from "./model-checker"

type Forest = number[][]
type Edit = { kind: "insert" | "remove" | "clear" | "recycle"; p: number; child: number; before: number }
const ids = [0, 1, 2]

// Independent ordered-list semantics. Reachability descends through children.
// Rust checks the prospective parent's ancestor chain and splices sibling links.
function edit(from: Forest, { kind, p, child, before }: Edit): Forest | undefined {
  if (kind === "insert") {
    const reachesParent = (id: number): boolean => id === p || from[id].some(reachesParent)
    if (reachesParent(child) || child === before || (before !== -1 && !from[p].includes(before))) return
  }
  if (kind === "remove" && !from[p].includes(child)) return
  if (kind === "clear") return from.map((row, id) => id === p ? [] : row)
  const next = from.map(row => row.filter(id => id !== child))
  if (kind === "recycle") next[child] = []
  if (kind === "insert") next[p].splice(before === -1 ? next[p].length : next[p].indexOf(before), 0, child)
  return next
}

function projection(forest: Forest) {
  return ids.map(id => {
    const parent = forest.findIndex(row => row.includes(id))
    const siblings = forest[parent] ?? []
    const i = siblings.indexOf(id)
    return [parent, forest[id][0] ?? -1, forest[id].at(-1) ?? -1, siblings[i - 1] ?? -1, siblings[i + 1] ?? -1]
  })
}

test("exhaustive BFS over ordered forests checks Rust admission, sibling links and generation reuse", () => {
  const events: Edit[] = []
  for (const p of ids) {
    events.push({ kind: "clear", p, child: p, before: -1 }, { kind: "recycle", p, child: p, before: -1 })
    for (const child of ids) {
      events.push({ kind: "remove", p, child, before: -1 })
      for (const before of [-1, ...ids]) events.push({ kind: "insert", p, child, before })
    }
  }
  type Result = { state: Forest; accepted: boolean; links: number[][]; stale: boolean }
  const backend = createDefaultSharedSceneBackend()
  const writer = new CommandRingWriter()
  try {
    const report = modelCheck<Forest, Edit, Result>({
      name: "SceneForest",
      initial: [[], [], []],
      events: () => events,
      step(from, e) {
        const handles = ids.map(() => backend.allocNode("col"))
        from.forEach((row, p) => row.forEach(c => backend.appendChild(handles[p], handles[c])))
        writer.reset()
        const child = handles[e.child]
        const p = handles[e.p]
        switch (e.kind) {
          case "clear": writer.clearChildren(p); break
          case "recycle": writer.freeNode(child); break
          case "remove": writer.removeChild(p, child); break
          case "insert": writer.insertBefore(p, child, handles[e.before] ?? 0); break
        }
        const { executed, skipped } = backend.commitCommands(writer.words, writer.length)
        let stale = false
        if (e.kind === "recycle") {
          handles[e.child] = backend.allocNode("col")
          stale = backend.isAlive(child) || backend.appendChild(handles[(e.child + 1) % 3], child)
            || backend.freeNode(child) || handles[e.child] >>> 8 !== child >>> 8
        }
        const links = handles.map(h => {
          const { topo } = backend.chunkViews(soaHandleChunk(h))
          return [TOPO_PARENT, TOPO_FIRST_CHILD, TOPO_LAST_CHILD, TOPO_PREV_SIBLING, TOPO_NEXT_SIBLING].map(k => {
            const link = topo[soaHandleSlot(h) * SOA_TOPO_STRIDE + k]
            return link === 0 ? -1 : handles.includes(link) ? handles.indexOf(link) : -2
          })
        })
        handles.forEach(h => backend.freeNode(h))
        if (executed + skipped !== 1) throw new Error("one edit must yield one decision")
        return { state: edit(from, e) ?? from, links, accepted: executed === 1, stale }
      },
      transitionInvariants: [{
        name: "only legal edits commit",
        check: (from, e, out) => out.accepted === Boolean(edit(from, e)),
        fault(from, e, out) {
          if (e.kind === "insert" && from[e.child].includes(e.p)) return { ...out, accepted: true }
        },
      }, {
        name: "the five live links encode the exact ordered forest after every edit",
        check: (_, __, out) => isDeepStrictEqual(out.links, projection(out.state)),
        fault(from, e, out) {
          if (e.kind === "clear" && from[e.p].length) return { ...out, links: projection(from) }
        },
      }, {
        name: "a recycled slot rejects its previous owner",
        check: (_, __, out) => !out.stale,
        fault(_, e, out) {
          if (e.kind === "recycle") return { ...out, stale: true }
        },
      }],
    })
    expect([report.states, report.transitions, report.controls.length]).toEqual([19, 969, 3])
  } finally {
    backend.dispose()
  }
})
