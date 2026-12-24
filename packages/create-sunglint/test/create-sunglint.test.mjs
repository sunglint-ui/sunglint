import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const cliPath = resolve(fileURLToPath(new URL("../src/cli.mjs", import.meta.url)))

test("create-sunglint CLI scaffolds a new project end-to-end", () => {
  const root = mkdtempSync(join(tmpdir(), "create-sunglint-test-"))
  try {
    const proc = Bun.spawnSync(["bun", cliPath, "studio-app", "--template", "fullstack"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(proc.exitCode).toBe(0)
    expect(proc.stdout.toString()).toContain("studio-app")
    const appDir = join(root, "studio-app")
    expect(existsSync(join(appDir, "src/App.tsx"))).toBe(true)
    const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"))
    expect(pkg.name).toBe("studio-app")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
