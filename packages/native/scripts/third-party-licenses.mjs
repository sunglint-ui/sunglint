// Writes the licence texts of everything that is linked into the native addons of one platform.
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const targets = {
  "darwin-arm64": { triple: "aarch64-apple-darwin", window: "sunglint-macos" },
  "darwin-x64": { triple: "x86_64-apple-darwin", window: "sunglint-macos" },
  "win32-x64": { triple: "x86_64-pc-windows-gnullvm", window: "sunglint-windows" },
  "win32-arm64": { triple: "aarch64-pc-windows-gnullvm", window: "sunglint-windows" },
  "linux-x64": { triple: "x86_64-unknown-linux-gnu", window: "sunglint-linux" },
  "linux-arm64": { triple: "aarch64-unknown-linux-gnu", window: "sunglint-linux" },
}

/** Texts of projects whose published crates have none. */
const upstream = {
  "https://github.com/napi-rs/napi-rs": "napi-rs.txt",
  "https://github.com/madsmtm/objc2": "objc2.txt",
}

const run = (command, args) => execFileSync(command, args, { cwd: packageRoot, encoding: "utf8", maxBuffer: 1 << 28 })
const ownText = name => readFileSync(join(packageRoot, "licenses", name), "utf8")

/** @returns the crates of other projects that the crates named `roots` link, themselves or through others. */
export function linkedCrates(metadata, roots) {
  const packages = new Map(metadata.packages.map(entry => [entry.id, entry]))
  const dependencies = new Map(metadata.resolve.nodes.map(node => [node.id, node.deps]))
  const runsWhileCompiling = id => packages.get(id).targets.some(target => target.kind.includes("proc-macro"))
  const linked = new Set(metadata.packages.filter(entry => entry.source === null && roots.includes(entry.name)).map(entry => entry.id))
  if (linked.size !== roots.length) throw new Error(`Expected the crates ${roots.join(", ")}.`)
  for (const id of linked) {
    for (const { pkg, dep_kinds: kinds } of dependencies.get(id)) {
      if (kinds.some(({ kind }) => kind === null) && !runsWhileCompiling(pkg)) linked.add(pkg)
    }
  }
  return [...linked].map(id => packages.get(id)).filter(entry => entry.source !== null)
}

/** The texts to give with a crate. A crate without any must allow a licence whose text names no author. */
export function textsOf({ name, license, repository }, files, apache) {
  if (files.length) return files
  const known = upstream[repository?.replace(/(\.git)?\/?$/, "")]
  if (known) return [ownText(known)]
  if (license && !/\bAND\b/.test(license) && license.split(/\s+OR\s+|\//).includes("Apache-2.0")) return [apache]
  throw new Error(`${name} (${license ?? "no licence"}) has no licence text. Add the one of its project to packages/native/licenses.`)
}

function licenseFiles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => /^(un)?licen[sc]e|^copying|^copyright|^notice/i.test(entry.name) && !/\.(rs|html)$/.test(entry.name))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap(entry => {
      const path = join(directory, entry.name)
      return entry.isDirectory() ? readdirSync(path).sort().map(name => readFileSync(join(path, name), "utf8")) : [readFileSync(path, "utf8")]
    })
}

/** Reads the notices that come with every Rust compiler, for the library that it links into each program. */
export function rustLibrary(html) {
  const text = part => part.replace(/<[^>]+>/g, "").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&")
  const [own, dependencies = ""] = html.slice(html.indexOf('<h2 id="in-tree-files">')).split('<h2 id="out-of-tree-dependencies">')
  const others = dependencies.split("<h3>").slice(1)
  const components = others.map(part => ({
    name: text(part.slice(0, part.indexOf("</h3>"))).replace(/^\W+/, "").trim(),
    license: text(/License:<\/b>([^\n]*)<\/p>/.exec(part)?.[1] ?? "").trim(),
    texts: [...part.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map(match => text(match[1])),
  }))
  if (!components.length || components.some(({ name, license }) => !name || !license) || !components.some(({ texts }) => texts.length)) {
    throw new Error("The notices of the Rust compiler have an unknown format.")
  }
  const files = text(own).split("\n").map(line => line.trim()).filter(Boolean)
  const summary = files.slice(files.findIndex(line => line.startsWith("File/Directory"))).join("\n")
  return { summary, components }
}

/** Writes each different text once, below the names of all components that it belongs to. */
export function formatNotices(introduction, components) {
  const groups = new Map()
  for (const { name, license, texts } of components) {
    for (const text of texts) {
      const key = text.replace(/\s+/g, " ").trim()
      if (!key) continue
      if (!groups.has(key)) groups.set(key, { names: new Set(), text: text.replace(/^\s*\n|\s+$/g, "") })
      groups.get(key).names.add(license ? `${name} (${license})` : name)
    }
  }
  const line = "=".repeat(80)
  return [introduction, ...[...groups.values()].map(({ names, text }) => `${line}\n${[...names].join("\n")}\n${line}\n\n${text}`)].join("\n\n") + "\n"
}

export function thirdPartyLicenses(target) {
  if (!Object.hasOwn(targets, target)) throw new Error(`Unknown native target "${target}".`)
  const { triple, window } = targets[target]
  const metadata = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", triple, "--features", "sunglint-hal/vulkan"]))
  const documents = join(run("rustc", ["--print", "sysroot"]).trim(), "share/doc/rust")
  const [apache, unicode] = ["Apache-2.0", "Unicode-3.0"].map(name => readFileSync(join(documents, "licenses", `${name}.txt`), "utf8"))
  const rust = rustLibrary(readFileSync(join(documents, "COPYRIGHT-library.html"), "utf8"))
  const crates = linkedCrates(metadata, [window, "sunglint-hal"])
    .sort((a, b) => (`${a.name} ${a.version}` < `${b.name} ${b.version}` ? -1 : 1))
    .map(entry => ({
      name: `${entry.name} ${entry.version}`,
      license: entry.license,
      texts: textsOf(entry, licenseFiles(dirname(entry.manifest_path)), apache),
    }))
  const introduction = `Sunglint's native addons for ${target} contain software of other projects.
This file has their licences. Each text belongs to the components named above
it. "OR" between licences means that you may choose one of them.

The notices of the Rust Standard Library are for the whole library, also for its
parts for other systems. Its own files are under these licences:

${rust.summary}`
  return formatNotices(introduction, [
    { name: "The Rust Standard Library", license: "(Apache-2.0 OR MIT) AND Unicode-3.0", texts: [apache, unicode] },
    ...crates,
    ...rust.components.map(entry => ({ ...entry, name: `The Rust Standard Library: ${entry.name}` })),
    ...(target.startsWith("win32-") ? [{ name: "MinGW-w64 runtime", texts: [ownText("mingw-w64-runtime.txt")] }] : []),
  ])
}
