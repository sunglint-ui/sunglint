// Build `scene.node`, the headless scene engine, or `linux.node`, the Wayland window host, for the
// machine running this script.
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, renameSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const packages = { scene: "sunglint-scene-addon", linux: "sunglint-linux" }
const name = process.argv[2]
const crate = packages[name]
if (!crate) throw new Error(`Expected one of: ${Object.keys(packages).join(", ")}.`)
if (name === "linux" && process.platform !== "linux") throw new Error("Build the Linux window addon on Linux.")

const native = fileURLToPath(new URL("..", import.meta.url))
const root = resolve(native, "../..")
const target = join(root, "dist/.native-build/rust-target")
const { status, error } = spawnSync(
  "cargo", ["build", "--locked", "--release", "--manifest-path", join(root, "Cargo.toml"), "-p", crate, "--target-dir", target],
  { stdio: "inherit" },
)
if (error) throw error
if (status !== 0) process.exit(status ?? 1)

const file = crate.replaceAll("-", "_")
const library = { darwin: `lib${file}.dylib`, win32: `${file}.dll` }[process.platform] ?? `lib${file}.so`
const output = join(native, `dist/${name}.node`)
mkdirSync(join(native, "dist"), { recursive: true })
// Replace the file instead of writing into it: a running process may have the old one mapped.
copyFileSync(join(target, "release", library), `${output}.tmp`)
renameSync(`${output}.tmp`, output)
console.log(output)
