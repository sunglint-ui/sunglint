#!/usr/bin/env node
// Runs the Getting Started commands exactly as the docs print them, against locally staged packages.
//
//   node scripts/smoke-getting-started.mjs <path...> --stage dist/publish [--native dist/native-release/npm/<target>]
//
// A path is a `docs/getting-started/_examples/<path>.sh` file. Only `create` lines are substituted (the staged
// scaffolder stands in for the registry); every other line runs verbatim, and a `run dev` line must serve the app.
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { GETTING_STARTED_PATHS, parseScript } from "./getting-started-paths.mjs"

const repoRoot = fileURLToPath(new URL("..", import.meta.url))
const examples = join(repoRoot, "docs/getting-started/_examples")

function parseArgs(argv) {
  const paths = []
  const options = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--stage" || argv[i] === "--native") options[argv[i].slice(2)] = resolve(argv[++i])
    else if (Object.hasOwn(GETTING_STARTED_PATHS, argv[i])) paths.push(argv[i])
    else throw new Error(`Unknown argument "${argv[i]}". Paths: ${Object.keys(GETTING_STARTED_PATHS).join(", ")}.`)
  }
  if (!paths.length || !options.stage) throw new Error("Pass at least one path and --stage <staged packages>.")
  return { paths, ...options }
}

function run(command, cwd) {
  console.log(`\n$ ${command}`)
  const result = spawnSync(command, { cwd, shell: true, stdio: "inherit" })
  if (result.status !== 0) throw new Error(`"${command}" failed with ${result.signal ?? `status ${result.status}`}.`)
}

function pack(directory, destination) {
  const result = spawnSync("npm", ["pack", directory, "--pack-destination", destination, "--json"], {
    encoding: "utf8", shell: process.platform === "win32",
  })
  if (result.status !== 0) throw new Error(`npm pack ${directory} failed:\n${result.stderr}`)
  const [{ name, filename }] = JSON.parse(result.stdout)
  return [name, join(destination, filename)]
}

// Point every staged package, direct or transitive, at its tarball.
function useTarballs(app, tarballs) {
  const file = join(app, "package.json")
  const manifest = JSON.parse(readFileSync(file, "utf8"))
  const local = Object.fromEntries([...tarballs].map(([name, path]) => [name, `file:${path}`]))
  for (const field of ["dependencies", "devDependencies"]) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (name.startsWith("@sunglint/")) {
        if (!local[name]) throw new Error(`The template depends on ${name}, which is not staged.`)
        manifest[field][name] = local[name]
      }
    }
  }
  manifest.overrides = local
  writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n")
}

// A 200 page can still be a dead app. Walk the served module graph as a browser would, and require every
// WASM file those modules refer to by URL to really be WASM (a wrong path answers with the HTML fallback).
const imports = /(?:^\s*(?:import|export|\})[^\n"'`]*|\bimport\(\s*|<script[^>]*\bsrc=)["']((?:\.{0,2}\/)[^"'\n]+)["']/gm

async function verifyServedApp(origin, reloads = 3) {
  const seen = new Set()
  const queue = [origin]
  let wasm
  while (queue.length) {
    const url = queue.pop()
    if (seen.has(url)) continue
    seen.add(url)
    const response = await fetch(url, { headers: { accept: url === origin ? "text/html" : "*/*" } })
    // Vite answers 504 when it re-optimized dependencies mid-load; a browser reloads the page.
    if (response.status === 504 && reloads > 0) return verifyServedApp(origin, reloads - 1)
    if (!response.ok) throw new Error(`${url} answered ${response.status}.`)
    const body = await response.text()
    // Comments quote import syntax too (JSDoc `import("./types.js")`), so drop them first.
    const code = body.replace(/^\s*\/\*[\s\S]*?\*\//gm, "").replace(/^\s*\/\/.*$/gm, "")
    for (const [, specifier] of code.matchAll(imports)) {
      queue.push(new URL(specifier.replaceAll("&amp;", "&"), url).href)
    }
    for (const [, specifier] of body.matchAll(/new URL\(\s*["']([^"']+\.wasm)["'],\s*(?:(?:""|'')\s*\+\s*)?import\.meta\.url/g)) {
      const target = new URL(specifier, url).href
      const bytes = new Uint8Array(await (await fetch(target)).arrayBuffer())
      if (String.fromCharCode(...bytes.slice(0, 4)) !== "\0asm") throw new Error(`${target}, used by ${url}, is not WASM.`)
      wasm = target
    }
  }
  if (!wasm) throw new Error(`No module served by ${origin} refers to a WASM file.`)
  return wasm
}

async function serve(command, cwd) {
  console.log(`\n$ ${command}`)
  const child = spawn(command, { cwd, shell: true, detached: true, env: { ...process.env, NO_COLOR: "1" } })
  let output = ""
  const collect = chunk => { output += chunk; process.stdout.write(chunk) }
  child.stdout.on("data", collect)
  child.stderr.on("data", collect)
  try {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline && child.exitCode === null) {
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
      if (url) {
        const wasm = await verifyServedApp(url)
        console.log(`[smoke] ${url} serves the module graph and ${wasm}`)
        return
      }
      await new Promise(done => setTimeout(done, 100))
    }
    throw new Error(`"${command}" did not start a dev server.`)
  } finally {
    if (child.exitCode === null) process.kill(-child.pid, "SIGTERM")
  }
}

function verifyProduct(app, path) {
  const { product } = GETTING_STARTED_PATHS[path]
  if (!product) return
  const dist = join(app, "dist")
  const executable = { darwin: "Contents/MacOS/my-app", win32: "my-app.exe" }[process.platform] ?? "my-app"
  const bundle = readdirSync(dist).find(name => existsSync(join(dist, name, executable)))
  if (!bundle) throw new Error(`${path} did not produce an app in ${dist}.`)
  console.log(`[smoke] built ${join(dist, bundle)}`)
}

const { paths, stage, native } = parseArgs(process.argv.slice(2))
const scratch = mkdtempSync(join(tmpdir(), "sunglint-getting-started-"))
try {
  const packages = readdirSync(stage).map(name => join(stage, name))
  if (native) packages.push(native)
  const tarballs = new Map(packages.map(directory => pack(directory, scratch)))
  const tool = join(scratch, "tool")
  run(`npm install --no-audit --no-fund --prefix "${tool}" ${[...tarballs.values()].map(file => `"${file}"`).join(" ")}`, scratch)
  const createSunglint = join(tool, "node_modules", "create-sunglint", "src", "cli.mjs")

  for (const path of paths) {
    console.log(`\n=== ${path} ===`)
    const { requires } = GETTING_STARTED_PATHS[path]
    const root = mkdtempSync(join(scratch, `${path}-`))
    const app = join(root, "my-app")
    let cwd = root
    // A ship path continues the project its develop path created, without starting the server again.
    const steps = [...(requires ? parseScript(readFileSync(join(examples, `${requires}.sh`), "utf8"))
      .filter(step => step.kind !== "serve") : []), ...parseScript(readFileSync(join(examples, `${path}.sh`), "utf8"))]
    for (const step of steps) {
      if (step.kind === "create") {
        console.log(`\n$ ${step.line}   # staged create-sunglint`)
        run(`node "${createSunglint}" ${step.directory}`, cwd)
        useTarballs(app, tarballs)
      } else if (step.kind === "cd") cwd = resolve(cwd, step.directory)
      else if (step.kind === "serve") await serve(step.line, cwd)
      else {
        run(step.line, cwd)
        if (/^(npm|bun) install$/.test(step.line)) {
          const manager = step.line.split(" ")[0]
          run(`${manager} run check`, cwd)
          if (manager === "bun") run("bun test", cwd)
          run(`${manager} run build`, cwd)
          const assets = readdirSync(join(cwd, "dist", "assets"))
          if (!assets.some(name => name.endsWith(".wasm"))) throw new Error(`The web build in ${cwd} emitted no WASM file.`)
        }
      }
    }
    verifyProduct(app, path)
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
