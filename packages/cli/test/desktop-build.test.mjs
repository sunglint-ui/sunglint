import { expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { copyBundleFiles, desktopBuildOptions, prepareDesktopBundle } from "../src/desktop-bundle.mjs"
import { compileHost } from "../src/bun-host.mjs"
import { linkDesktopHost } from "../src/desktop-link.mjs"

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sunglint-desktop-build-"))
  const outDir = join(root, "dist")
  const project = { name: "demo", root, outDir, buildDir: join(outDir, ".native-build") }
  const write = (name, source) => {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source)
  }
  write("package.json", '{"name":"demo","type":"module"}')
  return { root, project, write, dispose: () => rmSync(root, { recursive: true, force: true }) }
}

const cli = join(import.meta.dir, "../src/cli.mjs")

function nodeOnlyPath(root) {
  const bin = join(root, "node-only")
  mkdirSync(bin)
  symlinkSync(execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim(), join(bin, "node"))
  return bin
}

test.skipIf(process.platform === "win32" || !Bun.which("node"))("without Bun the CLI starts on Node.js, and desktop commands ask for Bun", () => {
  const { root, dispose } = fixture()
  try {
    const env = { ...process.env, PATH: nodeOnlyPath(root) }
    expect(spawnSync("bun", ["--version"], { env }).error?.code).toBe("ENOENT")
    expect(execFileSync(cli, ["--help"], { cwd: root, env, encoding: "utf8" })).toContain("Commands run on Bun")
    for (const command of ["dev", "build"]) {
      const result = spawnSync(cli, [command, "--target", "desktop"], { cwd: root, env, encoding: "utf8" })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("Desktop commands need Bun")
    }
  } finally { dispose() }
})

test("the linker bundles prebuilt CommonJS and relocates the resources of its ESM modules", async () => {
  const { root, project, write, dispose } = fixture()
  try {
    write("bundle/main.cjs", 'module.exports = require("./nested/file.mjs").asset')
    write("bundle/nested/file.mjs", 'export const asset = new URL("./data%20file", import.meta.url).href')
    const entry = join(root, "bundle/main.cjs")
    const code = await linkDesktopHost(project, { root: dirname(entry), entry },
      `globalThis.__sunglintAppUrl = "file:///relocated/app/"
       console.log((await import(${JSON.stringify(entry)})).default)`)
    write("linked.mjs", code)
    const result = execFileSync(process.execPath, [join(root, "linked.mjs")], { cwd: root, encoding: "utf8" })
    expect(result.trim()).toBe("file:///relocated/app/nested/data%20file")
  } finally { dispose() }
})

for (const bundler of ["vite", "bun"]) {
  test(`${bundler} selects the desktop registry and keeps public workers and emitted resources`, async () => {
    const { project, root, write, dispose } = fixture()
    try {
      write("src/main.tsx", `// 中文 🐚
        type Platforms = Record<string, () => Promise<unknown>>
        export default { web: () => import("./absent-web"), desktop: () => import("./view") } satisfies Platforms`)
      write("src/view.tsx", `import { Text } from "@sunglint/ui"
        import badge from "./my badge.bin?url&no-inline"
        export default { createView: (p: { text: string }) => <Text text={p.text + badge} class="w-12" /> }`)
      write("src/my badge.bin", "asset")
      write("public/nested/worker.js", "onmessage = () => postMessage(42)")
      const bundle = await prepareDesktopBundle(project, join(root, "compiled"), { bundler })
      expect(existsSync(bundle.entry)).toBe(true)
      const js = readdirSync(bundle.root, { recursive: true }).filter(file => file.endsWith(".js"))
        .map(file => readFileSync(join(bundle.root, file), "utf8")).join("\n")
      expect(js).toContain("@sunglint/ui/compiler-runtime")
      expect(js).not.toContain("absent-web")
      expect(js).toContain("bindSlot")
      expect(js).toMatch(/width:\s*48/)
      expect(js).toContain("my%20badge-")
      expect(bundle.files).toContain("nested/worker.js")
      const badge = bundle.files.find(name => basename(name).startsWith("my badge-"))
      expect(readFileSync(join(bundle.root, badge), "utf8")).toBe("asset")
      expect(bundle.files).not.toContain("main.js")
    } finally { dispose() }
  })
}

// Bun checks the types of TypeScript that it compiles to machine code, and gives each module an address inside the
// executable. So the application must reach it as linked JavaScript, whose modules are in the application folder.
test.skipIf(Bun.semver.order(Bun.version, "1.5.0") < 0)("--aot takes any TSX that the default build takes, and keeps the addresses of the application", async () => {
  const { project, root, write, dispose } = fixture()
  try {
    const scope = join(root, "node_modules", "@sunglint")
    mkdirSync(scope, { recursive: true })
    for (const name of ["native", "ui", "tailwind"]) symlinkSync(join(import.meta.dir, "../..", name), join(scope, name), "junction")
    write("src/main.tsx", `
      export default { web: () => import("./absent-web"), desktop: () => import("./desktop") }
    `)
    write("src/desktop.tsx", `
      import { Row, createSignal } from "@sunglint/ui"
      import badge from "./badge.txt?url&no-inline"
      const [open] = createSignal(false)
      const notChecked: number = "text"
      export const View = props => <Row grow={1} class={["p-2", open() && "hover:bg-s2"]} onKeyDown={event => { if (event.key === "Enter") props.onOpen?.() }} />
      export default { badge, notChecked, module: import.meta.url, data: new URL("data/list.json", import.meta.url).href }
    `)
    write("src/badge.txt", "aot-asset")
    const app = { ...project, native: join(import.meta.dir, "../../native") }
    const scratch = join(root, "scratch")
    mkdirSync(scratch)
    const bundle = await prepareDesktopBundle(app, join(scratch, "application"), desktopBuildOptions({ aot: true }), join(root, "unused"))
    const source = await linkDesktopHost(app, bundle, `
      globalThis.__sunglintAppUrl = "file:///app/main.js"
      const { default: applications } = await import(${JSON.stringify(bundle.entry)})
      console.log(JSON.stringify((await applications.desktop()).default))
    `)
    const platform = { darwin: "macos", win32: "windows", linux: "linux" }[process.platform]
    const host = await compileHost({ source, platform, arch: process.arch, aot: true }, scratch,
      (command, args, options) => execFileSync(command, args, { ...options, stdio: "ignore" }))
    const badge = bundle.files.find(name => basename(name).startsWith("badge-"))
    expect(readFileSync(join(bundle.root, badge), "utf8")).toBe("aot-asset")
    const result = JSON.parse(execFileSync(host, { cwd: scratch, encoding: "utf8" }))
    expect(result).toMatchObject({ badge: `file:///app/${badge.replaceAll("\\", "/")}`, notChecked: "text" })
    for (const url of [result.module, result.data]) expect(url).toStartWith("file:///app/")
    expect(result.data).toEndWith("/data/list.json")
  } finally { dispose() }
}, 60000)

test("prebuilt inputs preserve their directory and skip source compilation and native output", async () => {
  const { project, root, write, dispose } = fixture()
  try {
    write("vite.config.ts", 'throw Error("a prebuilt input loaded Vite")')
    write("dist/main.mjs", 'export default { desktop: () => import("./chunks/entry.mjs") }')
    write("dist/chunks/entry.mjs", "export default {}")
    write("dist/worker.js", "postMessage(42)")
    write("dist/assets/binary.dat", Uint8Array.of(0, 254, 255))
    write("dist/.native-build/cache", "host cache")
    write("dist/demo-macos-arm64.app/Contents/Info.plist", "previous product")
    write("standalone.cjs", "module.exports = {}")
    const prepare = fromBundle => prepareDesktopBundle(project, join(root, "unused"), { fromBundle })
    const bundle = await prepare("dist")
    expect(bundle.entry).toBe(realpathSync(join(root, "dist/main.mjs")))
    expect(bundle.files).toEqual(["assets/binary.dat", "chunks/entry.mjs", "main.mjs", "worker.js"])
    const dest = join(root, "relocated")
    copyBundleFiles(bundle.root, bundle.files, dest)
    expect([...readFileSync(join(dest, "assets/binary.dat"))]).toEqual([0, 254, 255])
    expect((await prepare("standalone.cjs")).files).toEqual([])
    await expect(prepareDesktopBundle(project, dest, { fromBundle: "dist/worker.js" }, project.outDir))
      .rejects.toThrow("would replace")
    symlinkSync(project.outDir, join(root, "alias"))
    expect((await prepare("alias")).files).toEqual(bundle.files)
    await expect(prepareDesktopBundle(project, dest, { fromBundle: "alias/worker.js" }, project.outDir))
      .rejects.toThrow("would replace")
    write("dist/main.js", "")
    await expect(prepare("dist")).rejects.toThrow("Expected one main")
    expect(existsSync(join(root, "unused"))).toBe(false)
  } finally { dispose() }
})

test("invalid desktop inputs fail early", () => {
  expect(desktopBuildOptions({})).toEqual({ bundler: "bun", fromBundle: undefined, aot: false })
  expect(desktopBuildOptions({ fromBundle: "build", aot: true })).toEqual({ bundler: undefined, fromBundle: "build", aot: true })
  expect(() => desktopBuildOptions({ bundler: "bun", fromBundle: "build" })).toThrow("--from-bundle")
  expect(() => desktopBuildOptions({ bundler: "invalid" })).toThrow("bundler")
})

test("bun bundler accepts src/main.ts and gives a clear error when src/main.tsx is missing", async () => {
  const { project, root, write, dispose } = fixture()
  try {
    await expect(prepareDesktopBundle(project, join(root, "out-missing"), { bundler: "bun" }))
      .rejects.toThrow("--bundler vite")
    write("src/main.ts", 'export default { desktop: () => import("./desktop") }')
    write("src/desktop.ts", 'export default { name: "demo", mainWindow: "main", createView: () => null }')
    const bundle = await prepareDesktopBundle(project, join(root, "out-ts"), { bundler: "bun" })
    expect(existsSync(bundle.entry)).toBe(true)
  } finally { dispose() }
})

const addons = process.env.SUNGLINT_PREBUILT_NATIVE_DIR ?? join(import.meta.dir, "../../native/dist")
const macos = process.platform === "darwin"
// Needs only the addons of this checkout: `bun run build:metal` or `bun run build:linux` in packages/native makes them.
test.skipIf(!existsSync(join(addons, macos ? "metal.node" : "linux.node")))(
  "both source compilers and a prebuilt directory produce relocatable applications", () => {
    const { project, root, write, dispose } = fixture()
    try {
      const scope = join(root, "node_modules", "@sunglint")
      mkdirSync(scope, { recursive: true })
      for (const name of ["native", "ui", "tailwind"]) symlinkSync(join(import.meta.dir, "../..", name), join(scope, name))
      write("src/main.tsx", 'export default { desktop: () => import("./desktop") }')
      write("src/desktop.tsx", `import badge from "./badge.txt?url&no-inline"
        import { readFile } from "node:fs/promises"
        export default { async beforeLaunch() {
          console.log("loaded", await readFile(new URL(badge), "utf8"))
          return false
        } }`)
      write("src/badge.txt", "source")
      write("bundle/main.mjs", 'export default { desktop: () => import("./chunks/desktop.mjs") }')
      write("bundle/chunks/desktop.mjs", `import { readFile } from "node:fs/promises"
        export default { async beforeLaunch() {
          console.log("loaded", await readFile(new URL("./data%20file.txt", import.meta.url), "utf8"))
          return false
        } }`)
      write("bundle/chunks/data file.txt", "prebuilt")
      write("bundle/worker.js", "onmessage = () => postMessage(42)")
      // No build may ask the network for anything.
      const offline = Object.fromEntries(["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"].map(name => [name, "http://127.0.0.1:9"]))
      const env = { ...process.env, ...offline, SUNGLINT_PREBUILT_NATIVE_DIR: addons }
      for (const input of ["vite", "bun", "prebuilt"]) {
        const flags = { vite: ["--bundler", "vite"], bun: [], prebuilt: ["--from-bundle", "bundle"] }[input]
        execFileSync(process.execPath, [cli, "build", "--target", "desktop", ...flags],
          { cwd: root, env, timeout: 180000, stdio: "pipe" })
        const app = join(root, `relocated 🐚 ${input}` + (macos ? ".app" : ""))
        renameSync(join(project.outDir, macos ? `demo-macos-${process.arch}.app` : `demo-linux-${process.arch}`), app)
        if (macos) execFileSync("codesign", ["--verify", "--deep", "--strict", app])
        const resources = macos ? join(app, "Contents/Resources") : app
        expect(readFileSync(join(resources, "licenses/bun.md"), "utf8")).toContain("JavaScriptCore")
        expect(readFileSync(join(resources, "licenses/sunglint-native.txt"), "utf8")).toContain("The Rust Standard Library")
        const output = execFileSync(join(app, macos ? "Contents/MacOS/demo" : "demo"), [], { cwd: tmpdir(), env, timeout: 10000, encoding: "utf8" })
        expect(output).toContain("loaded " + (input === "prebuilt" ? "prebuilt" : "source"))
        if (input === "prebuilt") expect(existsSync(join(resources, "app/worker.js"))).toBe(true)
      }
    } finally { dispose() }
  }, 600000)
