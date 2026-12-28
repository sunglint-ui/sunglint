/**
 * Reproducible Bytecode vs Bun AOT + `--explain=json` benchmark suite for Sunglint TSX workloads.
 *
 * Usage:
 *   bun packages/perf/bench/aot-tsx-compare.ts [--json <path>] [--only <suite1,suite2>]
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createSunglintBuildPlugin } from "../../compiler/src/bun-plugin.ts"
import { compileSolidTsx } from "../../compiler/src/solid-compiler.ts"
import { getDefaultTailwindCompiler, transformTailwindTsx } from "../../tailwind/src/browser.ts"

interface ExplainSummary {
  accesses: {
    byName: number
    tested: number
    free: number
    testedSlotOnly: number
    provenWithoutAnyTest: number
    needNoFix: number
  }
  calls: { unknown: number; guarded: number; proven: number }
  causes: number
  changedShape: number
  manyShapes: number
  manyFunctions: number
  checkedElement: number
}

interface SuiteResult {
  name: string
  metrics: Record<string, { bytecode: number; aot: number; ratio: number }>
  explain: ExplainSummary
}

const repoRoot = resolve(import.meta.dir, "../../..")
const perfDir = resolve(import.meta.dir, "..")

function parseArgs(argv: string[]) {
  let jsonOut: string | undefined
  let only: Set<string> | undefined
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json" && argv[i + 1]) jsonOut = argv[++i]
    else if (argv[i] === "--only" && argv[i + 1]) only = new Set(argv[++i].split(",").filter(Boolean))
  }
  return { jsonOut, only }
}

function runSync(cmd: string[]): { stdout: string; stderr: string; exitCode: number } {
  const proc = Bun.spawnSync({ cmd, stdout: "pipe", stderr: "pipe", cwd: repoRoot })
  return {
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
    exitCode: proc.exitCode,
  }
}

function parseExplain(raw: string): ExplainSummary {
  const lines = raw.split("\n").filter(line => line.startsWith("{"))
  if (lines.length === 0) {
    throw new Error(`No JSON summary in bun --explain=json output:\n${raw.slice(0, 800)}`)
  }
  const head = JSON.parse(lines[0]) as {
    accesses: ExplainSummary["accesses"]
    calls: ExplainSummary["calls"]
    causes: number
  }
  let changedShape = 0
  let manyShapes = 0
  let manyFunctions = 0
  let checkedElement = 0
  for (let i = 1; i < lines.length; i++) {
    const item = JSON.parse(lines[i]) as { why?: string }
    if (item.why === "changed-shape") changedShape++
    else if (item.why === "many-shapes") manyShapes++
    else if (item.why === "many-functions") manyFunctions++
    else if (item.why === "checked-element") checkedElement++
  }
  return {
    accesses: head.accesses,
    calls: head.calls,
    causes: head.causes,
    changedShape,
    manyShapes,
    manyFunctions,
    checkedElement,
  }
}

const selectionGridHarness = `/** @jsxImportSource @sunglint/ui */
import { FineTree } from "@sunglint/ui/host"
import SelectionGrid from "./bench/selection-grid.tsx"

function round() {
  const items = Array.from({ length: 1000 }, (_, i) => i)
  const glassCards = Array.from({ length: 24 }, (_, i) => i)
  let setActive!: (i: number) => void
  const tree = new FineTree()
  const t0 = performance.now()
  tree.mount(() => <SelectionGrid items={items} glassCards={glassCards} connect={fn => { setActive = fn }} />)
  const t1 = performance.now()
  for (let i = 0; i < 100; i++) setActive(i % 1000)
  const t2 = performance.now()
  tree.dispose()
  return { mount: t1 - t0, update100: t2 - t1 }
}

for (let i = 0; i < 3; i++) round()
const mounts: number[] = [], updates: number[] = []
for (let i = 0; i < 15; i++) {
  const r = round()
  mounts.push(r.mount)
  updates.push(r.update100)
}
const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]
console.log(JSON.stringify({ mount: med(mounts), update100: med(updates) }))
`

const sysmonHarness = `/** @jsxImportSource @sunglint/ui */
import { FineTree } from "@sunglint/ui/host"
import { SystemMonitorApp } from "../../examples/sysmon/src/app.tsx"

function round() {
  const tree = new FineTree()
  const t0 = performance.now()
  tree.mount(() => <SystemMonitorApp platform={() => "macos"} />)
  const t1 = performance.now()
  tree.dispose()
  return { mount: t1 - t0 }
}

for (let i = 0; i < 3; i++) round()
const mounts: number[] = []
for (let i = 0; i < 15; i++) mounts.push(round().mount)
const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]
console.log(JSON.stringify({ mount: med(mounts) }))
`

const componentSuiteHarness = `/** @jsxImportSource @sunglint/ui */
import { Col, Row, Text, For, createSignal, type Child } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { Button, Tabs, TabsList, TabsTrigger } from "../components/src/index.ts"

interface RowItem { id: number; name: string; count: number; status: "ok" | "warn" }

function StatusBadge(props: { status: "ok" | "warn"; count: number; active: boolean }): Child {
  return (
    <Row class="px-2 py-1 rounded-md items-center gap-1" style={{ fill: props.active ? "accent" : "s1" }}>
      <Text class="text-xs font-medium" style={{ color: props.active ? "onAccent" : "text" }}>
        {props.status === "ok" ? "OK" : "WARN"} #{props.count}
      </Text>
    </Row>
  )
}

function ListRow(props: { item: RowItem; selected: boolean; onSelect: (id: number) => void }): Child {
  return (
    <Row
      class="px-3 py-2 items-center gap-2"
      style={{ fill: props.selected ? "s2" : "surface" }}
      onClick={() => props.onSelect(props.item.id)}
    >
      <Text class="text-sm text-text" grow={1}>{props.item.name}</Text>
      <StatusBadge status={props.item.status} count={props.item.count} active={props.selected} />
      <Button size="sm" variant={props.selected ? "default" : "ghost"} onPress={() => props.onSelect(props.item.id)}>
        Select
      </Button>
    </Row>
  )
}

const ITEMS: RowItem[] = Array.from({ length: 200 }, (_, i) => ({
  id: i,
  name: "Order #" + i,
  count: i * 3,
  status: i % 5 === 0 ? "warn" : "ok",
}))

function round() {
  const [selected, setSelected] = createSignal(0)
  const [tab, setTab] = createSignal("all")
  const tree = new FineTree()
  const t0 = performance.now()
  tree.mount(() => (
    <Col width={800} height={600} class="p-4 gap-2">
      <Tabs value={tab()} onChange={setTab} size="sm">
        <TabsList ariaLabel="Filter">
          <TabsTrigger value="all">All</TabsTrigger>
          <TabsTrigger value="ok">OK</TabsTrigger>
          <TabsTrigger value="warn">Warn</TabsTrigger>
        </TabsList>
      </Tabs>
      <For each={ITEMS}>
        {item => <ListRow item={item} selected={selected() === item.id} onSelect={setSelected} />}
      </For>
    </Col>
  ))
  const t1 = performance.now()
  for (let i = 0; i < 60; i++) setSelected(i % 200)
  const t2 = performance.now()
  for (let i = 0; i < 30; i++) setTab(i % 3 === 0 ? "all" : i % 3 === 1 ? "ok" : "warn")
  const t3 = performance.now()
  tree.dispose()
  return { mount: t1 - t0, select60: t2 - t1, tab30: t3 - t2 }
}

for (let i = 0; i < 3; i++) round()
const m: number[] = [], s: number[] = [], tb: number[] = []
for (let i = 0; i < 11; i++) {
  const r = round()
  m.push(r.mount); s.push(r.select60); tb.push(r.tab30)
}
const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]
console.log(JSON.stringify({ mount: med(m), select60: med(s), tab30: med(tb) }))
`

const classCompositionHarness = `/** @jsxImportSource @sunglint/ui */
import { Col, createSignal, type Child, type ClassValue } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { cn, cva, resolveClassProps } from "@sunglint/tailwind"

const count = 512
const frames = 32
const recipe = cva("p-2 rounded-md border border-border text-xs font-medium", {
  variants: { active: { true: "bg-accent text-on-accent", false: "bg-s1 text-text" } },
})
const patch = cn("border-2", "px-3", "text-sm")
const mount = (view: (active: () => boolean) => Child, dynamic: boolean) => {
  const tree = new FineTree()
  const [active, setActive] = createSignal(false)
  const start = performance.now()
  tree.mount(() => Array.from({ length: count }, () => view(active)))
  const mounted = performance.now()
  if (dynamic) for (let i = 0; i < frames; i++) setActive(i % 2 === 0)
  const updated = performance.now()
  for (const node of tree.root.children) {
    const props = node.spec.props as { style?: { fill?: string } }
    if (props.style?.fill !== "s1") throw new Error("Class update did not return to the initial state")
  }
  tree.dispose()
  return [mounted - start, (updated - mounted) / frames]
}

function compose(depth: number, iterations: number) {
  const base = recipe({ active: true })
  const start = performance.now()
  let checksum = 0
  for (let i = 0; i < iterations; i++) {
    let value: ClassValue = base
    for (let j = 0; j < depth; j++) value = cn(value, patch)
    checksum += (resolveClassProps(value).padding as { left: number }).left
  }
  if (checksum !== 12 * iterations) throw new Error("Class composition lost an edge")
  return (performance.now() - start) * 1000 / iterations
}

function sample() {
  const [staticMount] = mount(() => <Col class="py-2 px-3 rounded-md border-2 border-border bg-s1" />, false)
  const [staticCnMount] = mount(() => <Col class={cn("py-2 px-3 rounded-md", cn("border-2 border-border", "bg-s1"))} />, false)
  const [dynamicMount, update] = mount(active => <Col class={cn(recipe({ active: active() }), patch)} />, true)
  return { staticMount, staticCnMount, dynamicMount, update, compose4: compose(4, 2000), compose64: compose(64, 200) }
}

for (let i = 0; i < 3; i++) sample()
const samples = Array.from({ length: 9 }, sample)
const out: Record<string, number> = {}
for (const key of Object.keys(samples[0]) as (keyof ReturnType<typeof sample>)[]) {
  out[key] = samples.map(row => row[key]).sort((a, b) => a - b)[4]
}
console.log(JSON.stringify(out))
`

interface SuiteDef {
  name: string
  source: string
}

const suites: SuiteDef[] = [
  { name: "class-composition", source: classCompositionHarness },
  { name: "selection-grid", source: selectionGridHarness },
  { name: "sysmon", source: sysmonHarness },
  { name: "component-suite", source: componentSuiteHarness },
]

async function runSuite(
  suite: SuiteDef,
  scratch: string,
  tw: Awaited<ReturnType<typeof getDefaultTailwindCompiler>>,
  buildPlugin: Awaited<ReturnType<typeof createSunglintBuildPlugin>>,
): Promise<SuiteResult> {
  const virtualId = `__aot_suite_${suite.name}__`
  const virtualPath = join(perfDir, `${virtualId}.tsx`)
  const twSource = transformTailwindTsx(suite.source, { compiler: tw, extension: "tsx" }) ?? suite.source
  const compiled = compileSolidTsx(twSource, virtualPath)?.code ?? twSource

  const virtualPlugin = {
    name: `virtual-${suite.name}`,
    setup(build: {
      onResolve(opts: { filter: RegExp }, cb: () => { path: string }): void
      onLoad(opts: { filter: RegExp }, cb: () => { contents: string; loader: "ts" }): void
    }) {
      build.onResolve({ filter: new RegExp(`^${virtualId}$`) }, () => ({ path: virtualPath }))
      build.onLoad({ filter: new RegExp(`${virtualId}\\.tsx$`) }, () => ({ contents: compiled, loader: "ts" }))
    },
  }

  const bundleResult = await Bun.build({
    entrypoints: [virtualId],
    target: "bun",
    format: "esm",
    plugins: [virtualPlugin, buildPlugin],
    outdir: scratch,
    naming: `${suite.name}.js`,
  })
  if (!bundleResult.success) {
    throw new AggregateError(bundleResult.logs, `Failed to bundle suite ${suite.name}`)
  }

  const jsPath = join(scratch, `${suite.name}.js`)
  const bcBin = join(scratch, `${suite.name}-bc`)
  const aotBin = join(scratch, `${suite.name}-aot`)
  const commonFlags = [
    "--compile", "--minify", "--format=esm",
    "--no-compile-autoload-bunfig", "--no-compile-autoload-dotenv",
  ]

  const bcCompile = runSync([process.execPath, "build", jsPath, ...commonFlags, "--bytecode", "--outfile", bcBin])
  if (bcCompile.exitCode !== 0) throw new Error(`Bytecode compile failed for ${suite.name}:\n${bcCompile.stderr}`)

  const aotCompile = runSync([process.execPath, "build", jsPath, ...commonFlags, "--aot", "--explain=json", "--outfile", aotBin])
  if (aotCompile.exitCode !== 0) throw new Error(`AOT compile failed for ${suite.name}:\n${aotCompile.stderr}\n${aotCompile.stdout}`)
  const explain = parseExplain(`${aotCompile.stdout}\n${aotCompile.stderr}`)

  const bcRun = runSync([bcBin])
  if (bcRun.exitCode !== 0) throw new Error(`Bytecode run failed for ${suite.name}:\n${bcRun.stderr}`)
  const aotRun = runSync([aotBin])
  if (aotRun.exitCode !== 0) throw new Error(`AOT run failed for ${suite.name}:\n${aotRun.stderr}`)

  const bcMetrics = JSON.parse(bcRun.stdout.trim()) as Record<string, number>
  const aotMetrics = JSON.parse(aotRun.stdout.trim()) as Record<string, number>
  const metrics: SuiteResult["metrics"] = {}
  for (const key of Object.keys(bcMetrics)) {
    const bc = bcMetrics[key]
    const aot = aotMetrics[key]
    metrics[key] = { bytecode: bc, aot, ratio: aot / bc }
  }
  return { name: suite.name, metrics, explain }
}

async function main() {
  const { jsonOut, only } = parseArgs(process.argv.slice(2))
  const scratch = mkdtempSync(join(tmpdir(), "sunglint-aot-compare-"))
  try {
    const tw = await getDefaultTailwindCompiler()
    const buildPlugin = await createSunglintBuildPlugin()
    const selected = only ? suites.filter(s => only.has(s.name)) : suites
    const results: SuiteResult[] = []
    for (const suite of selected) {
      results.push(await runSuite(suite, scratch, tw, buildPlugin))
    }

    console.log(`Bun ${Bun.version} (${process.platform}/${process.arch}) — Bytecode vs AOT Benchmark\n`)
    console.log("| Suite | Metric | Bytecode | AOT | AOT/BC |")
    console.log("| :--- | :--- | ---: | ---: | ---: |")
    for (const r of results) {
      for (const [k, v] of Object.entries(r.metrics)) {
        const flag = v.ratio > 1.05 ? " ⚠️" : v.ratio < 0.85 ? " ✓" : ""
        console.log(`| ${r.name} | ${k} | ${v.bytecode.toFixed(3)} | ${v.aot.toFixed(3)} | ${v.ratio.toFixed(2)}×${flag} |`)
      }
    }
    console.log("\n| Suite | byName | tested | free | proven0 | calls.unk | calls.prov | causes | chgShape | manyShp | manyFn | chkElem |")
    console.log("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
    for (const r of results) {
      const e = r.explain
      console.log(
        `| ${r.name} | ${e.accesses.byName} | ${e.accesses.tested} | ${e.accesses.free} | ${e.accesses.provenWithoutAnyTest} | ` +
        `${e.calls.unknown} | ${e.calls.proven} | ${e.causes} | ${e.changedShape} | ${e.manyShapes} | ${e.manyFunctions} | ${e.checkedElement} |`,
      )
    }

    if (jsonOut) {
      writeFileSync(jsonOut, JSON.stringify({ bun: Bun.version, platform: process.platform, arch: process.arch, results }, null, 2) + "\n")
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

await main()
