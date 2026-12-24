import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "bun:test"
import { acquireSingleInstance } from "../src/platform/single-instance"

const fixture = fileURLToPath(new URL("./fixtures/single-instance.ts", import.meta.url))
const LAUNCHES = 4

/** Leave the socket of a process that was killed while it held the lock. */
async function leaveStaleSocket(endpoint: string, aged = true): Promise<void> {
  const owner = Bun.spawn([process.execPath, fixture, endpoint, "0", "dead"], { stdout: "pipe", stderr: "inherit" })
  const { value } = await owner.stdout.getReader().read()
  expect(new TextDecoder().decode(value)).toContain("primary dead")
  owner.kill("SIGKILL")
  await owner.exited
  // Crashed long ago. A launch waits before it removes a young socket.
  const old = new Date(Date.now() - 60_000)
  if (aged) utimesSync(endpoint, old, old)
}

const ids = (lines: readonly string[], kind: string) =>
  lines.filter(line => line.startsWith(`${kind} `)).map(line => line.split(" ")[1]).sort()

/** Start several processes that ask for the lock in the same millisecond, and collect what each one reports. */
async function race(endpoint: string): Promise<string[]> {
  const start = String(Date.now() + 400)
  const lines: string[] = []
  const launches = Array.from({ length: LAUNCHES }, (_, id) =>
    Bun.spawn([process.execPath, fixture, endpoint, start, String(id)], { stdout: "pipe", stderr: "inherit" }))
  const outputs = launches.map(async launch => {
    const decoder = new TextDecoder()
    // A process writes whole lines.
    for await (const chunk of launch.stdout) lines.push(...decoder.decode(chunk).trim().split("\n"))
  })
  const count = (kind: string) => ids(lines, kind).length
  const deadline = performance.now() + 5000
  while (performance.now() < deadline &&
    (count("primary") + count("forwarded") + count("failed") < LAUNCHES || count("received") < count("forwarded"))) await Bun.sleep(10)
  for (const launch of launches) launch.kill("SIGKILL")
  await Promise.all(outputs)
  return lines
}

// Windows named pipes disappear with their owner, so only Unix sockets go stale.
describe.skipIf(process.platform === "win32")("launches that race for the single-instance lock", () => {
  for (const stale of [false, true]) {
    test(`leave one primary that hears from all others, ${stale ? "after a crash" : "from a clean start"}`, async () => {
      const directory = mkdtempSync(join(tmpdir(), "sunglint-lock-"))
      try {
        // The outcome depends on timing, so try several times. Rounds run one by one to keep each race tight.
        for (let round = 0; round < 6; round++) {
          const endpoint = join(directory, `${round}.sock`)
          if (stale) await leaveStaleSocket(endpoint)
          const lines = await race(endpoint)
          const forwarded = ids(lines, "forwarded")
          // The lines are on both sides only to show them when this fails.
          expect({ lines, primaries: ids(lines, "primary").length, forwarded: forwarded.length, received: ids(lines, "received") })
            .toEqual({ lines, primaries: 1, forwarded: LAUNCHES - 1, received: forwarded })
        }
      } finally { rmSync(directory, { recursive: true, force: true }) }
    }, 30_000)
  }

  test("succeed right after a crash, and leave nothing behind", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sunglint-lock-"))
    try {
      const endpoint = join(directory, "app.sock")
      await leaveStaleSocket(endpoint, false)
      const lock = await acquireSingleInstance("race", [], { endpoint })
      expect(lock.primary).toBe(true)
      lock.close()
      expect(existsSync(endpoint)).toBe(false)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  test("recover when an earlier recovery was killed halfway", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sunglint-lock-"))
    try {
      const endpoint = join(directory, "app.sock")
      await leaveStaleSocket(endpoint)
      const guard = `${endpoint}.recover`
      writeFileSync(guard, "")
      const old = new Date(Date.now() - 60_000)
      utimesSync(guard, old, old)
      const lock = await acquireSingleInstance("race", [], { endpoint })
      expect(lock.primary).toBe(true)
      expect(existsSync(guard)).toBe(false)
      lock.close()
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
