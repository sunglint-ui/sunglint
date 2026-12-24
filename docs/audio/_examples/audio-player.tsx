import { Col, Row, Text, onCleanup } from "@sunglint/ui"
import { Button, Slider } from "@sunglint/components"
import { createAudioPlayer, type AudioSource } from "@sunglint/native/audio"

export function AudioPlayerBar(props: { source: AudioSource }) {
  const player = createAudioPlayer(props.source)
  onCleanup(player.dispose)

  const playing = () => {
    const { status } = player.state.get()
    return status === "playing" || status === "buffering"
  }
  const clock = (seconds: number) =>
    `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`

  return (
    <Col class="gap-2">
      <Row class="items-center gap-3">
        <Button size="sm" onPress={() => (playing() ? player.pause() : player.play())}>
          {playing() ? "Pause" : "Play"}
        </Button>
        <Slider
          grow={1}
          min={0}
          max={player.state.get().duration ?? 1}
          step={0.1}
          value={player.currentTime.get()}
          disabled={player.state.get().duration === null}
          onChange={(seconds: number) => player.seek(seconds)}
        />
        <Text text={clock(player.currentTime.get())} class="text-xs font-mono tabular-nums" />
      </Row>
      <Row class="items-center gap-3">
        <Text text="Volume" class="text-xs text-muted-text" />
        <Slider
          grow={1}
          min={0}
          max={1}
          step={0.05}
          value={player.state.get().volume}
          onChange={(level: number) => player.setVolume(level)}
        />
      </Row>
      <Text text={player.state.get().error ?? ""} class="text-xs text-danger" />
    </Col>
  )
}
