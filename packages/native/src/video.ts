import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import {
  batch, signal, untracked,
  type VideoHost, type VideoPlayer, type VideoPlayerEvents, type VideoPlayerOptions, type VideoSource, type VideoState, type VideoStatus,
} from "@sunglint/ui"
import {
  clampSeekSeconds, clampVolume, createVideoEvents, fitImage, sameVideoState, validatePlaybackRate,
  type CachedTexture, type PaintImage,
} from "@sunglint/ui/host"
import type { NativeTextureRegions, WindowAddon } from "./gpu/addon"

export interface NativeVideoFrame {
  readonly width: number
  readonly height: number
  readonly pixels: Uint8Array
}

export interface NativeVideoSnapshot {
  readonly status: Exclude<VideoStatus, "idle">
  readonly currentTime: number
  readonly duration: number
  readonly width: number
  readonly height: number
  readonly volume: number
  readonly muted: boolean
  readonly playbackRate: number
  readonly loop: boolean
  readonly seeking: boolean
  readonly error?: string
}

export interface NativeVideoPlayer {
  play(): void
  pause(): void
  seek(seconds: number): void
  setVolume(volume: number): void
  setMuted(muted: boolean): void
  setPlaybackRate(rate: number): void
  setLoop(loop: boolean): void
  snapshot(): NativeVideoSnapshot
  copyFrame(): NativeVideoFrame | null
  dispose(): void
}

export interface NativeVideoTextureTarget {
  readonly maxTextureDimension2D?: number
  readonly textureRegions?: Pick<NativeTextureRegions, "createTexture" | "writeTexture">
  uploadTexture(width: number, height: number, pixels: Uint8Array): number
  releaseTexture(id: number): void
}

export interface NativeVideoHost extends VideoHost {
  dispose(): void
}

const activeFramePollMs = 16
const idleLoadPollMs = 80

function videoUrl(source: VideoSource): string {
  if (typeof source !== "string" && !(source instanceof URL)) {
    throw new TypeError("Video sources must be local files, HTTP(S) URLs, or Blobs.")
  }
  if (source === "") throw new TypeError("A video source is required.")
  const url = source instanceof URL ? source : !isAbsolute(source) && URL.canParse(source)
    ? new URL(source) : pathToFileURL(source)
  if (url.protocol !== "file:" && url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("Video sources must be local files or HTTP(S) URLs.")
  }
  return url.href
}

function extensionForMime(mime: string): string {
  const lower = mime.toLowerCase()
  if (lower.includes("webm")) return ".webm"
  if (lower.includes("quicktime") || lower.includes("mov")) return ".mov"
  if (lower.includes("ogg")) return ".ogv"
  return ".mp4"
}

export function createNativeVideoHost(
  addon: Pick<WindowAddon, "createVideoPlayer">,
  getPresenter: () => NativeVideoTextureTarget | undefined,
): NativeVideoHost {
  const activePlayers = new Set<{ dispose(): void }>()

  function createPlayer(source: VideoSource, options: VideoPlayerOptions = {}): VideoPlayer {
    const initialVolume = options.volume !== undefined ? clampVolume(options.volume) : 1
    const initialRate = options.playbackRate !== undefined ? validatePlaybackRate(options.playbackRate) : 1
    const initialMuted = options.muted === true
    const initialLoop = options.loop === true

    const events = createVideoEvents<VideoPlayerEvents>()
    const stateSignal = signal<VideoState>({
      status: "loading",
      duration: null,
      width: 0,
      height: 0,
      volume: initialVolume,
      muted: initialMuted,
      playbackRate: initialRate,
      loop: initialLoop,
      seeking: false,
    })
    const timeSignal = signal(0)
    const frameRevisionSignal = signal(0)

    let backend: NativeVideoPlayer | undefined
    let disposed = false
    let readyFired = false
    let desiredPlay = options.autoplay === true
    let desiredVolume = initialVolume
    let desiredMuted = initialMuted
    let desiredRate = initialRate
    let desiredLoop = initialLoop
    let pendingSeek: number | undefined
    let pollTimer: ReturnType<typeof setTimeout> | undefined
    let tempDir: string | undefined

    let latestFrame: NativeVideoFrame | undefined
    let decodedRevision = 0
    let uploadedRevision = -1
    let texture: CachedTexture | undefined
    let textureWidth = 0
    let textureHeight = 0

    function clearTimer(): void {
      if (pollTimer !== undefined) clearTimeout(pollTimer)
      pollTimer = undefined
    }

    function releaseGpuTexture(): void {
      if (texture) {
        try { getPresenter()?.releaseTexture(texture.id) } catch {}
        texture = undefined
      }
      textureWidth = 0
      textureHeight = 0
      uploadedRevision = -1
    }

    function fail(error: unknown): void {
      if (disposed) return
      clearTimer()
      const err = error instanceof Error ? error : new Error(String(error))
      const prev = untracked(() => stateSignal.get())
      const next: VideoState = { ...prev, status: "error", seeking: false, error: err.message }
      if (!sameVideoState(prev, next)) stateSignal.set(next)
      events.emit("error", err)
    }

    function applyInitialOptions(player: NativeVideoPlayer): void {
      player.setVolume(desiredVolume)
      player.setMuted(desiredMuted)
      player.setPlaybackRate(desiredRate)
      player.setLoop(desiredLoop)
      if (pendingSeek !== undefined) {
        player.seek(pendingSeek)
        pendingSeek = undefined
      }
      if (desiredPlay) player.play()
    }

    function schedulePoll(status: VideoStatus, seeking: boolean): void {
      clearTimer()
      if (disposed || !backend) return
      if (status === "error" || status === "ended") return
      if (status === "paused" && !seeking && latestFrame !== undefined) return
      const delay = status === "playing" ? activeFramePollMs : idleLoadPollMs
      pollTimer = setTimeout(() => {
        pollTimer = undefined
        poll()
      }, delay)
      pollTimer.unref?.()
    }

    function poll(): void {
      if (disposed || !backend) return
      try {
        const snap = backend.snapshot()
        const prev = untracked(() => stateSignal.get())
        const duration = Number.isFinite(snap.duration) && snap.duration >= 0 ? snap.duration : null
        const nextTime = Number.isFinite(snap.currentTime) && snap.currentTime >= 0 ? snap.currentTime : 0
        const frame = backend.copyFrame()
        const width = frame?.width || (snap.width > 0 ? snap.width : prev.width)
        const height = frame?.height || (snap.height > 0 ? snap.height : prev.height)
        const next: VideoState = {
          status: snap.status,
          duration,
          width,
          height,
          volume: snap.volume,
          muted: snap.muted,
          playbackRate: snap.playbackRate,
          loop: snap.loop,
          seeking: snap.seeking,
          ...(snap.error ? { error: snap.error } : {}),
        }
        batch(() => {
          if (!sameVideoState(prev, next)) stateSignal.set(next)
          if (untracked(() => timeSignal.get()) !== nextTime) timeSignal.set(nextTime)
          if (frame) {
            latestFrame = frame
            decodedRevision++
            frameRevisionSignal.set(decodedRevision)
          }
        })
        const payload = { state: next, currentTime: nextTime }
        if (!readyFired && next.status !== "loading" && next.status !== "error") {
          readyFired = true
          events.emit("ready", payload)
        }
        if (prev.seeking && !next.seeking && next.status !== "error") {
          events.emit("seeked", payload)
        }
        if (prev.status !== next.status) {
          if (next.status === "playing") events.emit("playing", payload)
          else if (next.status === "paused" && readyFired && prev.status !== "loading") events.emit("pause", payload)
          else if (next.status === "buffering") events.emit("buffering", payload)
          else if (next.status === "ended") events.emit("ended", payload)
          else if (next.status === "error") events.emit("error", new Error(next.error ?? "Native video playback failed."))
        }
        schedulePoll(next.status, next.seeking)
      } catch (error) {
        fail(error)
      }
    }

    function openUrl(url: string): void {
      if (disposed) return
      const createNative = addon.createVideoPlayer
      if (!createNative) {
        fail(new Error("Native video playback requires a rebuilt @sunglint/native addon with createVideoPlayer."))
        return
      }
      try {
        const player = createNative(url)
        backend = player
        applyInitialOptions(player)
        poll()
      } catch (error) {
        fail(error)
      }
    }

    function uploadFrameIfNeeded(): CachedTexture | "loading" | "error" {
      const st = untracked(() => stateSignal.get())
      if (disposed || st.status === "error") return "error"
      const frame = latestFrame
      if (!frame || frame.width <= 0 || frame.height <= 0) return "loading"
      const presenter = getPresenter()
      if (!presenter) return "loading"
      if (uploadedRevision === decodedRevision && texture) return texture
      const regions = presenter.textureRegions
      if (regions) {
        if (!texture || textureWidth !== frame.width || textureHeight !== frame.height) {
          releaseGpuTexture()
          const id = regions.createTexture(frame.width, frame.height, 1)
          texture = { id, references: 0 }
          textureWidth = frame.width
          textureHeight = frame.height
        }
        regions.writeTexture(texture.id, 0, 0, frame.width, frame.height, frame.pixels, 0)
      } else {
        releaseGpuTexture()
        const id = presenter.uploadTexture(frame.width, frame.height, frame.pixels)
        texture = { id, references: 0 }
        textureWidth = frame.width
        textureHeight = frame.height
      }
      uploadedRevision = decodedRevision
      return texture
    }

    const image: PaintImage = {
      vector: false,
      references: 0,
      acquire(box, fit) {
        const result = uploadFrameIfNeeded()
        if (typeof result === "string") return result
        result.references++
        const width = latestFrame?.width || textureWidth
        const height = latestFrame?.height || textureHeight
        return { ...fitImage(box, { width, height }, fit), texture: result }
      },
    }

    if (source instanceof Blob) {
      void source.arrayBuffer().then(buffer => {
        if (disposed) return
        try {
          tempDir = mkdtempSync(join(tmpdir(), "sunglint-video-"))
          const file = join(tempDir, "media" + extensionForMime(source.type))
          writeFileSync(file, new Uint8Array(buffer))
          openUrl(pathToFileURL(file).href)
        } catch (error) {
          fail(error)
        }
      }, fail)
    } else {
      openUrl(videoUrl(source))
    }

    const handle = {
      dispose() {
        if (disposed) return
        disposed = true
        activePlayers.delete(handle)
        clearTimer()
        const current = backend
        backend = undefined
        if (current) {
          try { current.dispose() } catch {}
        }
        releaseGpuTexture()
        latestFrame = undefined
        if (tempDir) {
          try { rmSync(tempDir, { recursive: true, force: true }) } catch {}
          tempDir = undefined
        }
        events.clear()
      },
    }
    activePlayers.add(handle)

    return {
      state: stateSignal,
      currentTime: timeSignal,
      frameRevision: frameRevisionSignal,
      image,
      on: (event, listener) => events.on(event, listener),
      play() {
        if (disposed) return
        desiredPlay = true
        if (!backend) return
        try {
          backend.play()
          poll()
        } catch (error) {
          fail(error)
        }
      },
      pause() {
        if (disposed) return
        desiredPlay = false
        if (!backend) return
        try {
          backend.pause()
          poll()
        } catch (error) {
          fail(error)
        }
      },
      seek(seconds: number) {
        if (disposed) return
        const target = clampSeekSeconds(seconds)
        if (!backend) {
          pendingSeek = target
          return
        }
        try {
          backend.seek(target)
          poll()
        } catch (error) {
          fail(error)
        }
      },
      setVolume(volume: number) {
        if (disposed) return
        desiredVolume = clampVolume(volume)
        if (!backend) return
        try {
          backend.setVolume(desiredVolume)
          poll()
        } catch (error) {
          fail(error)
        }
      },
      setMuted(muted: boolean) {
        if (disposed) return
        desiredMuted = Boolean(muted)
        if (!backend) return
        try {
          backend.setMuted(desiredMuted)
          poll()
        } catch (error) {
          fail(error)
        }
      },
      setPlaybackRate(rate: number) {
        if (disposed) return
        desiredRate = validatePlaybackRate(rate)
        if (!backend) return
        try {
          backend.setPlaybackRate(desiredRate)
          poll()
        } catch (error) {
          fail(error)
        }
      },
      setLoop(loop: boolean) {
        if (disposed) return
        desiredLoop = Boolean(loop)
        if (!backend) return
        try {
          backend.setLoop(desiredLoop)
          poll()
        } catch (error) {
          fail(error)
        }
      },
      dispose: () => handle.dispose(),
    }
  }

  return {
    createPlayer,
    dispose() {
      for (const player of [...activePlayers]) player.dispose()
    },
  }
}
