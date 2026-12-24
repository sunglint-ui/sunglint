import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { thirdPartyLicenses } from "../packages/native/scripts/third-party-licenses.mjs"

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)))
const platformsFile = join(repoRoot, "packages/native/prebuilt-platforms.json")
const nativeManifest = JSON.parse(readFileSync(join(repoRoot, "packages/native/package.json"), "utf8"))

interface PlatformSpec {
  readonly package: string
  readonly platform: "macos" | "windows" | "linux"
  readonly os: "darwin" | "win32" | "linux"
  readonly cpu: "arm64" | "x64"
  readonly libc?: "glibc"
  readonly addons: readonly string[]
}

const platforms = JSON.parse(readFileSync(platformsFile, "utf8")) as Record<string, PlatformSpec>

function parseArgs(argv: string[]) {
  let target = ""
  let inputDir = ""
  let outDir = "dist/native-release"
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--target") target = argv[++i] ?? ""
    else if (arg === "--input") inputDir = argv[++i] ?? ""
    else if (arg === "--out") outDir = argv[++i] ?? outDir
    else throw new Error(`Unknown argument "${arg}".`)
  }
  if (!target || !Object.hasOwn(platforms, target)) {
    throw new Error(`Specify --target <${Object.keys(platforms).join("|")}>.`)
  }
  if (!inputDir) {
    throw new Error("Specify --input <directory containing built .node addons>.")
  }
  return { target, spec: platforms[target], inputDir: resolve(process.cwd(), inputDir), outDir: resolve(process.cwd(), outDir) }
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex")
}

const { target, spec, inputDir, outDir } = parseArgs(process.argv.slice(2))
const { version } = nativeManifest

for (const addon of spec.addons) {
  const src = join(inputDir, addon)
  if (!existsSync(src)) {
    throw new Error(`Missing required native addon "${addon}" in ${inputDir}.`)
  }
}

const npmDir = join(outDir, "npm", target)
const archiveStage = join(outDir, ".stage", target)
rmSync(npmDir, { recursive: true, force: true })
rmSync(archiveStage, { recursive: true, force: true })
mkdirSync(npmDir, { recursive: true })
mkdirSync(archiveStage, { recursive: true })

const checksums: Record<string, string> = {}
for (const addon of spec.addons) {
  const src = join(inputDir, addon)
  cpSync(src, join(npmDir, addon))
  cpSync(src, join(archiveStage, addon))
  checksums[addon] = sha256File(src)
}

const buildMetadata = {
  version,
  target,
  platform: spec.platform,
  os: spec.os,
  cpu: spec.cpu,
  addons: checksums,
}
writeFileSync(join(npmDir, "build.json"), JSON.stringify(buildMetadata, null, 2) + "\n")
writeFileSync(join(archiveStage, "build.json"), JSON.stringify(buildMetadata, null, 2) + "\n")

// Addons that were packaged before keep their notices, which also name the libraries of the compiler that built them.
const earlier = join(inputDir, "THIRD-PARTY-LICENSES.txt")
const notices = existsSync(earlier) ? readFileSync(earlier, "utf8") : thirdPartyLicenses(target)
for (const directory of [npmDir, archiveStage]) {
  cpSync(join(repoRoot, "LICENSE"), join(directory, "LICENSE"))
  writeFileSync(join(directory, "THIRD-PARTY-LICENSES.txt"), notices)
}

const pkgManifest = {
  name: spec.package,
  version,
  private: false,
  description: `Prebuilt native GPU and windowing addons for Sunglint (${spec.os} ${spec.cpu}).`,
  license: "MIT",
  homepage: nativeManifest.homepage,
  repository: {
    type: "git",
    url: "https://github.com/sunglint-ui/sunglint.git",
    directory: "packages/native",
  },
  bugs: {
    url: "https://github.com/sunglint-ui/sunglint/issues",
  },
  os: [spec.os],
  cpu: [spec.cpu],
  ...(spec.libc ? { libc: [spec.libc] } : {}),
  files: [...spec.addons, "build.json", "LICENSE", "THIRD-PARTY-LICENSES.txt"],
  publishConfig: {
    access: "public",
  },
}
writeFileSync(join(npmDir, "package.json"), JSON.stringify(pkgManifest, null, 2) + "\n")
writeFileSync(
  join(npmDir, "README.md"),
  `# ${spec.package}\n\nPrebuilt native addons for \`@sunglint/native\` on \`${spec.os}-${spec.cpu}\`.\n\nInstalled automatically via \`optionalDependencies\` of \`@sunglint/native\`.\n`,
)

const archiveName = `sunglint-native-${target}.tar.gz`
const archivePath = join(outDir, archiveName)
const tar = Bun.spawnSync(["tar", "-czf", archivePath, "-C", archiveStage, "."], { stdout: "pipe", stderr: "pipe" })
if (tar.exitCode !== 0) {
  throw new Error(`tar failed: ${tar.stderr.toString()}`)
}
rmSync(archiveStage, { recursive: true, force: true })

const archiveSha = sha256File(archivePath)
writeFileSync(join(outDir, `${archiveName}.sha256`), `${archiveSha}  ${archiveName}\n`)

console.log(`[package-native-addons] packaged ${spec.package}@${version}`)
console.log(`  npm dir: ${npmDir}`)
console.log(`  archive: ${archivePath} (${archiveSha})`)
