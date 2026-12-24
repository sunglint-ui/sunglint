import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "bun:test"
import { resolveAddonPath } from "../src/gpu/addon"

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const app = [process.execPath, path("./fixtures/linux-window.ts"), "--script"]
const ready = process.platform === "linux" && Bun.which("weston") !== null &&
  ["linux.node", "vulkan.node"].every(file => existsSync(resolveAddonPath(file)))

async function run(command: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn(command, { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
  return { output: stdout + stderr, code }
}

// Weston runs without a screen here, so this needs no desktop session. It also lacks fractional scaling and
// window decorations, which covers the fallbacks for both.
describe.skipIf(!ready && !process.env.SUNGLINT_REQUIRE_LINUX_WINDOW)("a Wayland window", () => {
  test("opens, resizes, hides, returns and closes without breaking a protocol rule", async () => {
    const { output, code } = await run([path("../scripts/linux-dev.sh"), "weston", ...app], { SUNGLINT_GPU_DEBUG: "1", WAYLAND_DEBUG: "1" })
    expect(output).toContain('{"event":"done"}')
    expect(output).toMatch(/xdg_popup#\d+\.reposition/)
    expect(output).not.toContain('"event":"failed"')
    // Vulkan validation reports here.
    expect(output).not.toContain("[gpu ")
    expect(code).toBe(0)
  }, 30_000)

  test("names the missing session", async () => {
    const { output, code } = await run(app, { WAYLAND_DISPLAY: "sunglint-missing" })
    expect(output).toContain("Sunglint needs a Wayland session.")
    expect(code).not.toBe(0)
  })
})
