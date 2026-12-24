import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import {
  encodeIcoFromPngs, normalizeIconConfig, parsePngDimensions, prepareMacOSIcon, windowsIcon, windowsVersionString,
} from "../src/icon.mjs"
import { run } from "../src/process.mjs"
import { projectAt } from "../src/project.mjs"

function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i]
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii")
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([length, typeBytes, data, crc])
}

function createSolidPng(width, height) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 8-bit depth
  ihdr[9] = 6 // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4))
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

const fixtureRoot = mkdtempSync(join(tmpdir(), "sunglint-cli-icon-fixture-"))
const assetsDir = join(fixtureRoot, "src", "assets")
const fixtureIcon = join(assetsDir, "app-icon.png")
mkdirSync(assetsDir, { recursive: true })
writeFileSync(fixtureIcon, createSolidPng(1024, 1024))
writeFileSync(join(assetsDir, "audio-sample.wav"), Buffer.from("RIFF"))
writeFileSync(join(fixtureRoot, "package.json"), JSON.stringify({
  name: "@sunglint/icon-fixture",
  version: "0.1.0",
  sunglint: {
    name: "IconFixture",
    entry: "src/main.tsx",
    icon: "src/assets/app-icon.png",
  },
}))

afterAll(() => {
  rmSync(fixtureRoot, { recursive: true, force: true })
})

test("normalizeIconConfig resolves single PNG and per-platform overrides and validates paths", () => {
  expect(normalizeIconConfig(undefined, fixtureRoot)).toBeUndefined()
  expect(normalizeIconConfig("src/assets/app-icon.png", fixtureRoot)).toEqual({
    macos: fixtureIcon,
    windows: fixtureIcon,
    linux: fixtureIcon,
  })
  expect(normalizeIconConfig({ linux: "src/assets/app-icon.png" }, fixtureRoot)).toEqual({ linux: fixtureIcon })
  expect(() => normalizeIconConfig({ linux: "src/assets/app-icon.ico" }, fixtureRoot)).toThrow(/Unsupported linux icon/)
  expect(normalizeIconConfig({ macos: "src/assets/app-icon.png" }, fixtureRoot)).toEqual({
    macos: fixtureIcon,
    windows: undefined,
  })
  expect(() => normalizeIconConfig("src/assets/missing.png", fixtureRoot)).toThrow(/not found/)
  expect(() => normalizeIconConfig("src/assets/audio-sample.wav", fixtureRoot)).toThrow(/Unsupported icon/)
})

test("projectAt loads sunglint.icon from the app manifest", () => {
  const project = projectAt(fixtureRoot)
  expect(project.icon).toEqual({ macos: fixtureIcon, windows: fixtureIcon, linux: fixtureIcon })
})

test("parsePngDimensions reads PNG IHDR dimensions and windowsVersionString normalizes semver", () => {
  const png = readFileSync(fixtureIcon)
  expect(parsePngDimensions(png)).toEqual({ width: 1024, height: 1024 })
  expect(windowsVersionString("1.2.3")).toBe("1.2.3.0")
  expect(windowsVersionString("0.5.0-beta.2")).toBe("0.5.0.0")
  expect(windowsVersionString("2.4")).toBe("2.4.0.0")
  expect(windowsVersionString("")).toBe("0.0.0.0")
})

test("encodeIcoFromPngs writes a valid multi-frame ICO container", () => {
  const frame16 = Buffer.from("fake-png-16")
  const frame256 = Buffer.from("fake-png-256")
  const ico = encodeIcoFromPngs([
    { width: 16, height: 16, data: frame16 },
    { width: 256, height: 256, data: frame256 },
  ])
  expect(ico.readUInt16LE(0)).toBe(0)
  expect(ico.readUInt16LE(2)).toBe(1)
  expect(ico.readUInt16LE(4)).toBe(2)
  expect(ico.readUInt8(6)).toBe(16)
  expect(ico.readUInt8(7)).toBe(16)
  expect(ico.readUInt32LE(6 + 8)).toBe(frame16.length)
  expect(ico.readUInt32LE(6 + 12)).toBe(6 + 32)
  expect(ico.readUInt8(22)).toBe(0)
  expect(ico.readUInt8(23)).toBe(0)
  expect(ico.readUInt32LE(22 + 8)).toBe(frame256.length)
  expect(ico.readUInt32LE(22 + 12)).toBe(6 + 32 + frame16.length)
  expect(ico.subarray(6 + 32, 6 + 32 + frame16.length).equals(frame16)).toBe(true)
  expect(ico.subarray(6 + 32 + frame16.length).equals(frame256)).toBe(true)
})

test.skipIf(process.platform !== "darwin")("prepareMacOSIcon makes an .icns file from a PNG", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "sunglint-icon-test-"))
  try {
    const icnsPath = join(scratch, "SunglintFixture.icns")
    await prepareMacOSIcon(fixtureIcon, icnsPath, scratch, run)
    expect(existsSync(icnsPath)).toBe(true)
    const icns = readFileSync(icnsPath)
    expect(icns.toString("ascii", 0, 4)).toBe("icns")
    expect(icns.length).toBeGreaterThan(1024)
    const types = []
    for (let offset = 8; offset < icns.length; offset += icns.readUInt32BE(offset + 4)) types.push(icns.toString("ascii", offset, offset + 4))
    // Finder showed small application icons as colored noise when the file had icp4 or icp5.
    expect(types.filter(type => type.startsWith("icp"))).toEqual([])
    // 16 and 32 points on a Retina display, up to 512 at twice the size.
    expect(types).toEqual(expect.arrayContaining(["ic11", "ic12", "ic07", "ic08", "ic09", "ic10"]))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test("windowsIcon makes every size up to 256 from a PNG on every system, and takes an .ico as it is", async () => {
  const framesOf = ico => Array.from({ length: ico.readUInt16LE(4) }, (_, index) => {
    const offset = ico.readUInt32LE(6 + index * 16 + 12)
    const png = ico.subarray(offset, offset + ico.readUInt32LE(6 + index * 16 + 8))
    const { width, height } = parsePngDimensions(png)
    expect([ico.readUInt8(6 + index * 16), ico.readUInt8(7 + index * 16)]).toEqual([width % 256, height % 256])
    // Windows accepts only 8-bit RGBA images in an icon.
    expect([png[24], png[25]]).toEqual([8, 6])
    return width === height ? width : [width, height]
  })
  const large = await windowsIcon(fixtureIcon)
  expect(framesOf(large)).toEqual([16, 24, 32, 48, 64, 128, 256])

  const path = join(fixtureRoot, "small.png")
  for (const [side, sizes] of [[256, [16, 24, 32, 48, 64, 128, 256]], [40, [16, 24, 32]], [10, [10]]]) {
    writeFileSync(path, createSolidPng(side, side))
    expect(framesOf(await windowsIcon(path))).toEqual(sizes)
  }
  writeFileSync(path, "not a PNG")
  await expect(windowsIcon(path)).rejects.toThrow("Invalid PNG")

  const icoPath = join(fixtureRoot, "app.ico")
  writeFileSync(icoPath, large)
  expect((await windowsIcon(icoPath)).equals(large)).toBe(true)
})
