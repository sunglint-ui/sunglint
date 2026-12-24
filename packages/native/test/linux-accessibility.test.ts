import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test } from "bun:test"
import { resolveAddonPath } from "../src/gpu/addon"

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const ready = process.platform === "linux" && ["Hyprland", "dbus-run-session"].every(program => Bun.which(program) !== null) &&
  ["linux.node", "vulkan.node"].every(file => existsSync(resolveAddonPath(file))) &&
  existsSync("/usr/share/dbus-1/services/org.a11y.Bus.service") &&
  existsSync(path("../../../dist/.native-build/rust-target/debug/examples/virtual_input")) &&
  Bun.spawnSync(["python3", "-c", 'import gi; gi.require_version("Atspi", "2.0")'], { stderr: "ignore" }).exitCode === 0

test.skipIf(!ready).each([
  ["that starts after the application", []],
  ["that was there before", ["--early"]],
])("a screen reader %s finds, hears and uses the elements", async (_, options) => {
  const child = Bun.spawn(
    [path("../scripts/linux-dev.sh"), "nested", path("./fixtures/private-session.sh"), process.execPath,
      path("./fixtures/linux-accessibility.ts"), ...options],
    { env: { ...process.env, SUNGLINT_GPU_DEBUG: "1" }, stdout: "pipe", stderr: "pipe" },
  )
  const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
  expect(stdout + stderr).toContain('{"event":"done"}')
  expect(stdout + stderr).not.toContain("[gpu ")
}, 40_000)
