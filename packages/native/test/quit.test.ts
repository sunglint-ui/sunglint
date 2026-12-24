import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "bun:test"
import { nativePlatform, resolveAddonPath } from "../src/gpu/addon"

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const platform = nativePlatform()
const ready = platform !== undefined && existsSync(resolveAddonPath(`${platform}.node`)) &&
  (platform !== "linux" || Bun.which("weston") !== null)
const gpu = platform === "macos" ? "metal.node" : platform === "windows" ? "d3d12.node" : "vulkan.node"
// A Linux app needs a Wayland session, and this one needs no screen.
const session = platform === "linux" ? [path("../scripts/linux-dev.sh"), "weston"] : []

/** `sunglint dev` kills an app that is still running 3 seconds after it asked the app to quit. */
const DEV_KILL_MS = 3000

function start(directory: string, fixture: string, flags: readonly string[], env: Record<string, string> = {}) {
  return Bun.spawn([...session, process.execPath, path(`./fixtures/${fixture}`), ...flags], {
    env: { ...process.env, ...env, SUNGLINT_QUIT_DIRECTORY: directory },
    stdout: "pipe", stderr: "pipe", timeout: 10_000, killSignal: "SIGKILL",
  })
}

async function launch(directory: string, flags: readonly string[], env: Record<string, string> = {}, fixture = "quit.ts") {
  const child = start(directory, fixture, flags, env)
  const [output, errors, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
  const quitAt = join(directory, "will-quit")
  return {
    code, output: output + errors, signal: child.signalCode,
    // Startup time varies between machines, so measure from the end of the app's own quit work.
    lingered: existsSync(quitAt) ? Date.now() - statSync(quitAt).mtimeMs : undefined,
  }
}

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "sunglint-quit-"))
  try { await run(directory) } finally { rmSync(directory, { recursive: true, force: true }) }
}

describe.skipIf(!ready)("the process after the app quits", () => {
  // Every kind of open handle, on the worker alone and on both threads.
  for (const flags of [["timer"], ["socket"], ["module-timer"], ["timer", "socket", "module-timer"]]) {
    test.concurrent(`ends with an open ${flags.join(", ")}`, () => withDirectory(async directory => {
      const { code, output, signal, lingered } = await launch(directory, flags)
      expect({ code, signal, output }).toEqual({ code: 0, signal: null, output: "" })
      expect(lingered).toBeLessThan(DEV_KILL_MS)
      expect(existsSync(join(directory, "main-returned"))).toBe(true)
    }), 15_000)
  }

  test.concurrent("ends at once when nothing is left open", () => withDirectory(async directory => {
    const { code, lingered } = await launch(directory, [])
    expect(code).toBe(0)
    expect(lingered).toBeLessThan(1000)
  }), 15_000)

  test.concurrent("waits for async quit work, however long it takes", () => withDirectory(async directory => {
    const { code } = await launch(directory, ["timer", "slow-quit"])
    expect(code).toBe(0)
    expect(existsSync(join(directory, "will-quit"))).toBe(true)
  }), 15_000)

  test.concurrent("lets a file write that nobody awaited finish", () => withDirectory(async directory => {
    const { code } = await launch(directory, ["timer", "write"])
    expect(code).toBe(0)
    expect(statSync(join(directory, "large")).size).toBe(64 * 1024 * 1024)
  }), 15_000)

  test.concurrent("saves the CPU profile", () => withDirectory(async directory => {
    const profile = join(directory, "profile.json")
    const { code } = await launch(directory, ["timer"], { SUNGLINT_CPU_PROFILE: profile })
    expect(code).toBe(0)
    expect(JSON.parse(readFileSync(profile, "utf8")).nodes.length).toBeGreaterThan(0)
  }), 15_000)

  for (const [flag, message] of [
    ["setup-error", "setup failed"], ["late-error", "late failure"], ["exit-code", "exited with status 5"],
  ] as const) {
    test.concurrent(`reports ${flag} with a nonzero status`, () => withDirectory(async directory => {
      const { code, output, signal } = await launch(directory, [flag, "timer", "module-timer"])
      expect(signal).toBeNull()
      expect(code).toBe(1)
      expect(output).toContain(message)
    }), 15_000)
  }

  test.concurrent("releases the single-instance lock", () => withDirectory(async directory => {
    for (let launches = 0; launches < 2; launches++) {
      const { code } = await launch(directory, ["single-instance", "timer"])
      expect(code).toBe(0)
      // A launch that found the lock taken would return without running the app.
      expect(existsSync(join(directory, "will-quit"))).toBe(true)
      rmSync(join(directory, "will-quit"))
    }
  }), 25_000)
})

describe.skipIf(!ready || !existsSync(resolveAddonPath(gpu)))("the process after an error in an open window", () => {
  const occurrences = (output: string) => output.split("TypeError: boom").length - 1

  test("prints it once and fails", () => withDirectory(async directory => {
    const { code, signal, output } = await launch(directory, [], {}, "window-host.ts")
    expect({ code, signal, printed: occurrences(output) }).toEqual({ code: 1, signal: null, printed: 1 })
  }), 15_000)

  test("leaves it to an app that waits for the window to close", () => withDirectory(async directory => {
    const { code, signal, output } = await launch(directory, ["handled"], {}, "window-host.ts")
    expect({ code, signal, printed: occurrences(output) }).toEqual({ code: 0, signal: null, printed: 0 })
  }), 15_000)

  test("under sunglint dev, prints it at once and opens the window again on the next reload", () => withDirectory(async directory => {
    const child = start(directory, "window-host.ts", ["development"])
    const decoder = new TextDecoder()
    let errors = ""
    const send = (request: object) => {
      writeFileSync(join(directory, "request.tmp"), JSON.stringify(request))
      renameSync(join(directory, "request.tmp"), join(directory, "request.json"))
    }
    for await (const chunk of child.stderr) {
      errors += decoder.decode(chunk, { stream: true })
      // The app still runs here, so the message did not wait for it to end.
      if (!errors.includes("[sunglint]") || existsSync(join(directory, "request.json"))) continue
      send({ revision: 1, action: "reload", application: path("./fixtures/working-window.ts") })
      while (child.exitCode === null && !existsSync(join(directory, "opened-again"))) await Bun.sleep(20)
      send({ revision: 2, action: "quit" })
    }
    expect({ code: await child.exited, signal: child.signalCode, printed: occurrences(errors) }).toEqual({ code: 0, signal: null, printed: 1 })
    expect(existsSync(join(directory, "opened-again"))).toBe(true)
  }), 15_000)
})
