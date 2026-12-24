import { Col, Row, Text, Video, createSignal, type VideoFit } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const FITS: readonly VideoFit[] = ["contain", "cover", "fill"]

export default function VideoPlayerDemo() {
  const [src, setSrc] = createSignal<string | object | undefined>(undefined)
  const [clipName, setClipName] = createSignal("Poster only (drop a local .mp4 / .webm clip)")
  const [playing, setPlaying] = createSignal(false)
  const [muted, setMuted] = createSignal(true)
  const [fit, setFit] = createSignal<VideoFit>("contain")
  const [status, setStatus] = createSignal("idle")

  return (
    <Col
      class="gap-3"
      onDrop={event => {
        const file = event.files[0]
        if (!file) return
        setSrc(file.path ?? (file as unknown as object))
        setClipName(file.name)
        setPlaying(true)
        setStatus("loading")
      }}
    >
      <Row class="items-center justify-between gap-2 flex-wrap">
        <Row class="items-center gap-1.5">
          <Button size="sm" disabled={src() === undefined} onPress={() => setPlaying(p => !p)}>{playing() ? "Pause" : "Play"}</Button>
          <Button size="sm" variant="outline" onPress={() => setMuted(m => !m)}>{muted() ? "Muted" : "Audio On"}</Button>
        </Row>
        <Row class="items-center gap-1.5">
          {FITS.map(mode => (
            <Button size="sm" variant={fit() === mode ? "default" : "outline"} onPress={() => setFit(mode)}>{mode}</Button>
          ))}
        </Row>
      </Row>

      <Row clip class="p-2 rounded-xl bg-panel border border-border justify-center">
        <Video
          src={src()}
          poster="/icon-512.png"
          fit={fit()}
          playing={playing()}
          muted={muted()}
          loop
          width={280}
          height={120}
          alt="Sunglint Video surface"
          onReady={() => setStatus("ready")}
          onEnded={() => setStatus("ended")}
          onError={err => setStatus(`error: ${err.message}`)}
        />
      </Row>

      <Row class="items-center justify-between gap-2">
        <Text class="text-xs font-mono text-muted-text">{clipName()}</Text>
        <Text class="text-xs font-mono text-text">status: {status()}</Text>
      </Row>
    </Col>
  )
}
