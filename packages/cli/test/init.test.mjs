import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { normalizeIconConfig } from "../src/icon.mjs"
import { TEMPLATES, generateProjectFiles, parseInitArgs, scaffoldProject } from "../src/init.mjs"

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "sunglint-init-test-"))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("parseInitArgs parses defaults, positional directory, template, name, and force", () => {
  expect(parseInitArgs([])).toEqual({
    directory: ".",
    name: undefined,
    template: "fullstack",
    force: false,
    help: false,
  })
  expect(parseInitArgs(["my-app", "--template", "web", "--name", "demo-web", "--force"])).toEqual({
    directory: "my-app",
    name: "demo-web",
    template: "web",
    force: true,
    help: false,
  })
  expect(() => parseInitArgs(["--template", "mobile"])).toThrow(/Invalid template/)
})

test("scaffoldProject creates a fullstack Web + Desktop starter with valid manifests", () => {
  withTempDir(root => {
    const result = scaffoldProject({ directory: "hello-sunglint", cwd: root })
    expect(result.packageName).toBe("hello-sunglint")
    expect(result.template).toBe("fullstack")

    const appDir = join(root, "hello-sunglint")
    const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"))
    expect(pkg.name).toBe("hello-sunglint")
    expect(pkg.sunglint).toEqual({ name: "hello-sunglint", executable: "hello-sunglint", icon: "icon.png" })
    expect(normalizeIconConfig(pkg.sunglint.icon, appDir)?.macos).toBe(join(appDir, "icon.png"))
    expect(pkg.dependencies["@sunglint/ui"]).toBeDefined()
    expect(pkg.dependencies["@sunglint/web"]).toBeDefined()
    expect(pkg.dependencies["@sunglint/native"]).toBeDefined()
    expect(pkg.devDependencies["@sunglint/compiler"]).toBeDefined()
    expect(pkg.devDependencies["@sunglint/cli"]).toBeDefined()
    expect(pkg.scripts.dev).toBe("sunglint dev --target web")
    expect(pkg.scripts["dev:desktop"]).toBe("sunglint dev --target desktop")
    expect(pkg.scripts["build:desktop"]).toBe("sunglint build --target desktop")

    const tsconfig = JSON.parse(readFileSync(join(appDir, "tsconfig.json"), "utf8"))
    expect(tsconfig.compilerOptions.jsx).toBe("preserve")
    expect(tsconfig.compilerOptions.jsxImportSource).toBe("@sunglint/ui")

    expect(existsSync(join(appDir, "index.html"))).toBe(true)
    expect(existsSync(join(appDir, "src/App.tsx"))).toBe(true)
    expect(existsSync(join(appDir, "src/theme.css"))).toBe(true)
    expect(readFileSync(join(appDir, "src/theme.css"), "utf8")).toContain('@import "@sunglint/tailwind/theme.css";')
    expect(existsSync(join(appDir, "src/web.tsx"))).toBe(true)
    expect(existsSync(join(appDir, "src/desktop.tsx"))).toBe(true)
    expect(existsSync(join(appDir, "test/app.test.tsx"))).toBe(true)
    expect(existsSync(join(appDir, "vite.config.ts"))).toBe(true)
    expect(existsSync(join(appDir, "bunfig.toml"))).toBe(true)
  })
})

test("scaffoldProject respects web-only and desktop-only templates and protects non-empty dirs", () => {
  withTempDir(root => {
    scaffoldProject({ directory: "web-only", template: "web", cwd: root })
    const webDir = join(root, "web-only")
    const webPkg = JSON.parse(readFileSync(join(webDir, "package.json"), "utf8"))
    expect(webPkg.dependencies["@sunglint/web"]).toBeDefined()
    expect(webPkg.dependencies["@sunglint/native"]).toBeUndefined()
    expect(existsSync(join(webDir, "src/web.tsx"))).toBe(true)
    expect(existsSync(join(webDir, "src/desktop.tsx"))).toBe(false)

    scaffoldProject({ directory: "desktop-only", template: "desktop", cwd: root })
    const desktopDir = join(root, "desktop-only")
    const desktopPkg = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"))
    expect(desktopPkg.dependencies["@sunglint/native"]).toBeDefined()
    expect(desktopPkg.dependencies["@sunglint/web"]).toBeUndefined()
    expect(existsSync(join(desktopDir, "src/desktop.tsx"))).toBe(true)
    expect(existsSync(join(desktopDir, "index.html"))).toBe(false)

    // Non-empty directory requires --force
    const occupied = join(root, "occupied")
    scaffoldProject({ directory: "occupied", template: "web", cwd: root })
    writeFileSync(join(occupied, "keep.txt"), "hello")
    expect(() => scaffoldProject({ directory: "occupied", template: "web", cwd: root })).toThrow(/not empty/)
    expect(() => scaffoldProject({ directory: "occupied", template: "web", force: true, cwd: root })).not.toThrow()
  })
})

// Counterexample: the template once imported a `Badge` that @sunglint/components never exported.
test("every value a template imports from @sunglint/ui and components exists", async () => {
  const modules = {
    "@sunglint/ui": await import("../../ui/src/index.ts"),
    "@sunglint/components": await import("../../components/src/index.ts"),
  }
  for (const template of TEMPLATES) {
    const files = generateProjectFiles({ packageName: "a", productName: "a", displayTitle: "A", template })
    for (const source of [...files.values()].filter(content => typeof content === "string")) {
      for (const [, names, from] of source.matchAll(/^import \{ ([^}]+) \} from "(@sunglint\/(?:ui|components))"/gm)) {
        for (const name of names.split(",").map(name => name.trim())) {
          expect({ template, from, name, exported: name in modules[from] }).toMatchObject({ exported: true })
        }
      }
    }
  }
})
