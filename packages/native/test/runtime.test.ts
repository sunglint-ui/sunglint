import { afterAll, beforeAll, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { resolveAddonPath, sceneCoreAddonFile } from "../src/gpu/addon"

let directory: string
let application: string
let executable: string
let entry: string
let launchDirectory: string

beforeAll(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "rect-runtime-")))
  const original = join(directory, "original")
  mkdirSync(join(original, "app"), { recursive: true })
  const filename = process.platform === "win32" ? "SunglintHost.exe" : "SunglintHost"
  execFileSync(process.execPath, ["build", fileURLToPath(new URL("../src/runtime.ts", import.meta.url)),
    "--compile", "--bytecode", "--format=esm", "--define", "__SUNGLINT_PACKAGED__=true",
    "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", "--outfile", join(original, filename)],
    { cwd: original, stdio: "pipe", timeout: 30_000 })
  application = join(directory, "移动后 # 100%")
  renameSync(original, application)
  executable = join(application, filename)
  entry = join(application, "app", "main.js")
  launchDirectory = join(directory, "unrelated-cwd")
  mkdirSync(launchDirectory)
  writeFileSync(join(application, "app", "asset.txt"), "external asset")
  writeFileSync(entry, `
    import { createSignal } from "@sunglint/ui"
    import { createComponent } from "@sunglint/ui/compiler-runtime"
    import { createComponent as hostCreateComponent } from "@sunglint/ui/host"
    import { Worker, isMainThread, parentPort } from "node:worker_threads"
    import { readFileSync } from "node:fs"
    import { fileURLToPath, pathToFileURL } from "node:url"
    import { value } from "./value.js"
    const [read] = createSignal(value)
    const state = {
      entry: fileURLToPath(import.meta.url), args: process.argv.slice(2), value: read(),
      sharedRuntime: createComponent === hostCreateComponent,
      asset: readFileSync(new URL("./asset.txt", import.meta.url), "utf8"),
    }
    if (isMainThread) {
      const worker = new Worker(pathToFileURL(Bun.main), { argv: process.argv.slice(2) })
      const result = await new Promise((resolve, reject) => {
        worker.once("message", resolve)
        worker.once("error", reject)
      })
      console.log(JSON.stringify({ ...state, argvEntry: process.argv[1], worker: result }))
    } else parentPort.postMessage(state)
  `)
}, 30_000)

afterAll(() => {
  if (directory) rmSync(directory, { recursive: true, force: true })
})

test("compiled host shares framework exports within each isolate and loads relocated app JS and assets", () => {
  for (const value of ["initial", "updated"]) {
    writeFileSync(join(application, "app", "value.js"), `export const value = ${JSON.stringify(value)}`)
    const result = spawnSync(executable, ["--example", "中文"], { cwd: launchDirectory, encoding: "utf8", timeout: 10_000 })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    const expected = { entry, args: ["--example", "中文"], value, asset: "external asset", sharedRuntime: true }
    expect(JSON.parse(result.stdout)).toEqual({ ...expected, argvEntry: entry, worker: expected })
  }
})

test.skipIf(process.platform !== "darwin")("compiled host loads resources after moving a macOS app bundle", () => {
  const original = join(directory, "Original.app")
  const moved = join(directory, "移动后 # 100%.app")
  const contents = join(original, "Contents")
  const filename = "SunglintHost"
  mkdirSync(join(contents, "MacOS"), { recursive: true })
  mkdirSync(join(contents, "Resources"))
  cpSync(executable, join(contents, "MacOS", filename))
  cpSync(join(application, "app"), join(contents, "Resources", "app"), { recursive: true })
  writeFileSync(join(contents, "Resources", "app", "value.js"), 'export const value = "app bundle"')
  renameSync(original, moved)

  const bundleEntry = join(moved, "Contents", "Resources", "app", "main.js")
  const result = spawnSync(join(moved, "Contents", "MacOS", filename), ["--example", "中文"], {
    cwd: launchDirectory, encoding: "utf8", timeout: 10_000,
  })
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(0)
  const expected = {
    entry: bundleEntry, args: ["--example", "中文"], value: "app bundle", asset: "external asset", sharedRuntime: true,
  }
  expect(JSON.parse(result.stdout)).toEqual({ ...expected, argvEntry: bundleEntry, worker: expected })
})

test("compiled host starts the desktop definition exported by the application bundle", () => {
  const source = readFileSync(entry, "utf8")
  try {
    writeFileSync(entry, `
      export default { desktop: async () => ({ default: {
        name: "Host test", mainWindow: "main",
        beforeLaunch() { console.log("app beforeLaunch"); return false },
        createView() { throw new Error("The host should exit before creating the view") },
      } }) }
    `)
    const result = spawnSync(executable, [], { cwd: launchDirectory, encoding: "utf8", timeout: 10_000 })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe("app beforeLaunch")
  } finally {
    writeFileSync(entry, source)
  }
})

test("compiled host preserves external entry failures and exit status", () => {
  const source = readFileSync(entry, "utf8")
  try {
    writeFileSync(entry, "process.exitCode = 7")
    expect(spawnSync(executable, [], { cwd: launchDirectory }).status).toBe(7)
    rmSync(entry)
    const missing = spawnSync(executable, [], { cwd: launchDirectory, encoding: "utf8" })
    expect(missing.status).not.toBe(0)
    expect(missing.stderr).toContain("main.js")
  } finally {
    writeFileSync(entry, source)
  }
})

/** `sunglint build` compiles to bytecode, and with `--aot` to machine code, which Bun can do since 1.5. */
const outputs = ["bytecode", ...(Bun.semver.satisfies(Bun.version, ">=1.5.0") ? ["aot"] : [])]
const addon = resolveAddonPath(sceneCoreAddonFile())

test.each(outputs)("an application compiled to %s runs without app/main.js, and finds its assets and addons after a move", output => {
  const work = join(directory, `${output}-work`)
  const bundle = join(directory, `${output}.app`)
  const moved = join(directory, `移动后 ${output} # 100%.app`)
  mkdirSync(work, { recursive: true })
  const appModule = join(work, "app.mjs")
  const wrapper = join(work, "entry.mjs")
  const runtimeStart = fileURLToPath(new URL("../src/runtime-start.ts", import.meta.url))
  const uiIndex = fileURLToPath(new URL("../../ui/src/index.ts", import.meta.url))
  const addons = fileURLToPath(new URL("../src/gpu/addon.ts", import.meta.url))
  writeFileSync(appModule, `
    import { readFileSync } from "node:fs"
    import { createSignal } from ${JSON.stringify(uiIndex)}
    import { loadSceneCoreAddon } from ${JSON.stringify(addons)}
    export default { desktop: async () => ({ default: {
      name: "Compiled test", mainWindow: "main",
      beforeLaunch() {
        const [val] = createSignal(42)
        const asset = readFileSync(new URL("./assets/hello.txt", globalThis.__sunglintAppUrl ?? import.meta.url), "utf8")
        const addon = ${existsSync(addon)} && loadSceneCoreAddon()
        console.log(JSON.stringify({ val: val(), asset, exports: Object.getOwnPropertyNames(addon).length > 0, once: addon === (addon && loadSceneCoreAddon()) }))
        return false
      },
      createView() { throw new Error("should exit before view") },
    } }) }
  `)
  writeFileSync(wrapper,
    `import { startPackagedRuntime } from ${JSON.stringify(runtimeStart)}\n` +
    `await startPackagedRuntime(() => import(${JSON.stringify(appModule)}), import.meta.url)\n`)

  const filename = process.platform === "win32" ? "CompiledApp.exe" : "CompiledApp"
  const execDir = process.platform === "darwin" ? join(bundle, "Contents", "MacOS") : bundle
  const assetsDir = process.platform === "darwin"
    ? join(bundle, "Contents", "Resources", "app", "assets")
    : join(bundle, "app", "assets")
  mkdirSync(execDir, { recursive: true })
  mkdirSync(assetsDir, { recursive: true })
  writeFileSync(join(assetsDir, "hello.txt"), "relocated asset")
  if (existsSync(addon)) {
    const native = process.platform === "darwin" ? join(bundle, "Contents", "Frameworks") : join(bundle, "native")
    mkdirSync(native)
    cpSync(addon, join(native, basename(addon)))
  }

  execFileSync(process.execPath, [
    "build", wrapper, "--compile", `--${output}`, "--minify", "--format=esm",
    "--define", "__SUNGLINT_PACKAGED__=true",
    "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
    "--outfile", join(execDir, filename),
  ], { cwd: work, stdio: "pipe", timeout: 30_000 })

  renameSync(bundle, moved)
  const relocatedExec = process.platform === "darwin"
    ? join(moved, "Contents", "MacOS", filename)
    : join(moved, filename)
  const result = spawnSync(relocatedExec, [], { cwd: launchDirectory, encoding: "utf8", timeout: 10_000 })
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ val: 42, asset: "relocated asset", exports: existsSync(addon), once: true })
}, 30_000)
