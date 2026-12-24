import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { assertShadersSupported } from "../src/native-build.mjs"

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)))
const shaders = { source: "shaders", bindings: "bindings", manifest: "manifest.ts" }

/** An app whose @sunglint packages were installed from the registry: no crates, no Cargo workspace. */
function withInstalledApp(run) {
  const root = mkdtempSync(join(tmpdir(), "sunglint-shader-support-"))
  try {
    for (const [name, entry] of [["native", "app"], ["ui", "."]]) {
      const directory = join(root, "node_modules/@sunglint", name)
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(directory, "package.json"), JSON.stringify({
        name: `@sunglint/${name}`, type: "module",
        exports: { [entry === "." ? "." : `./${entry}`]: "./lib/index.js" },
      }))
      mkdirSync(join(directory, "lib"))
      writeFileSync(join(directory, "lib/index.js"), "")
    }
    writeFileSync(join(root, "package.json"), "{}")
    run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// Counterexample: such a build used to fail much later with `Could not resolve: "./shaders/glow"`.
test("sunglint.shaders is rejected for installed packages with the supported alternative", () => {
  withInstalledApp(root => {
    expect(() => assertShadersSupported({ root, shaders })).toThrow("defineShaderPaint()")
    expect(() => assertShadersSupported({ root })).not.toThrow()
  })
})

test("sunglint.shaders keeps working inside a Sunglint source checkout", () => {
  expect(() => assertShadersSupported({ root: join(repoRoot, "examples/shader-studio"), shaders })).not.toThrow()
})

test("an app without @sunglint/native is rejected the same way", () => {
  const root = mkdtempSync(join(tmpdir(), "sunglint-shader-web-"))
  try {
    writeFileSync(join(root, "package.json"), "{}")
    expect(() => assertShadersSupported({ root, shaders })).toThrow("not supported")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
