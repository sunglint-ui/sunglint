import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { extname, join, resolve } from "node:path"

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// Without icp4, icp5 and icp6: macOS shows a PNG in those as noise once the file is the icon of an application.
const macosIcnsEntries = [
  ["ic11", 32],
  ["ic12", 64],
  ["ic07", 128],
  ["ic13", 256],
  ["ic08", 256],
  ["ic14", 512],
  ["ic09", 512],
  ["ic10", 1024],
]

const windowsIconSizes = [16, 24, 32, 48, 64, 128, 256]

function validateIconPath(path, platform) {
  const ext = extname(path).toLowerCase()
  const allowed = { macos: [".png", ".icns"], windows: [".png", ".ico"], linux: [".png"] }[platform]
  if (!allowed.includes(ext)) {
    throw new Error(`Unsupported ${platform} icon "${path}". Expected ${allowed.join(" or ")}.`)
  }
  if (!existsSync(path)) {
    throw new Error(`Configured ${platform} icon was not found at "${path}".`)
  }
  return path
}

/**
 * Normalize `sunglint.icon` from `package.json`.
 * Accepts either a single path string (`.png`, `.icns`, or `.ico`) or `{ macos?, windows?, linux?, default? }`.
 */
export function normalizeIconConfig(raw, root) {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === "string") {
    const full = resolve(root, raw)
    const ext = extname(full).toLowerCase()
    if (ext === ".png") {
      if (!existsSync(full)) throw new Error(`Configured icon was not found at "${full}".`)
      return { macos: full, windows: full, linux: full }
    }
    if (ext === ".icns") return { macos: validateIconPath(full, "macos"), windows: undefined }
    if (ext === ".ico") return { macos: undefined, windows: validateIconPath(full, "windows") }
    throw new Error(`Unsupported icon "${full}". Expected .png, .icns, or .ico.`)
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const fallback = typeof raw.default === "string" ? resolve(root, raw.default) : undefined
    const [macos, windows, linux] = ["macos", "windows", "linux"].map(platform => {
      const path = typeof raw[platform] === "string" ? resolve(root, raw[platform]) : fallback
      return path && validateIconPath(path, platform)
    })
    if (!macos && !windows && !linux) return undefined
    return { macos, windows, linux }
  }
  throw new Error('Invalid "sunglint.icon" configuration. Expected a path string or { macos?, windows?, linux?, default? }.')
}

/** Parse width and height from a PNG buffer's IHDR chunk. */
export function parsePngDimensions(buffer) {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(pngSignature)) {
    throw new Error("Invalid PNG file: missing PNG signature.")
  }
  if (buffer.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Invalid PNG file: missing IHDR header.")
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  }
}

/**
 * Encode one or more PNG frames (up to 256x256 each) into a Windows `.ico` container.
 * Vista+ Windows and PE icon resources natively support PNG-compressed ICO entries.
 */
export function encodeIcoFromPngs(frames) {
  if (frames.length === 0) throw new Error("Cannot encode an ICO file with no frames.")
  const headerSize = 6 + frames.length * 16
  const totalBytes = headerSize + frames.reduce((sum, frame) => sum + frame.data.length, 0)
  const out = Buffer.alloc(totalBytes)
  // ICONDIR header: reserved (0), type (1 = ICO), image count.
  out.writeUInt16LE(0, 0)
  out.writeUInt16LE(1, 2)
  out.writeUInt16LE(frames.length, 4)

  let offset = headerSize
  for (let i = 0; i < frames.length; i++) {
    const { width, height, data } = frames[i]
    if (width < 1 || width > 256 || height < 1 || height > 256) {
      throw new Error(`ICO frame dimensions must be between 1 and 256 px (got ${width}x${height}).`)
    }
    const entry = 6 + i * 16
    out.writeUInt8(width === 256 ? 0 : width, entry)
    out.writeUInt8(height === 256 ? 0 : height, entry + 1)
    out.writeUInt8(0, entry + 2) // color palette count
    out.writeUInt8(0, entry + 3) // reserved
    out.writeUInt16LE(1, entry + 4) // color planes
    out.writeUInt16LE(32, entry + 6) // bits per pixel
    out.writeUInt32LE(data.length, entry + 8)
    out.writeUInt32LE(offset, entry + 12)
    data.copy(out, offset)
    offset += data.length
  }
  return out
}

/**
 * Encode PNG frames keyed by Apple OSType (e.g. `ic07`, `ic08`, `ic10`) into a macOS `.icns` container.
 */
export function encodeIcnsFromPngs(entries) {
  if (entries.length === 0) throw new Error("Cannot encode an ICNS file with no entries.")
  const totalBytes = 8 + entries.reduce((sum, entry) => sum + 8 + entry.data.length, 0)
  const out = Buffer.alloc(totalBytes)
  out.write("icns", 0, "ascii")
  out.writeUInt32BE(totalBytes, 4)
  let offset = 8
  for (const { type, data } of entries) {
    if (type.length !== 4) throw new Error(`Invalid ICNS chunk type "${type}".`)
    out.write(type, offset, "ascii")
    out.writeUInt32BE(8 + data.length, offset + 4)
    data.copy(out, offset + 8)
    offset += 8 + data.length
  }
  return out
}

/** Convert a semver-ish string into a 4-part Windows file/product version (e.g. "1.2.3.0"). */
export function windowsVersionString(version) {
  const parts = String(version ?? "0.0.0")
    .split("-")[0]
    .split(".")
    .map(part => Number.parseInt(part, 10))
    .map(n => (Number.isFinite(n) && n >= 0 && n <= 65535 ? n : 0))
  while (parts.length < 4) parts.push(0)
  return parts.slice(0, 4).join(".")
}

/** Produce a `.icns` file at `outIcnsPath` from a `.icns` or `.png` source on macOS. */
export async function prepareMacOSIcon(iconPath, outIcnsPath, scratchDir, run) {
  if (extname(iconPath).toLowerCase() === ".icns") {
    cpSync(iconPath, outIcnsPath)
    return outIcnsPath
  }
  const work = join(scratchDir, "macos-icon")
  mkdirSync(work, { recursive: true })
  const resized = new Map()
  for (const size of new Set(macosIcnsEntries.map(([, px]) => px))) {
    const dest = join(work, `icon-${size}.png`)
    await run("sips", ["-s", "format", "png", "-z", String(size), String(size), iconPath, "--out", dest], {
      stdio: ["ignore", "ignore", "pipe"],
    })
    resized.set(size, readFileSync(dest))
  }
  const chunks = macosIcnsEntries.map(([type, size]) => ({ type, data: resized.get(size) }))
  writeFileSync(outIcnsPath, encodeIcnsFromPngs(chunks))
  return outIcnsPath
}

/** The contents of a Windows `.ico` file from a `.ico` or `.png` source, on every system that builds for Windows. */
export async function windowsIcon(iconPath) {
  const source = readFileSync(iconPath)
  if (extname(iconPath).toLowerCase() === ".ico") return source
  const { width, height } = parsePngDimensions(source)
  const side = Math.max(width, height)
  const sizes = windowsIconSizes.filter(size => size <= side)
  if (sizes.length === 0) sizes.push(side)
  // Windows accepts only 8-bit RGBA in an icon, which is what Bun encodes whatever the source has.
  return encodeIcoFromPngs(await Promise.all(sizes.map(async size =>
    ({ width: size, height: size, data: await new Bun.Image(source).resize(size, size).png().buffer() }))))
}
