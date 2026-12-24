#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { commandRuntime, packageManager } from "./command-runtime.mjs"
import { developDesktop } from "./desktop-dev.mjs"
import { runInit } from "./init.mjs"
import { assertShadersSupported, buildDesktop } from "./native-build.mjs"
import { start } from "./process.mjs"
import { buildApplication, projectAt, withNative } from "./project.mjs"
import { generateUpdateKeyPair, mergeUpdateManifests } from "./updater-sign.mjs"

const usage = `Usage
  sunglint init [directory] [--name <name>] [--template fullstack|web|desktop] [--force]
  sunglint dev [--target web|desktop|macos|windows|linux] [-- application arguments]
  sunglint build [--target web|desktop|macos|windows|linux] [--arch x64|arm64] [--sign-update <privateKeyFile>]
    Desktop inputs: [--bundler bun|vite | --from-bundle <file-or-directory>]
    Desktop output: [--aot] compiles to machine code instead of bytecode. Experimental, needs Bun 1.5.
  sunglint keygen [--out <privateKeyFile>]
  sunglint release-manifest <fragment.update.json...> --out <latest.json> [--base-url <url>] [--notes <text>]
Web dev also accepts Vite server options.
Commands run on Bun. Web commands also run on Node.js, if npm starts them or Bun is not installed.`

function parse(args, command) {
  let target = "web"
  let arch
  let signUpdate
  const desktop = {}
  const rest = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--") return { target, arch, signUpdate, desktop, rest: [...rest, ...args.slice(index + 1)] }
    if (arg === "--target") {
      target = args[++index]
      if (!target || target.startsWith("-")) throw new Error("Specify a value for --target.")
    } else if (arg === "--arch") {
      arch = args[++index]
      if (!arch || arch.startsWith("-")) throw new Error("Specify a value for --arch.")
    } else if (arg === "--sign-update") {
      signUpdate = args[++index]
      if (!signUpdate || signUpdate.startsWith("-")) throw new Error("Specify a key path for --sign-update.")
    } else if (command === "build" && ["--bundler", "--from-bundle"].includes(arg)) {
      const value = args[++index]
      if (!value || value.startsWith("-")) throw new Error(`Specify a value for ${arg}.`)
      desktop[arg === "--from-bundle" ? "fromBundle" : arg.slice(2)] = value
    } else if (command === "build" && arg === "--aot") {
      desktop.aot = true
    } else if (["--macos", "--windows", "--linux"].includes(arg)) {
      target = arg.slice(2)
    } else rest.push(arg)
  }
  return { target, arch, signUpdate, desktop, rest }
}

function runKeygen(args) {
  let out
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out") out = args[++i]
    else throw new Error(usage)
  }
  const pair = generateUpdateKeyPair()
  if (out) {
    const file = resolve(process.cwd(), out)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(pair, null, 2) + "\n", { mode: 0o600 })
    console.log(`Wrote update key pair to ${file}`)
  } else {
    console.log(`privateKey: ${pair.privateKey}`)
  }
  console.log(`publicKey: ${pair.publicKey}`)
  return 0
}

function runReleaseManifest(args) {
  let out
  let baseUrl
  let notes = ""
  const files = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out") out = args[++i]
    else if (args[i] === "--base-url") baseUrl = args[++i]
    else if (args[i] === "--notes") notes = args[++i]
    else if (args[i].startsWith("-")) throw new Error(usage)
    else files.push(resolve(process.cwd(), args[i]))
  }
  if (!out || files.length === 0) throw new Error(usage)
  const fragments = files.map(file => JSON.parse(readFileSync(file, "utf8")))
  const manifest = mergeUpdateManifests(fragments, { baseUrl, notes })
  const dest = resolve(process.cwd(), out)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, JSON.stringify(manifest, null, 2) + "\n")
  console.log(dest)
  return 0
}

async function runChild(command, args, cwd) {
  const { child, exited } = start(command, args, { cwd })
  const interrupt = () => child.kill("SIGINT")
  const terminate = () => child.kill("SIGTERM")
  process.once("SIGINT", interrupt)
  process.once("SIGTERM", terminate)
  try {
    const result = await exited
    if (result.error) throw result.error
    return result.code ?? (result.signal === "SIGINT" ? 130 : 143)
  } finally {
    process.removeListener("SIGINT", interrupt)
    process.removeListener("SIGTERM", terminate)
  }
}

function developWeb(project, args) {
  const require = createRequire(join(project.root, "package.json"))
  const vite = join(dirname(require.resolve("vite/package.json")), "bin", "vite.js")
  return runChild(process.execPath, [vite, "--host", "127.0.0.1", ...args], project.root)
}

/** Run this command again with Bun. Returns undefined if Bun is not installed. */
async function runWithBun() {
  try {
    return await runChild("bun", process.argv.slice(1), process.cwd())
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
}

async function main([command, ...args]) {
  if (command === "init") return runInit(args)
  if (!command || command === "--help" || args.includes("--help")) {
    console.log(usage)
    return 0
  }
  if (command === "keygen") return runKeygen(args)
  if (command === "release-manifest") return runReleaseManifest(args)
  if (command !== "dev" && command !== "build") throw new Error(usage)
  let { target, arch, signUpdate, desktop, rest } = parse(args, command)
  const host = { darwin: "macos", win32: "windows", linux: "linux" }[process.platform]
  if (target === "desktop") {
    if (!host) throw new Error("Desktop applications run on macOS, Windows and Linux.")
    target = host
  }
  if (!["web", "macos", "windows", "linux"].includes(target)) throw new Error(`Unknown target "${target}".`)
  const runtime = commandRuntime({ target, runsOnBun: !!process.versions.bun, manager: packageManager() })
  if (runtime !== "here") {
    const code = await runWithBun()
    if (code !== undefined) return code
    if (runtime === "bun") throw new Error("Desktop commands need Bun. Install it from https://bun.sh and run the command again.")
  }
  const project = projectAt(process.cwd())
  assertShadersSupported(project)
  if (target === "web") {
    if (Object.keys(desktop).length) throw new Error("Select a desktop target for --bundler, --from-bundle or --aot.")
    if (arch) throw new Error("Web does not take an architecture.")
    if (command === "dev") return developWeb(project, rest)
    if (rest.length) throw new Error(usage)
    await buildApplication({ root: project.root })
    return 0
  }

  if (command === "dev") {
    if (target !== host || arch && arch !== process.arch) {
      throw new Error("Desktop dev runs on its target OS and architecture. Use build to cross-build Windows.")
    }
    return developDesktop(withNative(project), target, process.arch, rest)
  }
  // Preserve the existing bun run build:windows x64|arm64 shorthand.
  if (target === "windows" && !arch && rest.length === 1 && ["x64", "arm64"].includes(rest[0])) {
    arch = rest.pop()
  }
  if (rest.length) throw new Error(usage)
  await buildDesktop(withNative(project), target, arch ?? (target === "windows" ? "x64" : process.arch), {
    ...desktop,
    signUpdate: signUpdate ? resolve(process.cwd(), signUpdate) : undefined,
  })
  return 0
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
