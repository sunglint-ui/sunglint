import { describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "vite"
import { FineTree, createComponent, type HostNode } from "@sunglint/ui/host"
import { buildApplication } from "../../cli/src/project.mjs"
import { sunglintSolidCompiler } from "../src/vite"

const preloadPath = resolve(import.meta.dir, "../src/bun-preload.ts")

const sampleTsx = `
import { Col, Paragraph, Text, createSignal } from "@sunglint/ui"

function Badge(props: { label: string }) {
  return <Text>{props.label}</Text>
}

export function createSample() {
  const [count, setCount] = createSignal(1)
  let runs = 0

  function App() {
    runs++
    return (
      <Col>
        <Text>direct:{count()}</Text>
        <Text>{count() === 1 ? "first" : "later"}</Text>
        <Badge label={\`child:\${count()}\`} />
        <Paragraph>item:<Text href="/items">{count()}</Text></Paragraph>
      </Col>
    )
  }

  return {
    App,
    setCount,
    getRuns: () => runs,
  }
}
`

function textContent({ spec }: HostNode) {
  if (spec.kind === "text") return spec.props.text
  if (spec.kind === "paragraph") return spec.props.runs
}

function expectedContent(n: number) {
  return [`direct:${n}`, n === 1 ? "first" : "later", `child:${n}`, [{ text: "item:" }, { text: String(n), href: "/items" }]]
}

describe("TSX compiler build integration", () => {
  test("Sunglint TSX requires the Bun compiler preload and updates reactively when compiled", () => {
    const dir = mkdtempSync(join(import.meta.dir, ".tmp-bun-preload-"))
    try {
      const config = join(dir, "bunfig.toml")
      const configFlag = `--config=${config}`
      const viewFile = join(dir, "sample.tsx")
      const runnerFile = join(dir, "run.ts")
      writeFileSync(config, "")
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
        compilerOptions: { jsx: "react-jsx", jsxImportSource: "@sunglint/ui" },
      }))
      writeFileSync(viewFile, sampleTsx)
      writeFileSync(
        runnerFile,
        `
import { FineTree, createComponent } from "@sunglint/ui/host"
import { createSample } from "./sample.tsx"

const sample = createSample()
const tree = new FineTree()
tree.mount(() => createComponent(sample.App, {}))
const col = tree.root.layoutChildren[0]
const read = () => col.layoutChildren.map(({ spec }) => spec.kind === "paragraph" ? spec.props.runs : spec.props.text)
const before = read()
sample.setCount(2)
const after = read()
tree.dispose()
console.log(JSON.stringify({ runs: sample.getRuns(), before, after }))
`,
      )

      const uncompiled = Bun.spawnSync({
        cmd: [process.execPath, configFlag, runnerFile],
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
      })
      expect(uncompiled.exitCode).not.toBe(0)
      expect(uncompiled.stderr.toString()).toMatch(/@sunglint\/ui\/jsx-(?:dev-)?runtime/)

      const proc = Bun.spawnSync({
        cmd: [process.execPath, configFlag, "--preload", preloadPath, runnerFile],
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
      })
      expect(proc.exitCode).toBe(0)
      const output = JSON.parse(proc.stdout.toString().trim())
      expect(output).toEqual({
        runs: 1,
        before: expectedContent(1),
        after: expectedContent(2),
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("Vite build compiles TSX to @sunglint/ui/compiler-runtime and runs reactively", async () => {
    const dir = mkdtempSync(join(import.meta.dir, ".tmp-vite-build-"))
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const entry = join(dir, "entry.tsx")
      const outDir = join(dir, "dist")
      writeFileSync(entry, sampleTsx)

      await build({
        root: dir,
        logLevel: "silent",
        configFile: false,
        plugins: [sunglintSolidCompiler()],
        build: {
          outDir,
          emptyOutDir: true,
          minify: false,
          lib: { entry, formats: ["es"], fileName: () => "bundle.mjs" },
          rolldownOptions: { external: [/^@sunglint\/ui(\/|$)/] },
        },
      })

      const bundlePath = join(outDir, "bundle.mjs")
      const builtCode = readFileSync(bundlePath, "utf8")
      expect(builtCode).toContain("@sunglint/ui/compiler-runtime")
      expect(builtCode).toContain("selectKey")
      expect(builtCode).not.toMatch(/@sunglint\/ui\/jsx-(?:dev-)?runtime/)

      const mod = await import(`${pathToFileURL(bundlePath).href}?t=${Date.now()}`) as {
        createSample(): { App(): unknown; setCount(n: number): void; getRuns(): number }
      }
      const sample = mod.createSample()
      const tree = new FineTree()
      try {
        tree.mount(() => createComponent(sample.App, {}))
        const col = tree.root.layoutChildren[0]
        expect(sample.getRuns()).toBe(1)
        expect(col.layoutChildren.map(textContent)).toEqual(expectedContent(1))

        sample.setCount(7)
        expect(sample.getRuns()).toBe(1)
        expect(col.layoutChildren.map(textContent)).toEqual(expectedContent(7))
      } finally {
        tree.dispose()
      }
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("CLI buildApplication auto-injects and deduplicates sunglintSolidCompiler end-to-end", async () => {
    const dir = mkdtempSync(join(import.meta.dir, ".tmp-cli-build-"))
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const entry = join(dir, "entry.tsx")
      writeFileSync(entry, sampleTsx)

      for (const [label, withConfiguredPlugin] of [["auto-injected", false], ["deduplicated", true]] as const) {
        const outDir = join(dir, `dist-${label}`)
        const configFile = join(dir, `vite.${label}.mjs`)
        writeFileSync(
          configFile,
          withConfiguredPlugin
            ? `import { sunglintSolidCompiler } from "@sunglint/compiler/vite"\nexport default { plugins: [sunglintSolidCompiler()] }\n`
            : `export default {}\n`,
        )

        await buildApplication({
          root: dir,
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

        const bundlePath = join(outDir, "app.mjs")
        const builtCode = readFileSync(bundlePath, "utf8")
        expect(builtCode).toContain("@sunglint/ui/compiler-runtime")
        expect(builtCode).not.toMatch(/@sunglint\/ui\/jsx-(?:dev-)?runtime/)

        const mod = await import(`${pathToFileURL(bundlePath).href}?case=${label}&t=${Date.now()}`) as {
          createSample(): { App(): unknown; setCount(n: number): void; getRuns(): number }
        }
        const sample = mod.createSample()
        const tree = new FineTree()
        try {
          tree.mount(() => createComponent(sample.App, {}))
          const col = tree.root.layoutChildren[0]
          expect(sample.getRuns()).toBe(1)
          expect(col.layoutChildren.map(textContent)).toEqual(expectedContent(1))

          sample.setCount(9)
          expect(sample.getRuns()).toBe(1)
          expect(col.layoutChildren.map(textContent)).toEqual(expectedContent(9))
        } finally {
          tree.dispose()
        }
      }
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

test("public signal overloads preserve undefined only when the initial value can be absent", () => {
  const dir = mkdtempSync(join(import.meta.dir, ".tmp-signal-types-"))
  try {
    const entry = join(dir, "signal.ts")
    writeFileSync(entry, `
      import { createSignal, type SignalTuple } from "@sunglint/ui"
      const empty: SignalTuple<undefined> = createSignal()
      const [read, write] = createSignal<string>()
      write(prev => prev?.trim())
      write(undefined)
      // @ts-expect-error Before the first write there is no value.
      const missing: string = read()
      // @ts-expect-error An empty string signal still rejects numbers.
      write(42)
      const [ready, update] = createSignal("ready")
      const value: string = ready()
      // @ts-expect-error An initialized string signal stays non-nullable.
      update(undefined)
    `)
    const result = Bun.spawnSync({
      cmd: [resolve(import.meta.dir, "../node_modules/.bin/tsc"), "--ignoreConfig", "--noEmit", "--strict",
        "--skipLibCheck", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "Bundler", entry],
    })
    expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
