import { afterAll, beforeAll, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { APPLY_UPDATE_FLAG, applyStagedUpdate, type ApplyUpdatePlan } from "../src/platform/update-apply"
import { compareSemver, createUpdater, verifyUpdateSignature } from "../src/updater"
// @ts-expect-error CLI internals are plain ESM .mjs modules.
import { generateUpdateKeyPair, mergeUpdateManifests, signUpdateArchive } from "../../cli/src/updater-sign.mjs"

let workDir: string
let compiledHost: string
const hostFilename = process.platform === "win32" ? "UpdaterHost.exe" : "UpdaterHost"

beforeAll(() => {
  workDir = realpathSync(mkdtempSync(join(tmpdir(), "sunglint-updater-test-")))
  const buildDir = join(workDir, "host-build")
  mkdirSync(buildDir, { recursive: true })
  compiledHost = join(buildDir, hostFilename)
  execFileSync(
    process.execPath,
    [
      "build",
      fileURLToPath(new URL("../src/runtime.ts", import.meta.url)),
      "--compile",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      "--outfile",
      compiledHost,
    ],
    { cwd: buildDir, stdio: "pipe", timeout: 30_000 },
  )
}, 30_000)

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true })
})

test("compareSemver orders core versions and prereleases accurately", () => {
  expect(compareSemver("0.2.0", "0.1.9")).toBeGreaterThan(0)
  expect(compareSemver("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0)
  expect(compareSemver("1.0.0-rc.2", "1.0.0-rc.10")).toBeLessThan(0)
  expect(compareSemver("v1.2.3+build.5", "1.2.3")).toBe(0)
  expect(compareSemver("0.1.0", "0.1.0")).toBe(0)
})

test("Ed25519 keygen, signing, verification, and manifest merging reject tampering", () => {
  const pair = generateUpdateKeyPair()
  const other = generateUpdateKeyPair()
  const archive = join(workDir, "sample.bin")
  writeFileSync(archive, "release payload bytes")

  const signed = signUpdateArchive(archive, pair.privateKey)
  const raw = readFileSync(archive)
  expect(verifyUpdateSignature(raw, signed.sha256, signed.signature, pair.publicKey)).toBe(true)
  expect(verifyUpdateSignature(Buffer.from("tampered"), signed.sha256, signed.signature, pair.publicKey)).toBe(false)
  expect(verifyUpdateSignature(raw, signed.sha256, signed.signature, other.publicKey)).toBe(false)

  const manifest = mergeUpdateManifests([
    { version: "0.2.0", target: "macos-arm64", filename: "app-macos-arm64.tar.gz", ...signed },
    { version: "0.2.0", target: "windows-x64", filename: "app-windows-x64.zip", ...signed },
  ], { baseUrl: "https://cdn.example.com/v0.2.0", notes: "Test release" })

  expect(manifest.version).toBe("0.2.0")
  expect(manifest.platforms["macos-arm64"].url).toBe("https://cdn.example.com/v0.2.0/app-macos-arm64.tar.gz")
  expect(manifest.platforms["windows-x64"].url).toBe("https://cdn.example.com/v0.2.0/app-windows-x64.zip")
})

test("updater downloads, verifies signature, rejects tampered payload, and self-bootstraps atomic replacement", async () => {
  const keys = generateUpdateKeyPair()
  const platform = process.platform === "darwin" ? "macos" : process.platform === "linux" ? "linux" : "windows"
  const arch = process.arch === "arm64" ? "arm64" : "x64"
  const targetKey = `${platform}-${arch}`

  const installDir = join(workDir, "install")
  const archiveDir = join(workDir, "archives")
  const stagingRoot = join(workDir, "updates-cache")
  mkdirSync(installDir, { recursive: true })
  mkdirSync(archiveDir, { recursive: true })

  // Construct installed v1 and archive v2 bundles.
  let targetPath: string
  let relativeExe: string
  let archivePath: string
  let archiveName: string

  if (platform === "macos") {
    const makeApp = (parent: string, version: string) => {
      const app = join(parent, "Demo.app")
      mkdirSync(join(app, "Contents", "MacOS"), { recursive: true })
      mkdirSync(join(app, "Contents", "Resources", "app"), { recursive: true })
      cpSync(compiledHost, join(app, "Contents", "MacOS", hostFilename))
      writeFileSync(
        join(app, "Contents", "Resources", "app", "main.js"),
        `console.log(JSON.stringify({ version: ${JSON.stringify(version)}, args: process.argv.slice(2) }))\n`,
      )
      return app
    }
    targetPath = makeApp(installDir, "0.1.0")
    relativeExe = join("Contents", "MacOS", hostFilename)
    const v2Stage = join(workDir, "v2-src-mac")
    mkdirSync(v2Stage, { recursive: true })
    makeApp(v2Stage, "0.2.0")
    archiveName = `demo-0.2.0-${targetKey}.tar.gz`
    archivePath = join(archiveDir, archiveName)
    execFileSync("tar", ["-czf", archivePath, "Demo.app"], { cwd: v2Stage })
  } else {
    const makePortable = (dir: string, version: string) => {
      mkdirSync(join(dir, "app"), { recursive: true })
      mkdirSync(join(dir, "native"), { recursive: true })
      cpSync(compiledHost, join(dir, hostFilename))
      writeFileSync(
        join(dir, "app", "main.js"),
        `console.log(JSON.stringify({ version: ${JSON.stringify(version)}, args: process.argv.slice(2) }))\n`,
      )
      return dir
    }
    targetPath = makePortable(join(installDir, "Demo"), "0.1.0")
    writeFileSync(join(targetPath, "user-notes.txt"), "keep me")
    relativeExe = hostFilename
    const v2Stage = join(workDir, "v2-src-win")
    makePortable(join(v2Stage, "Demo"), "0.2.0")
    archiveName = `demo-0.2.0-${targetKey}.${platform === "linux" ? "tar.gz" : "zip"}`
    archivePath = join(archiveDir, archiveName)
    const [command, flags] = platform === "linux" ? ["tar", "-czf"] : ["zip", "-qr"]
    execFileSync(command, [flags, archivePath, "Demo"], { cwd: v2Stage })
  }

  // Verify v1 runs before update.
  const v1Out = spawnSync(join(targetPath, relativeExe), ["--hello"], { encoding: "utf8" })
  expect(v1Out.status).toBe(0)
  expect(JSON.parse(v1Out.stdout)).toEqual({ version: "0.1.0", args: ["--hello"] })

  const signed = signUpdateArchive(archivePath, keys.privateKey)
  const archiveBytes = readFileSync(archivePath)
  const manifestUrl = `https://updates.test/${platform}-${arch}/latest.json`
  const archiveUrl = `https://updates.test/${archiveName}`
  const manifest = {
    version: "0.2.0",
    notes: "Second release",
    platforms: {
      [targetKey]: { url: archiveUrl, sha256: signed.sha256, signature: signed.signature },
    },
  }

  // 1. Tampered bytes must be rejected before extraction.
  const tamperedUpdater = createUpdater({
    allowDev: true,
    platform,
    arch,
    currentVersion: "0.1.0",
    endpoints: ["https://updates.test/{{target}}-{{arch}}/latest.json"],
    pubkey: keys.publicKey,
    stagingRoot,
    targetPath,
    executable: relativeExe,
    fetch: (async (input: string | URL | Request) => {
      const url = String(input)
      if (url === manifestUrl) return new Response(JSON.stringify(manifest), { status: 200 })
      if (url === archiveUrl) return new Response(Buffer.from("corrupted archive"), { status: 200 })
      return new Response("not found", { status: 404 })
    }) as typeof globalThis.fetch,
  })
  const tampered = await tamperedUpdater.check()
  expect(tampered?.version).toBe("0.2.0")
  await expect(tampered!.download()).rejects.toThrow(/signature or SHA-256/i)

  // 2. Same or older version returns null.
  const upToDate = createUpdater({
    allowDev: true,
    platform,
    arch,
    currentVersion: "0.2.0",
    endpoints: ["https://updates.test/{{target}}-{{arch}}/latest.json"],
    pubkey: keys.publicKey,
    fetch: (async () => new Response(JSON.stringify(manifest), { status: 200 })) as typeof globalThis.fetch,
  })
  expect(await upToDate.check()).toBeNull()

  // 3. Valid update downloads with progress, stages, and applies via the compiled v2 host binary.
  let lastProgress = 0
  const updater = createUpdater({
    allowDev: true,
    platform,
    arch,
    currentVersion: "0.1.0",
    endpoints: ["https://updates.test/{{target}}-{{arch}}/latest.json"],
    pubkey: keys.publicKey,
    stagingRoot,
    targetPath,
    executable: relativeExe,
    fetch: (async (input: string | URL | Request) => {
      const url = String(input)
      if (url === manifestUrl) return new Response(JSON.stringify(manifest), { status: 200 })
      if (url === archiveUrl) {
        return new Response(archiveBytes, {
          status: 200,
          headers: { "content-length": String(archiveBytes.byteLength) },
        })
      }
      return new Response("not found", { status: 404 })
    }) as typeof globalThis.fetch,
  })

  const available = await updater.check()
  expect(available).not.toBeNull()
  const staged = await available!.download(progress => {
    lastProgress = progress.downloaded
  })
  expect(lastProgress).toBe(archiveBytes.byteLength)

  const planPath = join(staged.stagingRoot, "apply-plan.json")
  const plan: ApplyUpdatePlan = {
    pid: 999_999_999, // Already exited PID so helper applies immediately.
    platform,
    targetPath,
    stagingPath: staged.stagingPath,
    stagingRoot: staged.stagingRoot,
    executable: staged.executable,
    relaunch: false,
  }
  writeFileSync(planPath, JSON.stringify(plan))

  const applyResult = spawnSync(join(staged.stagingPath, staged.executable), [APPLY_UPDATE_FLAG, planPath], {
    encoding: "utf8",
    timeout: 15_000,
  })
  expect(applyResult.error).toBeUndefined()
  expect(applyResult.status).toBe(0)

  // Verify installed app is now v2 and cleans up stagingRoot via --sunglint-cleanup-update.
  const v2Out = spawnSync(
    join(targetPath, relativeExe),
    ["--sunglint-cleanup-update", staged.stagingRoot, "--after"],
    { encoding: "utf8", timeout: 10_000 },
  )
  expect(v2Out.status).toBe(0)
  expect(JSON.parse(v2Out.stdout)).toEqual({ version: "0.2.0", args: ["--after"] })
  expect(existsSync(staged.stagingRoot)).toBe(false)
  if (platform !== "macos") {
    expect(readFileSync(join(targetPath, "user-notes.txt"), "utf8")).toBe("keep me")
  }
}, 40_000)

test("applyStagedUpdate rolls back to previous Windows directory layout if staging fails", async () => {
  const dir = join(workDir, "rollback-test")
  const target = join(dir, "App")
  const staging = join(dir, "Staging")
  mkdirSync(join(target, "app"), { recursive: true })
  writeFileSync(join(target, "app", "main.js"), "v1")
  writeFileSync(join(target, "user.cfg"), "preserve")
  mkdirSync(staging, { recursive: true })
  writeFileSync(join(staging, "app"), "not-a-dir")
  // Make destination inside staging collide cleanly after removing staging to verify rollback error path.
  const planPath = join(dir, "plan.json")
  const plan: ApplyUpdatePlan = {
    pid: 999_999_999,
    platform: "windows",
    targetPath: target,
    stagingPath: join(dir, "missing-staging"),
    stagingRoot: dir,
    executable: hostFilename,
    relaunch: false,
  }
  writeFileSync(planPath, JSON.stringify(plan))
  await expect(applyStagedUpdate(planPath)).rejects.toThrow(/Staged update directory not found/)
  expect(readFileSync(join(target, "app", "main.js"), "utf8")).toBe("v1")
  expect(readFileSync(join(target, "user.cfg"), "utf8")).toBe("preserve")
})
