import { expect, test } from "bun:test"
import { createNativeVideoHost, type NativeVideoFrame, type NativeVideoPlayer, type NativeVideoSnapshot } from "../src/video"

test("createNativeVideoHost bridges native AVPlayer/MediaEngine frames into reusable GPU textures", () => {
  let currentFrame: NativeVideoFrame | null = null
  const snap: NativeVideoSnapshot = {
    status: "loading",
    currentTime: 0,
    duration: Number.NaN,
    width: 0,
    height: 0,
    volume: 1,
    muted: false,
    playbackRate: 1,
    loop: false,
    seeking: false,
  }
  const calls: string[] = []
  let disposedBackend = false
  const createdTextures: Array<{ id: number; width: number; height: number }> = []
  const writes: Array<{ id: number; width: number; height: number; bytes: number }> = []
  const released: number[] = []
  let nextTexId = 1

  const fakeBackend: NativeVideoPlayer = {
    play() {
      calls.push("play")
      ;(snap as any).status = "playing"
    },
    pause() {
      calls.push("pause")
      ;(snap as any).status = "paused"
    },
    seek(seconds: number) {
      calls.push(`seek:${seconds}`)
      ;(snap as any).currentTime = seconds
    },
    setVolume(v: number) {
      ;(snap as any).volume = v
    },
    setMuted(m: boolean) {
      ;(snap as any).muted = m
    },
    setPlaybackRate(r: number) {
      ;(snap as any).playbackRate = r
    },
    setLoop(l: boolean) {
      ;(snap as any).loop = l
    },
    snapshot() {
      return { ...snap }
    },
    copyFrame() {
      const next = currentFrame
      currentFrame = null
      return next
    },
    dispose() {
      disposedBackend = true
    },
  }

  let openedUrl = ""
  const presenter = {
    maxTextureDimension2D: 4096,
    textureRegions: {
      createTexture(width: number, height: number) {
        const id = nextTexId++
        createdTextures.push({ id, width, height })
        return id
      },
      writeTexture(id: number, _x: number, _y: number, width: number, height: number, pixels: Uint8Array) {
        writes.push({ id, width, height, bytes: pixels.byteLength })
      },
    },
    uploadTexture: () => 999,
    releaseTexture(id: number) {
      released.push(id)
    },
  }

  const host = createNativeVideoHost(
    {
      createVideoPlayer(url: string) {
        openedUrl = url
        return fakeBackend
      },
    },
    () => presenter,
  )

  const player = host.createPlayer("https://example.com/movie.mp4", { muted: true, volume: 0.7, playbackRate: 1.25 })
  expect(openedUrl).toBe("https://example.com/movie.mp4")
  expect(player.state.get().muted).toBe(true)
  expect(player.state.get().volume).toBe(0.7)
  expect(player.state.get().playbackRate).toBe(1.25)
  expect(player.image.acquire({ x: 0, y: 0, width: 200, height: 100 }, "contain", 1)).toBe("loading")

  // Simulate decoded frame arriving on play()
  let readyFired = 0
  player.on("ready", () => { readyFired++ })
  ;(snap as any).duration = 90
  ;(snap as any).width = 4
  ;(snap as any).height = 2
  currentFrame = { width: 4, height: 2, pixels: new Uint8Array(4 * 2 * 4) }
  player.play()
  expect(readyFired).toBe(1)
  expect(player.state.get().status).toBe("playing")
  expect(player.frameRevision.get()).toBe(1)

  const sample = player.image.acquire({ x: 0, y: 0, width: 200, height: 200 }, "contain", 1)
  expect(typeof sample).toBe("object")
  if (typeof sample === "object") {
    expect(sample.texture.id).toBe(1)
    // 2:1 aspect inside 200x200 -> 200x100 centered at y=50
    expect(sample.box).toEqual({ x: 0, y: 50, width: 200, height: 100 })
  }
  expect(createdTextures).toHaveLength(1)
  expect(writes).toEqual([{ id: 1, width: 4, height: 2, bytes: 32 }])

  // Next frame of same resolution reuses texture 1
  currentFrame = { width: 4, height: 2, pixels: new Uint8Array(4 * 2 * 4) }
  player.seek(12.5)
  expect(player.currentTime.get()).toBe(12.5)
  player.image.acquire({ x: 0, y: 0, width: 200, height: 200 }, "fill", 1)
  expect(createdTextures).toHaveLength(1)
  expect(writes).toHaveLength(2)

  host.dispose()
  expect(disposedBackend).toBe(true)
  expect(released).toContain(1)
})

test("createNativeVideoHost reports a clear error if addon lacks createVideoPlayer", () => {
  const host = createNativeVideoHost({}, () => undefined)
  const player = host.createPlayer("https://example.com/missing.mp4")
  expect(player.state.get().status).toBe("error")
  expect(player.state.get().error).toContain("createVideoPlayer")
  host.dispose()
})
