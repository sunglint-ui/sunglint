// Counterexample: moving `addon`/`images`/`storage` into subdirectories broke packaged builds unnoticed, because only
// `sunglint build` ran the link step. Linking needs no Rust toolchain and no download, so it runs with the unit tests.
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { isBuiltin } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { prepareDesktopBundle } from "../src/desktop-bundle.mjs"
import { bundlePackagedEntry } from "../src/native-build.mjs"
import { projectAt, withNative } from "../src/project.mjs"

const example = fileURLToPath(new URL("../../../examples/player", import.meta.url))

for (const bundler of ["bun", "vite"]) {
  test(`GS-4: a desktop application compiled by ${bundler} links with its host`, async () => {
    const project = withNative(projectAt(example))
    const scratch = mkdtempSync(join(example, ".desktop-link-"))
    try {
      const code = await bundlePackagedEntry(project, await prepareDesktopBundle(project, scratch, { bundler }))
      const imports = new Bun.Transpiler({ loader: "js" }).scanImports(code).map(({ path }) => path)
      expect(imports.filter(path => !isBuiltin(path) && !/^bun(:|$)/.test(path))).toEqual([])
      expect(code).toContain("__sunglintAppUrl")
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 60_000)
}
