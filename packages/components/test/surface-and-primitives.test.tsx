/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Layers, Rect, createSignal } from "@sunglint/ui"
import { FineTree, createScene, type FrameStats } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"

describe("Backdrop Layers", () => {
  test("zIndex-layered solid-to-glass crossfade omits zero-opacity backdrop draws at rest and triggers zero layout passes", () => {
    const [lifted, setLifted] = createSignal(false)
    const tree = new FineTree()
    const frames: FrameStats[] = []
    let lastBatches: readonly { backdrop?: unknown; composition?: { opacity: number } }[] = []
    let pending: ((now: number) => void) | undefined
    let now = 0
    const scene = createScene({
      ...headlessResources(),
      viewTree: tree,
      text: headlessText,
      viewport: () => ({ width: 320, height: 240, scale: 1 }),
      requestFrame: cb => {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      presenter: {
        render: ({ batches }) => {
          lastBatches = batches
          return {
            instanceWrites: 0, orderWrites: 0, rectWrites: 0, anchorWrites: 0,
            textureUploads: 0, drawCalls: batches.length,
          }
        },
        dispose() {},
      },
      connectInput: interaction => new HeadlessInput(interaction, () => ({ width: 320, height: 240, scale: 1 }), headlessText, () => {}),
      theme: { get: () => darkTheme },
      onFrame: frame => frames.push(frame),
      onError: error => { throw error },
    })

    const flush = (stepMs = 16) => {
      if (!pending) return
      const cb = pending
      pending = undefined
      now += stepMs
      cb(now)
    }

    try {
      scene.update(() => (
        <Col width={240} padding={8} gap={8}>
          <Layers
            width={46}
            height={36}
            zIndex={lifted() ? 10 : 0}
            transform={{ scaleX: lifted() ? 1.32 : 1, scaleY: lifted() ? 1.24 : 1 }}
          >
            <Rect
              sizing="matchParent"
              pointerEvents="none"
              accessibility={false}
              opacity={lifted() ? 1 : 0}
              class="rounded-full backdrop-glass backdrop-blur-[2px] backdrop-refract-20 backdrop-vibrancy-140 backdrop-rim-100"
            />
            <Rect
              sizing="matchParent"
              opacity={lifted() ? 0 : 1}
              style={{ radius: 999, fill: "thumb" }}
            />
          </Layers>
        </Col>
      ))
      flush(0)

      // Resting state: 0 backdrop draws, 0 translucent/invisible batches.
      const restingDrawCalls = frames.at(-1)!.drawCalls
      expect(lastBatches.some(b => Boolean(b.backdrop) || (b.composition !== undefined && b.composition.opacity < 1))).toBe(false)

      // Lift: emits backdrop draw and raises zIndex with 0 layout passes.
      const beforeLift = frames.length
      setLifted(true)
      flush()
      expect(lastBatches.some(b => Boolean(b.backdrop))).toBe(true)
      expect(frames[beforeLift]!.layoutPasses).toBe(0)

      // Settle: returns cleanly to resting draws with 0 layout passes.
      const beforeSettle = frames.length
      setLifted(false)
      flush()
      expect(lastBatches.some(b => Boolean(b.backdrop) || (b.composition !== undefined && b.composition.opacity < 1))).toBe(false)
      expect(frames[beforeSettle]!.layoutPasses).toBe(0)
      expect(frames.at(-1)!.drawCalls).toBe(restingDrawCalls)
    } finally {
      scene.dispose()
    }
  })
})
