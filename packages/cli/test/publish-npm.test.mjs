import { expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { publishPlan, releasePackages } from "../../../scripts/publish-npm.mjs"
import { ciVerdict } from "../../../scripts/require-ci.mjs"

const packages = join(import.meta.dir, "../..")

test("GS-11: a release has every public package, each after the ones that it depends on", () => {
  const manifests = readdirSync(packages).map(name => join(packages, name, "package.json")).filter(existsSync)
    .map(path => JSON.parse(readFileSync(path, "utf8"))).filter(manifest => !manifest.private)
  const names = releasePackages().map(entry => entry.name)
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
