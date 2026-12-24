import { describe, expect, test } from "bun:test"
import { random } from "../../../packages/ui/test/harness"
import { layoutGraph, type GraphLine, type GraphRow } from "../src/graph"
import type { Commit } from "../src/repository"

function commit(hash: string, ...parents: string[]): Commit {
  return { hash, parents, author: "Ann", time: 0, subject: hash, refs: [] }
}

/** Random histories, newest first. Parents can be missing, as in a list that was cut off. */
function randomHistory(seed: number): Commit[] {
  const next = random(seed)
  const count = 1 + Math.floor(next() * 40)
  return Array.from({ length: count }, (_, i) => {
    const parents = new Set<string>()
    const wanted = next() < 0.1 ? 0 : next() < 0.7 ? 1 : next() < 0.9 ? 2 : 3
    for (let p = 0; p < wanted; p++) parents.add(`c${i + 1 + Math.floor(next() * next() * 12)}`)
    return commit(`c${i}`, ...parents)
  })
}

const lanesOf = (lines: readonly GraphLine[]) => lines.map(line => line.lane).sort((a, b) => a - b)

/** Follow a line down from a row's bottom edge to the commit where it ends. */
function follow(rows: readonly GraphRow[], from: number, line: GraphLine): number | undefined {
  for (let i = from + 1; i < rows.length; i++) {
    if (rows[i].above.some(above => above.lane === line.lane)) return i
    const through = rows[i].through.find(other => other.lane === line.lane)
    if (!through) throw new Error(`Lane ${line.lane} breaks off at row ${i}`)
    expect(through.color).toBe(line.color)
  }
  return undefined
}

describe("the branch graph", () => {
  test("every line leads from a commit to its parent, unbroken and in a lane of its own", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const commits = randomHistory(seed)
      const head = seed % 3 ? `c${seed % commits.length}` : undefined
      const { rows, lanes } = layoutGraph(commits, head)
      rows.forEach((row, i) => {
        const bottom = new Map([...row.through, ...row.below].map(line => [line.lane, line.color]))
        // `below` may join a line that already passes through, but then it is the same line.
        for (const line of [...row.through, ...row.below]) expect(bottom.get(line.lane)).toBe(line.color)
        const top = lanesOf([...row.through, ...row.above])
        expect(new Set(top).size).toBe(top.length)
        expect(row.through.some(line => line.lane === row.lane)).toBe(false)
        if (rows[i + 1]) expect(lanesOf([...rows[i + 1].through, ...rows[i + 1].above])).toEqual([...bottom.keys()].sort((a, b) => a - b))
        expect(Math.max(row.lane, ...bottom.keys())).toBeLessThan(lanes)

        expect(row.below).toHaveLength(commits[i].parents.length)
        commits[i].parents.forEach((parent, p) => {
          const at = commits.findIndex(other => other.hash === parent)
          expect(follow(rows, i, row.below[p])).toBe(at < 0 ? undefined : at)
        })
      })
      if (head) expect(rows[commits.findIndex(other => other.hash === head)].lane).toBe(0)
    }
  })

  test("a merged branch leaves the current one and returns to it", () => {
    const { rows, lanes } = layoutGraph([
      commit("merge", "main2", "side"), commit("side", "base"), commit("main2", "base"), commit("base"),
    ], "merge")
    expect(rows.map(row => row.lane)).toEqual([0, 1, 0, 0])
    expect(rows[0].below.map(line => line.lane)).toEqual([0, 1])
    expect(lanesOf(rows[3].above)).toEqual([0, 1])
    expect(lanes).toBe(2)
  })
})
