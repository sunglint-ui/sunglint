import { recordText, mark } from "../glyph-fixture"
import { describe, expect, test } from "bun:test"
import { Col, Grid, Rect, Row, ScrollView, Spacer, Text, rawColor } from "../../src/index"
import { quadRecordWords } from "../../src/render/quads"
import type { CachedTexture, LineTextures } from "../../src/render/resources"
import { fallbackTheme } from "../../src/render/theme"
import { FineTree } from "../../src/runtime/fine-tree"
import {
  PropEffect,
  classifyHostProp,
  joinPropEffect,
} from "../../src/runtime/host-prop-effects"
import { setHostProp } from "../../src/runtime/host-props"
import { createScene } from "../../src/runtime/scene"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { HeadlessInput } from "../../../testing/src/input"
import { headlessResources } from "../../../testing/src/resources"
import { headlessText } from "../../../testing/src/text"
import type { Child } from "../../src/index"
import { verifySemilattice } from "./laws"

function makeScene(width = 400, height = 240) {
  let pending: ((now: number) => void) | undefined
  let lastInstances = new Uint32Array(0)
  let lastOrder = new Uint32Array(0)
  let lastBatches: { start: number; count: number; shader?: number; texture?: number }[] = []
  const tree = new FineTree()
  const resources = headlessResources()
  const scene = createScene({
    ...resources,
    presenter: {
      ...resources.presenter,
      render(frame) {
        lastBatches = frame.batches.map(b => ({ start: b.start, count: b.count, shader: b.shader, texture: b.texture }))
        frame.tables.instances.flush((data, offset, length) => {
          lastInstances = new Uint32Array(data.slice(offset, offset + length))
        }, true)
        frame.tables.order.flush((data, offset, length) => {
          lastOrder = new Uint32Array(data.slice(offset, offset + length))
        }, true)
        return {
          orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0,
          drawCalls: frame.batches.length,
        }
      },
    },
    text: headlessText,
    theme: { get: () => fallbackTheme },
    viewTree: tree,
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput(interaction) {
      return new HeadlessInput(interaction, () => ({ width, height, scale: 1 }), headlessText, () => {})
    },
    onError(error) { throw error },
  })
  const settle = (t = 16) => {
    let steps = 0
    while (pending && steps < 8) {
      const cb = pending
      pending = undefined
      cb(t + steps)
      steps++
    }
  }
  const rootHost = (): HostNode => {
    const first = tree.root.children[0]
    if (!first || first.kind !== "host") throw new Error("expected mounted root HostNode")
    return first
  }
  const snapshot = () => {
    const layout: string[] = []
    const walk = (n: HostNode) => {
      layout.push(`${n.spec.kind}(${n.bounds.x},${n.bounds.y},${n.bounds.width},${n.bounds.height})`)
      for (const c of n.layoutChildren) walk(c)
    }
    walk(rootHost())
    // Collect drawn instance words strictly from active batches in exact draw order.
    const orderedWords: number[] = []
    const stride = quadRecordWords.instances
    let quadCount = 0
    for (const batch of lastBatches) {
      quadCount += batch.count
      for (let i = batch.start; i < batch.start + batch.count; i++) {
        const base = lastOrder[i] * stride
        for (let w = 0; w < stride; w++) {
          orderedWords.push(w === 10 ? 0 : lastInstances[base + w])
        }
      }
    }
    return {
      layout,
      batchCount: lastBatches.length,
      quadCount,
      orderedWords,
    }
  }
  return { scene, tree, resources, settle, snapshot, rootHost }
}

describe("Stage 13 Host Property Semantics & Recording Invariants", () => {
  test("PropEffect satisfies Join-Semilattice algebraic laws", () => {
    const atoms: PropEffect[] = [
      PropEffect.None,
      PropEffect.Layout,
      PropEffect.TextLayout,
      PropEffect.Paint,
      PropEffect.PaintScope,
      PropEffect.Presentation,
      PropEffect.HostInput,
      PropEffect.Accessibility,
      PropEffect.DragRegion,
      PropEffect.OverlayDirty,
    ]
    const samples: PropEffect[] = [...atoms]
    for (let i = 1; i < atoms.length; i++) {
      samples.push(joinPropEffect(atoms[i], atoms[(i * 3) % atoms.length]))
    }
    samples.push(atoms.reduce(joinPropEffect, PropEffect.None))
    verifySemilattice("PropEffect", samples, joinPropEffect, Object.is, PropEffect.None)

    // Spot-check key classification invariants
    expect(classifyHostProp("col", "padding") & PropEffect.Layout).toBeTruthy()
    expect(classifyHostProp("rect", "padding")).toBe(PropEffect.None)
    expect(classifyHostProp("rect", "windowDragRegion")).toBe(PropEffect.DragRegion)
    expect(classifyHostProp("text", "font") & PropEffect.TextLayout).toBeTruthy()
    expect(classifyHostProp("text", "color") & PropEffect.Paint).toBeTruthy()
    expect(classifyHostProp("scroll", "offset")).toBe(PropEffect.HostInput)
  })

  test("throwing inside Rect.draw after fillText releases all acquired texture references cleanly", () => {
    const trackedTextures: CachedTexture[] = []
    let nextTexId = 500
    const mockRasterizer: LineTextures = {
      ...recordText(() => {
        const tex = { id: nextTexId++, references: 1, x: 0, width: 32, height: 16 }
        trackedTextures.push(tex)
        return tex
      }),
      emitParagraph(target, line, _fragments, x) {
        const tex = { id: nextTexId++, references: 1, x: 0, width: 32, height: 16 }
        trackedTextures.push(tex)
        mark(target, tex, x, line.y)
      },
      prune() {},
      dispose() {},
    }
    let shouldThrow = false
    let paintRef: any
    const resources = headlessResources()
    const tree = new FineTree()
    let pending: ((now: number) => void) | undefined
    const scene = createScene({
      ...resources,
      lineTextures: mockRasterizer,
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
      viewport: () => ({ width: 200, height: 100, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput(interaction) {
        return new HeadlessInput(interaction, () => ({ width: 200, height: 100, scale: 1 }), headlessText, () => {})
      },
      onError(err) { paintRef = err },
    })
    scene.update(() => (
      <Rect
        width={120}
        height={40}
        style={{ fill: rawColor("#223344"), border: { width: 1, color: rawColor("#ffffff") } }}
        draw={canvas => {
          canvas.fillText(shouldThrow ? "aborted-text" : "healthy-text", 4, 4, { color: rawColor("#ffffff") })
          if (shouldThrow) throw new Error("boom-mid-draw")
        }}
      />
    ))
    function settle(time: number) {
      while (pending) { const cb = pending; pending = undefined; cb(time) }
    }
    settle(16)
    expect(trackedTextures).toHaveLength(1)
    expect(trackedTextures[0].references).toBe(1)

    shouldThrow = true
    const host = tree.root.children[0]
    if (host?.kind !== "host") throw new Error("expected host")
    tree.markPaintDirty(host)
    settle(32)
    expect(paintRef).toBeInstanceOf(Error)
    // Both the aborted texture AND the initial texture (cleaned up on scene fail->dispose) must reach 0 refs!
    expect(trackedTextures).toHaveLength(2)
    expect(trackedTextures[1].references).toBe(0)
    expect(trackedTextures[0].references).toBe(0)
  })

  test("differential prop-mutation oracle: mutating props via setHostProp matches fresh cold mount", () => {
    const mutations: Array<{
      name: string
      buildInitial: () => Child
      mutate: (root: HostNode, tree: FineTree) => void
      buildFinal: () => Child
    }> = [
      {
        name: "Rect style fill + border + radius + shadow + dimensions",
        buildInitial: () => (
          <Rect width={100} height={50} style={{ fill: rawColor("#112233"), radius: 4, border: { width: 1, color: rawColor("#445566") } }} />
        ),
        mutate: (root, tree) => {
          setHostProp(root, "width", 180, tree)
          setHostProp(root, "height", 72, tree)
          setHostProp(root, "style", {
            fill: rawColor("#336699"),
            radius: 12,
            border: { width: 2, color: rawColor("#abcdef") },
            shadow: { color: rawColor("#00000040"), blur: 8, offsetY: 2 },
          }, tree)
        },
        buildFinal: () => (
          <Rect
            width={180}
            height={72}
            style={{
              fill: rawColor("#336699"),
              radius: 12,
              border: { width: 2, color: rawColor("#abcdef") },
              shadow: { color: rawColor("#00000040"), blur: 8, offsetY: 2 },
            }}
          />
        ),
      },
      {
        name: "Col padding + gap + child grow + Spacer minLength",
        buildInitial: () => (
          <Col padding={4} gap={2} width={200} height={120}>
            <Rect height={20} style={{ fill: rawColor("#ff0000") }} />
            <Spacer minLength={8} />
            <Rect height={20} style={{ fill: rawColor("#00ff00") }} />
          </Col>
        ),
        mutate: (root, tree) => {
          setHostProp(root, "padding", 12, tree)
          setHostProp(root, "gap", 8, tree)
          setHostProp(root.children[0], "grow", 1, tree)
          setHostProp(root.children[1], "minLength", 24, tree)
        },
        buildFinal: () => (
          <Col padding={12} gap={8} width={200} height={120}>
            <Rect height={20} grow={1} style={{ fill: rawColor("#ff0000") }} />
            <Spacer minLength={24} />
            <Rect height={20} style={{ fill: rawColor("#00ff00") }} />
          </Col>
        ),
      },
      {
        name: "Row child visibility + zIndex + sideBorder style",
        buildInitial: () => (
          <Row width={240} height={60} gap={4}>
            <Rect width={60} height={40} zIndex={1} style={{ fill: rawColor("#222222"), borderTop: { width: 2, color: rawColor("#ff0000") } }} />
            <Rect width={60} height={40} visibility="visible" style={{ fill: rawColor("#333333") }} />
          </Row>
        ),
        mutate: (root, tree) => {
          setHostProp(root.children[0], "zIndex", 5, tree)
          setHostProp(root.children[0], "style", {
            fill: rawColor("#444444"),
            borderBottom: { width: 3, color: rawColor("#00ff00") },
          }, tree)
          setHostProp(root.children[1], "visibility", "hidden", tree)
        },
        buildFinal: () => (
          <Row width={240} height={60} gap={4}>
            <Rect width={60} height={40} zIndex={5} style={{ fill: rawColor("#444444"), borderBottom: { width: 3, color: rawColor("#00ff00") } }} />
            <Rect width={60} height={40} visibility="hidden" style={{ fill: rawColor("#333333") }} />
          </Row>
        ),
      },
      {
        name: "Text content + color + font + maxLines",
        buildInitial: () => (
          <Col width={200}>
            <Text color={rawColor("#ffffff")} font="14px sans-serif">hello</Text>
          </Col>
        ),
        mutate: (root, tree) => {
          const textNode = root.children[0]
          setHostProp(textNode, "text", "updated multi word text line", tree)
          setHostProp(textNode, "color", "#ff8800", tree)
          setHostProp(textNode, "font", "18px sans-serif", tree)
          setHostProp(textNode, "maxLines", 2, tree)
        },
        buildFinal: () => (
          <Col width={200}>
            <Text color={rawColor("#ff8800")} font="18px sans-serif" maxLines={2}>updated multi word text line</Text>
          </Col>
        ),
      },
      {
        name: "Grid columns + ScrollView padding + Rect opacity",
        buildInitial: () => (
          <Grid columns={[100, 100]} gap={4} width={220} height={100}>
            <ScrollView width={100} height={80} padding={4}>
              <Rect width={80} height={140} style={{ fill: rawColor("#123456") }} />
            </ScrollView>
            <Rect width={100} height={80} opacity={1} style={{ fill: rawColor("#654321") }} />
          </Grid>
        ),
        mutate: (root, tree) => {
          setHostProp(root, "gap", 12, tree)
          setHostProp(root.children[0], "padding", 10, tree)
          setHostProp(root.children[1], "opacity", 0.5, tree)
        },
        buildFinal: () => (
          <Grid columns={[100, 100]} gap={12} width={220} height={100}>
            <ScrollView width={100} height={80} padding={10}>
              <Rect width={80} height={140} style={{ fill: rawColor("#123456") }} />
            </ScrollView>
            <Rect width={100} height={80} opacity={0.5} style={{ fill: rawColor("#654321") }} />
          </Grid>
        ),
      },
    ]

    for (const tc of mutations) {
      const incremental = makeScene(320, 200)
      const cold = makeScene(320, 200)
      incremental.scene.update(tc.buildInitial)
      incremental.settle(16)
      tc.mutate(incremental.rootHost(), incremental.tree)
      incremental.settle(32)

      cold.scene.update(tc.buildFinal)
      cold.settle(32)

      const incSnap = incremental.snapshot()
      const coldSnap = cold.snapshot()
      expect(incSnap.layout, `${tc.name}: layout`).toEqual(coldSnap.layout)
      expect(incSnap.batchCount, `${tc.name}: batches`).toBe(coldSnap.batchCount)
      expect(incSnap.quadCount, `${tc.name}: quads`).toBe(coldSnap.quadCount)
      expect(incSnap.orderedWords, `${tc.name}: GPU instance words`).toEqual(coldSnap.orderedWords)

      incremental.scene.dispose()
      cold.scene.dispose()
    }
  })
})
