// Publishes a release to npm.
//
//   check    Stops before anything is public if npm would refuse a package. Publishes nothing.
//   publish  Publishes what npm does not have yet, so a release that stopped half-way can run again.
//   trust    Lets the release workflow publish without a token. Run it on your own computer.
//
// npm trusts a workflow only for a package that exists. So a package's first version needs NPM_TOKEN,
// and every later one is published by GitHub's identity (https://docs.npmjs.com/trusted-publishers/).
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const registry = "https://registry.npmjs.org"
const workflow = "release-native.yml"
const read = path => JSON.parse(readFileSync(path, "utf8"))

/** Each package comes after the ones that it depends on. */
export function releasePackages() {
  const platforms = Object.entries(read(join(root, "packages/native/prebuilt-platforms.json")))
    .map(([target, { package: name }]) => ({ name, directory: `dist/release-artifacts/npm/${target}` }))
  const own = ["ui", "tailwind", "compiler", "components", "web", "testing", "native", "live", "cli", "create-sunglint"].map(folder => {
    const { name } = read(join(root, "packages", folder, "package.json"))
    return { name, directory: `dist/publish/${name.replace(/^@/, "").replace("/", "__")}` }
  })
  return [...platforms, ...own]
}

/**
 * @param packages what to release: `{ name, version }`
 * @param published the versions on npm by package name, without the packages that npm does not know
 * @returns the packages to publish, in the same order
 */
export function publishPlan(packages, published, hasToken) {
  const waiting = packages.filter(({ name, version }) => !published.get(name)?.includes(version))
  const unknown = waiting.filter(({ name }) => !published.has(name)).map(({ name }) => name)
  if (unknown.length && !hasToken) throw new Error(`NPM_TOKEN is needed for the first version of ${unknown.join(", ")}.`)
  return waiting
}

async function publishedVersions(names) {
  const answers = await Promise.all(names.map(async name => {
    const response = await fetch(`${registry}/${name.replace("/", "%2f")}`, { headers: { accept: "application/vnd.npm.install-v1+json" } })
    if (response.status === 404) return []
    if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}.`)
    return [[name, Object.keys((await response.json()).versions)]]
  }))
  return new Map(answers.flat())
}

function npm(args, directory = root) {
  execFileSync("npm", args, { cwd: directory, stdio: "inherit" })
}

async function main(command) {
  const packages = releasePackages()
  if (command === "trust") {
    const repository = new URL(read(join(root, "packages/ui/package.json")).repository.url).pathname.replace(/^\/|\.git$/g, "")
    for (const { name } of packages) {
      npm(["trust", "github", name, "--file", workflow, "--repo", repository, "--env", "npm", "--allow-publish", "--yes"])
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    return
  }
  if (command !== "check" && command !== "publish") throw new Error("Expected check, publish or trust.")
  const release = packages.map(entry => {
    const manifest = join(root, entry.directory, "package.json")
    if (!existsSync(manifest)) throw new Error(`${entry.name} was not built: ${manifest} is missing.`)
    return { ...entry, version: read(manifest).version }
  })
  const hasToken = Boolean(process.env.NODE_AUTH_TOKEN)
  if (hasToken) npm(["whoami"])
  const plan = publishPlan(release, await publishedVersions(release.map(entry => entry.name)), hasToken)
  console.log(plan.length ? `To publish:\n${plan.map(({ name, version }) => `  ${name}@${version}`).join("\n")}` : "npm has every package of this release.")
  if (command === "check") return
  for (const { directory } of plan) npm(["publish", "--access", "public", "--provenance"], join(root, directory))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2]).catch(error => {
    console.error(`[publish-npm] ${error.message}`)
    process.exit(1)
  })
}
