import {
  batch, signal, untracked,
  type VideoHost, type VideoPlayer, type VideoPlayerEvents, type VideoPlayerOptions, type VideoSource, type VideoState, type VideoStatus,
} from "@sunglint/ui"
import {
  clampSeekSeconds, clampVolume, createVideoEvents, fitImage, sameVideoState, validatePlaybackRate,
  type CachedTexture, type PaintImage,
} from "@sunglint/ui/host"
import type { TexturePresenter } from "../render/texture-presenter"

export interface WebVideoHost extends VideoHost {
  /** Drop cached GPU texture handles (for example after WebGL context loss/restore). */
  clearTextures(): void
  dispose(): void
}

function resolveVideoUrl(source: VideoSource, baseURI?: string): { url: string; revoke?: () => void } {
  if (source instanceof Blob) {
    const url = URL.createObjectURL(source)
    return { url, revoke: () => URL.revokeObjectURL(url) }
  }
  if (source instanceof URL) return { url: source.href }
  if (typeof source === "string" && source.trim()) {
    try {
      return { url: (baseURI ? new URL(source, baseURI) : new URL(source)).href }
    } catch {
      return { url: source }
    }
  }
  throw new TypeError("A non-empty video source (URL, path, or Blob) is required.")
}

function mediaErrorMessage(video: HTMLVideoElement): string {
  const err = video.error
  if (!err) return "Failed to load or decode video."
  if (err.message) return err.message
  switch (err.code) {
    case 1: return "Video loading aborted."
    case 2: return "Network error while loading video."
    case 3: return "Video decoding error."
    case 4: return "Video format or source is not supported."
    default: return "Failed to load or decode video."
  }
}

export function createWebVideoHost(
  presenter: Pick<TexturePresenter, "maxTextureDimension2D" | "createTexture" | "writeTexture" | "releaseTexture">,
  doc: Document | undefined = globalThis.document,
): WebVideoHost {
  const activePlayers = new Set<{ clearTexture(): void; dispose(): void }>()

  function createPlayer(source: VideoSource, options: VideoPlayerOptions = {}): VideoPlayer {
    if (!doc) throw new Error("Web video playback requires a browser Document.")
    const { url, revoke } = resolveVideoUrl(source, doc.baseURI)
    const video = doc.createElement("video")
    video.playsInline = true
    video.preload = "auto"
    if (/^https?:\/\//i.test(url)) video.crossOrigin = "anonymous"

    const initialVolume = options.volume !== undefined ? clampVolume(options.volume) : 1
    const initialRate = options.playbackRate !== undefined ? validatePlaybackRate(options.playbackRate) : 1
    video.volume = initialVolume
    video.muted = options.muted === true
    video.playbackRate = initialRate
    video.loop = options.loop === true

    const events = createVideoEvents<VideoPlayerEvents>()
    const stateSignal = signal<VideoState>({
      status: "loading",
      duration: null,
      width: 0,
      height: 0,
      volume: initialVolume,
      muted: video.muted,
      playbackRate: initialRate,
      loop: video.loop,
      seeking: false,
    })
    const currentTimeSignal = signal(0)
    const frameRevisionSignal = signal(0)

    let disposed = false
    let readyFired = false
    let decodedRevision = 0
    let uploadedRevision = -1
    let textureWidth = 0
    let textureHeight = 0
    let texture: CachedTexture | undefined
    let frameCallbackId: number | undefined

    function deriveStatus(): VideoStatus {
      if (video.error) return "error"
      if (video.ended) return "ended"
      if (video.readyState < 2) return video.paused ? "loading" : "buffering"
      return video.paused ? "paused" : "playing"
    }

    function syncState(statusOverride?: VideoStatus, errorMessage?: string): VideoState {
      const prev = untracked(() => stateSignal.get())
      const duration = Number.isFinite(video.duration) && video.duration >= 0 ? video.duration : null
      const width = video.videoWidth > 0 ? video.videoWidth : prev.width
      const height = video.videoHeight > 0 ? video.videoHeight : prev.height
      const status = statusOverride ?? deriveStatus()
      const next: VideoState = {
        status,
        duration,
        width,
        height,
        volume: video.volume,
        muted: video.muted,
        playbackRate: video.playbackRate,
        loop: video.loop,
        seeking: video.seeking,
        ...(status === "error" ? { error: errorMessage ?? mediaErrorMessage(video) } : {}),
      }
      const nextTime = Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0
      batch(() => {
        if (!sameVideoState(prev, next)) stateSignal.set(next)
        if (untracked(() => currentTimeSignal.get()) !== nextTime) currentTimeSignal.set(nextTime)
      })
      return next
    }

    function markFrameDirty(): void {
      if (disposed) return
      decodedRevision++
      frameRevisionSignal.set(decodedRevision)
    }

    function scheduleFrameCallback(): void {
      if (disposed || typeof video.requestVideoFrameCallback !== "function" || frameCallbackId !== undefined) return
      frameCallbackId = video.requestVideoFrameCallback((_, metadata) => {
        frameCallbackId = undefined
        if (disposed) return
        batch(() => {
          if (metadata?.mediaTime !== undefined && Number.isFinite(metadata.mediaTime)) {
            currentTimeSignal.set(Math.max(0, metadata.mediaTime))
          } else if (Number.isFinite(video.currentTime)) {
            currentTimeSignal.set(Math.max(0, video.currentTime))
          }
          syncState()
          markFrameDirty()
        })
        if (!video.paused && !video.ended) scheduleFrameCallback()
      })
    }

    function cancelFrameCallback(): void {
      if (frameCallbackId !== undefined && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(frameCallbackId)
      }
      frameCallbackId = undefined
    }

    function releaseGpuTexture(): void {
      if (texture) {
        try { presenter.releaseTexture(texture.id) } catch {}
        texture = undefined
      }
      textureWidth = 0
      textureHeight = 0
      uploadedRevision = -1
    }

    function uploadFrameIfNeeded(): CachedTexture | "loading" | "error" {
      if (disposed || video.error) return "error"
      const vw = video.videoWidth
      const vh = video.videoHeight
      if (video.readyState < 2 || vw <= 0 || vh <= 0) return "loading"
      const maxDim = Math.max(1, presenter.maxTextureDimension2D)
      const scale = Math.min(1, maxDim / Math.max(vw, vh))
      const targetW = Math.max(1, Math.round(vw * scale))
      const targetH = Math.max(1, Math.round(vh * scale))
      if (!texture || textureWidth !== targetW || textureHeight !== targetH) {
        releaseGpuTexture()
        const id = presenter.createTexture(targetW, targetH, 1)
        texture = { id, references: 0 }
        textureWidth = targetW
        textureHeight = targetH
      }
      if (uploadedRevision !== decodedRevision) {
        try {
          presenter.writeTexture(
            texture.id,
            video,
            { x: 0, y: 0, width: targetW, height: targetH },
            0,
            { x: 0, y: 0 },
          )
          uploadedRevision = decodedRevision
        } catch {
          return "error"
        }
      }
      return texture
    }

    const image: PaintImage = {
      vector: false,
      references: 0,
      acquire(box, fit) {
        const result = uploadFrameIfNeeded()
        if (typeof result === "string") return result
        result.references++
        const vw = video.videoWidth || textureWidth
        const vh = video.videoHeight || textureHeight
        return { ...fitImage(box, { width: vw, height: vh }, fit), texture: result }
      },
    }

    const onLoadedData = () => {
      if (disposed) return
      const next = syncState()
      markFrameDirty()
      if (!readyFired && next.status !== "error") {
        readyFired = true
        events.emit("ready", { state: next, currentTime: untracked(() => currentTimeSignal.get()) })
      }
    }
    const onPlaying = () => {
      if (disposed) return
      const next = syncState("playing")
      markFrameDirty()
      scheduleFrameCallback()
      events.emit("playing", { state: next, currentTime: untracked(() => currentTimeSignal.get()) })
    }
    const onPause = () => {
      if (disposed) return
      cancelFrameCallback()
      const next = syncState(video.ended ? "ended" : "paused")
      if (!video.ended) {
        events.emit("pause", { state: next, currentTime: untracked(() => currentTimeSignal.get()) })
      }
    }
    const onWaiting = () => {
      if (disposed) return
      const next = syncState("buffering")
      events.emit("buffering", { state: next, currentTime: untracked(() => currentTimeSignal.get()) })
    }
    const onSeeked = () => {
      if (disposed) return
      const next = syncState()
      markFrameDirty()
      events.emit("seeked", { state: next, currentTime: untracked(() => currentTimeSignal.get()) })
    }
    const onTimeUpdate = () => {
      if (disposed) return
      syncState()
      if (typeof video.requestVideoFrameCallback !== "function") markFrameDirty()
    }
    const onEnded = () => {
      if (disposed) return
      cancelFrameCallback()
      const next = syncState("ended")
      events.emit("ended", { state: next, currentTime: untracked(() => currentTimeSignal.get()) })
    }
    const onError = () => {
      if (disposed) return
      cancelFrameCallback()
      const message = mediaErrorMessage(video)
      syncState("error", message)
      events.emit("error", new Error(message))
    }

    video.addEventListener("loadedmetadata", onLoadedData)
    video.addEventListener("loadeddata", onLoadedData)
    video.addEventListener("playing", onPlaying)
    video.addEventListener("pause", onPause)
    video.addEventListener("waiting", onWaiting)
    video.addEventListener("seeked", onSeeked)
    video.addEventListener("timeupdate", onTimeUpdate)
    video.addEventListener("ended", onEnded)
    video.addEventListener("error", onError)

    video.src = url
    if (options.autoplay) {
      void video.play().catch(err => {
        if (!disposed) {
          const error = err instanceof Error ? err : new Error(String(err))
          events.emit("error", error)
        }
      })
    }

    const handle = {
      clearTexture() {
        texture = undefined
        textureWidth = 0
        textureHeight = 0
        uploadedRevision = -1
        markFrameDirty()
      },
      dispose() {
        if (disposed) return
        disposed = true
        activePlayers.delete(handle)
        cancelFrameCallback()
        video.removeEventListener("loadedmetadata", onLoadedData)
        video.removeEventListener("loadeddata", onLoadedData)
        video.removeEventListener("playing", onPlaying)
        video.removeEventListener("pause", onPause)
        video.removeEventListener("waiting", onWaiting)
        video.removeEventListener("seeked", onSeeked)
        video.removeEventListener("timeupdate", onTimeUpdate)
        video.removeEventListener("ended", onEnded)
        video.removeEventListener("error", onError)
        try {
          video.pause()
          video.removeAttribute("src")
          video.load()
        } catch {}
        revoke?.()
        releaseGpuTexture()
        events.clear()
      },
    }
    activePlayers.add(handle)

    return {
      state: stateSignal,
      currentTime: currentTimeSignal,
      frameRevision: frameRevisionSignal,
      image,
      on: (event, listener) => events.on(event, listener),
      play() {
        if (disposed) return
        void video.play().catch(err => {
          if (!disposed) {
            const error = err instanceof Error ? err : new Error(String(err))
            events.emit("error", error)
          }
        })
      },
      pause() {
        if (disposed) return
        video.pause()
      },
      seek(seconds: number) {
        if (disposed) return
        const target = clampSeekSeconds(seconds)
        video.currentTime = target
        syncState()
      },
      setVolume(volume: number) {
        if (disposed) return
        video.volume = clampVolume(volume)
        syncState()
      },
      setMuted(muted: boolean) {
        if (disposed) return
        video.muted = Boolean(muted)
        syncState()
      },
      setPlaybackRate(rate: number) {
        if (disposed) return
        video.playbackRate = validatePlaybackRate(rate)
        syncState()
      },
      setLoop(loop: boolean) {
        if (disposed) return
        video.loop = Boolean(loop)
        syncState()
      },
      dispose: () => handle.dispose(),
    }
  }

  return {
    createPlayer,
    clearTextures() {
      for (const player of activePlayers) player.clearTexture()
    },
    dispose() {
      for (const player of [...activePlayers]) player.dispose()
    },
  }
}
