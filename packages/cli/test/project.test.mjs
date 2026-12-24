import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { sunglintApplications } from "../../ui/src/vite"
import { buildApplication, copyDesktopBundle, desktopBundle, desktopViteOptions, embeddedDesktopImports } from "../src/project.mjs"
import { bundlePackagedEntry } from "../src/native-build.mjs"

test("desktop release keeps framework imports external through Vite and Bun", async () => {
  const root = mkdtempSync(join(tmpdir(), "sunglint-package-test-"))
  try {
    const out = join(root, "vite")
    mkdirSync(join(root, "src"))
    writeFileSync(join(root, "package.json"), '{"type":"module"}')
    writeFileSync(join(root, "src", "main.tsx"), `
      import { Rect } from "@sunglint/ui"
      import { darkTheme } from "@sunglint/tailwind"
      import { useWindow } from "@sunglint/native/app"
      export default { desktop: async () => ({ default: {
        createView() {
          useWindow()
          return <Rect class="md:w-12" classList={{ "bg-accent": darkTheme.mode === "dark" }} />
        },
      } }) }
    `)
    const options = desktopViteOptions({ root }, "native-package", out)
    expect(options.build.rolldownOptions.external("@sunglint/tailwind/runtime")).toBe(true)
    expect(options.build.rolldownOptions.external("@sunglint/tailwind/browser")).toBe(false)
    await buildApplication({
      ...options,
      configFile: false,
      logLevel: "silent",
      plugins: [sunglintApplications()],
    })
    const { outputs: [entry] } = await Bun.build({
      entrypoints: [join(out, "main.js")],
      target: "bun",
      format: "esm",
      external: embeddedDesktopImports,
    })
    const source = await entry.text()
    const imports = new Bun.Transpiler({ loader: "js" }).scanImports(source).map(item => item.path)
    expect(imports).toContain("@sunglint/native/app")
    expect(imports).toContain("@sunglint/tailwind")
    expect(imports).toContain("@sunglint/tailwind/runtime")
    expect(imports).toContain("@sunglint/ui/compiler-runtime")
    expect(source).toMatch(/export\s*\{[^}]*\bas default\b/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("desktop reload copies Vite's compiled JavaScript and keeps the session's static assets", async () => {
  const root = mkdtempSync(join(tmpdir(), "sunglint-bundle-test-"))
  try {
    const output = join(root, "output")
    const initial = join(root, "initial")
    const replacement = join(root, "replacement")
    const publicDir = join(root, "public")
    mkdirSync(publicDir)
    const entry = join(root, "main.js")
    const worker = join(publicDir, "worker.js")
    const asset = join(publicDir, "image.bin")
    const removedAsset = join(publicDir, "old.bin")
    writeFileSync(join(root, "package.json"), '{"type":"module"}')
    writeFileSync(entry, "export const updated = false")
    writeFileSync(worker, "export const worker = 1")
    writeFileSync(asset, Uint8Array.of(0x80))
    writeFileSync(removedAsset, Uint8Array.of(0x9f))

    const publicAssets = new Set()
    const vite = desktopViteOptions({ root }, "native-dev", output, file => publicAssets.add(file))
    async function compile() {
      let bundle
      await buildApplication({
        ...vite,
        configFile: false,
        logLevel: "silent",
        build: { ...vite.build, ssr: entry, sourcemap: true },
        plugins: [{
          name: "inspect-desktop-bundle",
          buildStart() { publicAssets.clear() },
          writeBundle(_, outputBundle) { bundle = desktopBundle(output, outputBundle, publicAssets) },
        }],
      })
      return bundle
    }

    const before = await compile()
    copyDesktopBundle(before, initial)
    const initialBundle = { root: initial, assets: before.assets }

    writeFileSync(worker, "export const worker = 2")
    writeFileSync(asset, Uint8Array.of(0x81))
    rmSync(removedAsset)
    writeFileSync(join(publicDir, "new.txt"), "new public asset")
    expect((await compile()).content).toBe(before.content)

    writeFileSync(entry, "export const updated = true")
    const updated = await compile()
    expect(updated.content).not.toBe(before.content)
    expect(updated.scripts).toEqual(["main.js", "main.js.map"])
    copyDesktopBundle(updated, replacement, initialBundle)
    expect(readFileSync(join(replacement, "main.js"), "utf8")).toContain("updated = true")
    expect(readFileSync(join(replacement, "main.js.map"), "utf8")).toBe(readFileSync(join(output, "main.js.map"), "utf8"))
    expect(readFileSync(join(replacement, "worker.js"), "utf8")).toBe("export const worker = 1")
    expect([...readFileSync(join(replacement, "image.bin"))]).toEqual([0x80])
    expect([...readFileSync(join(replacement, "old.bin"))]).toEqual([0x9f])
    expect(existsSync(join(replacement, "new.txt"))).toBe(false)

    writeFileSync(entry, 'export { default as asset } from "/new.txt?url"')
    const referencesPublic = await compile()
    expect(() => copyDesktopBundle(referencesPublic, replacement, initialBundle)).toThrow('New desktop asset "new.txt"')

    writeFileSync(join(root, "bundled.txt"), "new bundled asset")
    writeFileSync(entry, 'export { default as asset } from "./bundled.txt?url&no-inline"')
    const referencesEmitted = await compile()
    expect(() => copyDesktopBundle(referencesEmitted, replacement, initialBundle)).toThrow(/New desktop asset "assets\/bundled-.*\.txt"/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("buildApplication compiles Tailwind and reactive TSX with or without an explicit compiler plugin", async () => {
  const root = mkdtempSync(join(import.meta.dir, ".tmp-cli-build-"))
  try {
    const entry = join(root, "entry.tsx")
    writeFileSync(
      entry,
      `
import { Col, Text, createSignal } from "@sunglint/ui"
export function View() {
  const [label] = createSignal("alpha")
  return <Col class="p-4 p-2"><Text text={label()} /></Col>
}
`,
    )

    for (const [label, withConfiguredPlugin] of [["auto-injected", false], ["deduplicated", true]]) {
      const outDir = join(root, `dist-${label}`)
      const configFile = join(root, `vite.${label}.mjs`)
      writeFileSync(
        configFile,
        withConfiguredPlugin
          ? `import { sunglintSolidCompiler } from "@sunglint/compiler/vite"\nexport default { plugins: [sunglintSolidCompiler()] }\n`
          : `export default {}\n`,
      )

      await buildApplication({
        root,
        configFile,
        logLevel: "silent",
        build: {
          outDir,
          emptyOutDir: true,
          minify: false,
          lib: { entry, formats: ["es"], fileName: () => "app.mjs" },
          rolldownOptions: { external: [/^@sunglint\/ui(\/|$)/] },
        },
      })

      const builtCode = readFileSync(join(outDir, "app.mjs"), "utf8")
      expect(builtCode).toContain("@sunglint/ui/compiler-runtime")
      expect(builtCode).toContain("bindSlot")
      expect(builtCode).toMatch(/padding:\s*16/)
      expect(builtCode).not.toMatch(/@sunglint\/ui\/jsx-(?:dev-)?runtime/)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("bundlePackagedEntry bundles Vite desktop output and runtime into one minified AOT entry with relocated asset URLs", async () => {
  const root = mkdtempSync(join(import.meta.dir, ".tmp-aot-entry-"))
  try {
    const out = join(root, "vite")
    mkdirSync(join(root, "src"))
    writeFileSync(join(root, "package.json"), '{"type":"module"}')
    writeFileSync(join(root, "src", "badge.txt"), "badge")
    writeFileSync(join(root, "src", "main.tsx"), `
      import badgeUrl from "./badge.txt?url&no-inline"
      import { Rect } from "@sunglint/ui"
      import { darkTheme } from "@sunglint/tailwind"
      export default { desktop: async () => ({ default: {
        createView() { return <Rect id={badgeUrl + darkTheme.mode} class="bg-accent w-12" /> },
      } }) }
    `)
    const options = desktopViteOptions({ root }, "native-package", out)
    await buildApplication({ ...options, configFile: false, logLevel: "silent", plugins: [sunglintApplications()] })
    const viteMain = readFileSync(join(out, "main.js"), "utf8")
    expect(viteMain).toContain("__sunglintAppUrl")

    const project = { root, native: resolve(import.meta.dir, "../../native") }
    const bundled = await bundlePackagedEntry(project, join(out, "main.js"))
    const imports = new Bun.Transpiler({ loader: "js" }).scanImports(bundled).map(item => item.path)
    expect(imports.some(spec => spec.startsWith("@sunglint/"))).toBe(false)
    expect(bundled).toContain("__sunglintAppUrl")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
