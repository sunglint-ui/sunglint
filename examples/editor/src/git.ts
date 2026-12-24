import { execFile } from "node:child_process"
import { lstat, readFile, readdir, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import type { Commit, FileChange, FileContent, History, Ref, Repository, Status } from "./repository"
import { noHistory, noStatus } from "./repository"

const maxFileBytes = 4 * 1024 * 1024
const maxCommits = 2000
const maxFolderFiles = 20_000
const tooLarge = { reason: `This file is larger than ${maxFileBytes / 1024 / 1024} MB.` }
const notText = { reason: "This is not a text file." }

/**
 * A repository can carry settings that start other programs, and this folder may come from anyone. These switch off the
 * ones that the commands below would obey. Nothing here changes the repository.
 */
const settings = ["-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "-c", "log.showSignature=false"]
const environment = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }

class GitError extends Error {
  constructor(message: string, readonly code: unknown) { super(message) }
}

function run(cwd: string, args: readonly string[], maxBuffer = 256 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", [...settings, ...args], { cwd, env: environment, encoding: "buffer", maxBuffer }, (error, stdout, stderr) => {
      if (error) reject(new GitError(stderr.toString().trim() || error.message, error.code))
      else resolve(stdout)
    })
  })
}

/** Output that ends every field with a NUL byte. */
async function fields(cwd: string, args: readonly string[]): Promise<string[]> {
  return (await run(cwd, args)).toString("utf8").split("\0").slice(0, -1)
}

/** Text only if it can be written back unchanged. */
function decode(bytes: Uint8Array): FileContent {
  if (bytes.includes(0)) return notText
  try {
    return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
  } catch {
    return notText
  }
}

export function parseChanges(output: readonly string[]): FileChange[] {
  const changes: FileChange[] = []
  for (let i = 0; i + 1 < output.length; i += 2) {
    changes.push({ path: output[i + 1], kind: output[i] === "A" ? "added" : output[i] === "D" ? "deleted" : "modified" })
  }
  return changes
}

/** The refs of `git log --decorate=full`, as in `HEAD -> refs/heads/main, tag: refs/tags/v1`. */
export function parseRefs(decoration: string): Ref[] {
  const refs: Ref[] = []
  for (const part of decoration.split(", ")) {
    const current = part.startsWith("HEAD -> ")
    const name = part.replace(/^(?:HEAD -> |tag: )/, "")
    if (name.startsWith("refs/heads/")) refs.push({ name: name.slice(11), kind: "branch", ...(current && { current }) })
    else if (name.startsWith("refs/tags/")) refs.push({ name: name.slice(10), kind: "tag" })
    else if (name.startsWith("refs/remotes/") && !name.endsWith("/HEAD")) refs.push({ name: name.slice(13), kind: "remote" })
  }
  return refs
}

const byPath = (a: FileChange, b: FileChange) => a.path < b.path ? -1 : 1

async function listFolder(root: string): Promise<string[]> {
  const files: string[] = []
  const pending = [""]
  for (let folder = pending.pop(); folder !== undefined && files.length < maxFolderFiles; folder = pending.pop()) {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
      const path = folder ? `${folder}/${entry.name}` : entry.name
      if (entry.isFile()) files.push(path)
      else if (entry.isDirectory() && entry.name !== "node_modules" && entry.name !== ".git") pending.push(path)
    }
  }
  return files.sort()
}

/** Open a folder, or fail if it cannot be read. Inside a Git repository this opens the whole repository. */
export async function openRepository(folder: string): Promise<Repository> {
  await readdir(folder)
  let withoutHistory: string | undefined
  const root = await run(folder, ["rev-parse", "--show-toplevel"]).then(out => out.toString("utf8").replace(/\r?\n$/, ""), (error: GitError) => {
    withoutHistory = error.code === "ENOENT" ? "Git is not installed."
      : error.message.includes("not a git repository") ? "This folder has no Git repository." : error.message
    return folder
  })
  const versioned = withoutHistory === undefined
  const locate = (path: string) => join(root, ...path.split("/"))
  const head = () => run(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).then(out => out.toString().trim(), () => undefined)
  const untracked = () => fields(root, ["ls-files", "-z", "--others", "--exclude-standard"])

  async function files(): Promise<readonly string[]> {
    if (!versioned) return listFolder(root)
    const [tracked, deleted, others] = await Promise.all([
      fields(root, ["ls-files", "-z", "--stage"]), fields(root, ["ls-files", "-z", "--deleted"]), untracked(),
    ])
    const gone = new Set(deleted)
    // Regular files only: links can lead out of the folder, and submodules are repositories of their own.
    const present = tracked.filter(entry => entry.startsWith("100")).map(entry => entry.slice(entry.indexOf("\t") + 1))
    return [...new Set([...present, ...others])].filter(path => !gone.has(path)).sort()
  }

  async function readDisk(path: string): Promise<FileContent> {
    const info = await lstat(locate(path))
    if (!info.isFile()) return { reason: "This is a link or a folder." }
    if (info.size > maxFileBytes) return tooLarge
    return decode(await readFile(locate(path)))
  }

  async function readCommit(path: string, commit: string): Promise<FileContent> {
    try {
      return decode(await run(root, ["cat-file", "blob", `${commit}:${path}`], maxFileBytes))
    } catch (error) {
      if (error instanceof GitError && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return tooLarge
      throw error
    }
  }

  async function status(): Promise<Status> {
    if (!versioned) return noStatus
    const [commit, name, others] = await Promise.all([
      head(), run(root, ["symbolic-ref", "--short", "--quiet", "HEAD"]).then(out => out.toString("utf8").trim(), () => ""), untracked(),
    ])
    const tracked = commit
      ? parseChanges(await fields(root, ["diff", "--name-status", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "-z", commit]))
      : (await fields(root, ["ls-files", "-z"])).map((path): FileChange => ({ path, kind: "added" }))
    const known = new Set(tracked.map(change => change.path))
    const added = others.filter(path => !known.has(path)).map((path): FileChange => ({ path, kind: "added" }))
    return { branch: name || commit?.slice(0, 8) || "", head: commit, changes: [...tracked, ...added].sort(byPath) }
  }

  async function history(): Promise<History> {
    const commit = versioned ? await head() : undefined
    if (!commit) return noHistory
    const output = await fields(root, [
      "log", "-z", "--date-order", "--decorate=full", "--format=%H%x00%P%x00%an%x00%at%x00%D%x00%s",
      `--max-count=${maxCommits + 1}`, "--branches", "--remotes", "--tags", "HEAD",
    ])
    const commits: Commit[] = []
    for (let i = 0; i + 5 < output.length; i += 6) {
      const [hash, parents, author, time, refs, subject] = output.slice(i, i + 6)
      commits.push({ hash, parents: parents ? parents.split(" ") : [], author, time: Number(time) * 1000, subject, refs: parseRefs(refs) })
    }
    return { commits: commits.slice(0, maxCommits), head: commit, truncated: commits.length > maxCommits }
  }

  return {
    name: basename(root) || root,
    withoutHistory, files, status, history,
    read: (path, commit) => commit === undefined ? readDisk(path) : readCommit(path, commit),
    async write(path, text, expected) {
      const now = await readDisk(path).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
        throw error
      })
      if (now ? !("text" in now) || now.text !== expected : expected !== undefined) return "changed"
      await writeFile(locate(path), text, now ? undefined : { flag: "wx" })
      return "saved"
    },
    async changesIn({ hash, parents }) {
      const range = parents.length ? [parents[0], hash] : ["--root", hash]
      return parseChanges(await fields(root, ["diff-tree", "-r", "--no-commit-id", "--name-status", "--no-renames", "-z", ...range]))
        .sort(byPath)
    },
  }
}
