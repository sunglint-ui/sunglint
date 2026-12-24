import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test } from "bun:test"
import { resolveAddonPath } from "../src/gpu/addon"

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const examples = path("../../../dist/.native-build/rust-target/debug/examples")
const ready = process.platform === "linux" && ["Hyprland", "dbus-run-session"].every(program => Bun.which(program) !== null) &&
  [resolveAddonPath("linux.node"), resolveAddonPath("vulkan.node"), `${examples}/virtual_input`, `${examples}/fake_desktop`, `${examples}/drag_source`].every(existsSync)

// The private bus has services of its own, so nothing appears on the desktop.
test.skipIf(!ready).each([
  ["a window without a system frame uses the portal", "linux-desktop.ts"],
  ["notifications, the tray and dragged files go through the desktop's services", "linux-services.ts"],
])("%s", async (_, fixture) => {
  const child = Bun.spawn(
    [path("../scripts/linux-dev.sh"), "nested", "dbus-run-session", process.execPath, path(`./fixtures/${fixture}`)],
    { env: { ...process.env, SUNGLINT_GPU_DEBUG: "1" }, stdout: "pipe", stderr: "pipe" },
  )
  const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
  expect(stdout + stderr).toContain('{"event":"done"}')
  expect(stdout + stderr).not.toContain("[gpu ")
}, 40_000)
