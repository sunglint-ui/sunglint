import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { windowsIcon } from "./icon.mjs"

const targets = { macos: "darwin", windows: "windows", linux: "linux" }
const cpus = { x64: "x64", arm64: "aarch64" }
const hosts = { darwin: "macos", win32: "windows", linux: "linux" }

/** Stop before a build that Bun could not finish: it compiles to machine code only for the system that it runs on. */
export function assertAotSupported({ platform, arch }, host = process) {
  if (hosts[host.platform] !== platform || host.arch !== arch) {
    throw new Error(`Build with --aot on the system that the app is for: ${platform} ${arch}. Other builds can leave --aot out.`)
  }
  if (newer("1.5.0", host.versions.bun)) {
    throw new Error(`--aot needs Bun 1.5 or later, and this is Bun ${host.versions.bun}. Update it with bun upgrade.`)
  }
}

/** The arguments of `bun build` that turn linked JavaScript into an application. */
export function compileArguments({ platform, arch, input, output, icon, aot }, host = process) {
  const native = hosts[host.platform] === platform && host.arch === arch
  return ["build", input, "--compile", aot ? "--aot" : "--bytecode", "--minify", "--format=esm",
    // Without a target Bun copies itself. For another system it fetches its own version for that system.
    ...(native ? [] : ["--target", `bun-${targets[platform]}-${cpus[arch]}`]),
    "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
    ...(platform === "windows" ? ["--windows-hide-console"] : []),
    ...(icon ? ["--windows-icon", icon] : []),
    "--outfile", output]
}

/** Compile linked JavaScript into the executable of an application, with the Bun that runs this build. */
export async function compileHost({ source, platform, arch, icon, aot }, scratch, run) {
  const input = join(scratch, "framework.js")
  const output = join(scratch, platform === "windows" ? "host.exe" : "host")
  writeFileSync(input, source)
  let iconFile
  if (platform === "windows" && icon) {
    if (process.platform === "win32") writeFileSync(iconFile = join(scratch, "app.ico"), await windowsIcon(icon))
    else console.warn("[sunglint] Bun sets the icon of a Windows app only on Windows, so this build has the icon of Bun.")
  }
  await run(process.execPath, compileArguments({ platform, arch, input, output, icon: iconFile, aot }), { cwd: scratch })
  return output
}

/** The oldest macOS that runs a 64-bit Mach-O executable, for example "13.0". */
function macosVersion(binary) {
  if (binary.length < 32 || binary.readUInt32LE(0) !== 0xfeedfacf) return
  const commands = binary.readUInt32LE(16)
  for (let index = 0, offset = 32; index < commands; index++, offset += binary.readUInt32LE(offset + 4)) {
    const command = binary.readUInt32LE(offset)
    // LC_BUILD_VERSION, and LC_VERSION_MIN_MACOSX before it.
    const at = command === 0x32 ? offset + 12 : command === 0x24 ? offset + 8 : undefined
    if (at !== undefined) return `${binary.readUInt16LE(at + 2)}.${binary[at + 1]}`
  }
}

/** The newest glibc that a Linux executable names, for example "2.17". */
function glibcVersion(binary) {
  const minors = [...binary.toString("latin1").matchAll(/GLIBC_2\.(\d+)/g)].map(match => Number(match[1]))
  return minors.length ? `2.${Math.max(...minors)}` : undefined
}

const newer = (left, right) => left.localeCompare(right, "en", { numeric: true }) > 0

/**
 * The oldest system that runs an application made with this Bun, and whether Bun is what keeps it from older ones.
 * A Bun from Homebrew or a Linux distribution is often built for the current system only.
 */
export function minimumSystem(platform, addons, bun = readFileSync(process.execPath)) {
  const needed = platform === "macos" ? macosVersion(bun) : platform === "linux" ? glibcVersion(bun) : undefined
  return needed && newer(needed, addons) ? { version: needed, limitedByBun: true } : { version: addons, limitedByBun: false }
}
