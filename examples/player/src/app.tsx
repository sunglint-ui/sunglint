/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, Rect, Row, ScrollView, Show, Spacer, Text, TitleBar, Video, createEffect, createSignal, interact, onCleanup,
  rawColor, useContext,
  type AccessibilityProps, type Child, type DragOverEvent, type DropEvent, type EffectSpec, type KeyInputEvent,
  type PointerInputEvent, type VideoFit, type VideoPlayer, type VideoSource,
} from "@sunglint/ui"
import { VideoContext } from "@sunglint/ui/host"
import {
  HudIconButton, QuickTimeScrubber, drawQuickTimeEmblem, drawQuickTimeGlyph, type QuickTimeGlyph,
} from "./icons"

export type MediaOrigin = "local" | "drop"

export interface PlayerMediaSelection {
  readonly source: VideoSource
  readonly title: string
  readonly origin: MediaOrigin
}

export interface PlaylistItem extends PlayerMediaSelection {
  readonly id: string
}

export interface PlayerAppController {
  openFile(): void
  togglePlay(): void
  seekBy(deltaSeconds: number): void
  toggleMute(): void
  cycleRate(): void
  toggleLoop(): void
  toggleFit(): void
  togglePlaylist(): void
  playNext(): void
  playPrev(): void
}

export interface PlayerAppProps {
  /** Optional initial local video source. */
  readonly initialSource?: VideoSource
  /** Optional display title for `initialSource`. */
  readonly initialTitle?: string
  /** Optional host-specific file picker (native openFileDialog or browser `<input type="file">`). */
  readonly onPickFile?: () => Promise<PlayerMediaSelection | null>
  /** Optional extra trailing title-bar slot. */
  readonly titleBarExtra?: Child
  /** Enable translucent white frosted window surface when hosted in translucent desktop windows. */
  readonly translucent?: boolean
  /** Notifies the host window when frameless QuickTime chrome hides/shows so window controls stay in sync. */
  readonly onChromeVisibilityChange?: (visible: boolean) => void
  /** Expose imperative actions for host menus or tests. */
  readonly onController?: (controller: PlayerAppController) => void
}

const PLAYBACK_RATES = [0.5, 1, 1.25, 1.5, 2] as const
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "webm", "mkv", "avi", "ogv"])
const HUD_IDLE_MS = 2200
const HUD_FLASH_MS = 2200
const HUD_DEFAULT_WIDTH = 496
const HUD_MARGIN_X = 16
const HUD_BOTTOM_MARGIN = 20
const HUD_TOP_CLEARANCE = 56

const LIGHT_GLASS_EFFECT: EffectSpec = {
  name: "glass",
  params: {
    blur: 26,
    refraction: 7,
    vibrancy: 1.4,
    rim: 0.45,
    tint: rawColor("#ffffff8a"),
  },
} as const

/** Format media timestamps as `m:ss` (or `h:mm:ss` for >= 1 hour). */
export function formatMediaTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "0:00"
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const ss = secs < 10 ? `0${secs}` : `${secs}`
  if (hrs > 0) {
    const mm = mins < 10 ? `0${mins}` : `${mins}`
    return `${hrs}:${mm}:${ss}`
  }
  return `${mins}:${ss}`
}

/** Derive a concise human-readable clip name from a local file path. */
export function titleFromSource(source: string): string {
  const trimmed = source.trim()
  if (!trimmed) return "Untitled Video"
  const normalized = trimmed.replaceAll("\\", "/")
  const name = normalized.split("/").filter(Boolean).pop()
  return name || trimmed
}

function isVideoCandidate(name: string, mime?: string): boolean {
  if (mime && mime.toLowerCase().startsWith("video/")) return true
  const ext = name.toLowerCase().split(".").pop()
  return ext !== undefined && VIDEO_EXTENSIONS.has(ext)
}

function dragHasVideoCandidate(event: DragOverEvent): boolean {
  return event.items.some(item => item.kind === "file" || item.type.startsWith("video/"))
}

/** Clean macOS light frosted capsule button for the empty stage and error card. */
function GlassPillButton(props: {
  readonly label: string
  readonly primary?: boolean
  readonly onPress: () => void
}): Child {
  return (
    <Row
      padding={{ left: 18, right: 18, top: 8, bottom: 8 }}
      align="center"
      justify="center"
      cursor="pointer"
      tabIndex={0}
      style={{
        fill: props.primary ? rawColor("#007aff") : rawColor("#ffffffcc"),
        border: {
          width: 1,
          color: props.primary ? rawColor("#0066d6") : rawColor("#0f172a1c"),
        },
        radius: 999,
        shadow: props.primary
          ? [{ color: rawColor("#007aff38"), blur: 14, offsetY: 4 }]
          : [{ color: rawColor("#0f172a14"), blur: 10, offsetY: 2 }],
        hover: {
          fill: props.primary ? rawColor("#006ee6") : rawColor("#ffffffee"),
        },
        pressed: {
          fill: props.primary ? rawColor("#005ec4") : rawColor("#e2e8f0dd"),
        },
      }}
      accessibility={(): AccessibilityProps => ({
        role: "button",
        label: props.label,
        onPress: props.onPress,
      })}
      onClick={props.onPress}
      onKeyDown={(event: KeyInputEvent) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          props.onPress()
        }
      }}
    >
      <Text
        text={props.label}
        accessibility={false}
        color={props.primary ? rawColor("#ffffff") : rawColor("#111318e8")}
        font="500 12.5px system-ui, -apple-system, BlinkMacSystemFont, sans-serif"
      />
    </Row>
  )
}

export function PlayerApp(props: PlayerAppProps): Child {
  const videoHost = useContext(VideoContext)

  const [playlist, setPlaylist] = createSignal<readonly PlaylistItem[]>([])
  const [activeId, setActiveId] = createSignal<string | undefined>(undefined)
  const [playlistOpen, setPlaylistOpen] = createSignal(false)
  const [player, setPlayer] = createSignal<VideoPlayer | undefined>(undefined)
  const [hostError, setHostError] = createSignal<string | undefined>(undefined)
  const [fit, setFit] = createSignal<VideoFit>("contain")
  const [dragActive, setDragActive] = createSignal(false)
  const [scrubbing, setScrubbing] = createSignal(false)
  const [scrubTime, setScrubTime] = createSignal(0)
  const [showRemaining, setShowRemaining] = createSignal(true)
  const [windowHovered, setWindowHovered] = createSignal(false)
  const [hudHovered, setHudHovered] = createSignal(false)
  const [titleBarHovered, setTitleBarHovered] = createSignal(false)
  const [playlistHovered, setPlaylistHovered] = createSignal(false)
  const [pointerIdleHidden, setPointerIdleHidden] = createSignal(false)
  const [interactionFlash, setInteractionFlash] = createSignal(false)
  const [hudOffset, setHudOffset] = createSignal<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 })
  const [draggingHud, setDraggingHud] = createSignal(false)

  let nextItemSeq = 1
  let activePlayer: VideoPlayer | undefined
  let unsubEnded: (() => void) | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let flashTimer: ReturnType<typeof setTimeout> | undefined
  let lastHoverPoint: { x: number; y: number } | undefined
  let lastNotifiedChromeVisible: boolean | undefined
  let stageSize = { width: 880, height: 540 }
  let hudSize = { width: HUD_DEFAULT_WIDTH, height: 78 }
  let hudDragOrigin: { startX: number; startY: number; baseX: number; baseY: number } | undefined

  const clearIdleTimer = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
  }

  const clearFlashTimer = (): void => {
    if (flashTimer !== undefined) {
      clearTimeout(flashTimer)
      flashTimer = undefined
    }
  }

  const activeItem = (): PlaylistItem | undefined => {
    const id = activeId()
    return id ? playlist().find(item => item.id === id) : undefined
  }

  const activeIndex = (): number => {
    const id = activeId()
    return id ? playlist().findIndex(item => item.id === id) : -1
  }

  const currentPlayerState = () => player()?.state.get()
  const playbackError = () => hostError() ?? currentPlayerState()?.error
  const hasControls = () => player() !== undefined

  const isChromeLocked = (): boolean => (
    scrubbing() ||
    draggingHud() ||
    playlistOpen() ||
    dragActive() ||
    playbackError() !== undefined
  )

  const isChromeDirectlyHovered = (): boolean => (
    hudHovered() || titleBarHovered() || playlistHovered()
  )

  const chromeShown = (): boolean => {
    if (!hasControls()) return true
    if (isChromeLocked() || isChromeDirectlyHovered()) return true
    if (windowHovered()) return !pointerIdleHidden()
    return interactionFlash()
  }

  const clampHudOffset = (x: number, y: number): { readonly x: number; readonly y: number } => {
    const halfStageW = Math.max(0, stageSize.width / 2)
    const halfHudW = Math.min(halfStageW, hudSize.width / 2)
    const maxAbsX = Math.max(0, halfStageW - halfHudW - HUD_MARGIN_X)
    const minY = -Math.max(0, stageSize.height - hudSize.height - HUD_BOTTOM_MARGIN - HUD_TOP_CLEARANCE)
    const maxY = Math.max(0, HUD_BOTTOM_MARGIN - 8)
    return {
      x: Math.round(Math.max(-maxAbsX, Math.min(maxAbsX, x))),
      y: Math.round(Math.max(minY, Math.min(maxY, y))),
    }
  }

  const scheduleIdleHide = (): void => {
    clearIdleTimer()
    const st = currentPlayerState()
    if (!st || st.status !== "playing" || !windowHovered() || isChromeLocked() || isChromeDirectlyHovered()) {
      return
    }
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      const latest = currentPlayerState()
      if (latest?.status === "playing" && windowHovered() && !isChromeLocked() && !isChromeDirectlyHovered()) {
        setPointerIdleHidden(true)
      }
    }, HUD_IDLE_MS)
  }

  const triggerInteractionFlash = (): void => {
    clearFlashTimer()
    setPointerIdleHidden(false)
    if (windowHovered()) {
      setInteractionFlash(false)
      scheduleIdleHide()
      return
    }
    setInteractionFlash(true)
    flashTimer = setTimeout(() => {
      flashTimer = undefined
      setInteractionFlash(false)
    }, HUD_FLASH_MS)
  }

  const revealHud = (): void => {
    triggerInteractionFlash()
  }

  const handleWindowHoverWithin = (hovered: boolean): void => {
    setWindowHovered(hovered)
    if (hovered) {
      clearFlashTimer()
      setInteractionFlash(false)
      setPointerIdleHidden(false)
      scheduleIdleHide()
    } else {
      clearIdleTimer()
      clearFlashTimer()
      setInteractionFlash(false)
      setPointerIdleHidden(false)
      lastHoverPoint = undefined
    }
  }

  const handleStageHoverMove = (x: number, y: number): void => {
    if (lastHoverPoint && Math.abs(x - lastHoverPoint.x) < 1 && Math.abs(y - lastHoverPoint.y) < 1) {
      return
    }
    lastHoverPoint = { x, y }
    if (!windowHovered()) setWindowHovered(true)
    setPointerIdleHidden(false)
    scheduleIdleHide()
  }

  createEffect(() => {
    const status = currentPlayerState()?.status
    const hovered = windowHovered()
    const locked = isChromeLocked()
    const direct = isChromeDirectlyHovered()
    if (!hasControls()) {
      clearIdleTimer()
      setPointerIdleHidden(false)
      return
    }
    if (locked || direct) {
      clearIdleTimer()
      setPointerIdleHidden(false)
      return
    }
    if (!hovered) {
      clearIdleTimer()
      return
    }
    if (status === "playing") {
      scheduleIdleHide()
    } else {
      clearIdleTimer()
      setPointerIdleHidden(false)
    }
  })

  createEffect(() => {
    const visible = chromeShown()
    if (visible === lastNotifiedChromeVisible) return
    lastNotifiedChromeVisible = visible
    props.onChromeVisibilityChange?.(visible)
  })

  const disposeActivePlayer = (): void => {
    unsubEnded?.()
    unsubEnded = undefined
    const prev = activePlayer
    activePlayer = undefined
    setPlayer(undefined)
    if (prev) prev.dispose()
  }

  onCleanup(() => {
    clearIdleTimer()
    clearFlashTimer()
    props.onChromeVisibilityChange?.(true)
    disposeActivePlayer()
  })

  const startPlayback = (item: PlaylistItem, autoplay = true): void => {
    setHostError(undefined)
    setScrubbing(false)
    disposeActivePlayer()
    setActiveId(item.id)
    if (!videoHost) {
      setHostError("Video playback host is unavailable in this environment.")
      return
    }
    try {
      const created = videoHost.createPlayer(item.source, { autoplay })
      activePlayer = created
      unsubEnded = created.on("ended", () => {
        if (created.state.get().loop) return
        const list = playlist()
        const idx = list.findIndex(entry => entry.id === item.id)
        const next = idx >= 0 ? list[idx + 1] : undefined
        if (next) startPlayback(next, true)
      })
      setPlayer(created)
      triggerInteractionFlash()
    } catch (error) {
      setHostError(error instanceof Error ? error.message : String(error))
    }
  }

  const enqueueAndPlay = (selections: readonly PlayerMediaSelection[], autoplay = true): void => {
    if (selections.length === 0) return
    const existing = playlist()
    const added: PlaylistItem[] = []
    let firstTarget: PlaylistItem | undefined
    for (const sel of selections) {
      const matched = typeof sel.source === "string"
        ? existing.find(item => item.source === sel.source)
        : undefined
      if (matched) {
        firstTarget ??= matched
      } else {
        const entry: PlaylistItem = { ...sel, id: `clip-${nextItemSeq++}` }
        added.push(entry)
        firstTarget ??= entry
      }
    }
    if (added.length > 0) setPlaylist([...existing, ...added])
    if (firstTarget) startPlayback(firstTarget, autoplay)
  }

  const removePlaylistItem = (id: string): void => {
    const list = playlist()
    const idx = list.findIndex(item => item.id === id)
    if (idx < 0) return
    const nextList = list.filter(item => item.id !== id)
    setPlaylist(nextList)
    if (activeId() === id) {
      const fallback = nextList[idx] ?? nextList[idx - 1]
      if (fallback) startPlayback(fallback, false)
      else {
        disposeActivePlayer()
        setActiveId(undefined)
        setHostError(undefined)
        setHudOffset({ x: 0, y: 0 })
      }
    }
  }

  const clearPlaylist = (): void => {
    disposeActivePlayer()
    setPlaylist([])
    setActiveId(undefined)
    setHostError(undefined)
    setPlaylistOpen(false)
    setHudOffset({ x: 0, y: 0 })
  }

  if (props.initialSource !== undefined) {
    const initialTitle = props.initialTitle ??
      (typeof props.initialSource === "string" ? titleFromSource(props.initialSource) : "Video Clip")
    enqueueAndPlay([{ source: props.initialSource, title: initialTitle, origin: "local" }], false)
  }

  const pickLocalFile = async (): Promise<void> => {
    if (!props.onPickFile) {
      setHostError("Local file picker is unavailable on this host; drag & drop a video file instead.")
      return
    }
    try {
      const picked = await props.onPickFile()
      if (picked) enqueueAndPlay([picked], true)
    } catch (error) {
      setHostError(error instanceof Error ? error.message : String(error))
    }
  }

  const durationSeconds = () => currentPlayerState()?.duration ?? null
  const timelineMax = () => {
    const d = durationSeconds()
    return d !== null && d > 0 ? d : 1
  }
  const currentSeconds = () => {
    const p = player()
    if (!p) return 0
    return scrubbing() ? scrubTime() : p.currentTime.get()
  }

  const trailingTimeLabel = (): string => {
    const d = durationSeconds()
    if (d === null) return "--:--"
    if (showRemaining()) {
      const rem = Math.max(0, d - currentSeconds())
      return `-${formatMediaTime(rem)}`
    }
    return formatMediaTime(d)
  }

  const togglePlay = (): void => {
    const p = player()
    if (!p) return
    revealHud()
    const status = p.state.get().status
    if (status === "playing") {
      p.pause()
      return
    }
    if (status === "ended") p.seek(0)
    p.play()
  }

  const seekBy = (deltaSeconds: number): void => {
    const p = player()
    if (!p) return
    revealHud()
    const max = p.state.get().duration
    const next = Math.max(0, p.currentTime.get() + deltaSeconds)
    p.seek(max !== null ? Math.min(max, next) : next)
  }

  const toggleMute = (): void => {
    const p = player()
    if (!p) return
    revealHud()
    p.setMuted(!p.state.get().muted)
  }

  const cycleRate = (): void => {
    const p = player()
    if (!p) return
    revealHud()
    const current = p.state.get().playbackRate
    const idx = PLAYBACK_RATES.findIndex(r => Math.abs(r - current) < 0.01)
    const nextRate = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length]
    p.setPlaybackRate(nextRate)
  }

  const toggleLoop = (): void => {
    const p = player()
    if (!p) return
    revealHud()
    p.setLoop(!p.state.get().loop)
  }

  const toggleFit = (): void => {
    revealHud()
    setFit(prev => (prev === "contain" ? "cover" : "contain"))
  }

  const togglePlaylist = (): void => {
    revealHud()
    setPlaylistOpen(prev => !prev)
  }

  const playPrev = (): void => {
    const idx = activeIndex()
    if (idx > 0) {
      const target = playlist()[idx - 1]
      if (target) startPlayback(target, true)
    }
  }

  const playNext = (): void => {
    const idx = activeIndex()
    const list = playlist()
    if (idx >= 0 && idx + 1 < list.length) {
      const target = list[idx + 1]
      if (target) startPlayback(target, true)
    }
  }

  props.onController?.({
    openFile: () => { void pickLocalFile() },
    togglePlay,
    seekBy,
    toggleMute,
    cycleRate,
    toggleLoop,
    toggleFit,
    togglePlaylist,
    playNext,
    playPrev,
  })

  const handleRootKeyDown = (event: KeyInputEvent): void => {
    if (!player()) return
    if (event.key === " ") {
      event.preventDefault()
      togglePlay()
    } else if (event.key === "ArrowLeft") {
      event.preventDefault()
      seekBy(-5)
    } else if (event.key === "ArrowRight") {
      event.preventDefault()
      seekBy(5)
    } else if (event.key === "m" || event.key === "M") {
      event.preventDefault()
      toggleMute()
    }
  }

  const handleHudDragPointer = (event: PointerInputEvent): void => {
    if (event.button !== 0) return
    hudSize = { width: event.size.width, height: event.size.height }
    if (event.type === "down") {
      const current = hudOffset()
      hudDragOrigin = {
        startX: event.canvasPosition.x,
        startY: event.canvasPosition.y,
        baseX: current.x,
        baseY: current.y,
      }
      setDraggingHud(true)
    } else if (event.type === "move" && hudDragOrigin) {
      const dx = event.canvasPosition.x - hudDragOrigin.startX
      const dy = event.canvasPosition.y - hudDragOrigin.startY
      setHudOffset(clampHudOffset(hudDragOrigin.baseX + dx, hudDragOrigin.baseY + dy))
    } else if (event.type === "up" || event.type === "cancel") {
      hudDragOrigin = undefined
      setDraggingHud(false)
    }
  }

  const handleStageDragOver = (event: DragOverEvent): void => {
    if (event.phase === "leave") {
      setDragActive(false)
      return
    }
    const ok = dragHasVideoCandidate(event)
    setDragActive(ok)
    if (ok) event.accept("copy")
  }

  const handleStageDrop = (event: DropEvent): void => {
    setDragActive(false)
    const selections: PlayerMediaSelection[] = []
    for (const file of event.files) {
      if (!isVideoCandidate(file.name, file.type) && file.name.includes(".")) continue
      selections.push({
        source: file.path ?? file,
        title: file.name,
        origin: "drop",
      })
    }
    enqueueAndPlay(selections, true)
  }

  const playGlyph = (): QuickTimeGlyph => {
    const status = currentPlayerState()?.status
    if (status === "playing") return "pause"
    if (status === "ended") return "replay"
    return "play"
  }

  const playButtonLabel = (): string => {
    const status = currentPlayerState()?.status
    if (status === "playing") return "Pause"
    if (status === "ended") return "Replay"
    return "Play"
  }

  const volumeGlyph = (): QuickTimeGlyph => {
    const st = currentPlayerState()
    if (!st || st.muted || st.volume <= 0.001) return "volumeMuted"
    return st.volume < 0.5 ? "volumeLow" : "volumeHigh"
  }

  const resolutionLabel = (): string => {
    const st = currentPlayerState()
    if (!st || st.width <= 0 || st.height <= 0) return ""
    return `${st.width}×${st.height}`
  }

  const canPlayPrev = () => activeIndex() > 0
  const canPlayNext = () => {
    const idx = activeIndex()
    return idx >= 0 && idx + 1 < playlist().length
  }

  return (
    <Layers
      grow={1}
      width="100%"
      onKeyDown={handleRootKeyDown}
      onPointerEnter={() => handleWindowHoverWithin(true)}
      onPointerLeave={() => handleWindowHoverWithin(false)}
      onDragOver={handleStageDragOver}
      onDrop={handleStageDrop}
      style={{
        fill: hasControls()
          ? rawColor("#000000")
          : props.translucent
            ? rawColor("#ffffffb8")
            : rawColor("#f6f7fb"),
      }}
    >
      {/* Layer 0: Subtle alabaster empty backdrop (transparent over translucent window vibrancy, cinema black under video) */}
      <Rect
        sizing="matchParent"
        pointerEvents="none"
        style={{
          fill: hasControls()
            ? rawColor("#000000")
            : props.translucent
              ? {
                  kind: "linear-gradient",
                  direction: "bottom",
                  from: rawColor("#ffffff38"),
                  to: rawColor("#f1f5f918"),
                }
              : {
                  kind: "linear-gradient",
                  direction: "bottom",
                  from: rawColor("#ffffff"),
                  to: rawColor("#edf1f7"),
                },
        }}
      />

      {/* Layer 1: Edge-to-edge full-bleed Video surface */}
      <Show when={player() !== undefined}>
        <Col
          sizing="matchParent"
          cursor="pointer"
          onClick={togglePlay}
          interact={interact(target => target.on("pointermove", event => {
            if (event.buttons !== 0) return
            stageSize = { width: event.size.width, height: event.size.height }
            handleStageHoverMove(event.position.x, event.position.y)
          }))}
        >
          <Video
            player={player()}
            fit={fit()}
            width="100%"
            grow={1}
            pointerEvents="none"
            alt={activeItem()?.title ?? "Video frame"}
          />
        </Col>
      </Show>

      {/* Layer 2: Empty frosted white translucent stage */}
      <Show when={activeItem() === undefined && !playbackError()}>
        <Col
          sizing="overlay"
          width="100%"
          height="100%"
          align="center"
          justify="center"
          padding={{ left: 32, right: 32, top: 44, bottom: 24 }}
          gap={18}
        >
          <Rect width={72} height={72} pointerEvents="none" draw={drawQuickTimeEmblem} />
          <Col align="center" gap={6}>
            <Text
              text="Sunglint Video Player"
              align="center"
              color={rawColor("#111318f0")}
              font="600 17px system-ui, -apple-system, BlinkMacSystemFont, sans-serif"
            />
            <Text
              text="Drop a local video file here, or open one from disk."
              align="center"
              maxWidth={340}
              color={rawColor("#11131888")}
              font="400 12.5px system-ui, -apple-system, BlinkMacSystemFont, sans-serif"
              lineHeight={18}
            />
          </Col>
          <Row gap={10} align="center">
            <GlassPillButton label="Open Local File" primary onPress={() => { void pickLocalFile() }} />
          </Row>
        </Col>
      </Show>

      {/* Layer 3: Floating light frosted white QuickTime TitleBar overlay (syncs with window controls) */}
      <Col
        sizing="overlay"
        alignSelf="start"
        width="100%"
        opacity={chromeShown() ? 1 : 0}
        transition={{ opacity: { durationMs: 200, easing: "ease-out" } }}
        pointerEvents={chromeShown() ? "auto" : "none"}
        onPointerEnter={() => setTitleBarHovered(true)}
        onPointerLeave={() => setTitleBarHovered(false)}
        style={hasControls()
          ? {
              fill: rawColor("#ffffffc4"),
              backdropEffect: LIGHT_GLASS_EFFECT,
              borderBottom: { width: 1, color: rawColor("#0f172a12") },
            }
          : {
              fill: rawColor("#00000000"),
            }}
      >
        <TitleBar
          height={44}
          controlsSpacing={10}
          gap={8}
          align="center"
          center={
            <Row align="center" gap={8}>
              <Text
                text={activeItem()?.title ?? "Sunglint Player"}
                maxLines={1}
                overflow="ellipsis"
                maxWidth={360}
                color={rawColor("#111318eb")}
                font="600 13px system-ui, -apple-system, BlinkMacSystemFont, sans-serif"
              />
              <Show when={resolutionLabel().length > 0}>
                <Text
                  text={resolutionLabel()}
                  color={rawColor("#1113187a")}
                  font="500 11px ui-monospace, SFMono-Regular, Menlo, monospace"
                />
              </Show>
            </Row>
          }
          trailing={
            <Row align="center" gap={4}>
              <HudIconButton
                glyph={() => "folder"}
                label={() => "Open File"}
                size={26}
                glyphSize={14}
                onPress={() => { void pickLocalFile() }}
              />
              <HudIconButton
                glyph={() => "playlist"}
                label={() => playlist().length > 0 ? `Playlist (${playlist().length})` : "Playlist"}
                size={26}
                glyphSize={14}
                active={playlistOpen}
                onPress={togglePlaylist}
              />
              {props.titleBarExtra}
            </Row>
          }
        />
      </Col>

      {/* Layer 4: Subtle top-center loading / buffering frosted white glass pill */}
      <Show when={currentPlayerState()?.status === "loading" || currentPlayerState()?.status === "buffering"}>
        <Row sizing="overlay" alignSelf="start" justifySelf="center" padding={{ top: 52 }} pointerEvents="none">
          <Layers
            alignment="center"
            style={{
              fill: rawColor("#ffffffd4"),
              backdropEffect: LIGHT_GLASS_EFFECT,
              border: { width: 1, color: rawColor("#ffffffe6") },
              radius: 999,
              shadow: [{ color: rawColor("#0f172a24"), blur: 18, offsetY: 6 }],
            }}
          >
            <Row padding={{ left: 14, right: 14, top: 6, bottom: 6 }} align="center">
              <Text
                text={currentPlayerState()?.status === "loading" ? "Loading…" : "Buffering…"}
                color={rawColor("#111318e6")}
                font="500 11.5px system-ui, -apple-system, sans-serif"
              />
            </Row>
          </Layers>
        </Row>
      </Show>

      {/* Layer 5: Playback error frosted white glass card */}
      <Show when={playbackError() !== undefined}>
        <Row sizing="overlay" width="100%" height="100%" align="center" justify="center" padding={24}>
          <Layers
            maxWidth={400}
            alignment="topStart"
            style={{
              fill: rawColor("#ffffffdc"),
              backdropEffect: LIGHT_GLASS_EFFECT,
              border: { width: 1, color: rawColor("#ffffffe8") },
              radius: 16,
              shadow: [{ color: rawColor("#0f172a30"), blur: 32, offsetY: 14 }],
            }}
          >
            <Col padding={22} gap={14}>
              <Col gap={5}>
                <Text
                  text="Unable to play media"
                  color={rawColor("#111318f2")}
                  font="600 15px system-ui, -apple-system, sans-serif"
                />
                <Text
                  text={playbackError() ?? ""}
                  color={rawColor("#1113188c")}
                  font="400 12.5px system-ui, -apple-system, sans-serif"
                  lineHeight={18}
                />
              </Col>
              <Row gap={8} justify="end">
                <GlassPillButton label="Open File" onPress={() => { void pickLocalFile() }} />
                <Show when={activeItem() !== undefined}>
                  <GlassPillButton
                    label="Retry"
                    primary
                    onPress={() => {
                      const current = activeItem()
                      if (current) startPlayback(current, true)
                    }}
                  />
                </Show>
              </Row>
            </Col>
          </Layers>
        </Row>
      </Show>

      {/* Layer 6: Drag-and-drop highlight overlay */}
      <Show when={dragActive()}>
        <Row
          sizing="overlay"
          width="100%"
          height="100%"
          align="center"
          justify="center"
          padding={24}
          pointerEvents="none"
          style={{
            fill: rawColor("#007aff16"),
            border: { width: 2, color: rawColor("#007affb8") },
          }}
        >
          <Layers
            alignment="center"
            style={{
              fill: rawColor("#ffffffdc"),
              backdropEffect: LIGHT_GLASS_EFFECT,
              border: { width: 1, color: rawColor("#ffffffef") },
              radius: 999,
              shadow: [{ color: rawColor("#0f172a28"), blur: 24, offsetY: 10 }],
            }}
          >
            <Row padding={{ left: 20, right: 20, top: 10, bottom: 10 }}>
              <Text
                text="Drop video to play"
                color={rawColor("#111318f0")}
                font="600 13.5px system-ui, -apple-system, sans-serif"
              />
            </Row>
          </Layers>
        </Row>
      </Show>

      {/* Layer 7: Floating draggable white translucent Liquid Glass QuickTime HUD capsule */}
      <Show when={hasControls()}>
        <Row
          sizing="overlay"
          alignSelf="end"
          justifySelf="center"
          width="100%"
          maxWidth={512}
          padding={{ left: 16, right: 16, bottom: HUD_BOTTOM_MARGIN }}
          opacity={chromeShown() ? 1 : 0}
          transition={{ opacity: { durationMs: 200, easing: "ease-out" } }}
          pointerEvents={chromeShown() ? "box-none" : "none"}
        >
          <Layers
            width="100%"
            alignment="topStart"
            cursor={draggingHud() ? "grabbing" : "grab"}
            transform={{ translateX: hudOffset().x, translateY: hudOffset().y }}
            onPointerEnter={() => setHudHovered(true)}
            onPointerLeave={() => setHudHovered(false)}
            interact={interact(target => target.on("pointerdown", down => {
              handleHudDragPointer(down)
              const offMove = target.on("pointermove", mv => handleHudDragPointer(mv))
              const finish = (ev: PointerInputEvent) => { offMove(); offUp(); offCancel(); handleHudDragPointer(ev) }
              const offUp = target.on("pointerup", finish)
              const offCancel = target.on("pointercancel", finish)
            }))}
            style={{
              fill: rawColor("#ffffffcc"),
              backdropEffect: LIGHT_GLASS_EFFECT,
              border: { width: 1, color: rawColor("#ffffffe6") },
              radius: 16,
              shadow: [
                { color: rawColor("#0f172a38"), blur: 28, offsetY: 10 },
                { inset: true, color: rawColor("#ffffffaa"), blur: 0, offsetY: 1 },
              ],
            }}
          >
            <Col
              width="100%"
              padding={{ left: 16, right: 14, top: 10, bottom: 10 }}
              gap={7}
            >
            {/* Top row: Volume (left) · Transport (center) · Speed/Loop/Fit (right) */}
            <Row width="100%" align="center">
              <Row width={116} align="center" gap={4}>
                <HudIconButton
                  glyph={volumeGlyph}
                  label={() => currentPlayerState()?.muted ? "Muted" : "Sound"}
                  size={26}
                  glyphSize={15}
                  disabled={() => !hasControls()}
                  onPress={toggleMute}
                />
                <QuickTimeScrubber
                  compact
                  ariaLabel="Volume"
                  width={68}
                  min={0}
                  max={() => 100}
                  step={1}
                  value={() => Math.round((currentPlayerState()?.muted ? 0 : (currentPlayerState()?.volume ?? 1)) * 100)}
                  disabled={() => !hasControls()}
                  onChange={value => {
                    const p = player()
                    if (!p) return
                    p.setMuted(value <= 0)
                    p.setVolume(value / 100)
                  }}
                />
              </Row>

              <Row grow={1} align="center" justify="center" gap={6}>
                <Show when={playlist().length > 1}>
                  <HudIconButton
                    glyph={() => "prev"}
                    label={() => "Prev"}
                    size={28}
                    glyphSize={14}
                    disabled={() => !canPlayPrev()}
                    onPress={playPrev}
                  />
                </Show>
                <HudIconButton
                  glyph={() => "rewind"}
                  label={() => "-10s"}
                  size={28}
                  glyphSize={15}
                  disabled={() => !hasControls()}
                  onPress={() => seekBy(-10)}
                />
                <HudIconButton
                  prominent
                  glyph={playGlyph}
                  label={playButtonLabel}
                  size={36}
                  glyphSize={19}
                  disabled={() => !hasControls()}
                  onPress={togglePlay}
                />
                <HudIconButton
                  glyph={() => "forward"}
                  label={() => "+10s"}
                  size={28}
                  glyphSize={15}
                  disabled={() => !hasControls()}
                  onPress={() => seekBy(10)}
                />
                <Show when={playlist().length > 1}>
                  <HudIconButton
                    glyph={() => "next"}
                    label={() => "Next"}
                    size={28}
                    glyphSize={14}
                    disabled={() => !canPlayNext()}
                    onPress={playNext}
                  />
                </Show>
              </Row>

              <Row width={116} align="center" justify="end" gap={2}>
                <Row
                  height={24}
                  padding={{ left: 7, right: 7 }}
                  align="center"
                  justify="center"
                  cursor="pointer"
                  tabIndex={0}
                  style={{
                    fill: rawColor("#0f172a10"),
                    radius: 999,
                    hover: { fill: rawColor("#0f172a1c") },
                    pressed: { fill: rawColor("#0f172a28") },
                  }}
                  accessibility={(): AccessibilityProps => ({
                    role: "button",
                    label: `${currentPlayerState()?.playbackRate ?? 1}x`,
                    disabled: !hasControls(),
                    onPress: cycleRate,
                  })}
                  onClick={cycleRate}
                  onKeyDown={(event: KeyInputEvent) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault()
                      cycleRate()
                    }
                  }}
                >
                  <Text
                    text={`${currentPlayerState()?.playbackRate ?? 1}x`}
                    accessibility={false}
                    color={rawColor("#111318dc")}
                    font="600 11px ui-monospace, SFMono-Regular, Menlo, monospace"
                  />
                </Row>
                <HudIconButton
                  glyph={() => "loop"}
                  label={() => currentPlayerState()?.loop ? "Loop: On" : "Loop"}
                  size={26}
                  glyphSize={14}
                  active={() => currentPlayerState()?.loop === true}
                  disabled={() => !hasControls()}
                  onPress={toggleLoop}
                />
                <HudIconButton
                  glyph={() => fit() === "contain" ? "fitContain" : "fitCover"}
                  label={() => fit() === "contain" ? "Contain" : "Cover"}
                  size={26}
                  glyphSize={14}
                  onPress={toggleFit}
                />
              </Row>
            </Row>

            {/* Bottom row: Elapsed · QuickTime Scrubber · Remaining */}
            <Row width="100%" align="center" gap={8}>
              <Text
                text={formatMediaTime(currentSeconds())}
                width={38}
                color={rawColor("#111318b8")}
                font="500 11px ui-monospace, SFMono-Regular, Menlo, monospace"
                tabularNums
              />
              <QuickTimeScrubber
                ariaLabel="Playback position"
                grow={1}
                min={0}
                max={timelineMax}
                step={0.1}
                value={() => Math.min(timelineMax(), Math.max(0, currentSeconds()))}
                disabled={() => !hasControls() || durationSeconds() === null || durationSeconds() === 0}
                onChange={value => {
                  if (!hasControls()) return
                  setScrubbing(true)
                  setScrubTime(value)
                }}
                onCommit={value => {
                  const p = player()
                  setScrubbing(false)
                  p?.seek(value)
                }}
              />
              <Row
                width={44}
                justify="end"
                cursor="pointer"
                onClick={() => setShowRemaining(prev => !prev)}
              >
                <Text
                  text={trailingTimeLabel()}
                  align="end"
                  color={rawColor("#11131888")}
                  font="500 11px ui-monospace, SFMono-Regular, Menlo, monospace"
                  tabularNums
                />
              </Row>
            </Row>
            </Col>
          </Layers>
        </Row>
      </Show>

      {/* Layer 8: Floating white translucent Liquid Glass Playlist Popover */}
      <Show when={playlistOpen()}>
        <Col
          sizing="overlay"
          alignSelf="start"
          justifySelf="end"
          padding={{ top: 50, right: 14 }}
          width={284}
          pointerEvents="box-none"
        >
          <Layers
            width="100%"
            maxHeight={340}
            alignment="topStart"
            onPointerEnter={() => setPlaylistHovered(true)}
            onPointerLeave={() => setPlaylistHovered(false)}
            style={{
              fill: rawColor("#ffffffd8"),
              backdropEffect: LIGHT_GLASS_EFFECT,
              border: { width: 1, color: rawColor("#ffffffec") },
              radius: 14,
              shadow: [
                { color: rawColor("#0f172a30"), blur: 28, offsetY: 12 },
                { inset: true, color: rawColor("#ffffffb5"), blur: 0, offsetY: 1 },
              ],
            }}
          >
            <Col width="100%" maxHeight={340}>
            <Row
              width="100%"
              padding={{ left: 14, right: 10, top: 10, bottom: 9 }}
              align="center"
              gap={6}
              style={{ borderBottom: { width: 1, color: rawColor("#0f172a12") } }}
            >
              <Text
                text="Up Next"
                color={rawColor("#111318f0")}
                font="600 12px system-ui, -apple-system, sans-serif"
              />
              <Show when={playlist().length > 0}>
                <Text
                  text={`${playlist().length}`}
                  color={rawColor("#11131870")}
                  font="500 11px ui-monospace, SFMono-Regular, Menlo, monospace"
                />
              </Show>
              <Spacer />
              <Row
                padding={{ left: 8, right: 8, top: 3, bottom: 3 }}
                cursor="pointer"
                style={{
                  fill: rawColor("#0f172a0e"),
                  radius: 6,
                  hover: { fill: rawColor("#0f172a18") },
                }}
                accessibility={(): AccessibilityProps => ({
                  role: "button",
                  label: "+ Add",
                  onPress: () => { void pickLocalFile() },
                })}
                onClick={() => { void pickLocalFile() }}
              >
                <Text
                  text="+ Add"
                  accessibility={false}
                  color={rawColor("#111318d8")}
                  font="500 11px system-ui, -apple-system, sans-serif"
                />
              </Row>
              <Show when={playlist().length > 0}>
                <Row
                  padding={{ left: 7, right: 7, top: 3, bottom: 3 }}
                  cursor="pointer"
                  style={{
                    fill: rawColor("#00000000"),
                    radius: 6,
                    hover: { fill: rawColor("#0f172a12") },
                  }}
                  accessibility={(): AccessibilityProps => ({
                    role: "button",
                    label: "Clear",
                    onPress: clearPlaylist,
                  })}
                  onClick={clearPlaylist}
                >
                  <Text
                    text="Clear"
                    accessibility={false}
                    color={rawColor("#11131888")}
                    font="500 11px system-ui, -apple-system, sans-serif"
                  />
                </Row>
              </Show>
            </Row>

            <Show when={playlist().length === 0}>
              <Col width="100%" align="center" justify="center" padding={22} gap={5}>
                <Text
                  text="No videos queued"
                  color={rawColor("#111318cc")}
                  font="500 12px system-ui, -apple-system, sans-serif"
                />
                <Text
                  text="Drop clips onto the window or click + Add."
                  align="center"
                  color={rawColor("#11131870")}
                  font="400 11px system-ui, -apple-system, sans-serif"
                />
              </Col>
            </Show>

            <Show when={playlist().length > 0}>
              <ScrollView width="100%" maxHeight={280} axis="vertical" padding={{ left: 6, right: 6, top: 6, bottom: 6 }}>
                <Col width="100%" gap={2}>
                  <For each={playlist()} itemKey={item => item.id}>
                    {(item, idx) => {
                      const isActive = () => activeId() === item.id
                      return (
                        <Row
                          width="100%"
                          padding={{ left: 10, right: 6, top: 7, bottom: 7 }}
                          align="center"
                          gap={8}
                          cursor="pointer"
                          style={{
                            fill: isActive() ? rawColor("#007aff16") : rawColor("#00000000"),
                            radius: 9,
                            hover: { fill: isActive() ? rawColor("#007aff22") : rawColor("#0f172a0c") },
                          }}
                          onClick={() => {
                            if (activeId() !== item.id) startPlayback(item, true)
                          }}
                        >
                          <Text
                            text={idx() + 1 < 10 ? `0${idx() + 1}` : `${idx() + 1}`}
                            width={18}
                            color={isActive() ? rawColor("#007aff") : rawColor("#11131860")}
                            font="500 11px ui-monospace, SFMono-Regular, Menlo, monospace"
                          />
                          <Col grow={1} gap={1}>
                            <Text
                              text={item.title}
                              maxLines={1}
                              overflow="ellipsis"
                              color={isActive() ? rawColor("#111318f5") : rawColor("#111318cc")}
                              font={isActive()
                                ? "600 12px system-ui, -apple-system, sans-serif"
                                : "400 12px system-ui, -apple-system, sans-serif"}
                            />
                            <Text
                              text={isActive() ? "Now Playing" : "Local File"}
                              color={isActive() ? rawColor("#007affcc") : rawColor("#11131866")}
                              font="400 10.5px system-ui, -apple-system, sans-serif"
                            />
                          </Col>
                          <Rect
                            width={22}
                            height={22}
                            cursor="pointer"
                            style={{
                              fill: rawColor("#00000000"),
                              radius: 11,
                              hover: { fill: rawColor("#0f172a16") },
                            }}
                            accessibility={(): AccessibilityProps => ({
                              role: "button",
                              label: `Remove ${item.title}`,
                              onPress: () => removePlaylistItem(item.id),
                            })}
                            onClick={event => {
                              event.stopPropagation()
                              removePlaylistItem(item.id)
                            }}
                            draw={(canvas, size) => {
                              const ox = (size.width - 12) / 2
                              const oy = (size.height - 12) / 2
                              canvas.drawVector(ox, oy, 12, 12, vec => {
                                drawQuickTimeGlyph(vec, { width: 12, height: 12 }, "close", rawColor("#11131880"))
                              })
                            }}
                          />
                        </Row>
                      )
                    }}
                  </For>
                </Col>
              </ScrollView>
            </Show>
            </Col>
          </Layers>
        </Col>
      </Show>
    </Layers>
  )
}
