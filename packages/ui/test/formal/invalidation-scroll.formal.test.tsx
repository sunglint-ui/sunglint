import { describe, expect, test } from "bun:test"
import { Col, Overlay, Paragraph, Rect, Row, ScrollView, Text, createScrollController, createSignal, rawColor } from "../../src/index"
import { readPointerState, type RenderFrame } from "../../src/host"
import { manualFrames, tablePresenter } from "../harness"
import { fallbackTheme } from "../../src/render/theme"
import { FineTree } from "../../src/runtime/fine-tree"
import { signal } from "../../src/runtime/reactive"
import { createScene } from "../../src/runtime/scene"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"

function makeScrollScene(width = 400, height = 240) {
  let w = width
  let h = height
  let pending: ((now: number) => void) | undefined
  const tree = new FineTree()
  const resources = headlessResources()
  const scene = createScene({
    ...resources,
    presenter: {
      ...resources.presenter,
      render(frame) {
        return {
          orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
          drawCalls: frame.batches.length,
        }
      },
    },
    text: headlessText,
    theme: { get: () => fallbackTheme },
    viewTree: tree,
    viewport: () => ({ width: w, height: h, scale: 1 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput(interaction) {
      return new HeadlessInput(interaction, () => ({ width: w, height: h, scale: 1 }), headlessText, () => {})
    },
    onError(error) { throw error },
  })
  const settle = (t: number) => {
    let steps = 0
    while (pending && steps < 8) {
      const cb = pending
      pending = undefined
      cb(t + steps)
      steps++
    }
  }
  const resize = (nw: number, nh: number) => {
    w = nw
    h = nh
    scene.requestFrame()
  }
  return { scene, tree, settle, resize }
}

function collectLayoutSnapshot(node: HostNode, out: string[] = []): string[] {
  const { x, y, width, height } = node.bounds
  const extra = node.spec.kind === "scroll" ? `|cw=${node.contentWidth},ch=${node.contentHeight}` : ""
  out.push(`${node.spec.kind}(${x},${y},${width},${height}${extra})`)
  for (const child of node.layoutChildren) collectLayoutSnapshot(child, out)
  return out
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe("ScrollView cache isolation and layered retries", () => {
  test("ScrollView outer-box cache & PaintTree reuse skip all 1,024 scroll children on unrelated sibling layout changes", () => {
    const sidebarHeight = signal(20)
    const controller = createScrollController()
    const { scene, tree, settle } = makeScrollScene(400, 240)

    scene.update(() =>
      Row({
        width: 400,
        height: 240,
        children: [
          Col({
            width: 100,
            height: 240,
            children: [
              Rect({ width: 80, height: sidebarHeight, style: { fill: rawColor("#333") } }),
              Rect({ width: 80, height: 20, style: { fill: rawColor("#666") } }),
            ],
          }),
          ScrollView({
            width: 300,
            height: 240,
            controller,
            children: Array.from({ length: 1024 }, (_, i) =>
              Rect({ id: `row-${i}`, width: 280, height: 16, style: { fill: rawColor("#111") } }),
            ),
          }),
        ],
      }),
    )
    settle(0)

    const row = tree.root.children[0]
    if (row.kind !== "host") throw new Error("expected row")
    const scrollNode = row.children[1]
    if (scrollNode.kind !== "host") throw new Error("expected scroll")
    const boundsBefore = { ...scrollNode.bounds }
    expect(scrollNode.layoutValid).toBe(tree.layoutCache.epoch)

    sidebarHeight.set(60)
    settle(16)
    // ScrollView box & contents did not change: bounds and contentHeight untouched!
    expect(scrollNode.bounds).toEqual(boundsBefore)

    // Scroll targets inside the reused ScrollView must remain intact and work without duplicate-ID errors!
    controller.scrollTo("row-500")
    settle(32)
    expect(controller.metrics.get().offset).toBeGreaterThan(0)

    // Another unrelated sibling layout change after scrolling must still reuse ScrollView & preserve targets!
    sidebarHeight.set(30)
    settle(48)
    expect(scrollNode.bounds).toEqual(boundsBefore)
    controller.scrollTo("row-10")
    settle(64)
    expect(controller.metrics.get().offset).toBeLessThan(1000)

    scene.dispose()
  })

  test("differential oracle: cached ScrollView (nested + targets + dynamic content + scroll) matches cold layout across 64 seeded steps", () => {
    for (const seed of [17, 42, 99]) {
      const rand = mulberry32(seed)
      const makeRig = () => {
        const sidebarH = signal(20)
        const itemCount = createSignal(6)
        const middleH = signal(24)
        const innerH = signal(18)
        const outerCtrl = createScrollController()
        const innerCtrl = createScrollController()
        const rig = makeScrollScene(320, 200)
        rig.scene.update(() =>
          Row({
            width: "100%",
            height: "100%",
            children: [
              Col({
                width: 80,
                height: "100%",
                children: [
                  Rect({ width: 60, height: sidebarH, style: { fill: rawColor("#222") } }),
                ],
              }),
              ScrollView({
                width: 240,
                height: "100%",
                controller: outerCtrl,
                children: [
                  () => Array.from({ length: itemCount[0]() }, (_, i) =>
                    Rect({ id: `outer-${i}`, width: 220, height: i === 2 ? middleH : 20, style: { fill: rawColor("#444") } }),
                  ),
                  ScrollView({
                    id: "nested-scroll",
                    width: 220,
                    height: 60,
                    controller: innerCtrl,
                    children: [
                      Rect({ id: "inner-0", width: 200, height: innerH, style: { fill: rawColor("#888") } }),
                      Rect({ id: "inner-1", width: 200, height: 50, style: { fill: rawColor("#aaa") } }),
                      Text({ text: "nested item", width: 180 }),
                    ],
                  }),
                ],
              }),
            ],
          }),
        )
        rig.settle(0)
        return { ...rig, sidebarH, setItemCount: itemCount[1], middleH, innerH, outerCtrl, innerCtrl }
      }

      const inc = makeRig()
      const ref = makeRig()

      for (let step = 1; step <= 64; step++) {
        const op = Math.floor(rand() * 6)
        if (op === 0) {
          const h = 10 + Math.floor(rand() * 60)
          inc.sidebarH.set(h)
          ref.sidebarH.set(h)
        } else if (op === 1) {
          const n = 3 + Math.floor(rand() * 8)
          inc.setItemCount(n)
          ref.setItemCount(n)
        } else if (op === 2) {
          const h = 12 + Math.floor(rand() * 48)
          inc.middleH.set(h)
          ref.middleH.set(h)
        } else if (op === 3) {
          const h = 12 + Math.floor(rand() * 40)
          inc.innerH.set(h)
          ref.innerH.set(h)
        } else if (op === 4) {
          const y = Math.floor(rand() * 120)
          inc.outerCtrl.scrollToOffset({ y })
          ref.outerCtrl.scrollToOffset({ y })
          if (step % 2 === 0) {
            inc.innerCtrl.scrollTo("inner-1")
            ref.innerCtrl.scrollTo("inner-1")
          }
        } else {
          const w = 280 + Math.floor(rand() * 120)
          const h = 160 + Math.floor(rand() * 100)
          inc.resize(w, h)
          ref.resize(w, h)
        }

        // Force reference scene to run cold layout without cache.
        ref.tree.layoutCache.invalidateAll()
        ref.tree.layoutDirty = true
        ref.scene.requestFrame()

        inc.settle(step * 16)
        ref.settle(step * 16)

        expect(collectLayoutSnapshot(inc.tree.root)).toEqual(collectLayoutSnapshot(ref.tree.root))
        expect(inc.outerCtrl.metrics.get()).toEqual(ref.outerCtrl.metrics.get())
        expect(inc.innerCtrl.metrics.get()).toEqual(ref.innerCtrl.metrics.get())
      }

      inc.scene.dispose()
      ref.scene.dispose()
    }
  })

  test("selection auto-scroll publishes only its owning surface and keeps the shared target conservative", () => {
    for (const layered of [false, true]) for (const inOverlay of [false, true]) {
      const clock = manualFrames(), controller = createScrollController()
      const frames: RenderFrame[] = []
      const viewport = () => ({ width: 360, height: 256, scale: 1 })
      let input!: HeadlessInput
      const scene = createScene({
        ...headlessResources(), text: headlessText, viewport, requestFrame: clock.requestFrame,
        presenter: { ...tablePresenter(frame => frames.push(frame), true), layered, damageStage: "paint" },
        connectInput(interaction) {
          return input = new HeadlessInput(interaction, viewport, headlessText, () => {})
        },
        onError(error) { throw error },
      })
      const document = () => ScrollView({
        width: 120, height: 64, controller,
        children: Col({ width: 120, selectionScope: true, children: Array.from({ length: 20 }, () =>
          Paragraph({ width: 120, lineHeight: 20, selectable: true, text: "abcde abcde" })) }),
      })
      try {
        scene.update(() => inOverlay ? Col({ children: Overlay({
          open: true, placement: { kind: "absolute", x: 8, y: 8 }, width: 120, get children() { return document() },
        }) }) : document())
        clock.run(0)
        const state = readPointerState({})
        const down = { pointerId: 1, point: { x: 15, y: 16 }, state: { ...state, buttons: 1 } }
        expect(input.pointer.down(down, 0)).toBe(true)
        input.pointer.move({ ...down, point: { x: 75, y: 99 } })
        for (let step = 1; step <= 4; step++) {
          const previous = controller.metrics.get().offset
          frames.length = 0
          clock.run(step * 16)
          expect(controller.metrics.get().offset).toBeGreaterThan(previous)
          expect(frames).toHaveLength(1)
          const frame = frames[0]
          if (layered) expect([frame.contentDirty, frame.overlay?.dirty]).toEqual([!inOverlay, inOverlay])
          if (frame.dirtyRect) {
            expect(frame.dirtyRect.width).toBeGreaterThan(0)
            expect(frame.dirtyRect.height).toBeGreaterThan(0)
          }
        }
        input.pointer.up({ ...down, state }, 0)
      } finally {
        scene.dispose()
      }
    }
  })

  test("layered frame rejection retains only the rejected channel without forcing the untouched surface dirty", () => {
    let pending: ((now: number) => void) | undefined
    let rejectNext = false
    const seen: { contentDirty: boolean; overlayDirty: boolean; accepted: boolean }[] = []
    const contentFill = signal(rawColor("#111111"))
    const overlayFill = signal(rawColor("#222222"))
    const overlayWidth = signal(80)
    const theme = signal(fallbackTheme)
    const resources = headlessResources()
    const scene = createScene({
      ...resources,
      presenter: {
        ...resources.presenter,
        layered: true,
        render(frame) {
          const accepted = !rejectNext
          rejectNext = false
          seen.push({
            contentDirty: Boolean(frame.contentDirty),
            overlayDirty: Boolean(frame.overlay?.dirty),
            accepted,
          })
          if (!accepted) return undefined
          return {
            orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
            drawCalls: frame.batches.length,
          }
        },
      },
      text: headlessText,
      theme,
      viewport: () => ({ width: 240, height: 160, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput(interaction) {
        return new HeadlessInput(interaction, () => ({ width: 240, height: 160, scale: 1 }), headlessText, () => {})
      },
      onError(error) { throw error },
    })

    const settle = (t: number) => {
      let step = 0
      while (pending && step++ < 6) {
        const cb = pending
        pending = undefined
        cb(t + step * 16)
      }
      expect(pending).toBeUndefined()
    }

    scene.update(() => (
      <Row width="100%" height="100%">
        <Rect width={100} height={80} style={{ fill: contentFill.get() }} />
        <Overlay open={true} placement={{ kind: "absolute", x: 10, y: 10 }} width={80}>
          <Rect width={overlayWidth.get()} height={40} style={{ fill: overlayFill.get() }} />
        </Overlay>
      </Row>
    ))
    settle(0)
    seen.length = 0

    theme.set({ ...fallbackTheme, colors: { ...fallbackTheme.colors, background: "#ffaa44" } })
    settle(40)
    expect(seen.splice(0)).toEqual([{ contentDirty: true, overlayDirty: false, accepted: true }])
    // Changing geometry can also invalidate paint. The single-bit contract is checked separately.
    overlayWidth.set(60)
    settle(80)
    expect(seen.splice(0)).toEqual([{ contentDirty: false, overlayDirty: true, accepted: true }])

    // Reject an overlay-only paint: retry must preserve contentDirty === false and overlayDirty === true.
    rejectNext = true
    overlayFill.set(rawColor("#334455"))
    settle(100)
    expect(seen).toEqual([
      { contentDirty: false, overlayDirty: true, accepted: false },
      { contentDirty: false, overlayDirty: true, accepted: true },
    ])

    // Reject a content-only paint: retry must preserve contentDirty === true and overlayDirty === false.
    seen.length = 0
    rejectNext = true
    contentFill.set(rawColor("#554433"))
    settle(200)
    expect(seen).toEqual([
      { contentDirty: true, overlayDirty: false, accepted: false },
      { contentDirty: true, overlayDirty: false, accepted: true },
    ])

    scene.dispose()
  })
})
