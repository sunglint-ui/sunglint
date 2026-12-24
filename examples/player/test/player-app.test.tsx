/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { createMemoryVideoHost, render } from "@sunglint/testing"
import {
  PlayerApp, formatMediaTime, titleFromSource,
  type PlayerAppController,
} from "../src/app"

describe("examples/player", () => {
  test("formatMediaTime and titleFromSource handle edge cases", () => {
    expect(formatMediaTime(null)).toBe("0:00")
    expect(formatMediaTime(NaN)).toBe("0:00")
    expect(formatMediaTime(5)).toBe("0:05")
    expect(formatMediaTime(125)).toBe("2:05")
    expect(formatMediaTime(3661)).toBe("1:01:01")

    expect(titleFromSource("/Users/demo/Movies/clip.mp4")).toBe("clip.mp4")
    expect(titleFromSource("C:\\Users\\demo\\Videos\\sample.mov")).toBe("sample.mov")
    expect(titleFromSource("   ")).toBe("Untitled Video")
  })

  test("opens a local video file, controls playback, seek, mute, rate, and loop", async () => {
    const video = createMemoryVideoHost()
    let controller!: PlayerAppController

    const view = render(
      () => (
        <PlayerApp
          translucent
          onPickFile={async () => ({ source: "/tmp/demo-clip.mp4", title: "demo-clip.mp4", origin: "local" })}
          onController={ctrl => { controller = ctrl }}
        />
      ),
      { size: { width: 920, height: 600 }, video },
    )

    try {
      expect(view.getByLabel("Sunglint Video Player")).toBeDefined()
      expect(view.queryByRole("button", { name: "Open URL" })).toBeNull()
      expect(video.players.length).toBe(0)
      const title = view.getByLabel("Sunglint Player").bounds
      expect(title.x + title.width / 2).toBeCloseTo(460, 0)
      expect(view.getByRole("button", { name: "Open File" }).bounds.x).toBeGreaterThan(800)

      view.click(view.getByRole("button", { name: "Open Local File" }))
      await Promise.resolve()
      await Promise.resolve()
      view.advanceTime(16)
      expect(video.players.length).toBe(1)

      const firstPlayer = video.players[0]
      expect(firstPlayer.source).toBe("/tmp/demo-clip.mp4")
      firstPlayer.emitReady({ width: 1920, height: 1080, duration: 120 })
      view.advanceTime(16)

      expect(view.queryAllByRole("text").filter(n => n.label === "demo-clip.mp4").length).toBe(1)
      expect(view.getByLabel("1920×1080")).toBeDefined()
      expect(firstPlayer.state.get().status).toBe("playing")
      expect(view.getByRole("button", { name: "Pause" })).toBeDefined()

      // Video host must be laid out inside a real container (not a leaf Rect) and painted with non-zero bounds.
      const videoNode = view.getByRole("img", { name: "demo-clip.mp4" })
      expect(videoNode.bounds.width).toBeGreaterThan(200)
      expect(videoNode.bounds.height).toBeGreaterThan(200)
      expect(firstPlayer.image.references).toBeGreaterThan(0)

      // Clicking the center of the video stage toggles playback (pause -> play).
      const stageCenter = {
        x: videoNode.bounds.x + videoNode.bounds.width / 2,
        y: videoNode.bounds.y + videoNode.bounds.height / 2,
      }
      view.click(stageCenter)
      view.advanceTime(16)
      expect(firstPlayer.state.get().status).toBe("paused")
      view.click(stageCenter)
      view.advanceTime(16)
      expect(firstPlayer.state.get().status).toBe("playing")

      // Pause and resume via Pause button
      view.click(view.getByRole("button", { name: "Pause" }))
      view.advanceTime(16)
      expect(firstPlayer.state.get().status).toBe("paused")

      // Seek forward and backward
      controller.seekBy(25)
      view.advanceTime(16)
      expect(firstPlayer.currentTime.get()).toBe(25)
      view.click(view.getByRole("button", { name: "-10s" }))
      view.advanceTime(16)
      expect(firstPlayer.currentTime.get()).toBe(15)
      view.click(view.getByRole("button", { name: "+10s" }))
      view.advanceTime(16)
      expect(firstPlayer.currentTime.get()).toBe(25)

      // Mute, speed, and loop controls
      view.click(view.getByRole("button", { name: "Sound" }))
      view.advanceTime(16)
      expect(firstPlayer.state.get().muted).toBe(true)

      view.click(view.getByRole("button", { name: "1x" }))
      view.advanceTime(16)
      expect(firstPlayer.state.get().playbackRate).toBe(1.25)

      view.click(view.getByRole("button", { name: "Loop" }))
      view.advanceTime(16)
      expect(firstPlayer.state.get().loop).toBe(true)
    } finally {
      view.unmount()
    }
  })

  test("replaces active clip cleanly when opening another local file and disposes previous player", async () => {
    const video = createMemoryVideoHost()
    let pickCount = 0

    const view = render(
      () => (
        <PlayerApp
          initialSource="/tmp/local.mp4"
          onPickFile={async () => {
            pickCount++
            return { source: `/tmp/next-${pickCount}.mov`, title: `next-${pickCount}.mov`, origin: "local" }
          }}
        />
      ),
      { size: { width: 920, height: 600 }, video },
    )

    try {
      expect(video.players.length).toBe(1)
      const first = video.players[0]
      expect(first.disposed).toBe(false)

      view.click(view.getByRole("button", { name: "Open File" }))
      await Promise.resolve()
      await Promise.resolve()
      view.advanceTime(16)

      expect(first.disposed).toBe(true)
      expect(video.players.length).toBe(2)
      expect(video.players[1].source).toBe("/tmp/next-1.mov")
      video.players[1].emitReady({ width: 1280, height: 720, duration: 45 })
      view.advanceTime(16)
      expect(view.queryAllByRole("text").filter(n => n.label === "next-1.mov").length).toBe(1)
    } finally {
      view.unmount()
    }
    expect(video.players[1].disposed).toBe(true)
  })

  test("handles drag-and-drop local files and recovers from playback errors via Retry", () => {
    const video = createMemoryVideoHost()
    const view = render(
      () => <PlayerApp translucent />,
      { size: { width: 920, height: 600 }, video },
    )
    try {
      const dropped = {
        name: "dropped-demo.mov",
        size: 1024,
        type: "video/quicktime",
        path: "/tmp/dropped-demo.mov",
        async text() { return "" },
        async arrayBuffer() { return new ArrayBuffer(0) },
      }
      expect(view.drop({ x: 460, y: 300 }, { files: [dropped] })).toBe(true)
      view.advanceTime(16)
      expect(video.players.length).toBe(1)
      expect(video.players[0].source).toBe("/tmp/dropped-demo.mov")

      video.players[0].emitError("Codec unavailable")
      view.advanceTime(16)
      expect(view.getByLabel("Unable to play media")).toBeDefined()
      expect(view.getByLabel("Codec unavailable")).toBeDefined()

      view.click(view.getByRole("button", { name: "Retry" }))
      view.advanceTime(16)
      expect(video.players[0].disposed).toBe(true)
      expect(video.players.length).toBe(2)
    } finally {
      view.unmount()
    }
  })

  test("manages playlist popover: multi-drop, Prev/Next, auto-advance on ended, and toggle", () => {
    const video = createMemoryVideoHost()
    let controller!: PlayerAppController
    const view = render(
      () => <PlayerApp translucent onController={ctrl => { controller = ctrl }} />,
      { size: { width: 920, height: 600 }, video },
    )
    try {
      const fileA = {
        name: "clip-one.mp4",
        size: 1024,
        type: "video/mp4",
        path: "/tmp/clip-one.mp4",
        async text() { return "" },
        async arrayBuffer() { return new ArrayBuffer(0) },
      }
      const fileB = {
        name: "clip-two.webm",
        size: 2048,
        type: "video/webm",
        path: "/tmp/clip-two.webm",
        async text() { return "" },
        async arrayBuffer() { return new ArrayBuffer(0) },
      }

      expect(view.drop({ x: 300, y: 300 }, { files: [fileA, fileB] })).toBe(true)
      view.advanceTime(16)
      expect(video.players.length).toBe(1)
      expect(video.players[0].source).toBe("/tmp/clip-one.mp4")
      expect(view.getByRole("button", { name: "Playlist (2)" })).toBeDefined()

      // Advance to next clip via Next button
      view.click(view.getByRole("button", { name: "Next" }))
      view.advanceTime(16)
      expect(video.players.length).toBe(2)
      expect(video.players[0].disposed).toBe(true)
      expect(video.players[1].source).toBe("/tmp/clip-two.webm")

      // Return to first clip via Prev button
      view.click(view.getByRole("button", { name: "Prev" }))
      view.advanceTime(16)
      expect(video.players.length).toBe(3)
      expect(video.players[2].source).toBe("/tmp/clip-one.mp4")

      // Auto-advance when first clip ends
      video.players[2].emitEnded()
      view.advanceTime(16)
      expect(video.players.length).toBe(4)
      expect(video.players[3].source).toBe("/tmp/clip-two.webm")

      // Floating QuickTime playlist popover starts closed; toggle opens and closes it cleanly.
      expect(view.queryByLabel("Up Next")).toBeNull()
      expect(view.queryAllByRole("text").filter(n => n.label === "clip-two.webm").length).toBe(1)

      controller.togglePlaylist()
      view.advanceTime(16)
      expect(view.getByLabel("Up Next")).toBeDefined()
      expect(view.queryAllByRole("text").filter(n => n.label === "clip-two.webm").length).toBe(2)

      controller.togglePlaylist()
      view.advanceTime(16)
      expect(view.queryByLabel("Up Next")).toBeNull()
      expect(view.queryAllByRole("text").filter(n => n.label === "clip-two.webm").length).toBe(1)
    } finally {
      view.unmount()
    }
  })

  test("floating QuickTime HUD auto-hides on leave, reveals on hover, syncs frameless window controls, and drags freely", () => {
    const video = createMemoryVideoHost()
    const chromeHistory: boolean[] = []
    const view = render(
      () => (
        <PlayerApp
          translucent
          initialSource="/tmp/horizon.mp4"
          onChromeVisibilityChange={visible => chromeHistory.push(visible)}
        />
      ),
      { size: { width: 920, height: 600 }, video },
    )
    try {
      const p = video.players[0]
      p.emitReady({ width: 1280, height: 720, duration: 60 })
      p.play()
      view.advanceTime(16)

      // Hovering inside the window reveals the floating HUD, TitleBar, and window controls.
      view.hover({ x: 460, y: 240 })
      view.advanceTime(250)
      expect(chromeHistory.at(-1)).toBe(true)

      const pauseBtn = view.getByRole("button", { name: "Pause" })
      const initialPauseBounds = { ...pauseBtn.bounds }

      // Dragging the HUD capsule background floats it upward and right.
      const hudGrabPoint = { x: initialPauseBounds.x - 110, y: initialPauseBounds.y + 4 }
      view.drag(hudGrabPoint, { x: hudGrabPoint.x + 80, y: hudGrabPoint.y - 120 })
      view.advanceTime(16)

      const movedPauseBounds = view.getByRole("button", { name: "Pause" }).bounds
      expect(movedPauseBounds.x).toBeGreaterThan(initialPauseBounds.x + 40)
      expect(movedPauseBounds.y).toBeLessThan(initialPauseBounds.y - 60)

      const loopBounds = { ...view.getByRole("button", { name: "Loop" }).bounds }

      // Leaving the player window immediately hides chrome + signals host window controls to hide.
      view.hover()
      view.advanceTime(250)
      expect(chromeHistory.at(-1)).toBe(false)

      // While hidden, clicking the former Loop button coordinates must NOT toggle Loop.
      view.click({ x: loopBounds.x + loopBounds.width / 2, y: loopBounds.y + loopBounds.height / 2 })
      view.advanceTime(16)
      expect(p.state.get().loop).toBe(false)

      // Hovering inside the window reveals the HUD and window controls again.
      view.hover({ x: 460, y: 240 })
      view.advanceTime(250)
      expect(chromeHistory.at(-1)).toBe(true)
      view.click(view.getByRole("button", { name: "Loop" }))
      view.advanceTime(16)
      expect(p.state.get().loop).toBe(true)
    } finally {
      view.unmount()
    }
    expect(chromeHistory.at(-1)).toBe(true)
  })
})
