// Finds macOS addons that a run on main has built from the sources of this commit.
//
// GitHub can take hours to provide a macOS machine. So CI asks for one only if a source of the addons changed,
// and a release uses the addons that exist. Prints the id of the run, or nothing.
import { execFileSync } from "node:child_process"
import { appendFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))

/** Builds the addons. A release uploads them again under the same names, one processor at a time, so its own files do not count. */
const builder = ".github/workflows/ci.yml"

/** Everything that decides what the addons contain, and the CLI, which packages the macOS app around them. */
export const inputs = [
  "Cargo.toml", "Cargo.lock", ".cargo",
  ...["hal", "host-common", "macos", "napi-common", "plugin-sdk", "shader-tool"].map(crate => `packages/native/crates/${crate}`),
  "packages/ui/crates", "packages/ui/src/render",
  ...["build-metal.sh", "prepare-hal-shaders.ts", "run-hal-shaders.mjs", "shader-tool.mjs"].map(file => `packages/native/scripts/${file}`),
  "packages/cli/src",
]

/** @returns the content of the inputs at a commit, or undefined for a commit that is not in this clone */
function sourcesAt(commit) {
  try {
    return execFileSync("git", ["ls-tree", commit, "--", ...inputs], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return undefined
  }
}

/**
 * @param artifacts the `native-darwin-arm64` artifacts, as GitHub lists them
 * @param sources the content of the inputs at a commit
 * @param workflowOf the path of the workflow that a run belongs to, by the run's id
 * @returns the id of the newest CI run of our own main that has addons for `commit`
 */
export async function reusableRun(artifacts, commit, sources, workflowOf) {
  const wanted = sources(commit)
  const candidates = artifacts
    .filter(({ expired, workflow_run: run }) => !expired && run.head_branch === "main" && run.head_repository_id === run.repository_id)
    .toSorted((a, b) => b.id - a.id)
    .filter(({ workflow_run: run }) => sources(run.head_sha) === wanted)
  for (const { workflow_run: run } of candidates) if (await workflowOf(run.id) === builder) return run.id
}

async function main() {
  const { GITHUB_API_URL: api, GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token, GITHUB_OUTPUT: output } = process.env
  const actions = async path => {
    const response = await fetch(`${api}/repos/${repository}/actions/${path}`, {
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}` },
    })
    if (!response.ok) throw new Error(`GitHub answered ${response.status}.`)
    return response.json()
  }
  const { artifacts } = await actions("artifacts?name=native-darwin-arm64&per_page=100")
  const run = await reusableRun(artifacts, "HEAD", sourcesAt, async id => (await actions(`runs/${id}`)).path)
  console.log(run ? `Run ${run} has the macOS addons of this commit.` : "The macOS addons of this commit are not built yet.")
  if (output) appendFileSync(output, `run=${run ?? ""}\n`)
  if (!run && process.argv.includes("--required")) throw new Error("Run CI on main first.")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => {
    console.error(`[macos-addons] ${error.message}`)
    process.exit(1)
  })
}
