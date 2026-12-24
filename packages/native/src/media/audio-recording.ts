import { setTimeout as delay } from "node:timers/promises"
import { signal, type ReadonlySignal } from "@sunglint/ui"
import { loadWindowAddon, nativePlatform } from "../gpu/addon"
import { createAudioEvents, type AudioEventSource } from "./audio-events"
import { createWaveBuffer, validatePCMFormat } from "./audio-wave"

export interface AudioRecorderOptions {
  /** Interleaved signed little-endian PCM16 in whole frames. Defaults to the system microphone. */
  readonly input?: ReadableStream<Uint8Array>
  /** The input stream's sample rate. Defaults to 48,000. */
  readonly sampleRate?: number
  /** The input stream's channel count. Defaults to one. */
  readonly channels?: number
  /** Maximum WAV size, including the header. Defaults to 64 MiB. */
  readonly maxBytes?: number
}

type RecorderStatus = "idle" | "starting" | "recording" | "paused" | "stopping" | "disposed"

interface AudioRecorderEvents {
  start: void
  pause: void
  resume: void
  /** A WAV Blob for each 100 ms of captured samples, with a final shorter chunk if needed. */
  dataavailable: Blob
  /** The complete WAV Blob after capture finishes. */
  stop: Blob
  error: Error
}

export interface AudioRecorder extends AudioEventSource<AudioRecorderEvents> {
  readonly status: ReadonlySignal<RecorderStatus>
  /** Begin a new recording, requesting microphone access if needed. */
  start(): void
  pause(): void
  resume(): void
  /** Finish the current recording and deliver its complete Blob through the stop event. */
  stop(): void
  /** Discard any active recording and release the input and subscriptions. */
  dispose(): void
}

interface CaptureRead {
  status: "starting" | "capturing" | "ended"
  data?: Uint8Array
}

export interface NativeAudioInput {
  read(): CaptureRead
  setPaused(paused: boolean): void
  stop(): void
  dispose(): void
}

interface OpenInput {
  read(): Promise<{ done: boolean; data?: Uint8Array }>
  setPaused?(paused: boolean): void
  finish(): void
  dispose(): void
}

async function openMicrophone(abort: AbortSignal): Promise<OpenInput> {
  const platform = nativePlatform()
  if (!platform) throw new Error("Native audio input requires macOS, Windows or Linux.")
  const microphone = loadWindowAddon(platform).createAudioInput()
  let closed = false

  function dispose(): void {
    if (closed) return
    closed = true
    microphone.dispose()
  }

  let pending: CaptureRead | undefined
  try {
    for (;;) {
      abort.throwIfAborted()
      pending = microphone.read()
      if (pending.status === "capturing") break
      if (pending.status === "ended") throw new Error("The microphone stopped before recording could begin.")
      await delay(50, undefined, { signal: abort })
    }
  } catch (error) {
    dispose()
    abort.throwIfAborted()
    throw error
  }

  return {
    async read() {
      for (;;) {
        abort.throwIfAborted()
        const packet = pending ?? microphone.read()
        pending = undefined
        if (packet.data || packet.status === "ended") return { done: packet.status === "ended", data: packet.data }
        await delay(50, undefined, { signal: abort })
      }
    },
    setPaused: paused => microphone.setPaused(paused),
    finish: () => microphone.stop(),
    dispose,
  }
}

function openStream(source: ReadableStream<Uint8Array>): OpenInput {
  const reader = source.getReader()
  let released = false

  function finish(): void {
    if (released) return
    released = true
    reader.releaseLock()
  }

  return {
    async read() {
      if (!released) {
        try {
          const { done, value } = await reader.read()
          if (!released) return { done, data: value }
        } catch (error) {
          if (!released) throw error
        }
      }
      return { done: true }
    },
    finish,
    dispose: finish,
  }
}

interface Capture {
  readonly abort: AbortController
  input?: OpenInput
  paused: boolean
}

const cancelledStart = Symbol("cancelled recording start")

function closeInput(capture: Capture): void {
  const input = capture.input
  capture.input = undefined
  input?.dispose()
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

/** Record the microphone or a PCM stream and deliver a WAV Blob on completion. */
export function createAudioRecorder(options: AudioRecorderOptions = {}): AudioRecorder {
  if (!options || typeof options !== "object" || options instanceof URL) {
    throw new TypeError("Pass recorder options and save the WAV Blob received in the stop event.")
  }
  const { input, sampleRate = 48_000, channels = 1, maxBytes = 64 * 1024 ** 2 } = options
  const format = input ? { sampleRate, channels } : { sampleRate: 48_000, channels: 1 }
  validatePCMFormat(format)
  const chunkBytes = Math.max(1, Math.round(format.sampleRate / 10)) * format.channels * 2
  let phase: RecorderStatus = "idle"
  const status = signal<RecorderStatus>(phase)
  const events = createAudioEvents<AudioRecorderEvents>()
  let current: Capture | undefined

  function publish(next: RecorderStatus): void {
    phase = next
    status.set(next)
  }

  async function record(capture: Capture): Promise<void> {
    const { signal } = capture.abort
    let blob: Blob | undefined
    let error: Error | undefined
    try {
      signal.throwIfAborted()
      const wave = createWaveBuffer(format, maxBytes)
      let delivered = 0

      function deliverChunks(finishing = false): void {
        const available = wave.byteLength - delivered
        const end = finishing ? wave.byteLength : delivered + available - available % chunkBytes
        while (delivered < end && (finishing || !capture.paused)) {
          if (!events.has("dataavailable")) {
            delivered = end
            return
          }
          const start = delivered
          delivered = Math.min(end, start + chunkBytes)
          events.emit("dataavailable", wave.blob(start, delivered))
          signal.throwIfAborted()
        }
      }

      const source = capture.input = input ? openStream(input) : await openMicrophone(signal)
      signal.throwIfAborted()
      events.post("start", undefined)
      publish("recording")
      while (!wave.full) {
        const { done, data } = await source.read()
        signal.throwIfAborted()
        // The microphone handles pauses before samples reach this loop.
        if (data && (!capture.paused || source.setPaused)) wave.append(data)
        deliverChunks()
        if (done) break
      }
      publish("stopping")
      signal.throwIfAborted()
      deliverChunks(true)
      blob = wave.blob()
    } catch (cause) {
      error = asError(cause)
    } finally {
      try { closeInput(capture) } catch (cause) { error ??= asError(cause) }
    }

    if (current !== capture) return
    current = undefined
    if (signal.reason !== cancelledStart) {
      if (error) events.post("error", error)
      else if (blob) events.post("stop", blob)
    }
    publish("idle")
  }

  function setPaused(paused: boolean): void {
    if (!current?.input || phase !== (paused ? "recording" : "paused")) return
    try {
      current.input.setPaused?.(paused)
    } catch (cause) {
      current.abort.abort(cause)
      return
    }
    current.paused = paused
    events.post(paused ? "pause" : "resume", undefined)
    publish(paused ? "paused" : "recording")
  }

  return {
    status,
    on: events.on,
    start() {
      if (phase !== "idle") throw new Error("Cannot start an audio recorder in the " + phase + " state.")
      const capture = current = { abort: new AbortController(), paused: false }
      publish("starting")
      void record(capture)
    },
    pause: () => setPaused(true),
    resume: () => setPaused(false),
    stop() {
      const capture = current
      if (!capture || phase === "stopping") return
      if (phase === "starting") {
        publish("stopping")
        capture.abort.abort(cancelledStart)
        return
      }
      publish("stopping")
      try { capture.input?.finish() } catch (cause) { capture.abort.abort(cause) }
    },
    dispose() {
      if (phase === "disposed") return
      const capture = current
      current = undefined
      events.dispose()
      try {
        if (capture) {
          capture.abort.abort()
          closeInput(capture)
        }
      } finally {
        publish("disposed")
      }
    },
  }
}
