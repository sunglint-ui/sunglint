/**
 * Draws the film frame by frame, with the desktop renderer, into a video:
 *
 *   bun src/render.tsx out.mp4 [--fps 60] [--scale 2] [--until 20]     (2 is 1920 × 1080, 4 is 3840 × 2160)
 *   bun src/render.tsx out.mkv                                          (without loss, for further work)
 *   bun src/render.tsx out.png --at 6.5,7                                (these frames, after playing up to them)
 *
 * With --from it starts later, at the beginning of a scene, so that several processes can share the work.
 */
import { breathe, realNow } from "./clock"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { parseArgs } from "node:util"
import { Film, acts } from "./film"
import { duration, stage } from "./timeline"
import { perform } from "./performance"
import { openStudio } from "./studio"
import { setTime } from "./time"

const { values, positionals: [out = "film.mp4"] } = parseArgs({
  allowPositionals: true, options: { fps: { type: "string" }, scale: { type: "string" }, from: { type: "string" }, until: { type: "string" }, at: { type: "string" } },
})
const fps = Number(values.fps ?? 60), scale = Number(values.scale ?? 2)
const stills = values.at?.split(",").map(Number)
const first = Math.round(Number(values.from ?? 0) * fps)
const last = Math.round((stills ? Math.max(...stills) + 1 / fps : Number(values.until ?? duration)) * fps)

let studio: Awaited<ReturnType<typeof openStudio>> | undefined
const performance = perform(acts.filter(act => act.at >= first / fps), event => studio!.send(event))
studio = await openStudio(() => <Film performance={performance} />, { ...stage, scale })

const size = `${stage.width * scale}x${stage.height * scale}`
const encode = (path: string, options: string[]) => {
  const encoder = spawn("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", size, "-r", String(fps), "-i", "-", ...options, path],
    { stdio: ["pipe", "inherit", "inherit"] })
  return {
    async write(pixels: Uint8Array) { if (!encoder.stdin.write(pixels)) await once(encoder.stdin, "drain") },
    async end() { encoder.stdin.end(); const [code] = await once(encoder, "close"); if (code) throw new Error(`ffmpeg stopped with ${code}.`) },
  }
}
const film = stills ? undefined : encode(out, out.endsWith(".mkv") ? ["-c:v", "ffv1"] : ["-c:v", "libx264", "-preset", "slower", "-crf", "19", "-aq-mode", "3", "-pix_fmt", "yuv420p", // GitHub takes videos up to 10 MB.
  // A little grain hides the steps of the dark gradient.
  "-vf", "noise=alls=3:allf=t,scale=out_color_matrix=bt709:out_range=tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart"])

const started = realNow()
for (let index = first; index < last; index++) {
  const now = index / fps
  setTime(now)
  performance.play(now)
  await studio.frame(now * 1000, index > first ? 2 : 6)
  if (film) await film.write(studio.pixels())
  else if (stills!.some(at => Math.round(at * fps) === index)) {
    const still = encode(out.replace(/(\.\w+)$/, `-${now.toFixed(2).padStart(6, "0")}$1`), ["-frames:v", "1"])
    await still.write(studio.pixels())
    await still.end()
  }
}
await film?.end()
await breathe()
console.log(`${last - first} frames of ${size} in ${((realNow() - started) / 1000).toFixed(1)} s`)
studio.close()
