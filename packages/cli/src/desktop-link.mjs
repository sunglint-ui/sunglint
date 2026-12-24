import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, sep } from "node:path"
import { parseSync, Visitor } from "vite"
import { resolveProjectImport } from "./project.mjs"

function relocateModuleUrls(root, path) {
  if (!root || !/\.[cm]?js$/.test(path)) return
  const file = relative(root, path).split(sep).join("/")
  if (file.startsWith("../") || isAbsolute(file) || file.split("/").includes("node_modules")) return
  let source = readFileSync(path, "utf8")
  if (!source.includes("import") || !source.includes("meta")) return
  const spans = []
  new Visitor({ MemberExpression(node) {
    if (node.object.type === "MetaProperty" && node.object.meta.name === "import" &&
        (node.computed ? node.property.value : node.property.name) === "url") spans.push(node)
  } }).visit(parseSync(path, source).program)
  if (!spans.length) return
  const url = `new URL(${JSON.stringify(file.split("/").map(encodeURIComponent).join("/"))}, globalThis.__sunglintAppUrl).href`
  for (const { start, end } of spans.reverse()) source = source.slice(0, start) + url + source.slice(end)
  return source
}

function frameworkImport(project, id) {
  let entry
  try { entry = resolveProjectImport(id, project.root) } catch { entry = resolveProjectImport(id, project.native) }
  // The launcher and application must share native contexts in installed and workspace packages.
  if (id.startsWith("@sunglint/native/")) {
    const source = join(project.native, "src", id.slice("@sunglint/native/".length) + ".ts")
    if (existsSync(source)) return source
  }
  return entry
}

/** Bundle the launcher, the framework and the application into one JavaScript module for Bun. */
export async function linkDesktopHost(project, bundle, launcher) {
  const root = bundle && realpathSync(bundle.root)
  const scratch = mkdtempSync(join(tmpdir(), "sunglint-link-"))
  try {
    const entry = join(scratch, "launcher.mjs")
    writeFileSync(entry, launcher)
    const result = await Bun.build({ entrypoints: [entry], format: "esm", target: "bun", minify: true,
      define: { __SUNGLINT_PACKAGED__: "true" },
      plugins: [{ name: "sunglint-bun-link", setup(builder) {
        builder.onResolve({ filter: /^@sunglint\// }, ({ path }) => ({ path: frameworkImport(project, path) }))
        builder.onLoad({ filter: /\.[cm]?js$/ }, ({ path }) => {
          const contents = relocateModuleUrls(root, path)
          if (contents !== undefined) return { contents, loader: "js" }
        })
      } }],
    })
    if (!result.success) throw new AggregateError(result.logs, "Could not link the desktop application.")
    if (result.outputs.length !== 1) throw new Error("Include emitted assets in the input bundle directory.")
    return result.outputs[0].text()
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
