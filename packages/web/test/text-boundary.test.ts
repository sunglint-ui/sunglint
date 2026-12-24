import { expect, test } from "bun:test"
import { resolve } from "node:path"

const packages = resolve(import.meta.dir, "../..")
const dependency = "@chenglou/pretext"

// Check both manifest ownership and the resolved graph. Tree shaking can hide a
// stale import in a size comparison, and a hoisted install can hide a missing dependency.
test("T1 no production package (ui, native, web) depends on Pretext; Web runs pure JS two-tier text engine", async () => {
  for (const owner of ["ui", "native", "web"]) {
    const manifest = await Bun.file(resolve(packages, owner, "package.json")).json()
    expect(Object.hasOwn(manifest.dependencies, dependency), owner).toBe(false)
  }

  for (const [entry, target] of [
    ["ui/src/index.ts", "browser"],
    ["ui/src/host.ts", "bun"],
    ["native/src/app.ts", "bun"],
    ["web/src/index.ts", "browser"],
  ] as const) {
    const result = await Bun.build({
      entrypoints: [resolve(packages, entry)], target, format: "esm", minify: true, metafile: true,
    })
    expect(result.success, entry).toBe(true)
    const inputs = Object.keys(result.metafile.inputs).map(file => file.replaceAll("\\", "/"))
    const web = entry.startsWith("web/")
    const native = entry.startsWith("native/")
    const hostConsumer = entry !== "ui/src/index.ts"
    expect(inputs.some(file => file.includes(dependency + "/")), entry).toBe(false)
    expect(inputs.some(file => file.includes("text/pretext/")), entry).toBe(false)
    expect(inputs.some(file => file.endsWith("text/wasm-text.ts")), entry).toBe(false)
    expect(inputs.some(file => file.endsWith("text/web-text-engine.ts")), entry).toBe(web)
    expect(inputs.some(file => file.endsWith("text/native-text-core.ts")), entry).toBe(native)
    expect(inputs.some(file => file.startsWith("packages/native/") || file.includes("/packages/native/")), entry).toBe(native)
    expect(inputs.some(file => file.endsWith("text/decimal-runs.ts")), entry).toBe(hostConsumer)
    expect(inputs.some(file => file.endsWith("text/word-runs.ts")), entry).toBe(hostConsumer)
  }
})
