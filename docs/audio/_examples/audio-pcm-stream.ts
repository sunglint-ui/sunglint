import { writeFile } from "node:fs/promises"
import { createAudioRecorder } from "@sunglint/native/audio"

const sampleRate = 16_000

/** One second of a 440 Hz tone as mono PCM16. */
function tone(): ReadableStream<Uint8Array> {
  const bytes = new Uint8Array(sampleRate * 2)
  const view = new DataView(bytes.buffer)
  for (let frame = 0; frame < sampleRate; frame++) {
    view.setInt16(frame * 2, Math.sin((frame / sampleRate) * 440 * 2 * Math.PI) * 8_000, true)
  }
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

const recorder = createAudioRecorder({ input: tone(), sampleRate, channels: 1 })

recorder.on("stop", async blob => {
  await writeFile("tone.wav", new Uint8Array(await blob.arrayBuffer()))
  recorder.dispose()
})
recorder.on("error", error => {
  console.error(error)
  recorder.dispose()
})
recorder.start()
