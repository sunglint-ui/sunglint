// Waits until CI on main has passed for the commit of a release, and stops the release if it did not.
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

/** Runs for a pull request do not count: they test another commit, and its author can change them. */
export function ciVerdict(runs) {
  const own = runs.filter(run => run.head_branch === "main" && (run.event === "push" || run.event === "workflow_dispatch"))
  if (own.some(run => run.conclusion === "success")) return "passed"
  if (own.some(run => run.status !== "completed")) return "running"
  return own.length ? "failed" : "missing"
}

async function main() {
  const { GITHUB_API_URL: api, GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_TOKEN: token, GITHUB_REF_TYPE: type, GITHUB_REF_NAME: ref } = process.env
  const { version } = JSON.parse(readFileSync(new URL("../packages/native/package.json", import.meta.url), "utf8"))
  if (type === "tag" && ref !== `v${version}`) throw new Error(`The packages have version ${version}, so the tag must be v${version}.`)
  const url = `${api}/repos/${repository}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`
  const start = Date.now()
  const minutes = () => (Date.now() - start) / 60000
  for (;;) {
    const response = await fetch(url, { headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`GitHub answered ${response.status}.`)
    const verdict = ciVerdict((await response.json()).workflow_runs)
    console.log(`CI of ${sha}: ${verdict}`)
    if (verdict === "passed") return
    // A run appears a moment after the push that starts it.
    if (verdict === "failed" || (verdict === "missing" && minutes() > 3)) throw new Error("Release only a commit of main whose CI has passed.")
    if (minutes() > 120) throw new Error("CI did not finish in two hours.")
    await new Promise(resolve => setTimeout(resolve, 30000))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => {
    console.error(`[require-ci] ${error.message}`)
    process.exit(1)
  })
}
