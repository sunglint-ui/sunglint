import { expect, test } from "bun:test"
import { createWebVideoHost } from "../src/host/video"

class FakeVideoElement {
  src = ""
  playsInline = false
  preload = ""
  crossOrigin: string | null = null
  volume = 1
  muted = false
  playbackRate = 1
  loop = false
  paused = true
  ended = false
  seeking = false
  readyState = 0
  videoWidth = 0
  videoHeight = 0
  duration = Number.NaN
  currentTime = 0
  error: { code: number; message: string } | null = null
  private listeners = new Map<string, Set<() => void>>()
  private nextRvfc = 1
  rvfcCallbacks = new Map<number, (now: number, meta: { mediaTime: number }) => void>()

  addEventListener(type: string, fn: () => void) {
    let set = this.listeners.get(type)
    if (!set) this.listeners.set(type, set = new Set())
    set.add(fn)
  }

  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn)
  }

  dispatch(type: string) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn()
  }

  play() {
    this.paused = false
    this.dispatch("playing")
    return Promise.resolve()
  }

  pause() {
    this.paused = true
    this.dispatch("pause")
  }

  removeAttribute(name: string) {
    if (name === "src") this.src = ""
  }

  load() {}

  requestVideoFrameCallback(cb: (now: number, meta: { mediaTime: number }) => void): number {
    const id = this.nextRvfc++
    this.rvfcCallbacks.set(id, cb)
    return id
  }

  cancelVideoFrameCallback(id: number) {
    this.rvfcCallbacks.delete(id)
  }

  fireRvfc(mediaTime: number) {
    const entries = [...this.rvfcCallbacks.entries()]
    this.rvfcCallbacks.clear()
    this.currentTime = mediaTime
    for (const [, cb] of entries) cb(mediaTime * 1000, { mediaTime })
  }
}

test("createWebVideoHost uploads decoded HTMLVideoElement frames into reusable GPU textures", () => {
  const elements: FakeVideoElement[] = []
  const createdTextures: Array<{ id: number; width: number; height: number }> = []
  const writes: Array<{ id: number; width: number; height: number }> = []
  const released: number[] = []
  let nextId = 1

  const presenter = {
    maxTextureDimension2D: 4096,
    createTexture(width: number, height: number) {
      const id = nextId++
      createdTextures.push({ id, width, height })
      return id
    },
    writeTexture(id: number, _source: unknown, bounds?: { width: number; height: number }) {
      writes.push({ id, width: bounds?.width ?? 0, height: bounds?.height ?? 0 })
    },
    releaseTexture(id: number) {
      released.push(id)
    },
  }

  const fakeDoc = {
    baseURI: "https://sunglint.dev/demo/",
    createElement(tag: string) {
      expect(tag).toBe("video")
      const el = new FakeVideoElement()
      elements.push(el)
      return el
    },
  } as unknown as Document

  const host = createWebVideoHost(presenter, fakeDoc)
  const player = host.createPlayer("sample.mp4", { muted: true, volume: 0.4, loop: true })
  const video = elements[0]!

  expect(video.src).toBe("https://sunglint.dev/demo/sample.mp4")
  expect(video.playsInline).toBe(true)
  expect(video.crossOrigin).toBe("anonymous")
  expect(video.muted).toBe(true)
  expect(video.volume).toBe(0.4)
  expect(video.loop).toBe(true)
  expect(player.image.acquire({ x: 0, y: 0, width: 400, height: 300 }, "contain", 1)).toBe("loading")

  // Simulate metadata & first frame ready
  video.readyState = 4
  video.videoWidth = 1280
  video.videoHeight = 720
  video.duration = 45
  let readyCount = 0
  player.on("ready", () => { readyCount++ })
  video.dispatch("loadeddata")
  expect(readyCount).toBe(1)
  expect(player.state.get().width).toBe(1280)
  expect(player.state.get().height).toBe(720)
  expect(player.state.get().duration).toBe(45)

  const sample1 = player.image.acquire({ x: 0, y: 0, width: 320, height: 320 }, "contain", 1)
  expect(typeof sample1).toBe("object")
  if (typeof sample1 === "object") {
    expect(sample1.texture.id).toBe(1)
    // 16:9 letterboxed inside 320x320 -> 320x180 centered at y=70
    expect(sample1.box).toEqual({ x: 0, y: 70, width: 320, height: 180 })
  }
  expect(createdTextures).toHaveLength(1)
  expect(writes).toHaveLength(1)

  // Re-acquiring the same revision does NOT re-upload to GPU
  player.image.acquire({ x: 0, y: 0, width: 320, height: 320 }, "contain", 1)
  expect(writes).toHaveLength(1)

  // Playing triggers requestVideoFrameCallback; new frame reuses texture id 1
  player.play()
  expect(player.state.get().status).toBe("playing")
  video.fireRvfc(1.25)
  expect(player.currentTime.get()).toBe(1.25)
  player.image.acquire({ x: 0, y: 0, width: 320, height: 320 }, "cover", 1)
  expect(createdTextures).toHaveLength(1)
  expect(writes).toHaveLength(2)

  // Context loss/restore clears texture handle and recreates on next acquire
  host.clearTextures()
  player.image.acquire({ x: 0, y: 0, width: 320, height: 320 }, "fill", 1)
  expect(createdTextures).toHaveLength(2)
  expect(writes).toHaveLength(3)

  // Dispose releases the active GPU texture
  host.dispose()
  expect(released).toContain(2)
})
