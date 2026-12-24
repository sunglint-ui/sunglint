import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAudioPlayer, createAudioRecorder, type AudioPlayer } from "../../src/audio"
import { runNativeApp } from "../../src/app"

function pcmWave(seconds: number): Buffer {
  const sampleRate = 16_000
  const dataSize = sampleRate * seconds * 2
  const wave = Buffer.alloc(44 + dataSize)
  wave.write("RIFF", 0)
  wave.writeUInt32LE(wave.length - 8, 4)
  wave.write("WAVEfmt ", 8)
  wave.writeUInt32LE(16, 16)
  wave.writeUInt16LE(1, 20)
  wave.writeUInt16LE(1, 22)
  wave.writeUInt32LE(sampleRate, 24)
  wave.writeUInt32LE(sampleRate * 2, 28)
  wave.writeUInt16LE(2, 32)
  wave.writeUInt16LE(16, 34)
  wave.write("data", 36)
  wave.writeUInt32LE(dataSize, 40)
  return wave
}

async function until(audio: AudioPlayer, description: string, ready: () => boolean): Promise<void> {
  const deadline = performance.now() + 4_000
  while (!ready()) {
    const state = audio.state.get()
    if (state.status === "error" || performance.now() > deadline) {
      throw new Error(`${description}. Audio is ${state.status} at ${audio.currentTime.get()}s. ${state.error ?? ""}`)
    }
    await Bun.sleep(25)
  }
}

async function checkPlayback(directory: string): Promise<void> {
  let audio: AudioPlayer | undefined
  try {
    const source = join(directory, "local audio #1.wav")
    await writeFile(source, pcmWave(3))
    const player = audio = createAudioPlayer(source, { muted: true, volume: 0.35, playbackRate: 1.25, loop: false })
    const events: string[] = []
    const unsubscribe = player.on("ready", () => events.push("unsubscribed"))
    unsubscribe()
    let duration: number | null = null
    let seekPosition = -1
    let ends = 0
    player.on("ready", ({ state }) => {
      events.push("ready")
      duration = state.duration
    })
    player.on("playing", () => events.push("playing"))
    player.on("pause", () => events.push("pause"))
    player.on("seeked", ({ currentTime }) => { seekPosition = currentTime })
    player.on("ended", () => ends++)
    await until(player, "Expected a ready event", () => events.includes("ready"))
    assert.deepEqual(events, ["ready"])
    assert.ok(Math.abs((duration ?? 0) - 3) < 0.01)
    assert.ok(Math.abs((player.state.get().duration ?? 0) - 3) < 0.01)
    assert.ok(Math.abs(player.state.get().volume - 0.35) < 0.01)
    assert.equal(player.state.get().muted, true)
    assert.equal(player.state.get().playbackRate, 1.25)
    assert.equal(player.state.get().loop, false)
    assert.throws(() => player.setPlaybackRate(0), /positive/)
    player.setPlaybackRate(1)

    player.play()
    await until(player, "Expected playback to advance", () => player.state.get().status === "playing" && player.currentTime.get() > 0.15)
    player.pause()
    await until(player, "Expected pause", () => player.state.get().status === "paused")
    assert.deepEqual(events, ["ready", "playing", "pause"])
    const paused = player.currentTime.get()
    await Bun.sleep(180)
    assert.equal(player.currentTime.get(), paused)

    player.seek(0.75)
    player.seek(1.5)
    await until(player, "Expected the latest seek to finish", () =>
      !player.state.get().seeking && Math.abs(player.currentTime.get() - 1.5) < 0.03 && Math.abs(seekPosition - 1.5) < 0.03)
    assert.equal(player.state.get().status, "paused")
    player.setVolume(0.7)
    assert.ok(Math.abs(player.state.get().volume - 0.7) < 0.01)
    player.setMuted(false)
    assert.equal(player.state.get().muted, false)
    player.setMuted(true)

    player.seek(2.75)
    player.play()
    await until(player, "Expected an ended event", () => ends === 1)
    assert.equal(player.state.get().status, "ended")
    player.play()
    await until(player, "Expected playback to restart", () =>
      player.state.get().status === "playing" && player.currentTime.get() > 0.05 && player.currentTime.get() < 1)

    player.setPlaybackRate(2)
    assert.equal(player.state.get().playbackRate, 2)
    const before = player.currentTime.get()
    await Bun.sleep(450)
    assert.ok(player.currentTime.get() - before > 0.65, "Expected 2× media-time advancement")
    player.pause()
    player.setPlaybackRate(1)
    assert.equal(player.state.get().status, "paused")

    player.setLoop(true)
    assert.equal(player.state.get().loop, true)
    player.seek(2.75)
    await until(player, "Expected seek near the loop boundary", () =>
      !player.state.get().seeking && player.currentTime.get() > 2.7)
    player.play()
    await until(player, "Expected native repeat after the end", () =>
      player.state.get().status === "playing" && player.currentTime.get() > 0.05 && player.currentTime.get() < 1)
    assert.equal(ends, 1, "Looping does not finish playback")
    player.setLoop(false)
    player.seek(2.75)
    await until(player, "Expected playback to end after loop was disabled", () => ends === 2)
    assert.equal(events.filter(event => event === "ready").length, 1)

    player.dispose()
    player.dispose()
    assert.throws(() => player.play(), /disposed/)
  } finally {
    audio?.dispose()
  }
}

async function checkFailedLoad(directory: string): Promise<void> {
  let audio: AudioPlayer | undefined
  try {
    const source = join(directory, "invalid.wav")
    await writeFile(source, "Invalid audio data")
    const player = audio = createAudioPlayer(source)
    const failure = Promise.withResolvers<Error>()
    player.on("error", failure.resolve)
    const error = await failure.promise
    assert.equal(player.state.get().status, "error")
    assert.equal(error.message, player.state.get().error)
  } finally {
    audio?.dispose()
  }
}

async function checkBlobPlayback(): Promise<void> {
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(pcmWave(1).subarray(44))
      controller.close()
    },
  })
  const received = Promise.withResolvers<Blob>()
  const recorder = createAudioRecorder({ input, sampleRate: 16_000 })
  const chunks: number[] = []
  recorder.on("dataavailable", chunk => chunks.push(chunk.size))
  recorder.on("stop", received.resolve)
  recorder.on("error", received.reject)
  let player: AudioPlayer | undefined
  try {
    recorder.start()
    const recording = await received.promise
    assert.equal(recording.type, "audio/wav")
    assert.deepEqual(chunks, Array(10).fill(44 + 3_200))
    const audio = player = createAudioPlayer(recording, { muted: true })
    audio.setVolume(0.5)
    audio.play()
    await until(audio, "Expected play() to start the WAV Blob", () =>
      audio.state.get().status === "playing" && audio.currentTime.get() > 0.08)
    assert.ok(Math.abs((audio.state.get().duration ?? 0) - 1) < 0.01)
    assert.equal(audio.state.get().volume, 0.5)
    audio.pause()
    audio.seek(0.4)
    await until(audio, "Expected a seek on the Blob source", () =>
      !audio.state.get().seeking && Math.abs(audio.currentTime.get() - 0.4) < 0.03)
    audio.play()
    await until(audio, "Expected the Blob source to advance", () =>
      audio.state.get().status === "playing" && audio.currentTime.get() > 0.55)

    const disposed = createAudioPlayer(recording)
    let delivered = false
    disposed.on("ready", () => { delivered = true })
    disposed.on("error", () => { delivered = true })
    disposed.play()
    disposed.dispose()

    const invalid = createAudioPlayer(new Blob(["Invalid"], { type: "audio/wav" }))
    try {
      const failed = Promise.withResolvers<Error>()
      invalid.on("error", failed.resolve)
      invalid.play()
      assert.match((await failed.promise).message, /WAV bytes/)
      assert.equal(invalid.state.get().status, "error")
      assert.equal(delivered, false)
    } finally {
      invalid.dispose()
    }
  } finally {
    player?.dispose()
    recorder.dispose()
  }
}

await runNativeApp(import.meta.url, { name: "sunglint audio test", quitOnLastWindowClosed: false }, async app => {
  const directory = await mkdtemp(join(tmpdir(), "sunglint-audio-"))
  try {
    await checkPlayback(directory)
    await checkFailedLoad(directory)
    await checkBlobPlayback()
    if (process.platform === "darwin") {
      const recorder = createAudioRecorder()
      try {
        let cancelledError: Error | undefined
        const unsubscribe = recorder.on("error", error => { cancelledError = error })
        recorder.start()
        recorder.stop()
        await Bun.sleep(0)
        assert.equal(recorder.status.get(), "idle")
        assert.equal(cancelledError, undefined)
        unsubscribe()

        const failed = Promise.withResolvers<Error>()
        recorder.on("error", failed.resolve)
        recorder.start()
        assert.match((await failed.promise).message, /NSMicrophoneUsageDescription/)
        assert.equal(recorder.status.get(), "idle")
      } finally {
        recorder.dispose()
      }
    }
    console.log("SUNGLINT_AUDIO_OK")
  } finally {
    await rm(directory, { recursive: true, force: true })
    await app.quit()
  }
})
