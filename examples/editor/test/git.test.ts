import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openRepository, parseRefs } from "../src/git"
import type { Repository } from "../src/repository"

let root = ""
let repository: Repository
let clock = 1_700_000_000

function git(...args: string[]): string {
  const date = `${clock += 60} +0000`
  return execFileSync("git", ["-c", "user.name=Ann", "-c", "user.email=ann@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  })
}
const put = (path: string, content: string | Uint8Array) => writeFileSync(join(root, path), content)
const names = (changes: readonly { path: string; kind: string }[]) => changes.map(change => `${change.kind} ${change.path}`)

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sunglint-editor-")))
  git("init", "-q", "-b", "main")
  mkdirSync(join(root, "docs"))
  put("docs/說明 \"1\".md", "# One\n")
  put("a.txt", "a\n")
  put("image.bin", new Uint8Array([0, 1, 2]))
  put(".gitignore", "ignored\n")
  git("add", "-A"); git("commit", "-qm", "First")
  git("checkout", "-qb", "side"); put("side.txt", "side\n"); git("add", "-A"); git("commit", "-qm", "On the side")
  git("checkout", "-q", "main"); put("a.txt", "b\n"); git("commit", "-qam", "On main")
  git("merge", "-q", "--no-ff", "-m", "Merge side", "side"); git("tag", "v1")
  repository = await openRepository(join(root, "docs"))
})
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

describe("reading a Git repository", () => {
  test("history lists commits before their parents, with refs", async () => {
    const { commits, head, truncated } = await repository.history()
    expect(commits.map(commit => commit.subject)).toEqual(["Merge side", "On main", "On the side", "First"])
    expect(commits[0].parents).toEqual([commits[1].hash, commits[2].hash])
    expect(commits[0].refs).toEqual([{ name: "main", kind: "branch", current: true }, { name: "v1", kind: "tag" }])
    expect(commits[3].parents).toEqual([])
    expect(head).toBe(commits[0].hash)
    expect(truncated).toBe(false)
    expect(names(await repository.changesIn(commits[0]))).toEqual(["added side.txt"])
    expect(names(await repository.changesIn(commits[3]))).toEqual(["added .gitignore", "added a.txt", "added docs/說明 \"1\".md", "added image.bin"])
    expect(await repository.read("a.txt", commits[3].hash)).toEqual({ text: "a\n" })
  })

  test("status compares the files on disk with the last commit, staged or not", async () => {
    expect((await repository.status()).changes).toEqual([])
    put("a.txt", "staged\n"); git("add", "a.txt"); put("a.txt", "on disk\n")
    put("new.txt", "new\n"); put("ignored", "x"); rmSync(join(root, "side.txt")); symlinkSync("/etc/hosts", join(root, "link"))
    const { branch, changes } = await repository.status()
    expect(branch).toBe("main")
    expect(names(changes)).toEqual(["modified a.txt", "added link", "added new.txt", "deleted side.txt"])
    const files = await repository.files()
    expect(files).toContain("docs/說明 \"1\".md")
    expect(files).toContain("new.txt")
    expect(files).not.toContain("side.txt")
    expect(files).not.toContain("ignored")
    expect(await repository.read("link")).toHaveProperty("reason")
    expect(await repository.read("image.bin")).toHaveProperty("reason")
  })

  test("saving never replaces text that something else wrote", async () => {
    expect(await repository.write("new.txt", "mine\n", "new\n")).toBe("saved")
    put("new.txt", "theirs\n")
    expect(await repository.write("new.txt", "mine again\n", "mine\n")).toBe("changed")
    expect(await repository.write("new.txt", "x", undefined)).toBe("changed")
    expect(readFileSync(join(root, "new.txt"), "utf8")).toBe("theirs\n")
    expect(await repository.write("made.txt", "made\n", undefined)).toBe("saved")
    expect(await repository.write("gone.txt", "x", "old")).toBe("changed")
    expect(existsSync(join(root, "gone.txt"))).toBe(false)
  })

  test("settings inside a repository start no program, and reading leaves the index alone", async () => {
    const marker = join(root, "ignored")
    rmSync(marker, { force: true })
    const script = join(root, ".git", "run.sh")
    writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    git("config", "core.fsmonitor", script); git("config", "diff.external", script); git("config", "log.showSignature", "true"); git("config", "gpg.program", script)
    const index = readFileSync(join(root, ".git", "index"))
    await repository.status(); await repository.files()
    const { commits } = await repository.history()
    await repository.changesIn(commits[0])
    expect(existsSync(marker)).toBe(false)
    expect(readFileSync(join(root, ".git", "index")).equals(index)).toBe(true)
  })
})

test("a repository without commits, and a folder without Git", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "sunglint-editor-")))
  try {
    writeFileSync(join(folder, "a.txt"), "a")
    const plain = await openRepository(folder)
    expect(plain.withoutHistory).toBe("This folder has no Git repository.")
    expect(await plain.files()).toEqual(["a.txt"])
    expect((await plain.history()).commits).toEqual([])
    execFileSync("git", ["init", "-q", "-b", "trunk"], { cwd: folder })
    const empty = await openRepository(folder)
    expect(await empty.status()).toEqual({ branch: "trunk", head: undefined, changes: [{ path: "a.txt", kind: "added" }] })
    expect((await empty.history()).commits).toEqual([])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a folder that is gone fails to open", async () => {
  await expect(openRepository(join(tmpdir(), "sunglint-editor-gone"))).rejects.toThrow()
})

test("refs", () => {
  expect(parseRefs("")).toEqual([])
  expect(parseRefs("HEAD, refs/remotes/origin/HEAD, refs/remotes/origin/main, tag: refs/tags/a")).toEqual([
    { name: "origin/main", kind: "remote" }, { name: "a", kind: "tag" },
  ])
})
