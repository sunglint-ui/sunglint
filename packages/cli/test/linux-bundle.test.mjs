import { afterAll, beforeAll, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { finishLinuxBundle, linuxAppInfo } from "../src/linux-bundle.mjs"

const id = "dev.sunglint.my-app"
const project = { name: "My_App", executable: "MyApp" }
let root

beforeAll(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "sunglint-linux-bundle-"))) })
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** An extracted archive whose program prints its version and where it is. */
function bundle(name, version, withIcon = true) {
  const directory = join(root, name)
  mkdirSync(join(directory, "app"), { recursive: true })
  writeFileSync(join(directory, "MyApp"), `#!/bin/sh\necho ${version} "$(dirname "$(readlink -f "$0")")"\n`, { mode: 0o755 })
  const icon = join(root, "source.png")
  writeFileSync(icon, "picture")
  finishLinuxBundle(directory, withIcon ? { ...project, icon: { linux: icon } } : project)
  return directory
}

function user(name) {
  const home = join(root, name)
  mkdirSync(home)
  const run = (command, ...args) => {
    const { status, stdout, stderr } = spawnSync(command, args, { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" })
    return { status, output: (stdout + stderr).trim() }
  }
  const files = () => readdirSync(home, { recursive: true }).filter(file => !lstatSync(join(home, file)).isDirectory()).sort()
  return {
    home, run, files, target: join(home, ".local/opt", id), command: join(home, ".local/bin/MyApp"),
    entry: join(home, ".local/share/applications", `${id}.desktop`),
  }
}

const installed = [
  ".local/bin/MyApp", ...["MyApp", `${id}.desktop`, "icon.png", "install.sh"].map(file => `.local/opt/${id}/${file}`),
  `.local/share/applications/${id}.desktop`,
].sort()

test("the application and its desktop entry have the same id", () => {
  const directory = bundle("plain", 1)
  expect(linuxAppInfo({ ...project, icon: { linux: "x.png" } })).toEqual({ identifier: id, icon: "icon.png" })
  expect(existsSync(join(directory, `${id}.desktop`))).toBe(true)
  expect(linuxAppInfo(project)).toEqual({ identifier: id })
  expect(readFileSync(join(bundle("bare", 1, false), `${id}.desktop`), "utf8")).not.toContain("Icon")
})

test("installing, updating, repairing and removing leave exactly one application", () => {
  const { home, run, files, target, command, entry } = user("home with 空格")
  const [first, second] = [bundle("first", 1), bundle("second", 2)]
  writeFileSync(join(first, "app", "old.js"), "")
  const install = directory => run(join(directory, "install.sh"))

  const done = { status: 0, output: `Installed MyApp in ${target}.` }
  expect(install(first)).toEqual(done)
  expect(files()).toEqual([...installed, `.local/opt/${id}/app/old.js`].sort())
  expect(run(command).output).toBe(`1 ${target}`)
  const text = readFileSync(entry, "utf8")
  expect(text).toContain(`\nExec="${target}/MyApp"\n`)
  expect(text).toContain(`\nIcon=${target}/icon.png\n`)
  if (Bun.which("desktop-file-validate")) {
    for (const file of [entry, join(first, `${id}.desktop`)]) expect(run("desktop-file-validate", file)).toEqual({ status: 0, output: "" })
  }

  // Left behind by an installation that was interrupted.
  mkdirSync(join(target + ".new", "app"), { recursive: true })
  expect(install(second)).toEqual(done)
  expect(files()).toEqual(installed)
  expect(run(command).output).toBe(`2 ${target}`)

  // The installed copy can write its entry again, for example after the home directory moved.
  rmSync(entry)
  expect(install(target)).toEqual(done)
  expect(files()).toEqual(installed)
  expect(readFileSync(entry, "utf8")).toBe(text)

  mkdirSync(join(home, ".local/share/sunglint"))
  writeFileSync(join(home, ".local/share/sunglint/data"), "keep")
  expect(run(join(target, "install.sh"), "--uninstall")).toEqual({ status: 0, output: "Removed MyApp." })
  expect(files()).toEqual([".local/share/sunglint/data"])
  expect(existsSync(target)).toBe(false)
  expect(run(join(first, "install.sh"), "--uninstall").status).toBe(0)
})

test("a command of the same name from elsewhere stays", () => {
  for (const [name, place] of [["file", command => writeFileSync(command, "mine")], ["dangling", command => symlinkSync("/nowhere", command)]]) {
    const { home, run, command } = user(name)
    mkdirSync(join(home, ".local/bin"), { recursive: true })
    place(command)
    const before = lstatSync(command).ino
    const script = join(bundle(`beside-${name}`, 1), "install.sh")
    expect(run(script)).toMatchObject({ status: 0, output: expect.stringContaining(`Left ${command} alone`) })
    expect(run(script, "--uninstall").status).toBe(0)
    expect(lstatSync(command).ino).toBe(before)
    if (name === "dangling") expect(readlinkSync(command)).toBe("/nowhere")
  }
})

test("the installer changes nothing if it cannot write a valid entry or does not know the option", () => {
  const directory = bundle("strict", 1)
  for (const [index, letter] of ["\"", "`", "$", "\\", "%"].entries()) {
    const { run, files } = user(`odd${index}${letter}`)
    expect(run(join(directory, "install.sh"))).toMatchObject({ status: 1, output: expect.stringContaining("special character") })
    expect(files()).toEqual([])
  }
  const { run, files } = user("unknown")
  expect(run(join(directory, "install.sh"), "--help")).toMatchObject({ status: 2 })
  expect(files()).toEqual([])
})

test("an archive keeps the program and the installer executable", () => {
  const directory = bundle("archived", 1)
  const extracted = join(root, "extracted")
  mkdirSync(extracted)
  expect(spawnSync("tar", ["-czf", join(root, "a.tar.gz"), "archived"], { cwd: root }).status).toBe(0)
  expect(spawnSync("tar", ["-xzf", join(root, "a.tar.gz"), "-C", extracted]).status).toBe(0)
  for (const file of ["MyApp", "install.sh"]) expect(statSync(join(extracted, "archived", file)).mode & 0o111).toBe(0o111)
  cpSync(directory, join(root, "copied"), { recursive: true })
  expect(statSync(join(root, "copied", "install.sh")).mode & 0o111).toBe(0o111)
})
