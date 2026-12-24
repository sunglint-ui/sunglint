// Plays and records with the real media library. Run it with private-audio.sh, where the microphone hears the speaker.
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { VideoPlayer } from "@sunglint/ui"
import { createAudioPlayer, createAudioRecorder, type AudioOptions, type AudioPlayer } from "../../src/audio"
import { loadWindowAddon } from "../../src/gpu/addon"
import { createNativeVideoHost, type NativeVideoFrame } from "../../src/video"

const directory = await mkdtemp(join(tmpdir(), "sunglint-media-"))
const passed = (what: string, details: object = {}) => console.log(JSON.stringify({ passed: what, ...details }))

async function ffmpeg(name: string, ...options: string[]): Promise<string> {
  const file = join(directory, name)
  const child = Bun.spawn(["ffmpeg", "-loglevel", "error", "-y", ...options, file], { stdin: "ignore", stdout: "inherit", stderr: "inherit" })
  assert.equal(await child.exited, 0, `ffmpeg could not make ${name}`)
  return file
}

type Media = Pick<AudioPlayer | VideoPlayer, "state" | "currentTime">

async function until(player: Media, what: string, ready: () => boolean, limit = 5_000): Promise<void> {
  const deadline = performance.now() + limit
  while (!ready()) {
    const { status, error } = player.state.get()
    if (status === "error" || performance.now() > deadline) {
      throw new Error(`Expected ${what}. It is ${status} at ${player.currentTime.get()} s. ${error ?? ""}`)
    }
    await Bun.sleep(5)
  }
}

/** The loudness and the frequency of the middle of what the microphone hears while something runs. */
async function heard(run: () => Promise<void>): Promise<{ level: number; pitch: number }> {
  const recorder = createAudioRecorder()
  const started = Promise.withResolvers<void>(), stopped = Promise.withResolvers<Blob>()
  recorder.on("start", started.resolve)
  recorder.on("stop", stopped.resolve)
  recorder.on("error", error => { started.reject(error); stopped.reject(error) })
  stopped.promise.catch(() => {})
  recorder.start()
  try {
    await started.promise
    await run()
    recorder.stop()
    const all = new Int16Array((await (await stopped.promise).arrayBuffer()).slice(44))
    const samples = all.subarray(all.length / 3, all.length * 2 / 3)
    let crossings = 0, power = 0
    for (let index = 1; index < samples.length; index++) {
      power += (samples[index]! / 32768) ** 2
      if (samples[index - 1]! < 0 && samples[index]! >= 0) crossings++
    }
    return { level: Math.sqrt(power / samples.length), pitch: crossings * 48_000 / samples.length }
  } finally {
    recorder.dispose()
  }
}

async function sound(source: string, options: AudioOptions): Promise<{ level: number; pitch: number }> {
  const player = createAudioPlayer(source, options)
  try {
    player.play()
    await until(player, "sound", () => player.state.get().status === "playing" && player.currentTime.get() > 0.1)
    return await heard(() => Bun.sleep(600))
  } finally {
    player.dispose()
  }
}

/** Red, green, blue and white for a second each. */
const colors = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], white: [255, 255, 255] } as const
const clip = Object.keys(colors).flatMap(color => ["-f", "lavfi", "-i", `color=${color === "green" ? "lime" : color}:s=320x180:r=30:d=1`])
const picture = "[0][1][2][3]concat=n=4,format=yuv420p"

function shows(frame: NativeVideoFrame | undefined, color: keyof typeof colors, x = 0.5, y = 0.5): boolean {
  if (!frame) return false
  assert.equal(frame.pixels.length, frame.width * frame.height * 4)
  const at = (Math.floor(frame.height * y) * frame.width + Math.floor(frame.width * x)) * 4
  return colors[color].every((channel, index) => Math.abs(channel - frame.pixels[at + index]!) < 12) && frame.pixels[at + 3] === 255
}

const addon = loadWindowAddon("linux")

/** A player and the picture that it would show. */
function open(source: string, options?: Parameters<ReturnType<typeof createNativeVideoHost>["createPlayer"]>[1]) {
  let frame: NativeVideoFrame | undefined
  let frames = 0
  const host = createNativeVideoHost({
    createVideoPlayer(url) {
      const player = addon.createVideoPlayer!(url)
      return {
        play: () => player.play(), pause: () => player.pause(), seek: time => player.seek(time),
        setVolume: volume => player.setVolume(volume), setMuted: muted => player.setMuted(muted),
        setPlaybackRate: rate => player.setPlaybackRate(rate), setLoop: loop => player.setLoop(loop),
        snapshot: () => player.snapshot(), dispose: () => player.dispose(),
        copyFrame() {
          const next = player.copyFrame()
          if (next) { frame = next; frames++ }
          return next
        },
      }
    },
  }, () => undefined)
  const player = host.createPlayer(source, options)
  return { player, get frame() { return frame }, get frames() { return frames }, [Symbol.dispose]: () => host.dispose() }
}

async function checkSound(): Promise<void> {
  const tone = await ffmpeg("tone.wav", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-ac", "2", "-af", "volume=4")
  const plain = await sound(tone, {})
  assert.ok(Math.abs(plain.pitch - 440) < 5, `440 Hz sound like ${plain.pitch}`)
  const half = await sound(tone, { volume: 0.5 })
  assert.ok(Math.abs(half.level / plain.level - 0.5) < 0.05, `Half the volume is ${half.level / plain.level}`)
  const fast = await sound(tone, { playbackRate: 1.5 })
  assert.ok(Math.abs(fast.pitch - 440) < 20, `At a higher speed 440 Hz sound like ${fast.pitch}`)
  assert.ok((await sound(tone, { muted: true })).level < 0.001, "A muted player is silent")
  passed("the microphone hears the speaker", { pitch: plain.pitch, fast: fast.pitch })
}

async function checkFormats(): Promise<void> {
  for (const name of ["tone.mp3", "tone.m4a", "tone.ogg", "tone.opus", "tone.flac"]) {
    const player = createAudioPlayer(await ffmpeg(name, "-f", "lavfi", "-i", "sine=duration=2"))
    await until(player, `${name} to open`, () => player.state.get().status === "paused")
    assert.ok(Math.abs(player.state.get().duration! - 2) < 0.1, `${name} takes ${player.state.get().duration} s`)
    player.dispose()
  }
  passed("audio formats")
}

async function checkVideo(name: string, ...codec: string[]): Promise<void> {
  const file = await ffmpeg(name, ...clip, "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-filter_complex", `${picture}[v]`, "-map", "[v]", "-map", "4:a", ...codec)
  using video = open(file, { muted: true })
  const { player } = video
  const events: string[] = []
  for (const event of ["ready", "playing", "pause", "seeked", "ended"] as const) player.on(event, () => events.push(event))
  await until(player, "the first picture", () => player.state.get().status === "paused" && video.frame !== undefined)
  assert.ok(shows(video.frame, "red"))
  assert.deepEqual([player.state.get().width, player.state.get().height], [320, 180])
  assert.ok(Math.abs(player.state.get().duration! - 4) < 0.1)

  for (const [time, color] of [[2.5, "blue"], [0.5, "red"], [3.5, "white"]] as const) {
    const start = performance.now()
    player.seek(time)
    await until(player, `a seek to ${time} s`, () => !player.state.get().seeking)
    assert.ok(shows(video.frame, color), `At ${time} s it shows ${video.frame!.pixels.subarray(0, 4)}, ${Math.round(performance.now() - start)} ms after the seek`)
    assert.ok(Math.abs(player.currentTime.get() - time) < 0.05)
  }

  player.seek(0.5)
  player.play()
  const before = video.frames
  await until(player, "green while it plays", () => shows(video.frame, "green"))
  const shown = video.frames - before
  assert.ok(player.currentTime.get() > 0.9 && player.currentTime.get() < 1.2, `Green at ${player.currentTime.get()} s`)
  assert.ok(shown >= 11 && shown <= 18, `${shown} instead of 15 pictures`)
  player.pause()
  await until(player, "a pause", () => player.state.get().status === "paused")

  player.setPlaybackRate(2)
  player.seek(3)
  player.play()
  const start = performance.now()
  await until(player, "the end", () => player.state.get().status === "ended")
  const took = performance.now() - start
  assert.ok(took > 350 && took < 900, `The last second took ${took} ms at twice the speed`)
  player.play()
  await until(player, "a new start", () => shows(video.frame, "red") && player.state.get().status === "playing")

  player.setLoop(true)
  player.seek(3.7)
  await until(player, "the repeated start", () => !player.state.get().seeking && shows(video.frame, "red"))
  assert.equal(events.filter(event => event === "ended").length, 1)
  assert.equal(events.filter(event => event === "ready").length, 1)
  passed(name, { shown, took: Math.round(took) })
}

async function checkPictures(): Promise<void> {
  // Red on the left and blue on the right, stored so that a player has to turn it by a quarter to the right.
  const flat = await ffmpeg("flat.mp4", "-f", "lavfi", "-i", "color=red:s=160x180:r=30:d=1", "-f", "lavfi", "-i", "color=blue:s=160x180:r=30:d=1",
    "-filter_complex", "hstack,format=yuv420p", "-c:v", "libx264")
  const turned = await ffmpeg("turned.mp4", "-display_rotation", "-90", "-i", flat, "-c", "copy")
  using video = open(turned)
  await until(video.player, "a picture", () => video.frame !== undefined)
  assert.deepEqual([video.frame!.width, video.frame!.height], [180, 320])
  assert.ok(shows(video.frame, "red", 0.5, 0.25) && shows(video.frame, "blue", 0.5, 0.75))
  const wide = await ffmpeg("wide.mp4", "-i", flat, "-c:v", "libx264", "-vf", "setsar=2")
  using stretched = open(wide)
  await until(stretched.player, "a picture", () => stretched.frame !== undefined)
  assert.equal(stretched.frame!.width / stretched.frame!.height, 640 / 180)
  passed("turned and stretched pictures")
}

async function checkNetwork(): Promise<void> {
  const data = Bun.file(await ffmpeg("network.mp4", ...clip, "-filter_complex", picture, "-c:v", "libx264", "-movflags", "+faststart"))
  // Too large to arrive before it plays.
  const large = Bun.file(await ffmpeg("large.mp4", "-f", "lavfi", "-i", "color=gray:s=640x360:r=30:d=6,noise=alls=60:allf=t",
    "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "16M", "-minrate", "16M", "-pix_fmt", "yuv420p", "-movflags", "+faststart"))
  const stall = Promise.withResolvers<void>(), rest = Promise.withResolvers<void>()
  using server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path === "/stalled.mp4") await stall.promise
      if (path === "/slow.mp4") {
        const start = Number(/bytes=(\d+)/.exec(request.headers.get("range") ?? "")?.[1] ?? 0)
        const body = async function* () {
          for (let at = start; at < large.size; at += 65_536) {
            if (at > large.size / 2) await rest.promise
            yield new Uint8Array(await large.slice(at, at + 65_536).arrayBuffer())
          }
        }
        return new Response(body, { status: start ? 206 : 200, headers: {
          "accept-ranges": "bytes", "content-length": String(large.size - start), "content-range": `bytes ${start}-${large.size - 1}/${large.size}`,
        } })
      }
      return path === "/missing.mp4" ? new Response(null, { status: 404 }) : new Response(data)
    },
  })
  {
    using video = open(`${server.url}video.mp4`)
    await until(video.player, "a picture", () => shows(video.frame, "red"))
    video.player.seek(2.5)
    await until(video.player, "a seek", () => !video.player.state.get().seeking && shows(video.frame, "blue"))
  }
  {
    using video = open(`${server.url}missing.mp4`)
    await assert.rejects(until(video.player, "nothing", () => false), /It is error/)
  }
  {
    using video = open(`${server.url}slow.mp4`, { autoplay: true })
    await until(video.player, "playback", () => video.player.state.get().status === "playing")
    await until(video.player, "a pause for the network", () => video.player.state.get().status === "buffering")
    const at = video.player.currentTime.get()
    await Bun.sleep(300)
    assert.ok(video.player.currentTime.get() - at < 0.1, "It goes on without data")
    rest.resolve()
    await until(video.player, "the rest", () => video.player.state.get().status === "ended", 8_000)
  }
  // Nothing here waits for a server that does not answer.
  let longest = 0
  const time = (run: () => void) => { const start = performance.now(); run(); longest = Math.max(longest, performance.now() - start) }
  for (let round = 0; round < 5; round++) {
    const video = open(`${server.url}stalled.mp4`)
    time(() => video.player.play())
    await Bun.sleep(60)
    time(() => video.player.seek(1))
    assert.equal(video.player.state.get().status, "loading")
    time(() => video[Symbol.dispose]())
  }
  stall.resolve()
  assert.ok(longest < 20, `A call took ${longest} ms`)
  passed("network", { longest })
}

async function checkErrors(): Promise<void> {
  const invalid = join(directory, "invalid.mp4")
  await writeFile(invalid, "This is no video.")
  for (const source of [invalid, join(directory, "none.mp4")]) {
    using video = open(source)
    await assert.rejects(until(video.player, "nothing", () => false), /It is error/)
  }
  passed("errors")
}

const checks: Record<string, () => Promise<void>> = {
  sound: checkSound,
  formats: checkFormats,
  h264: () => checkVideo("video.mp4", "-c:v", "libx264", "-c:a", "aac"),
  vp9: () => checkVideo("video.webm", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-c:a", "libopus"),
  theora: () => checkVideo("video.ogv", "-c:v", "libtheora", "-q:v", "8", "-c:a", "libvorbis"),
  pictures: checkPictures,
  network: checkNetwork,
  errors: checkErrors,
}
try {
  const names = process.argv.slice(2)
  for (const name of names.length ? names : Object.keys(checks)) await checks[name]!()
  console.log(JSON.stringify({ event: "done" }))
} finally {
  await rm(directory, { recursive: true, force: true })
}
