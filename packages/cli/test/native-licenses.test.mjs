import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { formatNotices, linkedCrates, textsOf, thirdPartyLicenses } from "../../native/scripts/third-party-licenses.mjs"

const repoRoot = join(import.meta.dir, "../../..")

function random(seed) {
  return bound => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * bound)
  }
}

const targets = {
  "darwin-arm64": ["aarch64-apple-darwin", "sunglint-macos"],
  "win32-x64": ["x86_64-pc-windows-gnullvm", "sunglint-windows"],
  "linux-x64": ["x86_64-unknown-linux-gnu", "sunglint-linux"],
}

for (const [target, [triple, window]] of Object.entries(targets)) {
  test(`GS-10: the notices for ${target} name every crate that Cargo links into its addons`, () => {
    const notices = thirdPartyLicenses(target)
    const tree = execFileSync("cargo", ["tree", "--locked", "--package", window, "--package", "sunglint-hal", "--features", "sunglint-hal/vulkan",
      "--target", triple, "--edges", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}"], { cwd: repoRoot, encoding: "utf8" })
    const crates = [...new Set(tree.split("\n").filter(line => line && !line.includes("(/")).map(line => line.replace(/ v(\S+).*/, " $1")))]
    expect(crates.length).toBeGreaterThan(40)
    expect(crates.filter(name => !notices.includes(`\n${name} (`))).toEqual([])
    expect(notices).toContain("Copyright (c) 2020-present LongYinan")
    expect(notices).toContain("UNICODE LICENSE V3")
    expect(notices.includes("MinGW-w64 runtime licensing")).toBe(target.startsWith("win32"))
    expect(notices).not.toMatch(/<\/?(?:pre|code|p|h\d)>|&#\d+;/)
  }, 120000)
}

test("GS-10: the notices follow exactly the links that run in the addon", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed)
    const size = 2 + next(12)
    const packages = Array.from({ length: size }, (_, id) => ({
      id, name: `crate-${id}`, source: id === 0 || next(5) === 0 ? null : "registry",
      targets: [{ kind: [id > 0 && next(5) === 0 ? "proc-macro" : "lib"] }],
    }))
    const nodes = packages.map(({ id }) => ({
      id, deps: Array.from({ length: next(4) }, () => ({
        pkg: next(size), dep_kinds: Array.from({ length: 1 + next(2) }, () => ({ kind: [null, "build", "dev"][next(3)] })),
      })),
    }))
    const reaches = (id, seen) => {
      if (seen.has(id)) return seen
      seen.add(id)
      for (const { pkg, dep_kinds: kinds } of nodes[id].deps) {
        if (packages[pkg].targets[0].kind[0] === "lib" && kinds.some(entry => entry.kind === null)) reaches(pkg, seen)
      }
      return seen
    }
    const expected = [...reaches(0, new Set())].filter(id => packages[id].source).sort((a, b) => a - b)
    expect(linkedCrates({ packages, resolve: { nodes } }, ["crate-0"]).map(entry => entry.id).sort((a, b) => a - b)).toEqual(expected)
  }
  expect(() => linkedCrates({ packages: [], resolve: { nodes: [] } }, ["renamed"])).toThrow("renamed")
})

test("GS-10: a crate without a licence text stops the build, unless its licence needs no name of an author", () => {
  const crate = (license, repository) => ({ name: "crate", license, repository })
  for (const license of ["Apache-2.0", "MIT OR Apache-2.0", "Apache-2.0/MIT", "Zlib OR Apache-2.0 OR MIT"]) expect(textsOf(crate(license), [], "apache")).toEqual(["apache"])
  for (const license of ["MIT", "BSD-3-Clause", "MIT AND Apache-2.0", "(MIT OR Apache-2.0) AND Unicode-3.0", "GPL-3.0", null]) {
    expect(() => textsOf(crate(license), [], "apache")).toThrow("has no licence text")
    expect(textsOf(crate(license), ["its own"], "apache")).toEqual(["its own"])
  }
  expect(textsOf(crate("MIT", "https://github.com/madsmtm/objc2"), [], "apache")[0]).toContain("Mads Marquart")
})

test("GS-10: equal texts appear once, below every component", () => {
  const notices = formatNotices("Intro", [
    { name: "a 1", license: "MIT", texts: ["One\n  text", "Other"] },
    { name: "b 2", license: "MIT", texts: ["\nOne text\n"] },
    { name: "c 3", license: "", texts: ["  \n"] },
  ])
  expect(notices.match(/One\s+text/g)).toHaveLength(1)
  expect(notices).toContain("a 1 (MIT)\nb 2 (MIT)\n")
  expect(notices).toContain("Other")
})
