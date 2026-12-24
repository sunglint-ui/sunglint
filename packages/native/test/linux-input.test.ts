import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test } from "bun:test"
import { resolveAddonPath } from "../src/gpu/addon"

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const ready = process.platform === "linux" && Bun.which("Hyprland") !== null &&
  ["linux.node", "vulkan.node"].every(file => existsSync(resolveAddonPath(file))) &&
  ["virtual_input", "drag_source"].every(name => existsSync(path(`../../../dist/.native-build/rust-target/debug/examples/${name}`)))

// Weston has no virtual input devices, so this nests a Hyprland in the running one, with its own mouse and keyboard.
test.skipIf(!ready).each([
  ["a virtual mouse and keyboard reach the views", "linux-input.ts"],
  ["the menu bar serves the mouse and the keyboard", "linux-menu.ts"],
  ["menus reach beyond their window", "linux-overlay.ts"],
])("%s", async (_, fixture) => {
  const child = Bun.spawn(
    [path("../scripts/linux-dev.sh"), "nested", process.execPath, path(`./fixtures/${fixture}`)],
    // The locale defines the dead key sequences.
    { env: { ...process.env, LC_ALL: "en_US.UTF-8", SUNGLINT_GPU_DEBUG: "1" }, stdout: "pipe", stderr: "pipe" },
  )
  const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
  expect(stdout + stderr).toContain('{"event":"done"}')
  expect(stdout + stderr).not.toContain("[gpu ")
}, 40_000)
