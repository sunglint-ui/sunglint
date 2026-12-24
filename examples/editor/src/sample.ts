import type { Commit, FileChange, Ref, Repository } from "./repository"

/**
 * A small project with a history, for browsers, which cannot run Git. It follows the same interface as a real
 * repository and keeps what you save until the page closes.
 */

type Files = Readonly<Record<string, string>>

interface Step {
  readonly id: string
  readonly parents: readonly string[]
  readonly author: string
  readonly date: string
  readonly subject: string
  /** Files that differ from the first parent. `null` deletes a file. */
  readonly files: Readonly<Record<string, string | null>>
}

const readme1 = `# Tide Table

Shows when the tide comes in.
`

const readme2 = `# Tide Table

Shows when the tide comes in, for any harbor.

## Usage

\`\`\`ts
import { nextHighTide } from "./src/tide"

nextHighTide(new Date(), harbors.hamburg)
\`\`\`
`

const readme3 = `# Tide Table

Shows when the tide comes in, for any harbor.

> This project is a sample. Nothing you do here leaves the page.

## Try it

1. Change this text and save it with **Cmd+S** or **Ctrl+S**.
2. Open **Changes** to compare it with the last commit.
3. Open **History** to see how the branches came together.

## Usage

\`\`\`ts
import { nextHighTide } from "./src/tide"

nextHighTide(new Date(), harbors.hamburg)
\`\`\`

## Harbors

| Harbor | High tide after noon | Range |
| :--- | ---: | ---: |
| Hamburg | 15:12 | 3.7 m |
| Brest | 16:48 | 6.1 m |
| Lisbon | 14:20 | 2.9 m |

- [x] Moon phases
- [x] Dark theme
- [ ] Wind and air pressure

More in \`docs/guide.md\`.
`

const tide1 = `const lunarDay = 24.84 * 60 * 60 * 1000

/** Two high tides fall in one lunar day. */
export function nextHighTide(now: Date, known: Date): Date {
  const period = lunarDay / 2
  const passed = (now.getTime() - known.getTime()) % period
  return new Date(now.getTime() + period - passed)
}
`

const tide2 = `import type { Harbor } from "./harbors"

const lunarDay = 24.84 * 60 * 60 * 1000

/** Two high tides fall in one lunar day. */
export function nextHighTide(now: Date, harbor: Harbor): Date {
  const period = lunarDay / 2
  const passed = (now.getTime() - harbor.knownHighTide) % period
  return new Date(now.getTime() + period - passed)
}
`

const tide3 = `import type { Harbor } from "./harbors"
import { springFactor } from "./moon"

const lunarDay = 24.84 * 60 * 60 * 1000

/** Two high tides fall in one lunar day. */
export function nextHighTide(now: Date, harbor: Harbor): Date {
  const period = lunarDay / 2
  const passed = (now.getTime() - harbor.knownHighTide) % period
  return new Date(now.getTime() + period - passed)
}

/** Height above low water in meters. The full and the new moon make it highest. */
export function heightAt(time: Date, harbor: Harbor): number {
  const wait = nextHighTide(time, harbor).getTime() - time.getTime()
  const phase = Math.cos((wait / (lunarDay / 2)) * 2 * Math.PI)
  return (harbor.range / 2) * (1 + phase) * springFactor(time)
}
`

const tide4 = tide3.replace(
  "const passed = (now.getTime() - harbor.knownHighTide) % period\n",
  "// A date before the known tide gives a negative remainder.\n  const passed = (((now.getTime() - harbor.knownHighTide) % period) + period) % period\n",
)

const tideNow = tide4.replace(
  "/** Height above low water in meters.",
  `/** The next tides, in order. */
export function highTides(now: Date, harbor: Harbor, count: number): Date[] {
  const first = nextHighTide(now, harbor).getTime()
  return Array.from({ length: count }, (_, i) => new Date(first + (i * lunarDay) / 2))
}

/** Height above low water in meters.`,
)

const harbors1 = `export interface Harbor {
  readonly name: string
  /** One high tide, in milliseconds since 1970. */
  readonly knownHighTide: number
  /** Difference between high and low water in meters. */
  readonly range: number
}

export const harbors = {
  hamburg: { name: "Hamburg", knownHighTide: Date.UTC(2026, 0, 3, 15, 12), range: 3.7 },
  brest: { name: "Brest", knownHighTide: Date.UTC(2026, 0, 3, 16, 48), range: 6.1 },
} satisfies Record<string, Harbor>
`

const harbors2 = harbors1.replace(
  "} satisfies",
  `  lisbon: { name: "Lisbon", knownHighTide: Date.UTC(2026, 0, 3, 14, 20), range: 2.9 },
} satisfies`,
)

const moon = `const newMoon = Date.UTC(2026, 0, 18, 19, 52)
const lunarMonth = 29.530588 * 24 * 60 * 60 * 1000

/** From 0 at the new moon to 0.5 at the full moon, and on to 1. */
export function moonPhase(time: Date): number {
  const passed = (time.getTime() - newMoon) / lunarMonth
  return passed - Math.floor(passed)
}

/** Sun and moon pull together twice a month. */
export function springFactor(time: Date): number {
  return 1 + 0.15 * Math.cos(4 * Math.PI * moonPhase(time))
}
`

const styles1 = `:root {
  --water: #1c7ed6;
  --sand: #f8f1e4;
}

body {
  background: var(--sand);
  font: 16px/1.5 system-ui, sans-serif;
}
`

const styles2 = `${styles1}
@media (prefers-color-scheme: dark) {
  :root {
    --water: #74c0fc;
    --sand: #10151c;
  }

  body {
    color: #dee2e6;
  }
}
`

const guide = `# Guide

## Where the numbers come from

The moon passes over the same place every **24 hours and 50 minutes**. Two high tides fall in that time, so the next
one is about 12 hours and 25 minutes after the last.

## What is left out

Wind and air pressure can move the water by more than a meter. Do not use this table to navigate.
`

const packageJson = `{
  "name": "tide-table",
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "test": "bun test"
  }
}
`

const tests = `import { expect, test } from "bun:test"
import { harbors } from "../src/harbors"
import { nextHighTide } from "../src/tide"

test("the next tide is less than half a lunar day away", () => {
  const now = new Date("2025-11-02T08:00:00Z")
  const wait = nextHighTide(now, harbors.hamburg).getTime() - now.getTime()
  expect(wait).toBeGreaterThan(0)
  expect(wait).toBeLessThan(12.42 * 60 * 60 * 1000)
})
`

const steps: readonly Step[] = [
  { id: "3f0c1a9e", parents: [], author: "Ann Berg", date: "2026-11-02T09:10", subject: "Start with one tide", files: { "README.md": readme1, "package.json": packageJson, "src/tide.ts": tide1 } },
  { id: "8b27d4f1", parents: ["3f0c1a9e"], author: "Ann Berg", date: "2026-11-04T14:25", subject: "Support any harbor", files: { "README.md": readme2, "src/harbors.ts": harbors1, "src/tide.ts": tide2 } },
  { id: "51e9a7c3", parents: ["8b27d4f1"], author: "Bo Lind", date: "2026-11-06T10:02", subject: "Work out the phase of the moon", files: { "src/moon.ts": moon } },
  { id: "c4d81b60", parents: ["8b27d4f1"], author: "Ann Berg", date: "2026-11-06T16:40", subject: "Add a page style", files: { "styles.css": styles1 } },
  { id: "e7726f0d", parents: ["51e9a7c3"], author: "Bo Lind", date: "2026-11-09T11:18", subject: "Raise the tide at full and new moon", files: { "src/tide.ts": tide3 } },
  { id: "19ab53ce", parents: ["c4d81b60"], author: "Chen Yu", date: "2026-11-10T08:55", subject: "Add Lisbon", files: { "src/harbors.ts": harbors2 } },
  { id: "a05e2c78", parents: ["19ab53ce", "e7726f0d"], author: "Ann Berg", date: "2026-11-11T13:30", subject: "Merge branch 'moon'", files: { "src/moon.ts": moon, "src/tide.ts": tide3 } },
  { id: "6d3f98b4", parents: ["a05e2c78"], author: "Chen Yu", date: "2026-11-13T09:47", subject: "Follow the system's dark theme", files: { "styles.css": styles2 } },
  { id: "f2107ae9", parents: ["a05e2c78"], author: "Ann Berg", date: "2026-11-13T15:12", subject: "Write a guide", files: { "docs/guide.md": guide } },
  { id: "0ec64d15", parents: ["a05e2c78"], author: "Bo Lind", date: "2026-11-14T10:33", subject: "Test a date before the known tide", files: { "test/tide.test.ts": tests } },
  { id: "b98c71f2", parents: ["0ec64d15"], author: "Bo Lind", date: "2026-11-14T10:58", subject: "Fix tides in the past", files: { "src/tide.ts": tide4 } },
  { id: "7a4e06d3", parents: ["f2107ae9", "b98c71f2"], author: "Ann Berg", date: "2026-11-16T09:20", subject: "Merge branch 'past-dates'", files: { "src/tide.ts": tide4, "test/tide.test.ts": tests } },
  { id: "d15b8e47", parents: ["7a4e06d3", "6d3f98b4"], author: "Ann Berg", date: "2026-11-17T17:05", subject: "Merge branch 'dark-theme'", files: { "styles.css": styles2 } },
  { id: "2c90fa6b", parents: ["d15b8e47"], author: "Chen Yu", date: "2026-11-19T11:41", subject: "Draft a chart of the day", files: { "src/chart.ts": "import type { Harbor } from \"./harbors\"\nimport { heightAt } from \"./tide\"\n\n/** One height for every hour. */\nexport function dayChart(day: Date, harbor: Harbor): number[] {\n  return Array.from({ length: 24 }, (_, hour) => heightAt(new Date(day.getTime() + hour * 3_600_000), harbor))\n}\n" } },
  { id: "94d7e3a8", parents: ["d15b8e47"], author: "Ann Berg", date: "2026-11-20T08:30", subject: "Explain how to try the project", files: { "README.md": readme3 } },
]

const refs: Readonly<Record<string, readonly Ref[]>> = {
  "94d7e3a8": [{ name: "main", kind: "branch", current: true }],
  "2c90fa6b": [{ name: "chart", kind: "branch" }],
  "d15b8e47": [{ name: "origin/main", kind: "remote" }, { name: "v1.0", kind: "tag" }],
}

const snapshots = new Map<string, Files>()
for (const { id, parents, files } of steps) {
  const next: Record<string, string> = { ...snapshots.get(parents[0]) }
  for (const [path, text] of Object.entries(files)) {
    if (text === null) delete next[path]
    else next[path] = text
  }
  snapshots.set(id, next)
}

const commits: readonly Commit[] = steps.map(({ id, parents, author, date, subject }): Commit => ({
  hash: id, parents, author, time: Date.parse(date), subject, refs: refs[id] ?? [],
})).reverse()

function compare(before: Files, after: Files): FileChange[] {
  const changes: FileChange[] = []
  for (const path of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    if (before[path] === after[path]) continue
    changes.push({ path, kind: before[path] === undefined ? "added" : after[path] === undefined ? "deleted" : "modified" })
  }
  return changes
}

export function createSampleRepository(): Repository {
  const head = "94d7e3a8"
  const disk: Record<string, string> = { ...snapshots.get(head), "src/tide.ts": tideNow, "docs/ideas.md": "# Ideas\n\n- Show the tide on a watch face\n- Warn before the path to the island floods\n" }

  return {
    name: "tide-table",
    files: async () => Object.keys(disk).sort(),
    async read(path, commit) {
      const text = (commit === undefined ? disk : snapshots.get(commit)!)[path]
      return text === undefined ? { reason: "This file is not in this version." } : { text }
    },
    async write(path, text, expected) {
      if (disk[path] !== expected) return "changed"
      disk[path] = text
      return "saved"
    },
    status: async () => ({ branch: "main", head, changes: compare(snapshots.get(head)!, disk) }),
    history: async () => ({ commits, head, truncated: false }),
    changesIn: async ({ hash, parents }) => compare(snapshots.get(parents[0]) ?? {}, snapshots.get(hash)!),
  }
}
