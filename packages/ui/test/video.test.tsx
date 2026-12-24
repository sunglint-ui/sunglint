import { recordText, mark } from "./glyph-fixture"
/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { Canvas, Col, Text, Video, createSignal, createVideoPlayer, type VideoPlaybackEvent } from "../src"
import {
  ResourcePolicyContext, VideoContext, createMemoryVideoHost, createScene, type FrameStats, type ImageTextures, type LineTextures,
  type PaintImage, type SceneInput, type ScenePresenter, type UploadStats,
} from "../src/host"
import { testDark as darkTheme } from "./themes"

const noop = () => {}
const testText = {
  clearCache: noop,
  measureText: (_font: string, value: string) => value.length * 8,
  wrapEditorText: () => { throw new Error("Unexpected wrapEditorText") },
  prepareText: (_font: string, value: string) => ({
    width: value.length * 8,
    height: 16,
    lineHeight: 16,
    lines: [{ text: value, width: value.length * 8 }],
  }),
  prepareParagraph: () => { throw new Error("Unexpected prepareParagraph") },
} as any

const emptyStats: UploadStats = {
  orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0,
}

function mountVideoScene(view: () => any) {
  let pending: ((now: number) => void) | undefined
  let lastFrame: FrameStats | undefined
  let imageCalls = 0
  let renderCount = 0
  const video = createMemoryVideoHost()
  const placeholder: PaintImage = {
    vector: false,
    references: 0,
    acquire(box) {
      return { box, texture: { id: 1, references: 1 } }
    },
  }
  const presenter: ScenePresenter = {
    render() {
      renderCount++
      return emptyStats
    },
    dispose() {},
  }
  const lineTextures: LineTextures = {
    ...recordText(() => ({ id: 2, references: 1, x: 0, width: 10, height: 14 })),
    emitParagraph: (target, line, _fragments, x) => mark(target, { id: 2, references: 1, x: 0, width: 10, height: 14 }, x, line.y),
    prune() {},
    dispose() {},
  }
  const imageTextures: ImageTextures = {
    image() {
      imageCalls++
      return placeholder
    },
    svg: () => placeholder,
    vector: () => placeholder,
    prune() {},
    dispose() {},
  }
  const input = {
    pointer: { reconcile: noop, dispose: noop },
    focus: { register: () => ({ focus: noop, blur: noop, focused: false }), hasTarget: () => false, remove: noop, reconcile: noop, dispose: noop },
    viewHost: () => ({
      text: testText,
      clientBounds: () => ({ x: 0, y: 0, width: 640, height: 360 }),
      registerFocus: () => () => {},
      isFocused: () => false,
    }),
    openLink() {},
  } as unknown as SceneInput

  const scene = createScene({
    viewport: () => ({ width: 640, height: 360, scale: 1 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    presenter,
    text: testText,
    lineTextures,
    imageTextures,
    connectInput: () => input,
    theme: { get: () => darkTheme },
    onFrame(stats) { lastFrame = stats },
    onError(err) { throw err },
  })
  scene.update(() => (
    <VideoContext.Provider value={video}>
      {view()}
    </VideoContext.Provider>
  ))

  function flush(now = 0): boolean {
    const cb = pending
    pending = undefined
    cb?.(now)
    return cb !== undefined
  }

  function flushAll(): void {
    for (let i = 0; i < 20 && pending; i++) flush(i * 16)
  }

  flushAll()
  return {
    scene,
    video,
    flushAll,
    get lastFrame() { return lastFrame },
    get imageCalls() { return imageCalls },
    get renderCount() { return renderCount },
  }
}

test("<Video> manages player lifecycle, poster fallback, zero-layout frame repaints, and reactive controls", () => {
  const [src, setSrc] = createSignal("https://example.com/clip-a.mp4")
  const [playing, setPlaying] = createSignal(true)
  const [muted, setMuted] = createSignal(true)
  const [volume, setVolume] = createSignal(0.5)
  const readyEvents: VideoPlaybackEvent[] = []
  const endedEvents: VideoPlaybackEvent[] = []
  const errors: Error[] = []

  const host = mountVideoScene(() => (
    <Video
      src={src()}
      poster="poster.png"
      width={640}
      height={360}
      fit="cover"
      playing={playing()}
      muted={muted()}
      volume={volume()}
      alt="Intro clip"
      onReady={e => readyEvents.push(e)}
      onEnded={e => endedEvents.push(e)}
      onError={e => errors.push(e)}
    />
  ))

  try {
    const firstPlayer = host.video.latest!
    expect(firstPlayer).toBeDefined()
    expect(firstPlayer.source).toBe("https://example.com/clip-a.mp4")
    expect(firstPlayer.state.get().status).toBe("loading")
    expect(firstPlayer.state.get().muted).toBe(true)
    expect(firstPlayer.state.get().volume).toBe(0.5)
    // Poster drawn while first frame is still loading
    expect(host.imageCalls).toBeGreaterThan(0)

    firstPlayer.emitReady({ width: 1920, height: 1080, duration: 120 })
    host.flushAll()
    expect(readyEvents).toHaveLength(1)
    expect(firstPlayer.state.get().status).toBe("playing")
    expect(firstPlayer.state.get().width).toBe(1920)

    // Subsequent decoded frames repaint without running a layout pass!
    const rendersBefore = host.renderCount
    firstPlayer.emitFrame(1.5)
    host.flushAll()
    expect(host.renderCount).toBe(rendersBefore + 1)
    expect(host.lastFrame?.layoutPasses).toBe(0)
    expect(firstPlayer.currentTime.get()).toBe(1.5)

    // Reactive prop updates drive playback controls
    setPlaying(false)
    setMuted(false)
    setVolume(0.8)
    host.flushAll()
    expect(firstPlayer.state.get().status).toBe("paused")
    expect(firstPlayer.state.get().muted).toBe(false)
    expect(firstPlayer.state.get().volume).toBe(0.8)

    firstPlayer.emitEnded()
    expect(endedEvents).toHaveLength(1)

    // Swapping src disposes the previous player and creates a new one
    setSrc("https://example.com/clip-b.mp4")
    host.flushAll()
    expect(firstPlayer.disposed).toBe(true)
    const secondPlayer = host.video.latest!
    expect(secondPlayer).not.toBe(firstPlayer)
    expect(secondPlayer.source).toBe("https://example.com/clip-b.mp4")

    secondPlayer.emitError("decode failure")
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toBe("decode failure")
  } finally {
    host.scene.dispose()
  }
  expect(host.video.latest!.disposed).toBe(true)
})

test("createVideoPlayer integrates with <Video player={...}> and CanvasContext.drawVideo()", () => {
  let controller: ReturnType<typeof createVideoPlayer> | undefined
  const host = mountVideoScene(() => {
    const player = createVideoPlayer("https://example.com/canvas.mp4", { muted: true, loop: true })
    controller = player
    return (
      <Col width={640} height={360}>
        <Video player={player} width={320} height={180} fit="contain" />
        <Canvas
          width={320}
          height={180}
          draw={(ctx, size) => {
            ctx.drawVideo(player, 0, 0, size.width, size.height, "cover")
          }}
        />
      </Col>
    )
  })

  try {
    expect(controller).toBeDefined()
    const mem = host.video.latest!
    mem.emitReady({ width: 640, height: 360, duration: 30 })
    host.flushAll()
    const rendersBefore = host.renderCount
    mem.emitFrame(0.25)
    host.flushAll()
    expect(host.renderCount).toBe(rendersBefore + 1)
    expect(host.lastFrame?.layoutPasses).toBe(0)
  } finally {
    host.scene.dispose()
  }
  expect(host.video.latest!.disposed).toBe(true)
})

test("a video plays only sources that its resource policy allows, also after the source changes", () => {
  const [src, setSrc] = createSignal("allowed.mp4")
  let refused: unknown
  const Direct = () => {
    try { createVideoPlayer("secret.mp4") } catch (error) { refused = error }
    return null
  }
  const host = mountVideoScene(() => (
    <ResourcePolicyContext.Provider value={{ allows: source => source === "allowed.mp4" }}>
      <Col>
        <Video src={src()} width={320} height={180} />
        <Direct />
      </Col>
    </ResourcePolicyContext.Provider>
  ))
  try {
    expect(host.video.players.map(player => player.source)).toEqual(["allowed.mp4"])
    expect(refused).toBeInstanceOf(Error)
    setSrc("secret.mp4")
    host.flushAll()
    expect(host.video.players.map(player => player.source)).toEqual(["allowed.mp4"])
  } finally {
    host.scene.dispose()
  }
})
