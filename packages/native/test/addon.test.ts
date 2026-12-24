import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { prebuiltPackageName, resolveAddonPath, sceneCoreAddonFile } from "../src/gpu/addon"

function withTempDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "sunglint-addon-resolve-"))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("prebuiltPackageName maps supported desktop platform/arch pairs", () => {
  expect(prebuiltPackageName("darwin", "arm64")).toBe("@sunglint/native-darwin-arm64")
  expect(prebuiltPackageName("darwin", "x64")).toBe("@sunglint/native-darwin-x64")
  expect(prebuiltPackageName("win32", "x64")).toBe("@sunglint/native-win32-x64")
  expect(prebuiltPackageName("win32", "arm64")).toBe("@sunglint/native-win32-arm64")
  expect(prebuiltPackageName("linux", "x64")).toBeUndefined()
})

test("resolveAddonPath prefers developmentDir, envDir, localDistDir, then optional prebuilt package", () => {
  withTempDir(root => {
    const devDir = join(root, "dev")
    const envDir = join(root, "env")
    const emptyLocal = join(root, "empty-dist")
    const populatedLocal = join(root, "local-dist")
    const prebuiltPkg = join(root, "node_modules/@sunglint/native-darwin-arm64")
    mkdirSync(emptyLocal, { recursive: true })
    mkdirSync(populatedLocal, { recursive: true })
    mkdirSync(prebuiltPkg, { recursive: true })
    writeFileSync(join(populatedLocal, "macos.node"), "local")
    writeFileSync(join(prebuiltPkg, "package.json"), JSON.stringify({ name: "@sunglint/native-darwin-arm64" }))
    writeFileSync(join(prebuiltPkg, "macos.node"), "prebuilt")

    expect(resolveAddonPath("macos.node", { developmentDir: devDir, envDir, localDistDir: populatedLocal }))
      .toBe(join(devDir, "macos.node"))

    expect(resolveAddonPath("macos.node", { developmentDir: "", envDir, localDistDir: populatedLocal }))
      .toBe(join(envDir, "macos.node"))

    expect(resolveAddonPath("macos.node", { developmentDir: "", envDir: "", localDistDir: populatedLocal }))
      .toBe(join(populatedLocal, "macos.node"))

    const resolvedPrebuilt = resolveAddonPath("macos.node", {
      platform: "darwin",
      arch: "arm64",
      developmentDir: "",
      envDir: "",
      localDistDir: emptyLocal,
      resolvePackage: specifier => {
        if (specifier === "@sunglint/native-darwin-arm64/package.json") {
          return join(prebuiltPkg, "package.json")
        }
        throw new Error(`Unexpected specifier: ${specifier}`)
      },
    })
    expect(resolvedPrebuilt).toBe(join(prebuiltPkg, "macos.node"))
  })
})

test("the scene engine comes from the platform's window addon, else the headless addon", () => {
  const everything = () => true, nothing = () => false
  expect(sceneCoreAddonFile("darwin", everything)).toBe("macos.node")
  expect(sceneCoreAddonFile("win32", everything)).toBe("windows.node")
  expect(sceneCoreAddonFile("linux", everything)).toBe("linux.node")
  for (const platform of ["darwin", "win32", "linux"]) expect(sceneCoreAddonFile(platform, nothing)).toBe("scene.node")
})
