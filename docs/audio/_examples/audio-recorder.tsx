import { Col, Row, Text, createSignal, onCleanup } from "@sunglint/ui"
import { Button } from "@sunglint/components"
import { createAudioPlayer, createAudioRecorder, type AudioPlayer } from "@sunglint/native/audio"

export function VoiceNote() {
  const recorder = createAudioRecorder()
  const [clip, setClip] = createSignal<Blob>()
  const [message, setMessage] = createSignal("")
  let player: AudioPlayer | undefined

  recorder.on("start", () => setMessage(""))
  recorder.on("stop", blob => setClip(blob))
  recorder.on("error", error => setMessage(error.message))
  onCleanup(() => {
    recorder.dispose()
    player?.dispose()
  })

  const recording = () => recorder.status.get() !== "idle"

  function play(): void {
    const blob = clip()
    if (!blob) return
    player?.dispose()
    player = createAudioPlayer(blob)
    player.play()
  }

  return (
    <Col class="gap-2">
      <Row class="gap-2">
        <Button size="sm" onPress={() => (recording() ? recorder.stop() : recorder.start())}>
          {recording() ? "Stop" : "Record"}
        </Button>
        <Button size="sm" variant="outline" disabled={!clip() || recording()} onPress={play}>
          Play
        </Button>
      </Row>
      <Text text={message() || recorder.status.get()} class="text-xs text-muted-text" />
    </Col>
  )
}
