import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
// @ts-expect-error plain ESM shared with the Node smoke script
import { GETTING_STARTED_PATHS, parseScript } from "../../scripts/getting-started-paths.mjs"

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8")
const examples = fileURLToPath(new URL("../../docs/getting-started/_examples", import.meta.url))
const scripts = readdirSync(examples).filter(name => name.endsWith(".sh")).map(name => name.slice(0, -3)).sort()
const paths = Object.keys(GETTING_STARTED_PATHS).sort()

test("GS-1: every command file shown in Quick Start is executed by CI, and vice versa", () => {
  expect(scripts).toEqual(paths)
  const page = read("docs/getting-started/quick-start.md")
  const workflow = read(".github/workflows/ci.yml")
  for (const path of paths) {
    expect(page).toContain(`(./_examples/${path}.sh `)
    expect(workflow).toMatch(new RegExp(`smoke-getting-started\\.mjs.*\\b${path}\\b`))
  }
})

test("GS-1: every command file parses, and each develop path creates the project it serves", () => {
  for (const path of paths) {
    const steps = parseScript(read(`docs/getting-started/_examples/${path}.sh`))
    expect(steps.length).toBeGreaterThan(0)
    if (GETTING_STARTED_PATHS[path].requires) continue
    expect(steps.map((step: { kind: string }) => step.kind)).toEqual(["create", "cd", "exec", "serve"])
  }
  expect(() => parseScript("yarn create sunglint my-app")).toThrow(/Unrecognized create/)
})
