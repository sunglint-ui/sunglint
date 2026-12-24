/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { Col, Text, Video, createSignal } from "@sunglint/ui"
import { render } from "../src"

test("@sunglint/testing provides in-memory VideoHost for headless <Video> tests", () => {
  const [playing, setPlaying] = createSignal(false)
  const app = render(() => (
    <Col width={640} height={400}>
      <Video src="https://example.com/demo.mp4" width={640} height={360} playing={playing()} alt="Demo video" />
      <Text text={playing() ? "Playing" : "Paused"} />
    </Col>
  ))

  try {
    expect(app.getByRole("img", { name: "Demo video" })).toBeDefined()
    const player = app.video?.latest
    expect(player).toBeDefined()
    player!.emitReady({ width: 1280, height: 720, duration: 30 })
    app.flush()
    expect(player!.state.get().status).toBe("paused")

    setPlaying(true)
    app.flush()
    expect(player!.state.get().status).toBe("playing")
    expect(app.getByLabel("Playing")).toBeDefined()
  } finally {
    app.unmount()
  }
  expect(app.video?.latest?.disposed).toBe(true)
})
