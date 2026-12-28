// sunglint performance benchmarks.
//   bun src/cli.ts list
//   bun src/cli.ts run [scene...] [--backend metal|chrome|chrome-webgl2] [--rounds 8] [--frames 40] [--warmup 60] [--out file]
//   bun src/cli.ts compare <git ref> [scene...] [--backend metal|chrome|chrome-webgl2] [--repeat 2] [--threshold 5] [--own-scenes] [...run options]
//   bun src/cli.ts profile <scene> [--backend chrome|chrome-webgl2] [--frames 300] [--warmup 60] [--interval 50] [--trace] [--top 25] [--out file] [--json]
//   bun src/cli.ts analyze <file.cpuprofile|trace.json> [--sourcemap file.map] [--frames n] [--top 25] [--json]
//   bun src/cli.ts profile-diff <base> <head> [--base-map file.map] [--head-map file.map] [--top 20] [--json]
// --own-scenes measures the other commit with the scenes it ships, for a ref that predates an API change.
import { spawnSync, type SpawnSyncOptions } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { cpus, release, tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { captureChromeProfile } from "./chrome-cdp"
import {
  analyzeChromeTrace, analyzeCpuProfile, diffCpuProfiles, formatCpuProfileReport, formatProfileDiffReport,
  formatTraceReport, isCpuProfilePayload, SourceMapResolver, type ChromeCpuProfile,
} from "./chrome-profile"
import { resolveChromeBinary, runChromeSceneProcess } from "./chrome-runner"
import type { MetricName, SceneResult } from "./run-scene"
import { scenes } from "./scenes"
import { pool, type MetricSummary } from "./stats"

type PerfBackend = "metal" | "chrome" | "chrome-webgl2"

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const repoRoot = resolve(packageDir, "../..")
/** Frames queued beyond Metal's in-flight limit (64) would block the CPU on the GPU and blur the two. */
const maxFramesPerRound = 60

interface RunOptions { rounds: number; frames: number; warmup: number }
interface Failure { scene: string; error: string }
/** One build to measure: a source tree. */
interface Side { label: string; root: string }

function sh(command: string, args: string[], options: SpawnSyncOptions = {}): string {
  const result = spawnSync(command, args, { encoding: "utf8", ...options })
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${String(result.stderr ?? "").trim() || String(result.stdout ?? "").trim()}`)
  }
  return String(result.stdout).trim()
}

function machine() {
  let cpu = cpus()[0]?.model ?? "unknown"
  try { cpu = sh("sysctl", ["-n", "machdep.cpu.brand_string"]) } catch {}
  return { cpu, os: `${process.platform} ${release()}`, bun: process.versions.bun ?? "unknown" }
}

function revision(root: string) {
  const commit = sh("git", ["rev-parse", "HEAD"], { cwd: root })
  const dirty = sh("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: root }) !== ""
  return { commit, dirty }
}

function newestFile(directory: string, extension: string): number {
  let newest = 0
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (["target", "node_modules", "dist", "windows"].includes(entry.name)) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) newest = Math.max(newest, newestFile(path, extension))
    else if (entry.name.endsWith(extension)) newest = Math.max(newest, statSync(path).mtimeMs)
  }
  return newest
}

/** A Metal addon older than the Rust sources would crash on new frame formats or measure old code. */
function assertFreshAddon(root: string): void {
  const native = join(root, "packages/native")
  const addon = join(native, "dist/metal.node")
  if (!existsSync(addon)) throw new Error(`No Metal addon at ${addon}. Run: bun --filter @sunglint/native build:metal`)
  // The Metal build compiles Rust and the WGSL that these TypeScript modules export.
  const shaders = ["render/quads.ts", "render/compositor.ts", "render/vector/shader.ts"]
    .map(file => join(root, "packages/ui/src", file)).filter(existsSync).map(file => statSync(file).mtimeMs)
  const sources = Math.max(newestFile(native, ".rs"), ...shaders)
  if (statSync(addon).mtimeMs < sources) {
    throw new Error(`${relative(process.cwd(), addon)} is older than its Rust or shader sources. Run: bun --filter @sunglint/native build:metal`)
  }
}

/** A WASM scene core older than the Rust sources would silently benchmark stale layout/draw code in Chrome. */
function assertFreshWasm(root: string): void {
  const wasm = join(root, "packages/ui/wasm/sunglint-scene-core.wasm")
  if (!existsSync(wasm)) throw new Error(`No WASM scene core at ${wasm}. Run: bun --filter @sunglint/ui build:wasm`)
  const crateSrc = join(root, "packages/ui/crates/scene-core/src")
  if (existsSync(crateSrc) && statSync(wasm).mtimeMs < newestFile(crateSrc, ".rs")) {
    throw new Error(`${relative(process.cwd(), wasm)} is older than scene-core Rust sources. Run: bun --filter @sunglint/ui build:wasm`)
  }
}

function loadSourceMap(path: string | undefined): SourceMapResolver | undefined {
  if (!path || !existsSync(path)) return undefined
  return new SourceMapResolver(JSON.parse(readFileSync(path, "utf8")) as { sources?: string[]; names?: string[]; mappings?: string })
}

function resolveAutoSourceMap(filePath: string, explicitPath: string | undefined, profile?: ChromeCpuProfile): SourceMapResolver | undefined {
  if (explicitPath) return loadSourceMap(resolve(explicitPath))
  const metaMap = profile?.sunglintMeta?.sourceMapPath
  if (metaMap) {
    const candidate = resolve(dirname(filePath), metaMap)
    if (existsSync(candidate)) return loadSourceMap(candidate)
  }
  const sibling = filePath.replace(/(\.cpuprofile|\.trace\.json|\.json)$/i, ".js.map")
  if (sibling !== filePath && existsSync(sibling)) return loadSourceMap(sibling)
  return undefined
}

async function runScene(root: string, scene: string, options: RunOptions, backend: PerfBackend): Promise<SceneResult | Failure> {
  if (backend === "chrome" || backend === "chrome-webgl2") {
    return runChromeSceneProcess(root, scene, options, backend === "chrome-webgl2" ? "webgl2" : "webgpu")
  }
  const args = ["src/run-scene.ts", scene, String(options.warmup), String(options.rounds), String(options.frames)]
  const result = spawnSync("bun", args, { cwd: join(root, "packages/perf"), encoding: "utf8", maxBuffer: 16 << 20 })
  const line = String(result.stdout).trim().split("\n").at(-1) ?? ""
  try {
    return JSON.parse(line) as SceneResult | Failure
  } catch {
    return { scene, error: String(result.stderr).trim().split("\n").slice(-6).join("\n") || "The scene printed no result." }
  }
}

const isFailure = (result: SceneResult | Failure): result is Failure => "error" in result

function format(value: number | undefined, digits = 3): string {
  return value === undefined || Number.isNaN(value) ? "—" : value.toFixed(digits)
}

function printRun(results: readonly (SceneResult | Failure)[]): void {
  console.log(`${"scene".padEnd(24)} ${"cpu ms".padStart(8)} ${"total".padStart(7)} ${"p90".padStart(7)} ${"gpu ms".padStart(8)} ${"p90".padStart(7)} ${"draws".padStart(6)} ${"layout".padStart(6)}  noise (cpu, gpu)`)
  for (const result of results) {
    if (isFailure(result)) { console.log(`${result.scene.padEnd(24)} FAILED: ${result.error}`); continue }
    const { cpuMs, totalCpuMs, gpuMs, drawCalls, layoutPasses } = result.metrics
    const band = (metric?: MetricSummary) => metric ? `${format(metric.spread[0])}–${format(metric.spread[1])}` : "—"
    console.log(`${result.scene.padEnd(24)} ${format(cpuMs?.median).padStart(8)} ${format(totalCpuMs?.median).padStart(7)} ${format(cpuMs?.p90).padStart(7)} ${format(gpuMs?.median).padStart(8)} ${format(gpuMs?.p90).padStart(7)} ${format(drawCalls?.median, 0).padStart(6)} ${format(layoutPasses?.median, 0).padStart(6)}  ${band(cpuMs)}, ${band(gpuMs)}`)
    for (const warning of result.warnings) console.log(`${"".padEnd(24)} note: ${warning}`)
  }
}

function selectScenes(names: readonly string[]): string[] {
  if (names.length === 0) return scenes.map(scene => scene.name)
  for (const name of names) {
    if (!scenes.some(scene => scene.name === name)) throw new Error(`Unknown scene "${name}". Run "list" to see them.`)
  }
  return [...names]
}

function save(report: object, out: string | undefined, commit: string): string {
  const path = out ? resolve(out) : join(packageDir, "results", `${new Date().toISOString().replace(/[:.]/g, "-")}-${commit.slice(0, 8)}.json`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n")
  return path
}

/**
 * Unpack `ref` with the current harness copied in, install it, and build its Metal addon. The scenes and harness
 * come from the working tree so both sides run identical scenes, unless `ownScenes` keeps the ones `ref` ships:
 * scenes written for another runtime API cannot run on it. Only the runner and its statistics are copied then.
 */
function prepareBase(ref: string, ownScenes: boolean, backend: PerfBackend): { root: string; commit: string } {
  const commit = sh("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: repoRoot })
  // The shared harness replaces files from the archive, so own-scenes needs its own cached tree.
  const root = join(tmpdir(), "sunglint-perf", ownScenes ? "own-scenes" : "shared-scenes", commit)
  if (!existsSync(join(root, ".prepared"))) {
    console.log(`Preparing ${ref} (${commit.slice(0, 8)}) in ${root} …`)
    rmSync(root, { recursive: true, force: true })
    mkdirSync(root, { recursive: true })
    sh("sh", ["-c", `git archive ${commit} | tar -x -C "${root}"`], { cwd: repoRoot })
    // git archive carries no repository; the harness only needs one for `rev-parse`, which compare skips.
    writeFileSync(join(root, ".prepared"), commit)
  }
  const target = join(root, "packages/perf")
  if (ownScenes) {
    if (!existsSync(join(target, "src/scenes.tsx"))) throw new Error(`${ref} ships no perf scenes. Compare without --own-scenes.`)
    for (const file of ["run-scene.ts", "chrome-entry.tsx", "chrome-runner.ts", "chrome-cdp.ts", "chrome-profile.ts", "stats.ts", "cli.ts"]) {
      cpSync(join(packageDir, "src", file), join(target, "src", file))
    }
  } else {
    rmSync(target, { recursive: true, force: true })
    for (const entry of ["package.json", "tsconfig.json", "bunfig.toml", "src"]) {
      cpSync(join(packageDir, entry), join(target, entry), { recursive: true })
    }
  }
  console.log(`Installing${backend === "metal" ? " and building" : ""} ${commit.slice(0, 8)} …`)
  sh("bun", ["install"], { cwd: root })
  if (backend === "metal") {
    sh("bun", ["--filter", "@sunglint/native", "build:metal"], { cwd: root })
  }
  return { root, commit }
}

function comparisonLine(metric: MetricName, base: MetricSummary | undefined, head: MetricSummary | undefined, threshold: number): string {
  if (!base || !head) return `${metric.padEnd(10)} ${format(base?.median).padStart(9)} ${format(head?.median).padStart(9)}        —`
  const change = base.median === 0 ? (head.median === 0 ? 0 : Infinity) : head.median / base.median - 1
  const overlap = head.spread[0] <= base.spread[1] && base.spread[0] <= head.spread[1]
  const counted = metric === "drawCalls" || metric === "drawCallbacks" || metric === "layoutPasses"
  const significant = counted ? head.median !== base.median : !overlap && Math.abs(change) * 100 >= threshold
  const verdict = !significant ? "~" : counted ? "changed" : change < 0 ? "faster" : "slower"
  const percent = !Number.isFinite(change) ? "new"
    : change >= 1 ? `×${(head.median / base.median).toFixed(1)}`
    : `${change >= 0 ? "+" : ""}${(change * 100).toFixed(1)}%`
  return `${metric.padEnd(10)} ${format(base.median, counted ? 0 : 3).padStart(9)} ${format(head.median, counted ? 0 : 3).padStart(9)} ${percent.padStart(8)}  ${verdict}`
}

/** Run two builds in interleaved passes and print each scene's metrics side by side. */
async function compareSides(
  names: readonly string[], sides: readonly [Side, Side], options: RunOptions, repeat: number, threshold: number, backend: PerfBackend,
): Promise<Record<string, unknown>> {
  const [first, second] = sides
  const runs = new Map<string, [(SceneResult | Failure)[], (SceneResult | Failure)[]]>()
  // Interleave the two builds so thermal drift and background load affect both alike.
  for (let pass = 0; pass < repeat; pass++) {
    for (const name of names) {
      process.stderr.write(`pass ${pass + 1}/${repeat} ${name} …\n`)
      const entry = runs.get(name) ?? [[], []]
      runs.set(name, entry)
      // Swap the order on alternate passes so neither build always runs on a warmer machine.
      const order = pass % 2 === 0 ? [0, 1] as const : [1, 0] as const
      for (const index of order) {
        const side = sides[index]
        entry[index].push(await runScene(side.root, name, options, backend))
      }
    }
  }
  console.log(`${repeat} alternating passes × ${options.rounds} rounds × ${options.frames} frames; "~" means within noise or under ${threshold}%.\n`)
  const report: Record<string, unknown> = {}
  for (const [name, [firstRuns, secondRuns]] of runs) {
    const failure = [...firstRuns, ...secondRuns].find(isFailure)
    if (failure) {
      console.log(`${name}: skipped (${failure.error.split("\n")[0]})\n`)
      report[name] = { skipped: failure.error }
      continue
    }
    const a = firstRuns as SceneResult[]
    const b = secondRuns as SceneResult[]
    console.log(`${name}\n${"".padEnd(10)} ${first.label.padStart(9)} ${second.label.padStart(9)} ${"change".padStart(8)}`)
    const metrics: Record<string, unknown> = {}
    for (const metric of ["cpuMs", "totalCpuMs", "gpuMs", "drawCalls", "layoutPasses"] as const) {
      const before = pool(a.map(run => run.metrics[metric]))
      const after = pool(b.map(run => run.metrics[metric]))
      console.log(comparisonLine(metric, before, after, threshold))
      metrics[metric] = { [first.label]: before, [second.label]: after }
    }
    const notes = [...new Set([...a, ...b].flatMap(run => run.warnings))]
    for (const note of notes) console.log(`  note: ${note}`)
    console.log("")
    report[name] = metrics
  }
  return report
}

async function main() {
  const [command = "run", ...rest] = process.argv.slice(2)
  const { values, positionals } = parseArgs({
    args: rest, allowPositionals: true,
    options: {
      backend: { type: "string" },
      rounds: { type: "string", default: "8" }, frames: { type: "string" }, warmup: { type: "string", default: "60" },
      repeat: { type: "string", default: "2" }, threshold: { type: "string", default: "5" }, out: { type: "string" },
      "own-scenes": { type: "boolean", default: false },
      interval: { type: "string", default: "50" },
      trace: { type: "boolean", default: false },
      top: { type: "string", default: "25" },
      json: { type: "boolean", default: false },
      sourcemap: { type: "string" },
      "base-map": { type: "string" },
      "head-map": { type: "string" },
    },
  })

  if (command === "list") {
    for (const scene of scenes) console.log(`${scene.name.padEnd(24)} ${scene.description}`)
    return
  }

  if (command === "analyze") {
    const [fileArg] = positionals
    if (!fileArg) throw new Error("Usage: analyze <file.cpuprofile|trace.json> [--sourcemap file.map] [--frames n] [--top 25] [--json]")
    const filePath = resolve(fileArg)
    if (!existsSync(filePath)) throw new Error(`File not found: ${filePath}`)
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown
    const framesOpt = values.frames !== undefined ? Number(values.frames) : undefined
    const top = Math.max(1, Number(values.top))
    if (isCpuProfilePayload(raw)) {
      const sourceMap = resolveAutoSourceMap(filePath, values.sourcemap, raw)
      const analysis = analyzeCpuProfile(raw, { sourceMap, frames: framesOpt })
      if (values.json) console.log(JSON.stringify(analysis, null, 2))
      else console.log(formatCpuProfileReport(analysis, top))
      return
    }
    const traceAnalysis = analyzeChromeTrace(raw)
    const embedded = traceAnalysis.embeddedCpuProfile
      ? analyzeCpuProfile(traceAnalysis.embeddedCpuProfile, {
          sourceMap: resolveAutoSourceMap(filePath, values.sourcemap),
          frames: framesOpt,
        })
      : undefined
    if (values.json) {
      console.log(JSON.stringify({ trace: { ...traceAnalysis, embeddedCpuProfile: undefined }, cpuProfile: embedded }, null, 2))
    } else {
      console.log(formatTraceReport(traceAnalysis))
      if (embedded) {
        console.log("\n--- Embedded CPU Profile ---")
        console.log(formatCpuProfileReport(embedded, top))
      }
    }
    return
  }

  if (command === "profile-diff") {
    const [baseArg, headArg] = positionals
    if (!baseArg || !headArg) throw new Error("Usage: profile-diff <base.cpuprofile> <head.cpuprofile> [--base-map m] [--head-map m] [--top 20] [--json]")
    const loadProfileAnalysis = (arg: string, mapArg: string | undefined) => {
      const p = resolve(arg)
      if (!existsSync(p)) throw new Error(`File not found: ${p}`)
      const raw = JSON.parse(readFileSync(p, "utf8")) as unknown
      const prof = isCpuProfilePayload(raw) ? raw : analyzeChromeTrace(raw).embeddedCpuProfile
      if (!prof) throw new Error(`${p} does not contain a Chrome CPU profile.`)
      return analyzeCpuProfile(prof, { sourceMap: resolveAutoSourceMap(p, mapArg, prof) })
    }
    const baseAnalysis = loadProfileAnalysis(baseArg, values["base-map"])
    const headAnalysis = loadProfileAnalysis(headArg, values["head-map"])
    const top = Math.max(1, Number(values.top))
    const diff = diffCpuProfiles(baseAnalysis, headAnalysis, top)
    if (values.json) console.log(JSON.stringify(diff, null, 2))
    else console.log(formatProfileDiffReport(diff))
    return
  }

  if (command === "profile") {
    const [sceneName] = positionals
    if (!sceneName) throw new Error("Usage: profile <scene> [--backend chrome|chrome-webgl2] [--frames 300] [--warmup 60] [--interval 50] [--trace] [--top 25] [--out file] [--json]")
    const [selected] = selectScenes([sceneName])
    const backendRaw = values.backend ?? "chrome"
    if (backendRaw !== "chrome" && backendRaw !== "chrome-webgl2") {
      throw new Error(`profile currently supports --backend chrome or chrome-webgl2 (got "${backendRaw}").`)
    }
    resolveChromeBinary()
    assertFreshWasm(repoRoot)
    const frames = values.frames !== undefined ? Number(values.frames) : 300
    const warmup = Number(values.warmup)
    const intervalUs = Number(values.interval)
    const captureTrace = values.trace === true
    const top = Math.max(1, Number(values.top))
    const head = revision(repoRoot)
    process.stderr.write(`Profiling ${selected} [${backendRaw}] (${frames} frames, ${intervalUs}us sampling${captureTrace ? ", +trace" : ""}) …\n`)
    const captured = await captureChromeProfile(repoRoot, {
      scene: selected!,
      mode: backendRaw === "chrome-webgl2" ? "webgl2" : "webgpu",
      warmup,
      frames,
      intervalUs,
      captureTrace,
      commit: head.commit,
    })

    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const defaultProfilePath = join(packageDir, "results", "profiles", `${stamp}-${selected}-${head.commit.slice(0, 8)}.cpuprofile`)
    const profilePath = values.out ? resolve(values.out) : defaultProfilePath
    mkdirSync(dirname(profilePath), { recursive: true })
    const mapPath = profilePath.replace(/(\.cpuprofile|\.json)$/i, "") + ".js.map"
    if (captured.sourceMapJson) {
      writeFileSync(mapPath, captured.sourceMapJson)
    }
    const savedProfile: ChromeCpuProfile = {
      ...captured.profile,
      sunglintMeta: {
        ...captured.meta,
        sourceMapPath: captured.sourceMapJson ? relative(dirname(profilePath), mapPath) : undefined,
      },
    }
    writeFileSync(profilePath, JSON.stringify(savedProfile))

    let tracePath: string | undefined
    let traceAnalysis
    if (captured.traceEvents) {
      tracePath = profilePath.replace(/(\.cpuprofile|\.json)$/i, "") + ".trace.json"
      const traceDoc = { traceEvents: captured.traceEvents }
      writeFileSync(tracePath, JSON.stringify(traceDoc))
      traceAnalysis = analyzeChromeTrace(traceDoc)
    }

    const sourceMap = captured.sourceMapJson
      ? new SourceMapResolver(JSON.parse(captured.sourceMapJson) as { sources?: string[]; names?: string[]; mappings?: string })
      : undefined
    const analysis = analyzeCpuProfile(savedProfile, { sourceMap })

    if (values.json) {
      console.log(JSON.stringify({ profilePath, mapPath: captured.sourceMapJson ? mapPath : undefined, tracePath, analysis, trace: traceAnalysis }, null, 2))
    } else {
      console.log(formatCpuProfileReport(analysis, top))
      if (traceAnalysis) {
        console.log("")
        console.log(formatTraceReport(traceAnalysis))
      }
      console.log(`\nSaved ${relative(process.cwd(), profilePath)}`)
      if (tracePath) console.log(`Saved ${relative(process.cwd(), tracePath)}`)
    }
    return
  }

  const backendRaw = values.backend ?? "metal"
  if (backendRaw !== "metal" && backendRaw !== "chrome" && backendRaw !== "chrome-webgl2") {
    throw new Error(`Unknown --backend "${backendRaw}". Use metal, chrome, or chrome-webgl2.`)
  }
  const backend: PerfBackend = backendRaw
  const options: RunOptions = { rounds: Number(values.rounds), frames: Number(values.frames ?? "40"), warmup: Number(values.warmup) }
  if (!(options.frames > 0 && options.frames <= maxFramesPerRound)) throw new Error(`--frames must be between 1 and ${maxFramesPerRound}.`)

  if (backend === "metal") {
    if (process.platform !== "darwin") throw new Error("The Metal backend needs macOS. Pass --backend chrome to run in Chrome.")
    assertFreshAddon(repoRoot)
  } else {
    resolveChromeBinary()
    assertFreshWasm(repoRoot)
  }

  if (command === "run") {
    const names = selectScenes(positionals)
    const results: (SceneResult | Failure)[] = []
    for (const name of names) {
      process.stderr.write(`${name} …\n`)
      results.push(await runScene(repoRoot, name, options, backend))
    }
    printRun(results)
    const head = revision(repoRoot)
    const path = save({ kind: "run", backend, ...head, machine: machine(), options, results }, values.out, head.commit)
    console.log(`\nSaved ${relative(process.cwd(), path)}`)
    if (results.some(isFailure)) process.exitCode = 1
    return
  }

  if (command === "compare") {
    const [ref, ...names] = positionals
    if (!ref) throw new Error("Usage: compare <git ref> [scene...]")
    const selected = selectScenes(names)
    const ownScenes = values["own-scenes"] === true
    const base = prepareBase(ref, ownScenes, backend)
    const head = revision(repoRoot)
    const repeat = Number(values.repeat)
    const threshold = Number(values.threshold)
    console.log(`[${backend}] base ${ref} (${base.commit.slice(0, 8)})  vs  head ${head.commit.slice(0, 8)}${head.dirty ? " + uncommitted changes" : ""}${ownScenes ? ", each with its own scenes" : ""}`)
    const sides = [{ label: "base", root: base.root }, { label: "head", root: repoRoot }] as const
    const report = await compareSides(selected, sides, options, repeat, threshold, backend)
    const path = save({
      kind: "compare", backend, base: { ref, commit: base.commit }, head, machine: machine(), options: { ...options, repeat, threshold, ownScenes }, scenes: report,
    }, values.out, head.commit)
    console.log(`Saved ${relative(process.cwd(), path)}`)
    return
  }

  throw new Error(`Unknown command "${command}". Use list, run, compare, profile, analyze, or profile-diff.`)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
