import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  nativePlan,
  prebuiltAddonPackage,
  prepareNative,
  resolvePrebuiltNativeDirectory,
} from "../src/native-build.mjs"

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)))

async function withTempDir(fn) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sunglint-prebuilt-cli-")))
  try {
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("prebuiltAddonPackage resolves platform-specific optional dependency names", () => {
  expect(prebuiltAddonPackage("macos", "arm64")).toBe("@sunglint/native-darwin-arm64")
  expect(prebuiltAddonPackage("macos", "x64")).toBe("@sunglint/native-darwin-x64")
  expect(prebuiltAddonPackage("windows", "x64")).toBe("@sunglint/native-win32-x64")
  expect(prebuiltAddonPackage("windows", "arm64")).toBe("@sunglint/native-win32-arm64")
  expect(prebuiltAddonPackage("linux", "x64")).toBe("@sunglint/native-linux-x64")
  expect(prebuiltAddonPackage("linux", "arm64")).toBe("@sunglint/native-linux-arm64")
})

test("every published addon package is an optional dependency that the build looks for", () => {
  const read = file => JSON.parse(readFileSync(join(repoRoot, "packages/native", file), "utf8"))
  const published = Object.values(read("prebuilt-platforms.json"))
  expect(published.map(entry => entry.package).sort()).toEqual(Object.keys(read("package.json").publishConfig.optionalDependencies).sort())
  for (const { platform, cpu, package: name } of published) expect(prebuiltAddonPackage(platform, cpu)).toBe(name)
})

test("nativePlan and prepareNative reuse installed prebuilt @sunglint/native-* without Cargo.toml", async () => {
  await withTempDir(async root => {
    const appRoot = join(root, "app")
    const fakeUi = join(appRoot, "node_modules/@sunglint/ui")
    const fakeNative = join(appRoot, "node_modules/@sunglint/native")
    const prebuiltPkg = join(appRoot, "node_modules/@sunglint/native-darwin-arm64")

    mkdirSync(fakeUi, { recursive: true })
    mkdirSync(fakeNative, { recursive: true })
    mkdirSync(prebuiltPkg, { recursive: true })

    writeFileSync(join(appRoot, "package.json"), JSON.stringify({ name: "demo-app", version: "1.0.0" }))
    writeFileSync(join(fakeUi, "package.json"), JSON.stringify({ name: "@sunglint/ui", version: "0.1.0" }))
    writeFileSync(join(fakeNative, "package.json"), JSON.stringify({ name: "@sunglint/native", version: "0.1.0" }))
    writeFileSync(join(prebuiltPkg, "package.json"), JSON.stringify({ name: "@sunglint/native-darwin-arm64", version: "0.1.0" }))
    writeFileSync(join(prebuiltPkg, "macos.node"), "fake-macos-binary")
    writeFileSync(join(prebuiltPkg, "metal.node"), "fake-metal-binary")
    writeFileSync(join(prebuiltPkg, "THIRD-PARTY-LICENSES.txt"), "notices")

    const project = {
      root: appRoot,
      name: "demo-app",
      executable: "demo-app",
      version: "1.0.0",
      outDir: join(appRoot, "dist"),
      buildDir: join(appRoot, "dist/.native-build"),
      native: fakeNative,
      ui: fakeUi,
      shaders: undefined,
    }

    const found = resolvePrebuiltNativeDirectory(project, "macos", "arm64", { envDir: "" })
    expect(found).toEqual({ directory: prebuiltPkg, source: "@sunglint/native-darwin-arm64" })

    const plan = nativePlan(project, "macos", "arm64")
    expect(plan.inputs).toEqual([])

    const runtimeDir = await prepareNative(project, plan)
    expect(readFileSync(join(runtimeDir, "native/macos.node"), "utf8")).toBe("fake-macos-binary")
    expect(readFileSync(join(runtimeDir, "native/metal.node"), "utf8")).toBe("fake-metal-binary")
    expect(readFileSync(join(runtimeDir, "licenses/sunglint-native.txt"), "utf8")).toBe("notices")
    const buildMeta = JSON.parse(readFileSync(join(runtimeDir, "native/build.json"), "utf8"))
    expect(buildMeta.prebuiltSource).toBe("@sunglint/native-darwin-arm64")
    expect(buildMeta.key).toBe(plan.key)
  })
})

test("an installed directory of addons must hold all of its platform's", async () => {
  await withTempDir(async root => {
    const published = JSON.parse(readFileSync(join(repoRoot, "packages/native/prebuilt-platforms.json"), "utf8"))
    const addons = {}
    for (const { platform, addons: names } of Object.values(published)) addons[platform] = names
    for (const [platform, names] of Object.entries(addons)) {
      const envDir = join(root, platform)
      mkdirSync(envDir)
      const project = { root, native: root }
      for (const name of names) {
        expect(resolvePrebuiltNativeDirectory(project, platform, "x64", { envDir, resolveFrom: [] })).toBeUndefined()
        writeFileSync(join(envDir, name), "")
      }
      expect(resolvePrebuiltNativeDirectory(project, platform, "x64", { envDir, resolveFrom: [] })?.directory).toBe(envDir)
    }
  })
})

test("scripts/package-native-addons.ts produces npm package directory, tar.gz archive, and sha256", async () => {
  await withTempDir(async root => {
    const inputDir = join(root, "built")
    const outDir = join(root, "release")
    mkdirSync(inputDir, { recursive: true })
    writeFileSync(join(inputDir, "windows.node"), "fake-windows")
    writeFileSync(join(inputDir, "d3d12.node"), "fake-d3d12")
    writeFileSync(join(inputDir, "vulkan.node"), "fake-vulkan")

    const proc = Bun.spawnSync(
      ["bun", join(repoRoot, "scripts/package-native-addons.ts"), "--target", "win32-x64", "--input", inputDir, "--out", outDir],
      { cwd: repoRoot, stdout: "pipe", stderr: "pipe" },
    )
    expect(proc.exitCode).toBe(0)

    const pkgJson = JSON.parse(readFileSync(join(outDir, "npm/win32-x64/package.json"), "utf8"))
    expect(pkgJson.name).toBe("@sunglint/native-win32-x64")
    expect(pkgJson.os).toEqual(["win32"])
    expect(pkgJson.cpu).toEqual(["x64"])
    expect(pkgJson.files).toContain("windows.node")
    expect(pkgJson.files).toContain("d3d12.node")
    expect(pkgJson.files).toContain("vulkan.node")
    expect(pkgJson.homepage).toBe(JSON.parse(readFileSync(join(repoRoot, "packages/native/package.json"), "utf8")).homepage)
    for (const file of pkgJson.files) expect(existsSync(join(outDir, "npm/win32-x64", file))).toBe(true)
    expect(readFileSync(join(outDir, "npm/win32-x64/THIRD-PARTY-LICENSES.txt"), "utf8")).toContain("MinGW-w64 runtime")
    const archived = Bun.spawnSync(["tar", "-tzf", join(outDir, "sunglint-native-win32-x64.tar.gz")]).stdout.toString()
    for (const file of pkgJson.files) expect(archived).toContain(`./${file}\n`)

    expect(existsSync(join(outDir, "sunglint-native-win32-x64.tar.gz"))).toBe(true)
    const shaLine = readFileSync(join(outDir, "sunglint-native-win32-x64.tar.gz.sha256"), "utf8")
    expect(shaLine).toMatch(/^[a-f0-9]{64}  sunglint-native-win32-x64\.tar\.gz\n$/)

    // A release packages the finished macOS addons again. Their notices belong to the compiler that built them.
    const built = join(outDir, "npm/win32-x64")
    writeFileSync(join(built, "THIRD-PARTY-LICENSES.txt"), "notices of the first build")
    const again = join(root, "again")
    expect(Bun.spawnSync(["bun", join(repoRoot, "scripts/package-native-addons.ts"), "--target", "win32-x64", "--input", built, "--out", again], { cwd: repoRoot }).exitCode).toBe(0)
    for (const file of pkgJson.files) expect(readFileSync(join(again, "npm/win32-x64", file)).equals(readFileSync(join(built, file)))).toBe(true)
  })
})
