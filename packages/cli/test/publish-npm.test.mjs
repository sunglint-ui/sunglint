import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { join, relative } from "node:path"
import { inputs, reusableRun } from "../../../scripts/macos-addons.mjs"
import { publishPlan, releasePackages } from "../../../scripts/publish-npm.mjs"
import { ciVerdict } from "../../../scripts/require-ci.mjs"

const packages = join(import.meta.dir, "../..")

test("GS-11: a release has every public package, each after the ones that it depends on", () => {
  const manifests = readdirSync(packages).map(name => join(packages, name, "package.json")).filter(existsSync)
    .map(path => JSON.parse(readFileSync(path, "utf8"))).filter(manifest => !manifest.private)
  const names = releasePackages().map(entry => entry.name)
  const nativeVersions = Object.values(manifests.find(manifest => manifest.name === "@sunglint/native").publishConfig.optionalDependencies)
  expect(new Set([...manifests.map(manifest => manifest.version), ...nativeVersions]).size).toBe(1)
  const order = name => names.indexOf(name)
  const native = Object.keys(manifests.find(manifest => manifest.name === "@sunglint/native").publishConfig.optionalDependencies)
  expect(names.toSorted()).toEqual([...manifests.map(manifest => manifest.name), ...native].toSorted())
  for (const { name, dependencies = {}, publishConfig } of manifests) {
    const needed = [...Object.keys(dependencies), ...Object.keys(publishConfig?.optionalDependencies ?? {})]
    for (const dependency of needed.filter(entry => names.includes(entry))) expect([name, dependency, order(dependency) < order(name)]).toEqual([name, dependency, true])
  }
})

test("GS-11: a release publishes what npm lacks, and needs the token only for a package that npm does not know", () => {
  const names = ["a", "b", "c"]
  const release = names.map(name => ({ name, version: "2" }))
  const states = [undefined, [], ["1"], ["2"], ["1", "2"]]
  for (const a of states) for (const b of states) for (const c of states) for (const hasToken of [true, false]) {
    const versions = [a, b, c]
    const published = new Map(names.flatMap((name, index) => (versions[index] ? [[name, versions[index]]] : [])))
    const unknown = names.filter(name => !published.has(name))
    if (unknown.length && !hasToken) {
      expect(() => publishPlan(release, published, hasToken)).toThrow(unknown.join(", "))
      continue
    }
    const plan = publishPlan(release, published, hasToken)
    expect(plan.map(entry => entry.name)).toEqual(names.filter((_, index) => !versions[index]?.includes("2")))
    // After a stop anywhere, the next run does exactly the rest.
    for (let done = 0; done <= plan.length; done++) {
      const now = new Map(published)
      for (const { name } of plan.slice(0, done)) now.set(name, [...(now.get(name) ?? []), "2"])
      expect(publishPlan(release, now, true)).toEqual(plan.slice(done))
    }
  }
})

test("GS-11: a release needs a CI run of main that passed, and waits for one that has not ended", () => {
  const kinds = []
  for (const head_branch of ["main", "other"]) for (const event of ["push", "workflow_dispatch", "pull_request"]) {
    for (const [status, conclusion] of [["queued", null], ["in_progress", null], ["completed", "success"], ["completed", "failure"], ["completed", "cancelled"]]) {
      kinds.push({ head_branch, event, status, conclusion })
    }
  }
  const counts = run => run.head_branch === "main" && run.event !== "pull_request"
  expect(ciVerdict([])).toBe("missing")
  for (const a of kinds) for (const b of kinds) {
    const own = [a, b].filter(counts)
    const expected = !own.length ? "missing" : own.some(run => run.conclusion === "success") ? "passed" : own.some(run => !run.conclusion) ? "running" : "failed"
    expect(ciVerdict([a, b])).toBe(expected)
  }
})

// Counterexample: a release run uploads the addons again under the same names, one processor at a time. A rehearsal on main found its own.
test("GS-11: macOS addons are used again only from CI on our own main and only for the same sources", async () => {
  const content = { HEAD: "new", same: "new", old: "old" }
  const artifacts = []
  const workflows = new Map()
  for (const expired of [false, true]) for (const head_branch of ["main", "other"]) for (const head_repository_id of [1, 2]) for (const head_sha of ["same", "old", "unknown"]) for (const workflow of ["ci.yml", "release-native.yml"]) {
    const id = artifacts.length + 1
    workflows.set(id * 10, `.github/workflows/${workflow}`)
    artifacts.push({ id, expired, workflow_run: { id: id * 10, repository_id: 1, head_repository_id, head_branch, head_sha } })
  }
  const usable = ({ expired, workflow_run: run }) => !expired && run.head_branch === "main" && run.head_repository_id === 1 && run.head_sha === "same" && workflows.get(run.id).endsWith("/ci.yml")
  const find = found => reusableRun(found, "HEAD", sha => content[sha], async id => workflows.get(id))
  for (const a of artifacts) for (const b of artifacts) {
    const expected = [a, b].filter(usable).map(artifact => artifact.workflow_run.id)
    expect(await find([a, b])).toBe(expected.length ? Math.max(...expected) : undefined)
  }
  expect(await find([])).toBeUndefined()
})

test("GS-11: a change of any crate or shader in the macOS addons asks for new ones", () => {
  const root = join(packages, "..")
  const covered = path => inputs.some(input => path === input || path.startsWith(`${input}/`))
  for (const input of inputs) expect([input, existsSync(join(root, input))]).toEqual([input, true])
  const tree = execFileSync("cargo", ["tree", "--locked", "--package", "sunglint-macos", "--package", "sunglint-hal", "--target", "aarch64-apple-darwin",
    "--edges", "normal,build", "--prefix", "none", "--format", "{p}"], { cwd: root, encoding: "utf8" })
  const crates = [...new Set([...tree.matchAll(/\((\/[^)]+)\)/g)].map(match => relative(realpathSync(root), match[1])).filter(path => path.startsWith("packages/")))]
  expect(crates.length).toBeGreaterThan(4)
  expect(crates.filter(path => !covered(path))).toEqual([])
  const sources = readdirSync(join(packages, "ui/src"), { recursive: true }).filter(name => name.endsWith(".ts"))
  const shaders = sources.filter(name => /@(?:vertex|fragment|compute)\b/.test(readFileSync(join(packages, "ui/src", name), "utf8")))
  expect(shaders.length).toBeGreaterThan(1)
  expect(shaders.filter(name => !covered(`packages/ui/src/${name}`))).toEqual([])
})

test("GS-11: CI keeps the macOS addons of every processor under the names that a release looks for", () => {
  const read = path => readFileSync(join(packages, "..", path), "utf8")
  const targets = Object.keys(JSON.parse(read("packages/native/prebuilt-platforms.json"))).filter(target => target.startsWith("darwin-"))
  const [ci, release] = ["ci.yml", "release-native.yml"].map(name => read(`.github/workflows/${name}`))
  for (const target of targets) {
    expect(ci).toContain(`--target ${target} `)
    expect(ci).toContain(`          name: native-${target}\n          path: dist/native-${target}/\n`)
  }
  expect(release).toContain(`target: [${targets.join(", ")}]`)
})

test("GS-11: a workflow does not run a pull request on our own machine, which builds the released macOS addons", () => {
  const directory = join(packages, "../.github/workflows"), own = []
  for (const file of readdirSync(directory).filter(name => name.endsWith(".yml"))) {
    const { on, jobs } = Bun.YAML.parse(readFileSync(join(directory, file), "utf8"))
    const events = typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys(on)
    expect(events).not.toContain("pull_request_target")
    for (const [name, job] of Object.entries(jobs)) {
      if (![job["runs-on"]].flat().includes("self-hosted")) continue
      own.push(`${file} ${name}`)
      if (events.includes("pull_request")) expect(job.if).toMatch(/^github\.event_name != 'pull_request' && [^|]+$/)
      expect(job["timeout-minutes"]).toBeLessThanOrEqual(60)
    }
  }
  expect(own).toEqual(["ci.yml native-macos"])
})
