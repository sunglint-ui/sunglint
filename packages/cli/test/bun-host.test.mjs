import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assertAotSupported, compileArguments, compileHost, minimumSystem } from "../src/bun-host.mjs"
import { run } from "../src/process.mjs"

const platforms = { darwin: "macos", win32: "windows", linux: "linux" }
const here = { platform: platforms[process.platform], arch: process.arch }
const source = 'console.log("runs on", Bun.version)'
const icon = join(import.meta.dir, "../src/template-icon.png")
let scratch

beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "sunglint-bun-host-")) })
afterEach(() => rmSync(scratch, { recursive: true, force: true }))

test("the Bun that runs the build becomes the application, and needs nothing else", async () => {
  // Without a target Bun copies itself. A target would let it fetch another build of the same version.
  const host = await compileHost({ source, ...here }, scratch, (command, args, options) => {
    expect(command).toBe(process.execPath)
    expect(args).not.toContain("--target")
    return run(command, args, { ...options, stdio: "ignore" })
  })
  expect(execFileSync(host, { cwd: scratch, encoding: "utf8" })).toBe(`runs on ${Bun.version}\n`)
})

test("only another system or processor is a target", () => {
  const targets = { macos: "darwin", windows: "windows", linux: "linux" }
  for (const [platform, name] of Object.entries(platforms)) for (const arch of ["x64", "arm64"]) {
    for (const wanted of Object.keys(targets)) for (const cpu of ["x64", "arm64"]) {
      const args = compileArguments({ platform: wanted, arch: cpu, input: "in", output: "out" }, { platform, arch })
      const target = args.includes("--target") ? args[args.indexOf("--target") + 1] : undefined
      expect(target).toBe(name === wanted && arch === cpu ? undefined
        : `bun-${targets[wanted]}-${cpu === "arm64" ? "aarch64" : "x64"}`)
    }
  }
})

test.skipIf(Bun.semver.order(Bun.version, "1.5.0") < 0)("--aot makes a program that needs nothing else, without bytecode", async () => {
  let given
  const host = await compileHost({ source, ...here, aot: true }, scratch, (command, args, options) => {
    given = args
    return run(command, args, { ...options, stdio: "ignore" })
  })
  expect(given).toContain("--aot")
  expect(given).not.toContain("--bytecode")
  expect(execFileSync(host, { cwd: scratch, encoding: "utf8" })).toBe(`runs on ${Bun.version}\n`)
})

test("--aot is refused where Bun could not finish, and only there", () => {
  for (const [platform, name] of Object.entries(platforms)) for (const arch of ["x64", "arm64"]) {
    for (const wanted of Object.values(platforms)) for (const cpu of ["x64", "arm64"]) {
      for (const [bun, recent] of [["1.4.4", false], ["1.5.0", true], ["1.10.0", true], ["2.0.0", true]]) {
        const check = () => assertAotSupported({ platform: wanted, arch: cpu }, { platform, arch, versions: { bun } })
        if (name !== wanted || arch !== cpu) expect(check).toThrow(`${wanted} ${cpu}`)
        else if (!recent) expect(check).toThrow("Bun 1.5")
        else expect(check).not.toThrow()
      }
    }
  }
})

test.skipIf(process.platform === "win32")("a Windows build elsewhere says that it leaves the icon out", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  try {
    let args
    const compile = icon => compileHost({ source, platform: "windows", arch: "x64", icon }, scratch, (_, list) => { args = list })
    await compile(undefined)
    expect(warn).not.toHaveBeenCalled()
    await compile(icon)
    // Bun stops with an error if it gets this option on another system.
    expect(args).not.toContain("--windows-icon")
    expect(warn.mock.calls.join()).toContain("icon")
  } finally { warn.mockRestore() }
})

test.skipIf(process.platform !== "win32")("a Windows build on Windows has the icon where its windows look for it", async () => {
  const { dlopen, ptr } = await import("bun:ffi")
  const host = await compileHost({ source, ...here, icon }, scratch, run)
  const { symbols: kernel } = dlopen("kernel32.dll", {
    LoadLibraryExW: { args: ["ptr", "ptr", "u32"], returns: "ptr" },
    FindResourceW: { args: ["ptr", "usize", "usize"], returns: "ptr" },
    FreeLibrary: { args: ["ptr"], returns: "i32" },
  })
  const path = Buffer.from(host + "\0", "utf16le")
  const asData = 2
  const groupIcon = 14
  const library = kernel.LoadLibraryExW(ptr(path), null, asData)
  expect(library).not.toBeNull()
  // load_app_icon in window.rs loads resource 1.
  try { expect(kernel.FindResourceW(library, 1, groupIcon)).not.toBeNull() } finally { kernel.FreeLibrary(library) }
})

/** A Mach-O executable with one load command before the one that names the oldest macOS. */
function machO(major, minor, command) {
  const binary = Buffer.alloc(96)
  binary.writeUInt32LE(0xfeedfacf, 0)
  binary.writeUInt32LE(2, 16)
  binary.writeUInt32LE(0x19, 32)
  binary.writeUInt32LE(24, 36)
  binary.writeUInt32LE(command, 56)
  binary.writeUInt32LE(24, 60)
  binary.writeUInt32LE(major << 16 | minor << 8, command === 0x32 ? 68 : 64)
  return binary
}

test("an application needs the newer of what Bun and the addons need", () => {
  for (const command of [0x32, 0x24]) for (const [major, minor] of [[9, 0], [13, 0], [14, 0], [14, 2], [27, 0]]) {
    const limitedByBun = major > 14 || major === 14 && minor > 0
    expect(minimumSystem("macos", "14.0", machO(major, minor, command)))
      .toEqual({ version: limitedByBun ? `${major}.${minor}` : "14.0", limitedByBun })
  }
  const glibc = (...versions) => Buffer.from(versions.map(version => `\0GLIBC_${version}\0`).join("\x7f"), "latin1")
  expect(minimumSystem("linux", "2.35", glibc("2.2.5", "2.17", "2.9"))).toEqual({ version: "2.35", limitedByBun: false })
  expect(minimumSystem("linux", "2.35", glibc("2.44", "2.9"))).toEqual({ version: "2.44", limitedByBun: true })
  // A Bun linked with musl names no glibc.
  expect(minimumSystem("linux", "2.35", Buffer.alloc(8))).toEqual({ version: "2.35", limitedByBun: false })
  expect(minimumSystem("windows", undefined)).toEqual({ version: undefined, limitedByBun: false })
})
