import type { Commit } from "./repository"

/** A line in one lane. Lanes are columns, counted from the left. */
export interface GraphLine {
  readonly lane: number
  /** Lines of one branch share a color, whatever lane it is in. */
  readonly color: number
}

/**
 * One row of the graph. Lines meet the next row at the same lane:
 * `through` and `below` leave at the bottom edge, and the next row's `through` and `above` enter there.
 */
export interface GraphRow extends GraphLine {
  readonly through: readonly GraphLine[]
  /** Lines from children, which end at this commit. */
  readonly above: readonly GraphLine[]
  /** Lines to parents, which start at this commit. */
  readonly below: readonly GraphLine[]
}

export interface Graph {
  readonly rows: readonly GraphRow[]
  readonly lanes: number
}

interface Lane extends GraphLine {
  /** The commit this line leads to. */
  readonly target: string
  /** A lane kept free for the current branch until its first line. */
  readonly reserved?: boolean
}

/**
 * Give every commit a lane so that no two lines share one. `commits` lists each commit before its parents.
 *
 * A branch keeps its lane for its whole length, and the current branch keeps the leftmost one.
 */
export function layoutGraph(commits: readonly Commit[], head?: string): Graph {
  const open: (Lane | undefined)[] = head ? [{ lane: 0, color: 0, target: head, reserved: true }] : []
  let colors = open.length
  let lanes = open.length

  function openLane(target: string): Lane {
    const free = open.indexOf(undefined)
    const lane = { lane: free < 0 ? open.length : free, color: colors++, target }
    open[lane.lane] = lane
    lanes = Math.max(lanes, open.length)
    return lane
  }

  const rows = commits.map(({ hash, parents }): GraphRow => {
    const arriving = open.filter(lane => lane?.target === hash) as Lane[]
    const { lane, color } = arriving[0] ?? openLane(hash)
    for (const line of open) if (line?.target === hash) open[line.lane] = undefined
    const through = open.filter(line => line && !line.reserved) as Lane[]

    const below = parents.map((parent, index): Lane => {
      if (index === 0) return open[lane] = { lane, color, target: parent }
      const known = open.find(line => line?.target === parent)
      if (!known) return openLane(parent)
      // A merge can name the current branch before its own line begins.
      return open[known.lane] = { lane: known.lane, color: known.color, target: parent }
    })
    return { lane, color, through, above: arriving.filter(line => !line.reserved), below }
  })
  return { rows, lanes }
}
