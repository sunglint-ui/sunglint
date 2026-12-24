import type { SizeConstraintProps } from "../layout/values"
import { fitImage } from "../render/image-cache"
import type { CachedTexture, PaintImage } from "../render/resources"
import { createContext, useContext } from "./context"
import { Rect } from "./fine-tree"
import type { ImageFit, ImageSource } from "./image-view"
import { batch, createEffect, getOwner, mergeProps, onCleanup, signal, splitProps, untracked, type ReadonlySignal } from "./reactive"
import { ResourcePolicyContext } from "./resource-policy"
import type { HostNode } from "./tree-nodes"
import type { LayerChildProps, RectProps } from "./views"

/** Local path, HTTP(S) media URL, or host-supported media source object (such as `URL` or `Blob`). */
export type VideoSource = string | object
export type VideoFit = ImageFit
export type VideoStatus = "idle" | "loading" | "paused" | "playing" | "buffering" | "ended" | "error"

export interface VideoState {
  readonly status: VideoStatus
  /** Total media duration in seconds, or null while unknown or live. */
  readonly duration: number | null
  /** Intrinsic video frame width in pixels (0 until metadata loads). */
  readonly width: number
  /** Intrinsic video frame height in pixels (0 until metadata loads). */
  readonly height: number
  readonly volume: number
  readonly muted: boolean
  readonly playbackRate: number
  readonly loop: boolean
  readonly seeking: boolean
  readonly error?: string
}

export interface VideoPlaybackEvent {
  readonly state: VideoState
  readonly currentTime: number
}

export interface VideoPlayerEvents {
  /** Fired at most once when metadata / first frame is ready. */
  ready: VideoPlaybackEvent
  playing: VideoPlaybackEvent
  pause: VideoPlaybackEvent
  buffering: VideoPlaybackEvent
  seeked: VideoPlaybackEvent
  ended: VideoPlaybackEvent
  error: Error
}

export interface VideoPlayerOptions {
  autoplay?: boolean
  volume?: number
  muted?: boolean
  playbackRate?: number
  loop?: boolean
}

export interface VideoEventSource<Events> {
  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void
}

export interface VideoEventBus<Events> extends VideoEventSource<Events> {
  emit<K extends keyof Events>(event: K, payload: Events[K]): void
  clear(): void
}

export function createVideoEvents<Events extends object>(): VideoEventBus<Events> {
  const listeners = new Map<keyof Events, Set<(payload: never) => void>>()
  return {
    on(event, listener) {
      let bucket = listeners.get(event)
      if (!bucket) listeners.set(event, bucket = new Set())
      bucket.add(listener as (payload: never) => void)
      return () => {
        bucket?.delete(listener as (payload: never) => void)
        if (bucket?.size === 0) listeners.delete(event)
      }
    },
    emit(event, payload) {
      const bucket = listeners.get(event)
      if (!bucket) return
      for (const listener of [...bucket]) {
        ;(listener as (value: typeof payload) => void)(payload)
      }
    },
    clear() {
      listeners.clear()
    },
  }
}

/**
 * Decoupled video playback and dynamic GPU frame surface.
 * `<Video>` and `CanvasContext.drawVideo()` sample `image` and observe `frameRevision`,
 * remaining agnostic to whether frames come from HTMLVideoElement, AVPlayer, IMFMediaEngine,
 * or future WebCodecs / camera streams.
 */
export interface VideoPlayer extends VideoEventSource<VideoPlayerEvents> {
  readonly state: ReadonlySignal<VideoState>
  /** Current playback position in seconds. */
  readonly currentTime: ReadonlySignal<number>
  /** Monotonic counter incremented whenever a new decoded video frame is ready to paint. */
  readonly frameRevision: ReadonlySignal<number>
  /** Dynamic GPU texture handle sampled by the scene renderer. */
  readonly image: PaintImage
  play(): void
  pause(): void
  seek(seconds: number): void
  setVolume(volume: number): void
  setMuted(muted: boolean): void
  setPlaybackRate(rate: number): void
  setLoop(loop: boolean): void
  dispose(): void
}

export interface VideoHost {
  createPlayer(source: VideoSource, options?: VideoPlayerOptions): VideoPlayer
}

export const VideoContext = createContext<VideoHost | undefined>(undefined)

export function useVideoHost(): VideoHost {
  const host = useContext(VideoContext)
  if (!host) {
    throw new Error("VideoContext is unavailable. Mount inside @sunglint/web, @sunglint/native, or @sunglint/testing.")
  }
  return host
}

/**
 * Create a platform-backed `VideoPlayer` attached to the active scene's GPU renderer.
 * When called inside a component or reactive root, the player is automatically disposed on cleanup.
 */
export function createVideoPlayer(source: VideoSource, options?: VideoPlayerOptions): VideoPlayer {
  if (useContext(ResourcePolicyContext)?.allows(source) === false) throw new Error("This video source is not allowed here.")
  const player = useVideoHost().createPlayer(source, options)
  if (getOwner()) onCleanup(() => player.dispose())
  return player
}

export function sameVideoState(a: VideoState, b: VideoState): boolean {
  return a.status === b.status &&
    a.duration === b.duration &&
    a.width === b.width &&
    a.height === b.height &&
    a.volume === b.volume &&
    a.muted === b.muted &&
    a.playbackRate === b.playbackRate &&
    a.loop === b.loop &&
    a.seeking === b.seeking &&
    a.error === b.error
}

export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) throw new RangeError("Video volume must be a finite number.")
  return Math.max(0, Math.min(1, volume))
}

export function validatePlaybackRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError("Video playback rate must be a positive finite number.")
  return rate
}

export function clampSeekSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) throw new RangeError("Video seek position must be a finite number.")
  return Math.max(0, seconds)
}

export interface VideoProps extends Pick<RectProps, "class" | "className" | "classList" | "width" | "height" | "grow" | "shrink" | "basis" | "style" | "id" | "layoutRole" | "layoutData" | "anchorRef" |
  "opacity" | "transform" | "transition" | "layoutTransition" | "layoutId" | "visibility" |
  "groupHover" | "groupFocusWithin" | "groupActive" | "groupDisabled" |
  "zIndex" | "pointerEvents" | "cursor">, LayerChildProps, SizeConstraintProps {
  /** Media source (URL, file path, or Blob) for an auto-managed VideoPlayer. */
  src?: VideoSource
  /** Externally managed VideoPlayer instance (takes precedence over `src`). */
  player?: VideoPlayer
  /** How the video frame fits inside its bounds. Defaults to `"contain"`. */
  fit?: VideoFit
  /** Optional poster image drawn while the first video frame is loading. */
  poster?: ImageSource
  /** Start playback automatically when using `src`. */
  autoplay?: boolean
  /** Reactive playback state when controlled declaratively. */
  playing?: boolean
  muted?: boolean
  volume?: number
  playbackRate?: number
  loop?: boolean
  /** Accessible label describing the video. */
  alt?: string
  onReady?: (event: VideoPlaybackEvent) => void
  onEnded?: (event: VideoPlaybackEvent) => void
  onError?: (error: Error) => void
}

export function Video(props: VideoProps): HostNode {
  const [, rest] = splitProps(props, [
    "src", "player", "fit", "poster", "autoplay", "playing", "muted", "volume", "playbackRate", "loop",
    "alt", "onReady", "onEnded", "onError",
  ])
  const host = useContext(VideoContext)
  const policy = useContext(ResourcePolicyContext)
  const activePlayer = signal<VideoPlayer | undefined>(undefined)

  let ownedPlayer: VideoPlayer | undefined
  let ownedSource: VideoSource | undefined
  let unsubEvents: (() => void)[] = []

  function detachEvents(): void {
    for (const unsub of unsubEvents) unsub()
    unsubEvents = []
  }

  function disposeOwned(): void {
    const previous = ownedPlayer
    ownedPlayer = undefined
    ownedSource = undefined
    if (previous) previous.dispose()
  }

  function bindEvents(player: VideoPlayer | undefined): void {
    detachEvents()
    if (!player) return
    unsubEvents.push(
      player.on("ready", event => props.onReady?.(event)),
      player.on("ended", event => props.onEnded?.(event)),
      player.on("error", error => props.onError?.(error)),
    )
  }

  createEffect(() => {
    const external = props.player
    const source = props.src
    if (external) {
      disposeOwned()
      if (untracked(() => activePlayer.get()) !== external) {
        activePlayer.set(external)
        bindEvents(external)
      }
      return
    }
    if (source === undefined || !host || policy?.allows(source) === false) {
      disposeOwned()
      detachEvents()
      activePlayer.set(undefined)
      return
    }
    if (ownedPlayer && ownedSource === source) return
    disposeOwned()
    const created = host.createPlayer(source, untracked(() => ({
      autoplay: props.autoplay ?? props.playing,
      muted: props.muted,
      volume: props.volume,
      playbackRate: props.playbackRate,
      loop: props.loop,
    })))
    ownedPlayer = created
    ownedSource = source
    activePlayer.set(created)
    bindEvents(created)
  })

  createEffect(() => {
    const player = activePlayer.get()
    if (!player) return
    const { playing, muted, volume, playbackRate, loop } = props
    if (muted !== undefined) player.setMuted(muted)
    if (volume !== undefined) player.setVolume(volume)
    if (playbackRate !== undefined) player.setPlaybackRate(playbackRate)
    if (loop !== undefined) player.setLoop(loop)
    if (playing !== undefined) {
      if (playing) player.play()
      else player.pause()
    }
  })

  onCleanup(() => {
    detachEvents()
    disposeOwned()
    activePlayer.set(undefined)
  })

  return Rect(mergeProps(rest, {
    get accessibility() {
      const label = props.alt
      return label ? { role: "img" as const, label } : undefined
    },
    get draw(): RectProps["draw"] {
      const player = activePlayer.get()
      const fit = props.fit ?? "contain"
      const poster = props.poster
      return (canvas, size) => {
        if (!player) {
          if (poster !== undefined) canvas.drawImage(poster, 0, 0, size.width, size.height, fit)
          return
        }
        const status = canvas.drawVideo(player, 0, 0, size.width, size.height, fit)
        if (status !== "ready" && poster !== undefined) {
          canvas.drawImage(poster, 0, 0, size.width, size.height, fit)
        }
      }
    },
  }))
}

export interface MemoryVideoPlayer extends VideoPlayer {
  readonly source: VideoSource
  readonly disposed: boolean
  emitReady(metadata?: { width?: number; height?: number; duration?: number | null }): void
  emitFrame(currentTime?: number): void
  emitBuffering(): void
  emitEnded(): void
  emitError(error: string | Error): void
}

export interface MemoryVideoHost extends VideoHost {
  readonly players: readonly MemoryVideoPlayer[]
  readonly latest: MemoryVideoPlayer | undefined
}

export function createMemoryVideoHost(): MemoryVideoHost {
  let nextTextureId = 10_000
  const players: MemoryVideoPlayer[] = []

  return {
    get players() { return players },
    get latest() { return players.at(-1) },
    createPlayer(source: VideoSource, options: VideoPlayerOptions = {}): MemoryVideoPlayer {
      const events = createVideoEvents<VideoPlayerEvents>()
      const initialVolume = options.volume !== undefined ? clampVolume(options.volume) : 1
      const initialRate = options.playbackRate !== undefined ? validatePlaybackRate(options.playbackRate) : 1
      let disposed = false
      let readyFired = false
      let wantsPlay = options.autoplay === true
      const stateSignal = signal<VideoState>({
        status: "loading",
        duration: null,
        width: 0,
        height: 0,
        volume: initialVolume,
        muted: options.muted === true,
        playbackRate: initialRate,
        loop: options.loop === true,
        seeking: false,
      })
      const timeSignal = signal(0)
      const revisionSignal = signal(0)
      const texture: CachedTexture = { id: ++nextTextureId, references: 0 }

      const image: PaintImage = {
        vector: false,
        references: 0,
        acquire(box, fit) {
          const st = untracked(() => stateSignal.get())
          if (st.status === "error") return "error"
          if (st.width <= 0 || st.height <= 0 || untracked(() => revisionSignal.get()) === 0) return "loading"
          texture.references++
          return { ...fitImage(box, { width: st.width, height: st.height }, fit), texture }
        },
      }

      function updateState(patch: Partial<VideoState>): VideoState {
        const prev = untracked(() => stateSignal.get())
        const next: VideoState = { ...prev, ...patch }
        if (!sameVideoState(prev, next)) stateSignal.set(next)
        return next
      }

      const player: MemoryVideoPlayer = {
        source,
        get disposed() { return disposed },
        state: stateSignal,
        currentTime: timeSignal,
        frameRevision: revisionSignal,
        image,
        on: (event, listener) => events.on(event, listener),
        play() {
          if (disposed) return
          wantsPlay = true
          const st = untracked(() => stateSignal.get())
          if (st.status === "loading" || st.status === "error") return
          const next = updateState({ status: "playing" })
          events.emit("playing", { state: next, currentTime: untracked(() => timeSignal.get()) })
        },
        pause() {
          if (disposed) return
          wantsPlay = false
          const st = untracked(() => stateSignal.get())
          if (st.status === "loading" || st.status === "error") return
          const next = updateState({ status: "paused" })
          events.emit("pause", { state: next, currentTime: untracked(() => timeSignal.get()) })
        },
        seek(seconds: number) {
          if (disposed) return
          const clamped = clampSeekSeconds(seconds)
          const st = untracked(() => stateSignal.get())
          const target = st.duration !== null ? Math.min(clamped, st.duration) : clamped
          batch(() => {
            timeSignal.set(target)
            updateState({ seeking: false, status: st.status === "ended" ? (wantsPlay ? "playing" : "paused") : st.status })
            revisionSignal.set(untracked(() => revisionSignal.get()) + 1)
          })
          events.emit("seeked", { state: untracked(() => stateSignal.get()), currentTime: target })
        },
        setVolume(volume: number) {
          if (disposed) return
          updateState({ volume: clampVolume(volume) })
        },
        setMuted(muted: boolean) {
          if (disposed) return
          updateState({ muted: Boolean(muted) })
        },
        setPlaybackRate(rate: number) {
          if (disposed) return
          updateState({ playbackRate: validatePlaybackRate(rate) })
        },
        setLoop(loop: boolean) {
          if (disposed) return
          updateState({ loop: Boolean(loop) })
        },
        emitReady(metadata = {}) {
          if (disposed) return
          const width = metadata.width ?? 1280
          const height = metadata.height ?? 720
          const duration = metadata.duration === undefined ? 60 : metadata.duration
          const status: VideoStatus = wantsPlay ? "playing" : "paused"
          let next!: VideoState
          batch(() => {
            next = updateState({ status, width, height, duration, error: undefined })
            revisionSignal.set(Math.max(1, untracked(() => revisionSignal.get()) + 1))
          })
          const payload = { state: next, currentTime: untracked(() => timeSignal.get()) }
          if (!readyFired) {
            readyFired = true
            events.emit("ready", payload)
          }
          if (status === "playing") events.emit("playing", payload)
        },
        emitFrame(currentTime?: number) {
          if (disposed) return
          batch(() => {
            if (currentTime !== undefined) timeSignal.set(Math.max(0, currentTime))
            revisionSignal.set(untracked(() => revisionSignal.get()) + 1)
          })
        },
        emitBuffering() {
          if (disposed) return
          const next = updateState({ status: "buffering" })
          events.emit("buffering", { state: next, currentTime: untracked(() => timeSignal.get()) })
        },
        emitEnded() {
          if (disposed) return
          const st = untracked(() => stateSignal.get())
          if (st.loop) {
            batch(() => {
              timeSignal.set(0)
              revisionSignal.set(untracked(() => revisionSignal.get()) + 1)
            })
            return
          }
          wantsPlay = false
          const next = updateState({ status: "ended" })
          events.emit("ended", { state: next, currentTime: untracked(() => timeSignal.get()) })
        },
        emitError(error: string | Error) {
          if (disposed) return
          const err = error instanceof Error ? error : new Error(error)
          wantsPlay = false
          updateState({ status: "error", error: err.message })
          events.emit("error", err)
        },
        dispose() {
          if (disposed) return
          disposed = true
          wantsPlay = false
          events.clear()
        },
      }

      players.push(player)
      return player
    },
  }
}
