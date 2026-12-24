import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test } from "bun:test"
import { resolveAddonPath } from "../src/gpu/addon"

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const ready = process.platform === "linux" && existsSync(resolveAddonPath("linux.node")) &&
  ["pipewire", "wireplumber", "pipewire-pulse", "ffmpeg", "gst-inspect-1.0"].every(program => Bun.which(program) !== null)
const has = (element: string) => Bun.spawnSync(["gst-inspect-1.0", "--exists", element]).exitCode === 0

// Each check with the parts of GStreamer that it needs beyond the basic ones.
for (const [check, elements] of [
  ["theora", []],
  ["errors", []],
  ["sound", ["autoaudiosink", "wavparse", "scaletempo"]],
  ["formats", ["qtdemux", "flacdec", "avdec_aac"]],
  ["h264", ["qtdemux", "avdec_h264"]],
  ["vp9", ["matroskademux", "vp9dec"]],
  ["pictures", ["qtdemux", "avdec_h264", "videoflip"]],
  ["network", ["qtdemux", "avdec_h264", "souphttpsrc"]],
] as const) {
  test.skipIf(!ready || !elements.every(has)).concurrent(`the Linux host plays and records: ${check}`, async () => {
    const child = Bun.spawn(
      [path("./fixtures/private-audio.sh"), process.execPath, path("./fixtures/linux-media.ts"), check],
      { stdout: "pipe", stderr: "pipe" },
    )
    const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
    expect(stdout + stderr).toContain('{"event":"done"}')
  }, 30_000)
}
