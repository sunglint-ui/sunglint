import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createAudioRecorder } from "../src/audio"

// On Linux it needs a Wayland session and plays on a sound server of its own.
const linux = process.platform === "linux"
const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const ready = !linux || ["weston", "pipewire", "wireplumber", "pipewire-pulse"].every(program => Bun.which(program) !== null) &&
  Bun.spawnSync(["gst-inspect-1.0", "--exists", "scaletempo"], { stdio: ["ignore", "ignore", "ignore"] }).exitCode === 0

test.skipIf(!ready)("system audio plays files and WAV Blobs with seek, speed and looping controls", () => {
  const entry = path("./fixtures/audio-session.ts")
  const [program, ...options] = [
    ...linux ? [path("../scripts/linux-dev.sh"), "weston", path("./fixtures/private-audio.sh")] : [], process.execPath, entry,
  ] as [string, ...string[]]
  const child = spawnSync(program, options, { encoding: "utf8", timeout: 18_000 })
  if (child.error) throw child.error
  if (child.status !== 0 || !child.stdout.includes("SUNGLINT_AUDIO_OK")) {
    throw new Error("Audio session exited with " + (child.signal ?? child.status) + ".\n" + child.stderr + child.stdout)
  }
}, 20_000)

test("creating a microphone recorder leaves it idle until it is started", () => {
  const recorder = createAudioRecorder()
  expect(recorder.status.get()).toBe("idle")
  recorder.dispose()
  expect(recorder.status.get()).toBe("disposed")
})

async function until(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 2000
  while (!condition()) {
    if (performance.now() > deadline) throw new Error("Timed out waiting for the recorder.")
    await Bun.sleep(5)
  }
}

function pcmSource() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  let reads = 0
  const stream = new ReadableStream<Uint8Array>({
    start(value) { controller = value },
    pull() { reads++ },
  }, { highWaterMark: 0 })
  return {
    stream,
    get reads() { return reads },
    send(...bytes: number[]) { controller.enqueue(Uint8Array.from(bytes)) },
    end() { controller.close() },
  }
}

test("limited recording emits one WAV Blob on a whole frame and can be written directly", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sunglint-recording-"))
  const source = pcmSource()
  const recorder = createAudioRecorder({ input: source.stream, sampleRate: 1_000, maxBytes: 49 })
  const finished = Promise.withResolvers<Blob>()
  const lifecycle: string[] = []
  recorder.on("start", () => lifecycle.push("start"))
  recorder.on("dataavailable", () => lifecycle.push("data"))
  recorder.on("stop", blob => {
    lifecycle.push("stop")
    finished.resolve(blob)
  })
  try {
    recorder.start()
    source.send(1, 0, 2, 0, 3, 0)
    const blob = await finished.promise
    expect(recorder.status.get()).toBe("idle")
    expect(source.stream.locked).toBe(false)
    recorder.dispose()
    expect(lifecycle).toEqual(["start", "data", "stop"])
    expect(blob.type).toBe("audio/wav")
    const wave = Buffer.from(await blob.arrayBuffer())
    expect(wave.toString("ascii", 0, 4)).toBe("RIFF")
    expect(wave.readUInt32LE(40)).toBe(4)
    expect([...wave.subarray(44)]).toEqual([1, 0, 2, 0])
    expect(await readdir(directory)).toEqual([])

    const path = join(directory, "recording.wav")
    await Bun.write(path, blob)
    expect(await readFile(path)).toEqual(wave)
    expect(await readdir(directory)).toEqual(["recording.wav"])
  } finally {
    recorder.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

test("100 ms WAV chunks pause and resume, and the final Blob includes the short tail", async () => {
  const source = pcmSource()
  const recorder = createAudioRecorder({ input: source.stream, sampleRate: 1_000 })
  const order: string[] = []
  const chunks: Blob[] = []
  const recordings: Blob[] = []
  recorder.on("pause", () => order.push("pause"))
  recorder.on("resume", () => order.push("resume"))
  recorder.on("dataavailable", blob => {
    order.push("data")
    chunks.push(blob)
  })
  recorder.on("stop", blob => {
    order.push("stop")
    recordings.push(blob)
  })

  function samples(frames: number, value: number): Uint8Array {
    const bytes = new Uint8Array(frames * 2)
    for (let byte = 0; byte < bytes.length; byte += 2) bytes[byte] = value
    return bytes
  }

  async function send(frames: number, value: number): Promise<void> {
    const reads = source.reads
    source.send(...samples(frames, value))
    await until(() => source.reads > reads)
  }

  try {
    recorder.start()
    await until(() => source.reads === 1)
    await send(65, 1)
    expect(chunks).toHaveLength(0)
    await send(35, 2)
    expect(chunks).toHaveLength(1)
    expect(chunks[0].size).toBe(44 + 200)
    expect(recordings).toHaveLength(0)
    recorder.pause()
    await send(130, 99)
    expect(recorder.status.get()).toBe("paused")
    expect(chunks).toHaveLength(1)
    recorder.resume()
    await send(130, 3)
    expect(chunks).toHaveLength(2)
    recorder.pause()
    recorder.stop()
    recorder.stop()
    await until(() => recordings.length === 1)
    expect(order).toEqual(["data", "pause", "resume", "data", "pause", "data", "stop"])
    expect(source.stream.locked).toBe(false)
    const packets = await Promise.all(chunks.map(async blob => Buffer.from(await blob.arrayBuffer())))
    expect(packets.map(wave => wave.readUInt32LE(40))).toEqual([200, 200, 60])
    const full = Buffer.from(await recordings[0].arrayBuffer()).subarray(44)
    expect(Buffer.concat(packets.map(wave => wave.subarray(44)))).toEqual(full)
    expect(full).toEqual(Buffer.concat([samples(65, 1), samples(35, 2), samples(130, 3)]))

    recorder.start()
    await send(1, 5)
    recorder.stop()
    await until(() => recordings.length === 2)
    expect(order.slice(-2)).toEqual(["data", "stop"])
    expect([...new Uint8Array(await recordings[1].arrayBuffer()).subarray(44)]).toEqual([5, 0])
  } finally {
    recorder.dispose()
  }
})

test("the end of a PCM stream finalizes stereo WAV and releases the source", async () => {
  const source = pcmSource()
  const recorder = createAudioRecorder({ input: source.stream, sampleRate: 24_000, channels: 2 })
  const finished = Promise.withResolvers<Blob>()
  recorder.on("stop", finished.resolve)
  try {
    recorder.start()
    source.send(10, 0, 20, 0, 30, 0, 40, 0)
    source.end()
    const wave = Buffer.from(await (await finished.promise).arrayBuffer())
    expect(source.stream.locked).toBe(false)
    expect(wave.readUInt16LE(22)).toBe(2)
    expect(wave.readUInt32LE(24)).toBe(24_000)
    expect([...wave.subarray(44)]).toEqual([10, 0, 20, 0, 30, 0, 40, 0])
  } finally {
    recorder.dispose()
  }
})

test("disposing an active recording releases input and suppresses queued events", async () => {
  const source = pcmSource()
  const recorder = createAudioRecorder({ input: source.stream })
  const events: string[] = []
  const unsubscribe = recorder.on("start", () => events.push("start"))
  recorder.on("pause", () => events.push("pause"))
  recorder.on("error", () => events.push("error"))
  recorder.on("dataavailable", () => events.push("data"))
  recorder.on("stop", () => events.push("stop"))
  try {
    recorder.start()
    unsubscribe()
    recorder.pause()
    recorder.dispose()
    await Bun.sleep(0)
    expect(events).toEqual([])
    expect(recorder.status.get()).toBe("disposed")
    expect(source.stream.locked).toBe(false)
  } finally {
    recorder.dispose()
  }
})

test("invalid PCM reports an error, releases input and permits a new take", async () => {
  const source = pcmSource()
  const recorder = createAudioRecorder({ input: source.stream, channels: 2 })
  const failed = Promise.withResolvers<Error>()
  const finished = Promise.withResolvers<Blob>()
  recorder.on("error", failed.resolve)
  recorder.on("stop", finished.resolve)
  try {
    recorder.start()
    source.send(1, 0)
    expect((await failed.promise).message).toContain("whole PCM16 frames")
    expect(recorder.status.get()).toBe("idle")
    expect(source.stream.locked).toBe(false)

    recorder.start()
    source.send(10, 0, 20, 0)
    source.end()
    expect((await finished.promise).size).toBe(48)
  } finally {
    recorder.dispose()
  }
})

test("an invalid recording limit reports the error before opening the input", async () => {
  const source = pcmSource()
  const recorder = createAudioRecorder({ input: source.stream, maxBytes: 44 })
  const failed = Promise.withResolvers<Error>()
  recorder.on("error", failed.resolve)
  try {
    recorder.start()
    expect(await failed.promise).toBeInstanceOf(RangeError)
    expect(recorder.status.get()).toBe("idle")
    expect(source.stream.locked).toBe(false)
    expect(source.reads).toBe(0)
  } finally {
    recorder.dispose()
  }
})
