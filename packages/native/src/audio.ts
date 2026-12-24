import { isAbsolute } from "node:path"
import { pathToFileURL } from "node:url"
import { batch, signal, type ReadonlySignal } from "@sunglint/ui"
import { loadWindowAddon, nativePlatform } from "./gpu/addon"
import { createAudioEvents, type AudioEventSource } from "./media/audio-events"

export { createAudioRecorder, type AudioRecorder, type AudioRecorderOptions } from "./media/audio-recording"

export type AudioStatus = "loading" | "paused" | "playing" | "buffering" | "ended" | "error"

export interface AudioState {
  readonly status: AudioStatus
  /** Duration in seconds, or null when it is unknown. */
  readonly duration: number | null
  readonly volume: number
  readonly muted: boolean
  readonly playbackRate: number
  readonly loop: boolean
  readonly seeking: boolean
  readonly error?: string
}

export interface AudioPlaybackEvent {
  readonly state: AudioState
  readonly currentTime: number
}

export interface AudioPlayerEvents {
  /** The source is ready for playback. Delivered at most once per player. */
  ready: AudioPlaybackEvent
  playing: AudioPlaybackEvent
  pause: AudioPlaybackEvent
  buffering: AudioPlaybackEvent
  /** The latest explicit seek has settled. */
  seeked: AudioPlaybackEvent
  ended: AudioPlaybackEvent
  error: Error
}

export interface AudioPlayer extends AudioEventSource<AudioPlayerEvents> {
  readonly state: ReadonlySignal<AudioState>
  /** Current playback position in seconds. */
  readonly currentTime: ReadonlySignal<number>
  play(): void
  pause(): void
  seek(seconds: number): void
  setVolume(volume: number): void
  setMuted(muted: boolean): void
  setPlaybackRate(rate: number): void
  setLoop(loop: boolean): void
  dispose(): void
}

export interface AudioOptions {
  volume?: number
  muted?: boolean
  playbackRate?: number
  loop?: boolean
}

export interface NativeAudioPlayer extends Omit<AudioPlayer, "state" | "currentTime" | "on"> {
  snapshot(): Omit<AudioState, "duration"> & { duration: number; currentTime: number }
}

/** Local path, media URL, or WAV data as a Blob or Uint8Array. */
export type AudioSource = string | URL | Blob | Uint8Array

function audioURL(source: string | URL): string {
  if (source === "") throw new TypeError("An audio source is required.")
  const url = source instanceof URL ? source : !isAbsolute(source) && URL.canParse(source)
    ? new URL(source) : pathToFileURL(source)
  if (url.protocol !== "file:" && url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("Audio sources must be local files or HTTP(S) URLs.")
  }
  return url.href
}

function sameState(a: AudioState, b: AudioState): boolean {
  return a.status === b.status && a.duration === b.duration && a.volume === b.volume &&
    a.muted === b.muted && a.playbackRate === b.playbackRate && a.loop === b.loop &&
    a.seeking === b.seeking && a.error === b.error
}

/** Open an audio source through the native system player. */
export function createAudioPlayer(source: AudioSource, { volume, muted, playbackRate, loop }: AudioOptions = {}): AudioPlayer {
  const platform = nativePlatform()
  if (!platform) throw new Error("Native audio requires macOS, Windows or Linux.")
  const addon = loadWindowAddon(platform)
  const events = createAudioEvents<AudioPlayerEvents>()
  let backend: NativeAudioPlayer | undefined
  let pending: Array<(player: NativeAudioPlayer) => void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let loaded = false
  let seekPending = false
  let current: AudioState = {
    status: "loading", duration: null, volume: 1, muted: false, playbackRate: 1, loop: false, seeking: false,
  }
  const state = signal(current)
  const currentTime = signal(0)

  function publish(next: AudioState, time: number, failure?: Error): void {
    const previous = current
    const available = next.status !== "loading" && next.status !== "error"
    const ready = available && !loaded
    const seeked = available && seekPending && !next.seeking
    const changed = previous.status !== next.status
    if (seeked || next.status === "error") seekPending = false

    if (ready || seeked || changed) {
      const event = { state: next, currentTime: time }
      if (ready) {
        loaded = true
        events.post("ready", event)
      }
      if (seeked) events.post("seeked", event)
      if (changed) {
        switch (next.status) {
          case "playing":
          case "buffering":
          case "ended":
            events.post(next.status, event)
            break
          case "paused":
            if (previous.status === "playing" || previous.status === "buffering") events.post("pause", event)
            break
          case "error":
            events.post("error", failure ?? new Error(next.error ?? "Audio playback failed."))
            break
        }
      }
    }

    if (!sameState(previous, next)) {
      current = next
      state.set(next)
    }
  }

  function reportError(cause: unknown): void {
    if (disposed) return
    const error = cause instanceof Error ? cause : new Error(String(cause))
    publish({ ...current, status: "error", seeking: false, error: error.message }, currentTime.get(), error)
  }

  function refresh(player: NativeAudioPlayer): void {
    const { currentTime: time, duration, ...metadata } = player.snapshot()
    const position = Number.isFinite(time) ? Math.max(0, time) : 0
    batch(() => {
      currentTime.set(position)
      publish({ ...metadata, duration: Number.isFinite(duration) && duration >= 0 ? duration : null }, position)
    })
    const active = current.status === "loading" || current.status === "playing" || current.status === "buffering" || current.seeking
    if (!active || disposed) {
      clearTimeout(timer)
      timer = undefined
    } else if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined
        try { refresh(player) } catch (cause) { reportError(cause) }
      }, 100)
      timer.unref()
    }
  }

  function command(action: (player: NativeAudioPlayer) => void): void {
    if (disposed) throw new Error("The audio player has been disposed.")
    if (pending) {
      pending.push(action)
      return
    }
    if (!backend) throw new Error(current.error ?? "The audio player could not open the source.")
    action(backend)
    refresh(backend)
  }

  function releaseBackend(): void {
    pending = undefined
    clearTimeout(timer)
    timer = undefined
    const player = backend
    backend = undefined
    player?.dispose()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    events.dispose()
    releaseBackend()
  }

  function attach(player: NativeAudioPlayer): void {
    backend = player
    if (volume !== undefined) player.setVolume(volume)
    if (muted !== undefined) player.setMuted(muted)
    if (playbackRate !== undefined) player.setPlaybackRate(playbackRate)
    if (loop !== undefined) player.setLoop(loop)
    const queued = pending
    pending = undefined
    if (queued) for (const action of queued) action(player)
    refresh(player)
  }

  if (source instanceof Blob) {
    pending = []
    void source.arrayBuffer().then(buffer => {
      if (!disposed) attach(addon.createAudioPlayerFromWave(new Uint8Array(buffer)))
    }).catch(cause => {
      if (disposed) return
      try { releaseBackend() } finally { reportError(cause) }
    })
  } else {
    try {
      attach(source instanceof Uint8Array ? addon.createAudioPlayerFromWave(source) : addon.createAudioPlayer(audioURL(source)))
    } catch (error) {
      dispose()
      throw error
    }
  }

  return {
    state, currentTime, on: events.on, dispose,
    play: () => command(player => {
      if (current.status === "ended") player.seek(0)
      player.play()
    }),
    pause: () => command(player => player.pause()),
    seek: seconds => command(player => {
      player.seek(Math.min(seconds, current.duration ?? Infinity))
      seekPending = true
    }),
    setVolume: level => command(player => player.setVolume(level)),
    setMuted: mute => command(player => player.setMuted(mute)),
    setPlaybackRate: rate => command(player => player.setPlaybackRate(rate)),
    setLoop: enabled => command(player => player.setLoop(enabled)),
  }
}
